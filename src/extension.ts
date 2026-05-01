import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import * as ts from "typescript";
import say from "say";
import type {
  AnalyzerStatusPayload,
  AnalyzerTokenPayload,
  ConfigDataPayload,
  ExtensionAlertSeverityLabel,
  ExtensionToWebviewMessage,
  NewAlertPayload,
} from "./types/webviewMessages";
import { stripAccentsForTts } from "./core/ai";
import { sabinaWarningTtsScript } from "./core/ttsScript";
import { analyzeChunkWithAI, extractCursorChunkForAI, type CursorChunkExtraction } from "./core/analyzer";
import {
  archivoAfectadoParaHistorial,
  clearHistory,
  ensureSentinelUserAndConfig,
  getHistory,
  getResolvedSentinelDbPath,
  getUserProfile,
  getVoiceToneSetting,
  logAlertToHistory,
  markAlertAsResolved,
  markHistoryResueltoForTutorSuggestion,
  resolveAllAiAlertsForFile,
  updateVoiceConfig,
  validarLogin,
  registrarUsuario,
} from "./lib/db";

/** Debe coincidir con contributes.views → id en package.json */
export const WEBVIEW_VIEW_ID = "sentinel.webview";

/**
 * Carpeta del build de Vite (index.html + assets/).
 * Debe coincidir con `build.outDir` en vite.config.ts.
 */
const WEBVIEW_DIST = "dist";

function getNonce(): string {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

/**
 * Lee `dist/index.html` generado por Vite y lo adapta al Webview:
 * - CSP con cspSource del webview
 * - `<base href>` apuntando a URIs traducidas con `asWebviewUri`
 * - `nonce` en todos los `<script>` (requerido si usas script-src con nonce)
 * - Puente mínimo `acquireVsCodeApi()` antes de cargar la app React
 */
const SABINA_VOICE = "Microsoft Sabina Desktop";

/** Sincronizado con el switch «Respuestas por voz» del dashboard (UPDATE_CONFIG_DATA). */
let isVoiceEnabled = true;

/** Evita repetir Sabina en cada evento si el cursor y el mismo error no cambian. */
let lastCursorTtsSignature: string | undefined;

/** Total de celebraciones de resolución emitidas en esta sesión del proceso (host). */
let sessionResolvedTotal = 0;

function postSessionResolvedTotalToWebview(webview: vscode.Webview | undefined): void {
  if (!webview) {
    return;
  }
  void webview.postMessage({
    type: "SESSION_RESOLVED_COUNT",
    payload: { total: sessionResolvedTotal },
  } satisfies ExtensionToWebviewMessage);
}

/** Último `ALERTS_SYNC` por documento (sin re-analizar al mover el cursor). */
const lastAlertsByDocUri = new Map<string, NewAlertPayload[]>();

/** Última sugerencia de IA por URI de documento (convive con Capa Roja en `composeAlertPayloads`). */
const latestAiAlertByDocUri = new Map<string, NewAlertPayload>();
/** Explicaciones de IA para enriquecer alertas rojas nativas por línea (0-based). */
const nativeErrorAiExplanationByDocUri = new Map<string, Map<number, string>>();

/** Claves de errores nativos ya anunciados por voz (se limpian al desaparecer el diagnóstico). */
const announcedNativeErrorTtsKeysByUri = new Map<string, Set<string>>();

const TUTOR_SENTINEL_DESCRIPTION_MARKER = "\n\nTutor Sentinel:";

function nativeDescriptionBaseForTtsKey(description: string): string {
  const idx = description.indexOf(TUTOR_SENTINEL_DESCRIPTION_MARKER);
  return (idx >= 0 ? description.slice(0, idx) : description).trim();
}

function nativeErrorTtsKey(p: NewAlertPayload): string {
  return `${p.line ?? 0}\0${p.title}\0${nativeDescriptionBaseForTtsKey(p.description)}`;
}

/**
 * Anuncia por voz errores nativos nuevos (una vez por diagnóstico hasta que desaparezca).
 * Espaciado entre varios nuevos para no pisar el audio (speakSabina detiene la frase anterior).
 */
function speakNewNativeErrorNotifications(
  doc: vscode.TextDocument,
  previousAlerts: NewAlertPayload[],
  newAlerts: NewAlertPayload[],
  options?: { skipVoice?: boolean }
): void {
  if (options?.skipVoice || !isVoiceEnabled) {
    return;
  }
  const uri = doc.uri.toString();
  const prevKeys = new Set(
    previousAlerts.filter((a) => a.issueTag === "native_error" && a.severity === "error").map(nativeErrorTtsKey)
  );
  const currentNative = newAlerts.filter((a) => a.issueTag === "native_error" && a.severity === "error");
  const currKeys = new Set(currentNative.map(nativeErrorTtsKey));

  let announced = announcedNativeErrorTtsKeysByUri.get(uri);
  if (!announced) {
    announced = new Set<string>();
    announcedNativeErrorTtsKeysByUri.set(uri, announced);
  }
  for (const k of [...announced]) {
    if (!currKeys.has(k)) {
      announced.delete(k);
    }
  }

  const newCandidates = currentNative
    .filter((a) => {
      const key = nativeErrorTtsKey(a);
      return !prevKeys.has(key) && !announced.has(key);
    })
    .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));

  const groupedByLine = new Map<number, NewAlertPayload[]>();
  for (const alert of newCandidates) {
    const line = alert.line;
    if (typeof line !== "number" || line < 1) {
      continue;
    }
    const alertsForLine = groupedByLine.get(line);
    if (alertsForLine) {
      alertsForLine.push(alert);
    } else {
      groupedByLine.set(line, [alert]);
    }
  }
  const newOnesByLine = [...groupedByLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, alerts]) => alerts);

  const gapMs = 3200;
  newOnesByLine.forEach((alertsForSameLine, idx) => {
    for (const alert of alertsForSameLine) {
      announced.add(nativeErrorTtsKey(alert));
    }
    const line = alertsForSameLine[0].line;
    const phrase = stripAccentsForTts(`Error en la línea ${line}`);
    setTimeout(() => {
      speakSabina(phrase);
    }, 400 + idx * gapMs);
  });
}

/** Debounce 2s antes de enviar el nodo bajo el cursor a Ollama. */
let aiAnalysisTimeout: NodeJS.Timeout | undefined;

/** Debounce para TTS al mover el cursor (no aplica a `forceSpeak` / GO_TO_LINE). */
let cursorMovementTimeout: NodeJS.Timeout | null = null;

/** Debounce global para cambios de diagnósticos nativos (ruido de tipeo). */
let diagnosticTimeout: NodeJS.Timeout | null = null;
const AI_TYPING_DEBOUNCE_MS = 3200;
const DIAGNOSTIC_DEBOUNCE_MS = 1800;
const MAX_ANALYZER_TOKENS = 20;

/** Coalesce clics rápidos: 400ms tras `say.stop()` antes de `say.speak` (Windows / PowerShell). */
let speakSabinaDelayTimeout: NodeJS.Timeout | null = null;

/** Evita que el primer `onDidChangeTextEditorSelection` tras GO_TO_LINE cancele el TTS del clic. */
let ignoreNextSelection = false;

function cursorTtsSignature(relPath: string, line0: number, issueTag: string): string {
  return `${relPath}|${line0}|${issueTag}`;
}

/**
 * Resuelve severidad del protocolo para GO_TO_LINE cuando el webview no envía `extensionSeverity`.
 */
function effectiveSeverityFromGoToPayload(payload: {
  extensionSeverity?: ExtensionAlertSeverityLabel;
  issueTag?: string;
}): ExtensionAlertSeverityLabel | undefined {
  const direct = payload.extensionSeverity;
  if (direct === "Advertencia" || direct === "error" || direct === "Correcto") {
    return direct;
  }
  const tag = typeof payload.issueTag === "string" ? payload.issueTag : "";
  if (tag === "native_error") {
    return "error";
  }
  if (tag === "ai_suggestion") {
    return "Advertencia";
  }
  return undefined;
}

/**
 * Solo alertas Amarillas (`Advertencia`) bajo el cursor: Sabina no lee el texto completo de Correcto (verde).
 * Los errores rojos nuevos se anuncian aparte con `speakNewNativeErrorNotifications` (frase mínima por diagnóstico).
 * Prioridad en la línea: tutor IA.
 */
function pickTtsForCursorPosition(
  relPath: string,
  line0: number,
  payloads: NewAlertPayload[]
): { signature: string; explicacion: string } | undefined {
  const line1 = line0 + 1;
  const onLine = payloads.filter((p) => p.line === line1 && p.severity === "Advertencia");
  const aiRow = onLine.find((p) => p.issueTag === "ai_suggestion");
  if (aiRow) {
    const disambig = `${aiRow.title}\0${aiRow.description.slice(0, 120)}`;
    return {
      signature: cursorTtsSignature(relPath, line0, disambig),
      explicacion: aiRow.description,
    };
  }
  return undefined;
}

/** Detiene la locución en curso (motor limpio antes de decidir si hay nueva frase). */
function stopSabinaAudio(): void {
  say.stop();
}

function maybeSpeakSabinaForCursor(doc: vscode.TextDocument): void {
  if (cursorMovementTimeout) {
    clearTimeout(cursorMovementTimeout);
    cursorMovementTimeout = null;
  }
  const uri = doc.uri.toString();
  cursorMovementTimeout = setTimeout(() => {
    cursorMovementTimeout = null;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.toString() !== uri) {
      return;
    }
    const cached = lastAlertsByDocUri.get(uri);
    if (!cached || cached.length === 0) {
      return;
    }
    const line0 = editor.selection.active.line;
    try {
      editor.document.lineAt(line0);
    } catch {
      return;
    }
    const rel = documentRelativePath(editor.document);
    const picked = pickTtsForCursorPosition(rel, line0, cached);
    if (picked) {
      if (!isVoiceEnabled) {
        return;
      }
      if (picked.signature === lastCursorTtsSignature) {
        return;
      }
      stopSabinaAudio();
      lastCursorTtsSignature = picked.signature;
      speakSabina(sabinaWarningTtsScript(picked.explicacion));
      return;
    }
    if (lastCursorTtsSignature) {
      stopSabinaAudio();
      lastCursorTtsSignature = "";
    }
  }, 400);
}

/** Misma vía que el mensaje `TEXT_TO_SPEECH_REQUEST` del webview (voz Sabina). */
function speakSabina(plainText: string, options?: { forceSpeak?: boolean }): void {
  if (speakSabinaDelayTimeout) {
    clearTimeout(speakSabinaDelayTimeout);
    speakSabinaDelayTimeout = null;
  }
  say.stop();
  const capturedText = plainText;
  const capturedOpts = options;
  speakSabinaDelayTimeout = setTimeout(() => {
    speakSabinaDelayTimeout = null;
    if (!isVoiceEnabled && !capturedOpts?.forceSpeak) {
      return;
    }
    const text = capturedText.trim();
    if (!text) {
      return;
    }
    const t = stripAccentsForTts(text);
    console.log("[Sentinel] TTS Sabina:", t);
    say.speak(t, SABINA_VOICE);
  }, 400);
}

function formatDiagnosticTitle(d: vscode.Diagnostic): string {
  const parts: string[] = [];
  if (d.source?.trim()) {
    parts.push(d.source.trim());
  }
  if (d.code !== undefined && d.code !== null) {
    const raw =
      typeof d.code === "object" && d.code !== null && "value" in d.code
        ? String((d.code as { value: string | number }).value)
        : String(d.code);
    if (raw) {
      parts.push(raw);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : "Error nativo";
}

function languageVariantForDocument(doc: vscode.TextDocument): ts.LanguageVariant {
  return doc.languageId === "javascriptreact" || doc.languageId === "typescriptreact"
    ? ts.LanguageVariant.JSX
    : ts.LanguageVariant.Standard;
}

function normalizeTokenTypeName(kindName: string): string {
  if (kindName.endsWith("Keyword")) {
    return "Keyword";
  }
  if (kindName.endsWith("Token")) {
    const suffixLength = "Token".length;
    return kindName.slice(0, kindName.length - suffixLength) || kindName;
  }
  return kindName;
}

function getLexicalAnalysis(doc: vscode.TextDocument): AnalyzerTokenPayload[] {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    languageVariantForDocument(doc),
    doc.getText()
  );
  const tokens: AnalyzerTokenPayload[] = [];
  while (tokens.length < MAX_ANALYZER_TOKENS) {
    const tokenKind = scanner.scan();
    if (tokenKind === ts.SyntaxKind.EndOfFileToken) {
      break;
    }
    const tokenText = scanner.getTokenText();
    const kindName = ts.SyntaxKind[tokenKind] ?? "Unknown";
    const tokenStart = scanner.getTokenPos();
    const tokenEnd = scanner.getTextPos();
    const startPos = doc.positionAt(tokenStart);
    tokens.push({
      text: tokenText,
      type: normalizeTokenTypeName(kindName),
      originalType: kindName,
      line: startPos.line + 1,
      column: startPos.character + 1,
      start: tokenStart,
      end: tokenEnd,
    });
  }
  return tokens;
}

function isLikelySyntacticDiagnostic(diagnostic: vscode.Diagnostic): boolean {
  if (diagnostic.severity !== vscode.DiagnosticSeverity.Error) {
    return false;
  }
  const source = (diagnostic.source ?? "").toLowerCase();
  if (!source.includes("ts") && !source.includes("javascript") && !source.includes("typescript")) {
    return false;
  }
  const message = diagnostic.message.toLowerCase();
  return (
    message.includes("syntax") ||
    message.includes("sintaxis") ||
    message.includes("expected") ||
    message.includes("declaration or statement expected")
  );
}

function getAnalyzerStatus(doc: vscode.TextDocument): AnalyzerStatusPayload {
  const diagnostics = vscode.languages.getDiagnostics(doc.uri);
  const syntactic = !diagnostics.some((diagnostic) => isLikelySyntacticDiagnostic(diagnostic));
  return {
    lexical: true,
    syntactic,
  };
}

/** Capa Roja: solo `DiagnosticSeverity.Error` del documento. */
function nativeErrorPayloadsForDocument(doc: vscode.TextDocument, activeUserId: number | null): NewAlertPayload[] {
  const file = documentRelativePath(doc);
  const diagnostics = vscode.languages.getDiagnostics(doc.uri);
  pruneNativeErrorAiExplanationsForDocument(doc, diagnostics);
  const aiByLine = nativeErrorAiExplanationByDocUri.get(doc.uri.toString());
  const out: NewAlertPayload[] = [];
  for (const d of diagnostics) {
    if (d.severity !== vscode.DiagnosticSeverity.Error) {
      continue;
    }
    const title = formatDiagnosticTitle(d);
    const line0 = d.range.start.line;
    const line1 = line0 + 1;
    const aiExplanation = aiByLine?.get(line0);
    const description = aiExplanation ? `${d.message}\n\nTutor Sentinel: ${aiExplanation}` : d.message;
    if (typeof activeUserId === "number" && Number.isFinite(activeUserId) && activeUserId >= 1) {
      void logAlertToHistory(
        activeUserId,
        archivoAfectadoParaHistorial(doc),
        "Roja",
        `${title}: ${description}`,
        ""
      ).catch((err) => console.error("❌ [SENTINEL] Error al guardar historial:", err));
    }
    out.push({
      severity: "error",
      line: line1,
      title,
      description,
      file,
      issueTag: "native_error",
    });
  }
  out.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return 0;
  });
  return out;
}

function composeAlertPayloads(
  doc: vscode.TextDocument,
  editor: vscode.TextEditor | undefined,
  activeUserId: number | null
): NewAlertPayload[] {
  const payloads: NewAlertPayload[] = [...nativeErrorPayloadsForDocument(doc, activeUserId)];
  const uri = doc.uri.toString();
  const aiStored = latestAiAlertByDocUri.get(uri);
  if (aiStored) {
    payloads.push({
      ...aiStored,
      file: documentRelativePath(doc),
    });
  }
  payloads.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return 0;
  });
  return payloads;
}

/** Misma clave `explicacion` que en `logAlertToHistory` (nativo vs IA). */
function explicacionForHistoryRow(alert: NewAlertPayload): string | undefined {
  if (alert.issueTag === "native_error") {
    return `${alert.title}: ${alert.description}`;
  }
  if (alert.issueTag === "ai_suggestion") {
    return alert.description;
  }
  return undefined;
}

function normalizeCodeForSolutionMatch(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Si el fragmento bajo la línea de la alerta IA coincide con la `solution` del tutor, limpia la alerta en memoria
 * (el siguiente `composeAlertPayloads` ya no incluirá la Amarilla y se podrá emitir la tarjeta Verde).
 */
async function tryClearAiAlertIfUserAppliedSolution(
  doc: vscode.TextDocument,
  editor: vscode.TextEditor | undefined,
  extensionContext: vscode.ExtensionContext
): Promise<void> {
  const uri = doc.uri.toString();
  const stored = latestAiAlertByDocUri.get(uri);
  if (!stored || stored.issueTag !== "ai_suggestion" || !editor || editor.document !== doc) {
    return;
  }
  const sol = typeof stored.solution === "string" ? stored.solution.trim() : "";
  if (!sol) {
    return;
  }
  const line0 = Math.max(0, (stored.line ?? 1) - 1);
  const extracted = await extractCursorChunkForAI(doc.getText(), doc.languageId, line0, 0);
  if (!extracted?.text) {
    return;
  }
  if (normalizeCodeForSolutionMatch(extracted.text) !== normalizeCodeForSolutionMatch(sol)) {
    return;
  }
  const uid = readStoredActiveUserId(extensionContext);
  if (uid !== null && typeof uid === "number" && Number.isFinite(uid) && uid >= 1) {
    try {
      await markHistoryResueltoForTutorSuggestion(uid, archivoAfectadoParaHistorial(doc), stored.description.trim());
    } catch (e) {
      console.error("[Sentinel] markHistoryResueltoForTutorSuggestion:", e);
    }
  }
  latestAiAlertByDocUri.delete(uri);
}

function shouldEmitCelebrationForResolved(issueTag: string | undefined): boolean {
  return issueTag === "ai_suggestion" || issueTag === "native_error";
}

function hasAnyNativeErrorInDocument(alerts: NewAlertPayload[]): boolean {
  return alerts.some((a) => a.issueTag === "native_error" && a.severity === "error");
}

function getNativeErrorLinesInRange(doc: vscode.TextDocument, startLine0: number, endLine0: number): number[] {
  const diagnostics = vscode.languages.getDiagnostics(doc.uri);
  const start = Math.min(startLine0, endLine0);
  const end = Math.max(startLine0, endLine0);
  const lines = new Set<number>();
  for (const d of diagnostics) {
    if (d.severity !== vscode.DiagnosticSeverity.Error) {
      continue;
    }
    if (d.range.end.line < start || d.range.start.line > end) {
      continue;
    }
    lines.add(d.range.start.line);
  }
  return [...lines].sort((a, b) => a - b);
}

function getFirstNativeErrorLineWithoutAiExplanation(doc: vscode.TextDocument): number | undefined {
  const diagnostics = vscode.languages.getDiagnostics(doc.uri);
  const uri = doc.uri.toString();
  const explainedByLine = nativeErrorAiExplanationByDocUri.get(uri);
  const missingLines = new Set<number>();
  for (const d of diagnostics) {
    if (d.severity !== vscode.DiagnosticSeverity.Error) {
      continue;
    }
    const line0 = d.range.start.line;
    const hasExplanation = Boolean(explainedByLine?.get(line0)?.trim());
    if (!hasExplanation) {
      missingLines.add(line0);
    }
  }
  return [...missingLines].sort((a, b) => a - b)[0];
}

function fallbackChunkAtLine(doc: vscode.TextDocument, line0: number): CursorChunkExtraction | undefined {
  const start = Math.max(0, line0 - 2);
  const end = Math.min(doc.lineCount - 1, line0 + 2);
  const range = new vscode.Range(new vscode.Position(start, 0), doc.lineAt(end).range.end);
  const text = doc.getText(range).trim();
  if (!text) {
    return undefined;
  }
  return {
    text,
    startLine0: start,
    endLine0: end,
  };
}

function setNativeErrorAiExplanation(uri: string, line0: number, explanation: string): void {
  const trimmed = explanation.trim();
  if (!trimmed) {
    return;
  }
  let byLine = nativeErrorAiExplanationByDocUri.get(uri);
  if (!byLine) {
    byLine = new Map<number, string>();
    nativeErrorAiExplanationByDocUri.set(uri, byLine);
  }
  byLine.set(line0, trimmed);
}

function clearNativeErrorAiExplanationInRange(uri: string, startLine0: number, endLine0: number): void {
  const byLine = nativeErrorAiExplanationByDocUri.get(uri);
  if (!byLine) {
    return;
  }
  const start = Math.min(startLine0, endLine0);
  const end = Math.max(startLine0, endLine0);
  for (const line0 of [...byLine.keys()]) {
    if (line0 >= start && line0 <= end) {
      byLine.delete(line0);
    }
  }
  if (byLine.size === 0) {
    nativeErrorAiExplanationByDocUri.delete(uri);
  }
}

function pruneNativeErrorAiExplanationsForDocument(
  doc: vscode.TextDocument,
  diagnostics?: readonly vscode.Diagnostic[]
): void {
  const uri = doc.uri.toString();
  const byLine = nativeErrorAiExplanationByDocUri.get(uri);
  if (!byLine) {
    return;
  }
  const ds = diagnostics ?? vscode.languages.getDiagnostics(doc.uri);
  const activeErrorLines = new Set<number>();
  for (const d of ds) {
    if (d.severity === vscode.DiagnosticSeverity.Error) {
      activeErrorLines.add(d.range.start.line);
    }
  }
  for (const line0 of [...byLine.keys()]) {
    if (!activeErrorLines.has(line0)) {
      byLine.delete(line0);
    }
  }
  if (byLine.size === 0) {
    nativeErrorAiExplanationByDocUri.delete(uri);
  }
}

function buildCelebrationPayload(alert: NewAlertPayload): NewAlertPayload {
  const isAi = alert.issueTag === "ai_suggestion";
  return {
    severity: "Correcto",
    line: alert.line,
    title: "¡Problema resuelto!",
    description: isAi
      ? "Has aplicado la sugerencia del tutor Sentinel o el fragmento ya no requiere corrección."
      : "El aviso en esta línea ya no aplica: has corregido el código o el editor dejó de reportarlo.",
    file: alert.file,
    issueTag: "resolved_celebration",
  };
}

/**
 * Compara con el sync anterior, marca filas en SQLite y envía tarjetas `Correcto` en el mismo ALERTS_SYNC.
 */
async function applyAlertsSyncWithResolvedCheck(
  doc: vscode.TextDocument,
  provider: SentinelWebviewViewProvider,
  newAlerts: NewAlertPayload[],
  options?: { skipVoice?: boolean }
): Promise<void> {
  const activeUserId = readStoredActiveUserId(provider.extensionContext);
  const uri = doc.uri.toString();
  const previousAlerts = [...(lastAlertsByDocUri.get(uri) ?? [])];
  const hasActiveNativeError = hasAnyNativeErrorInDocument(newAlerts);

  const resolvedAlerts = previousAlerts.filter((oldAlert) => {
    if (oldAlert.issueTag === "resolved_celebration" || oldAlert.severity === "Correcto") {
      return false;
    }
    const isAiAlert = oldAlert.issueTag === "ai_suggestion";
    if (isAiAlert) {
      const newScanHasAiAlert = newAlerts.some((a) => a.issueTag === "ai_suggestion");
      return !newScanHasAiAlert;
    }
    return !newAlerts.some((newAlert) => newAlert.description === oldAlert.description);
  });

  const archivoDb = archivoAfectadoParaHistorial(doc);
  const celebrationPayloads: NewAlertPayload[] = [];

  for (const alert of resolvedAlerts) {
    const explicacion = explicacionForHistoryRow(alert);
    if (
      !hasActiveNativeError &&
      explicacion !== undefined &&
      activeUserId !== null &&
      typeof activeUserId === "number" &&
      Number.isFinite(activeUserId)
    ) {
      try {
        await markAlertAsResolved(archivoDb, explicacion, activeUserId);
      } catch (err) {
        console.error("Error al resolver alerta:", err);
      }
    }
    if (!hasActiveNativeError && shouldEmitCelebrationForResolved(alert.issueTag)) {
      celebrationPayloads.push(buildCelebrationPayload(alert));
    }
  }

  const alertsToPost = [...celebrationPayloads, ...newAlerts];
  alertsToPost.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    const rank = (p: NewAlertPayload) => (p.severity === "Correcto" ? 0 : 1);
    return rank(a) - rank(b);
  });

  // Cacheamos solo alertas "reales" para no reinyectar celebraciones en cada ciclo.
  lastAlertsByDocUri.set(uri, newAlerts.map((p) => ({ ...p })));
  provider.postAlertsSync(alertsToPost);

  const nCelebrations = celebrationPayloads.length;
  if (nCelebrations > 0) {
    sessionResolvedTotal += nCelebrations;
    postSessionResolvedTotalToWebview(provider.webview);
  }

  if (!options?.skipVoice) {
    speakNewNativeErrorNotifications(doc, previousAlerts, newAlerts, options);
    maybeSpeakSabinaForCursor(doc);
  }
}

async function runDeferredAiAnalysis(
  scheduledUri: string,
  scheduledVersion: number,
  provider: SentinelWebviewViewProvider
): Promise<void> {
  const activeUserId = readStoredActiveUserId(provider.extensionContext);
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.toString() !== scheduledUri) {
    return;
  }
  const doc = editor.document;
  if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") {
    return;
  }
  if (doc.version !== scheduledVersion) {
    return;
  }
  const uriStr = scheduledUri;
  const text = doc.getText().trim();
  if (text.length === 0) {
    latestAiAlertByDocUri.delete(uriStr);
    nativeErrorAiExplanationByDocUri.delete(uriStr);
    announcedNativeErrorTtsKeysByUri.delete(uriStr);
    const updatedAlerts = composeAlertPayloads(doc, editor, activeUserId);
    await applyAlertsSyncWithResolvedCheck(doc, provider, updatedAlerts);
    return;
  }

  const criticalLine0 = getFirstNativeErrorLineWithoutAiExplanation(doc);
  const targetLine0 = typeof criticalLine0 === "number" ? criticalLine0 : editor.selection.active.line;
  const extracted = await extractCursorChunkForAI(doc.getText(), doc.languageId, targetLine0, 0);
  const extractedOrFallback =
    extracted ??
    fallbackChunkAtLine(doc, targetLine0) ??
    (() => {
      const fallbackLine = doc.lineAt(targetLine0).text.trim();
      if (!fallbackLine) {
        return undefined;
      }
      return {
        text: fallbackLine,
        startLine0: targetLine0,
        endLine0: targetLine0,
      };
    })();
  if (!extractedOrFallback) {
    return;
  }
  const currentVersion = doc.version;
  provider.postAiAnalysisState(true);
  try {
    const result = await analyzeChunkWithAI(
      extractedOrFallback.text,
      doc,
      extractedOrFallback.startLine0,
      extractedOrFallback.endLine0,
      currentVersion,
      activeUserId
    );
    if (doc.version !== currentVersion) {
      console.log("👻 [SENTINEL] Documento modificado durante el análisis. Descartando alerta fantasma.");
      return;
    }
    const file = documentRelativePath(doc);
    const line1 = targetLine0 + 1;
    const nativeErrorLines = getNativeErrorLinesInRange(doc, extractedOrFallback.startLine0, extractedOrFallback.endLine0);
    const hasNativeErrorInChunk = nativeErrorLines.length > 0;
    let syncedAfterNativeExplanation = false;
    if (result && result.hasSuggestions) {
      if (hasNativeErrorInChunk) {
        for (const errLine0 of nativeErrorLines) {
          setNativeErrorAiExplanation(uriStr, errLine0, result.description);
        }
        latestAiAlertByDocUri.delete(uriStr);
        // Refresco inmediato: evita carrera UI (roja nativa llega antes que explicación IA).
        const refreshedPayloads = composeAlertPayloads(doc, editor, activeUserId);
        await applyAlertsSyncWithResolvedCheck(doc, provider, refreshedPayloads);
        syncedAfterNativeExplanation = true;
      } else {
        clearNativeErrorAiExplanationInRange(uriStr, extractedOrFallback.startLine0, extractedOrFallback.endLine0);
        latestAiAlertByDocUri.set(uriStr, {
          severity: "Advertencia",
          line: line1,
          title: result.title,
          description: result.description,
          solution: result.solution,
          file,
          issueTag: "ai_suggestion",
        });
      }
    } else {
      latestAiAlertByDocUri.delete(uriStr);
      clearNativeErrorAiExplanationInRange(uriStr, extractedOrFallback.startLine0, extractedOrFallback.endLine0);
    }
    if (!syncedAfterNativeExplanation) {
      const payloads = composeAlertPayloads(doc, editor, activeUserId);
      await applyAlertsSyncWithResolvedCheck(doc, provider, payloads);
    }
    if (
      !(result && result.hasSuggestions) &&
      activeUserId !== null &&
      typeof activeUserId === "number" &&
      Number.isFinite(activeUserId)
    ) {
      try {
        await resolveAllAiAlertsForFile(archivoAfectadoParaHistorial(doc), activeUserId);
      } catch (err) {
        console.error("Error limpiando zombis:", err);
      }
    }
  } finally {
    provider.postAiAnalysisState(false);
  }
}

function rebuildAlertsAndSync(
  doc: vscode.TextDocument,
  provider: SentinelWebviewViewProvider,
  options?: { editorForConsole?: vscode.TextEditor; skipVoice?: boolean }
): void {
  provider.postAnalyzerUpdate(getLexicalAnalysis(doc), getAnalyzerStatus(doc));
  const editor = options?.editorForConsole ?? vscode.window.activeTextEditor;
  const activeUserId = readStoredActiveUserId(provider.extensionContext);
  void (async () => {
    try {
      await tryClearAiAlertIfUserAppliedSolution(
        doc,
        editor && editor.document === doc ? editor : undefined,
        provider.extensionContext
      );
    } catch (e) {
      console.error("[Sentinel] tryClearAiAlertIfUserAppliedSolution:", e);
    }
    const payloads = composeAlertPayloads(
      doc,
      editor && editor.document === doc ? editor : undefined,
      activeUserId
    );
    await applyAlertsSyncWithResolvedCheck(doc, provider, payloads, { skipVoice: options?.skipVoice });
  })().catch((e) => console.error("[Sentinel] rebuildAlertsAndSync:", e));
}

function documentRelativePath(doc: vscode.TextDocument): string {
  return doc.uri.scheme === "file" || doc.uri.scheme === "untitled"
    ? vscode.workspace.asRelativePath(doc.uri, false)
    : doc.uri.toString();
}

const GLOBAL_STATE_ACTIVE_USER_KEY = "sentinel.activeUser" as const;

function readStoredActiveUserId(context: vscode.ExtensionContext): number | null {
  const raw = context.globalState.get(GLOBAL_STATE_ACTIVE_USER_KEY);
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

async function postConfigDataToWebview(
  webview: vscode.Webview,
  extensionVersion: string,
  extensionContext: vscode.ExtensionContext
): Promise<void> {
  const sessionId = readStoredActiveUserId(extensionContext);
  if (sessionId === null) {
    void webview.postMessage({
      type: "CONFIG_DATA",
      payload: {
        nombrePerfil: "—",
        voiceEnabled: true,
        dbStatus: "ok",
        dbPath: getResolvedSentinelDbPath(),
        dbErrorMessage: undefined,
        extensionVersion,
      },
    } satisfies ExtensionToWebviewMessage);
    return;
  }

  let dbStatus: "ok" | "error" = "ok";
  let dbErrorMessage: string | undefined;
  let nombrePerfil = "—";
  let voiceEnabled = true;
  try {
    await ensureSentinelUserAndConfig();
    const profile = await getUserProfile(sessionId);
    const n = profile?.nombre_perfil;
    nombrePerfil = typeof n === "string" && n.trim() ? n.trim() : "—";
    const tone = await getVoiceToneSetting(sessionId);
    voiceEnabled = tone !== "off";
    isVoiceEnabled = voiceEnabled;
  } catch (e) {
    dbStatus = "error";
    dbErrorMessage = e instanceof Error ? e.message : String(e);
  }
  const payload: ConfigDataPayload = {
    nombrePerfil,
    voiceEnabled,
    dbStatus,
    dbPath: dbStatus === "ok" ? getResolvedSentinelDbPath() : undefined,
    dbErrorMessage,
    extensionVersion,
  };
  void webview.postMessage({ type: "CONFIG_DATA", payload } satisfies ExtensionToWebviewMessage);
}

function editorMatchesRelativePath(editor: vscode.TextEditor, fileRelative: string): boolean {
  const rel = documentRelativePath(editor.document);
  return rel === fileRelative;
}

/**
 * `line` en 1-based (como en el UI). Opcionalmente filtra por ruta relativa del workspace.
 */
function goToLineInWorkspaceEditor(line1Based: number, fileRelative?: string): void {
  const line0 = Math.max(0, Math.floor(line1Based) - 1);
  let editor: vscode.TextEditor | undefined;
  if (fileRelative) {
    editor =
      vscode.window.visibleTextEditors.find((e) => editorMatchesRelativePath(e, fileRelative)) ??
      (vscode.window.activeTextEditor && editorMatchesRelativePath(vscode.window.activeTextEditor, fileRelative)
        ? vscode.window.activeTextEditor
        : undefined);
  } else {
    editor = vscode.window.activeTextEditor;
  }
  if (!editor) {
    return;
  }
  if (line0 >= editor.document.lineCount) {
    return;
  }
  const pos = new vscode.Position(line0, 0);
  const range = new vscode.Range(pos, pos);
  void vscode.window
    .showTextDocument(editor.document, {
      viewColumn: editor.viewColumn ?? vscode.ViewColumn.Active,
      selection: new vscode.Selection(pos, pos),
      preserveFocus: false,
    })
    .then((ed) => {
      ed.revealRange(range, vscode.TextEditorRevealType.InCenter);
    });
}

function readUserIdFromDbRow(user: Record<string, unknown>): number | undefined {
  const raw = user.id_usuario;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "bigint") {
    return Number(raw);
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export class SentinelWebviewViewProvider implements vscode.WebviewViewProvider {
  private _view: vscode.WebviewView | undefined;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _extensionVersion: string,
    private readonly _extensionContext: vscode.ExtensionContext
  ) {}

  get extensionContext(): vscode.ExtensionContext {
    return this._extensionContext;
  }

  get webview(): vscode.Webview | undefined {
    return this._view?.webview;
  }

  async resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): Promise<void> {
    this._view = webviewView;
    const { webview } = webviewView;
    const distUri = vscode.Uri.joinPath(this._extensionUri, WEBVIEW_DIST);

    webview.options = {
      enableScripts: true,
      localResourceRoots: [distUri],
    };

    const indexPath = path.join(this._extensionUri.fsPath, WEBVIEW_DIST, "index.html");
    let raw: string;
    try {
      raw = await fs.readFile(indexPath, "utf8");
    } catch {
      webview.html = `<!DOCTYPE html><html><body>
        <p>No se encontró <code>${WEBVIEW_DIST}/index.html</code>.</p>
        <p>Ejecuta <code>npm run build</code> (Vite) y vuelve a abrir la vista.</p>
      </body></html>`;
      return;
    }

    const nonce = getNonce();
    const baseHref = `${webview.asWebviewUri(distUri).toString()}/`;

    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource} 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`,
      `img-src ${webview.cspSource} https: data:`,
      `connect-src ${webview.cspSource} https:`,
    ].join("; ");

    let html = raw.replace(
      /<head([^>]*)>/i,
      `<head$1>
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <base href="${baseHref}" />`
    );

    html = html.replace(/<script(\s+)/gi, `<script nonce="${nonce}"$1`);

    const bridge = `<script nonce="${nonce}">const vscode = acquireVsCodeApi();globalThis.__vscode = vscode;</script>`;
    html = html.replace("<body", `<body>${bridge}`);

    webview.html = html;
    this.postSessionResolvedSnapshot();

    webview.onDidReceiveMessage((message: unknown) => {
      if (typeof message !== "object" || message === null) {
        return;
      }
      const m = message as { type?: string; payload?: Record<string, unknown> };
      console.log("[DEBUG SENTINEL] Recibido mensaje:", m.type);
      if (m.type === "ping") {
        void webview.postMessage({ type: "pong" } satisfies ExtensionToWebviewMessage);
        return;
      }
      if (m.type === "CHECK_SESSION_REQ") {
        const activeUserId = readStoredActiveUserId(this._extensionContext);
        void webview.postMessage({
          type: "SESSION_STATUS",
          payload: { activeUserId },
        } satisfies ExtensionToWebviewMessage);
        return;
      }
      if (m.type === "LOGOUT_REQ") {
        sessionResolvedTotal = 0;
        void webview.postMessage({
          type: "SESSION_RESOLVED_COUNT",
          payload: { total: 0 },
        } satisfies ExtensionToWebviewMessage);
        void this._extensionContext.globalState.update(GLOBAL_STATE_ACTIVE_USER_KEY, undefined).then(() => {
          void webview.postMessage({ type: "LOGOUT_OK" } satisfies ExtensionToWebviewMessage);
        });
        return;
      }
      if (m.type === "LOGIN_REQ") {
        const raw = m.payload;
        const perfil = typeof raw?.perfil === "string" ? raw.perfil.trim() : "";
        const pin = typeof raw?.pin === "string" ? raw.pin : "";
        void (async () => {
          try {
            await ensureSentinelUserAndConfig();
            const user = await validarLogin(perfil, pin);
            if (user != null && typeof user === "object") {
              const userId = readUserIdFromDbRow(user as Record<string, unknown>);
              if (userId !== undefined) {
                await this._extensionContext.globalState.update(GLOBAL_STATE_ACTIVE_USER_KEY, userId);
                void webview.postMessage({
                  type: "LOGIN_RESULT",
                  payload: { ok: true, userId },
                } satisfies ExtensionToWebviewMessage);
                return;
              }
            }
            void webview.postMessage({
              type: "LOGIN_RESULT",
              payload: { ok: false, error: "Credenciales incorrectas." },
            } satisfies ExtensionToWebviewMessage);
          } catch (err) {
            void webview.postMessage({
              type: "LOGIN_RESULT",
              payload: {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
            } satisfies ExtensionToWebviewMessage);
          }
        })();
        return;
      }
      if (m.type === "REGISTER_REQ") {
        const raw = m.payload;
        const perfil = typeof raw?.perfil === "string" ? raw.perfil.trim() : "";
        const pin = typeof raw?.pin === "string" ? raw.pin : "";
        void (async () => {
          try {
            await ensureSentinelUserAndConfig();
            const result = await registrarUsuario(perfil, pin);
            if (!result.ok || result.userId === undefined) {
              void webview.postMessage({
                type: "REGISTER_RESULT",
                payload: { ok: false, error: result.error ?? "No se pudo registrar." },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            await this._extensionContext.globalState.update(GLOBAL_STATE_ACTIVE_USER_KEY, result.userId);
            void webview.postMessage({
              type: "REGISTER_RESULT",
              payload: { ok: true, userId: result.userId },
            } satisfies ExtensionToWebviewMessage);
          } catch (err) {
            void webview.postMessage({
              type: "REGISTER_RESULT",
              payload: {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
            } satisfies ExtensionToWebviewMessage);
          }
        })();
        return;
      }
      if (m.type === "FETCH_HISTORY") {
        const hid = readStoredActiveUserId(this._extensionContext);
        if (hid === null || typeof hid !== "number" || !Number.isFinite(hid)) {
          void webview.postMessage({
            type: "HISTORY_DATA",
            payload: [],
          } satisfies ExtensionToWebviewMessage);
          return;
        }
        void getHistory(hid)
          .then((data) => {
            void webview.postMessage({
              type: "HISTORY_DATA",
              payload: data,
            } satisfies ExtensionToWebviewMessage);
          })
          .catch((err) => {
            console.error("[Sentinel] FETCH_HISTORY / getHistory:", err);
            void webview.postMessage({
              type: "HISTORY_DATA",
              payload: [],
            } satisfies ExtensionToWebviewMessage);
          });
        return;
      }
      if (m.type === "SYNC_CURRENT_STATE") {
        const ed = vscode.window.activeTextEditor;
        if (!ed || (ed.document.uri.scheme !== "file" && ed.document.uri.scheme !== "untitled")) {
          void webview.postMessage({
            type: "ALERTS_SYNC",
            payload: { alerts: [] },
          } satisfies ExtensionToWebviewMessage);
          this.postAnalyzerUpdate([], { lexical: true, syntactic: true });
          return;
        }
        const doc = ed.document;
        const hid = readStoredActiveUserId(this._extensionContext);
        const alerts = composeAlertPayloads(doc, ed, hid);
        lastAlertsByDocUri.set(doc.uri.toString(), alerts.map((p) => ({ ...p })));
        void webview.postMessage({
          type: "ALERTS_SYNC",
          payload: { alerts },
        } satisfies ExtensionToWebviewMessage);
        this.postAnalyzerUpdate(getLexicalAnalysis(doc), getAnalyzerStatus(doc));
        void webview.postMessage({
          type: "SESSION_RESOLVED_COUNT",
          payload: { total: sessionResolvedTotal },
        } satisfies ExtensionToWebviewMessage);
        return;
      }
      if (m.type === "GET_CONFIG_DATA") {
        void postConfigDataToWebview(webview, this._extensionVersion, this._extensionContext);
        return;
      }
      if (m.type === "GET_PROFILE_DATA_REQ") {
        void (async () => {
          try {
            await ensureSentinelUserAndConfig();
            const id = readStoredActiveUserId(this._extensionContext);
            if (id === null) {
              void webview.postMessage({
                type: "PROFILE_DATA_RESPONSE",
                payload: { nombrePerfil: "—", userId: null },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            const row = await getUserProfile(id);
            const n = row?.nombre_perfil;
            const nombrePerfil = typeof n === "string" && n.trim() ? n.trim() : "—";
            void webview.postMessage({
              type: "PROFILE_DATA_RESPONSE",
              payload: { nombrePerfil, userId: id },
            } satisfies ExtensionToWebviewMessage);
          } catch (err) {
            const id = readStoredActiveUserId(this._extensionContext);
            void webview.postMessage({
              type: "PROFILE_DATA_RESPONSE",
              payload: {
                nombrePerfil: "—",
                userId: id,
                error: err instanceof Error ? err.message : String(err),
              },
            } satisfies ExtensionToWebviewMessage);
          }
        })();
        return;
      }
      if (m.type === "CLEAR_HISTORY_REQ") {
        void (async () => {
          try {
            const sessionId = readStoredActiveUserId(this._extensionContext);
            if (sessionId === null) {
              void webview.postMessage({
                type: "CLEAR_HISTORY_OK",
                payload: { ok: false, error: "No hay sesión activa. No se modificó el historial." },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            if (typeof sessionId !== "number" || !Number.isFinite(sessionId)) {
              void webview.postMessage({
                type: "CLEAR_HISTORY_OK",
                payload: { ok: false, error: "Sesión inválida: id de usuario no numérico." },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            const userChoice = await vscode.window.showWarningMessage(
              "¿Estás seguro de que deseas eliminar todo el historial? Esta acción no se puede deshacer.",
              { modal: true },
              "Sí, limpiar"
            );
            if (userChoice !== "Sí, limpiar") {
              void webview.postMessage({
                type: "CLEAR_HISTORY_OK",
                payload: { ok: false, error: "Cancelado por el usuario" },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            const idUsuarioParaHistorial = readStoredActiveUserId(this._extensionContext);
            if (idUsuarioParaHistorial === null || idUsuarioParaHistorial !== sessionId) {
              void webview.postMessage({
                type: "CLEAR_HISTORY_OK",
                payload: {
                  ok: false,
                  error: "La sesión activa cambió antes de confirmar. No se borró el historial por seguridad.",
                },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            if (typeof idUsuarioParaHistorial !== "number" || !Number.isFinite(idUsuarioParaHistorial)) {
              void webview.postMessage({
                type: "CLEAR_HISTORY_OK",
                payload: { ok: false, error: "Id de usuario inválido tras confirmar." },
              } satisfies ExtensionToWebviewMessage);
              return;
            }
            await clearHistory(idUsuarioParaHistorial);
            void webview.postMessage({ type: "CLEAR_HISTORY_OK" } satisfies ExtensionToWebviewMessage);
          } catch (err) {
            void webview.postMessage({
              type: "CLEAR_HISTORY_OK",
              payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
            } satisfies ExtensionToWebviewMessage);
          }
        })();
        return;
      }
      if (m.type === "MANUAL_SCAN") {
        const ed = vscode.window.activeTextEditor;
        if (!ed || (ed.document.uri.scheme !== "file" && ed.document.uri.scheme !== "untitled")) {
          return;
        }
        const doc = ed.document;
        nativeErrorAiExplanationByDocUri.delete(doc.uri.toString());
        if (aiAnalysisTimeout !== undefined) {
          clearTimeout(aiAnalysisTimeout);
          aiAnalysisTimeout = undefined;
        }
        rebuildAlertsAndSync(doc, this, { editorForConsole: ed });
        void runDeferredAiAnalysis(doc.uri.toString(), doc.version, this);
        return;
      }
      if (m.type === "UPDATE_CONFIG_DATA") {
        const payload = m.payload;
        if (!payload || typeof payload.enabled !== "boolean") {
          return;
        }
        const sessionId = readStoredActiveUserId(this._extensionContext);
        if (sessionId === null) {
          console.warn("[Sentinel] UPDATE_CONFIG_DATA ignorado: no hay id_usuario en sesión.");
          return;
        }
        isVoiceEnabled = payload.enabled;
        void updateVoiceConfig(payload.enabled, sessionId).catch((e) =>
          console.error("[Sentinel] updateVoiceConfig:", e)
        );
        return;
      }
      if (m.type === "GO_TO_LINE") {
        const payload = m.payload;
        if (!payload || typeof payload.line !== "number" || payload.line < 1) {
          return;
        }
        const file = typeof payload.file === "string" ? payload.file : undefined;
        ignoreNextSelection = true;
        goToLineInWorkspaceEditor(payload.line, file);
        const descRaw = payload.description;
        const desc = typeof descRaw === "string" ? descRaw.trim() : "";
        const effSev = effectiveSeverityFromGoToPayload(payload);
        const forceSpeak = payload.forceSpeak === true;
        if (desc && effSev === "Advertencia" && (isVoiceEnabled || forceSpeak)) {
          const line0 = Math.max(0, Math.floor(payload.line) - 1);
          let rel = typeof file === "string" ? file : "";
          const ed = vscode.window.activeTextEditor;
          if (!rel && ed) {
            rel = documentRelativePath(ed.document);
          }
          const issueTagRaw = payload.issueTag;
          const issueTag =
            typeof issueTagRaw === "string" && issueTagRaw.trim().length > 0
              ? issueTagRaw.trim()
              : `go:${desc.slice(0, 160)}`;
          lastCursorTtsSignature = cursorTtsSignature(rel, line0, issueTag);
          speakSabina(sabinaWarningTtsScript(desc), { forceSpeak });
        }
        return;
      }
      if (m.type === "TEXT_TO_SPEECH_REQUEST") {
        const payload = m.payload as { text?: string; extensionSeverity?: ExtensionAlertSeverityLabel } | undefined;
        if (!payload || typeof payload.text !== "string") {
          return;
        }
        const text = payload.text.trim();
        if (!text) {
          return;
        }
        if (payload.extensionSeverity !== "Advertencia") {
          return;
        }
        if (!isVoiceEnabled) {
          return;
        }
        console.log("[Sentinel] TEXT_TO_SPEECH_REQUEST ejecutado:", text);
        speakSabina(text);
      }
    });
  }

  postAlertsSync(alerts: NewAlertPayload[]): void {
    const wv = this.webview;
    if (!wv) {
      return;
    }
    void wv.postMessage({
      type: "ALERTS_SYNC",
      payload: { alerts },
    } satisfies ExtensionToWebviewMessage);
  }

  postAiAnalysisState(analyzing: boolean): void {
    const wv = this.webview;
    if (!wv) {
      return;
    }
    void wv.postMessage({
      type: "AI_ANALYSIS_STATE",
      payload: { analyzing },
    } satisfies ExtensionToWebviewMessage);
  }

  postAnalyzerUpdate(tokens: AnalyzerTokenPayload[], analyzerStatus: AnalyzerStatusPayload): void {
    const wv = this.webview;
    if (!wv) {
      return;
    }
    void wv.postMessage({
      type: "ANALYZER_UPDATE",
      payload: { tokens, analyzerStatus },
    } satisfies ExtensionToWebviewMessage);
  }

  /** Reenvía el total de resueltos de sesión (p. ej. tras reconectar el webview). */
  postSessionResolvedSnapshot(): void {
    postSessionResolvedTotalToWebview(this.webview);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const extensionVersion = String((context.extension.packageJSON as { version?: string }).version ?? "0.0.0");
  const provider = new SentinelWebviewViewProvider(context.extensionUri, extensionVersion, context);

  void ensureSentinelUserAndConfig()
    .then(async () => {
      const sessionId = readStoredActiveUserId(context);
      if (sessionId === null) {
        isVoiceEnabled = true;
        return;
      }
      const tone = await getVoiceToneSetting(sessionId);
      isVoiceEnabled = tone !== "off";
    })
    .catch((e) => {
      console.error("[Sentinel] Inicio DB / voz:", e);
    });

  const docListener = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.document.uri.scheme !== "file" && event.document.uri.scheme !== "untitled") {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== event.document) {
      return;
    }
    rebuildAlertsAndSync(event.document, provider, { editorForConsole: editor });
    if (aiAnalysisTimeout !== undefined) {
      clearTimeout(aiAnalysisTimeout);
      aiAnalysisTimeout = undefined;
    }
    const scheduledUri = event.document.uri.toString();
    const scheduledVersion = event.document.version;
    aiAnalysisTimeout = setTimeout(() => {
      aiAnalysisTimeout = undefined;
      void runDeferredAiAnalysis(scheduledUri, scheduledVersion, provider);
    }, AI_TYPING_DEBOUNCE_MS);
  });

  const diagnosticListener = vscode.languages.onDidChangeDiagnostics((e) => {
    if (diagnosticTimeout) {
      clearTimeout(diagnosticTimeout);
    }
    const active = vscode.window.activeTextEditor?.document;
    if (!active || (active.uri.scheme !== "file" && active.uri.scheme !== "untitled")) {
      return;
    }
    if (e.uris.length > 0 && !e.uris.some((u) => u.toString() === active.uri.toString())) {
      return;
    }
    const scheduledUri = active.uri.toString();
    const scheduledVersion = active.version;
    diagnosticTimeout = setTimeout(() => {
      diagnosticTimeout = null;
      const ed = vscode.window.activeTextEditor;
      rebuildAlertsAndSync(
        active,
        provider,
        ed && ed.document === active ? { editorForConsole: ed } : undefined
      );
      void runDeferredAiAnalysis(scheduledUri, scheduledVersion, provider);
    }, DIAGNOSTIC_DEBOUNCE_MS);
  });

  const activeEditorListener = vscode.window.onDidChangeActiveTextEditor((ed) => {
    if (!ed) {
      return;
    }
    const doc = ed.document;
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") {
      return;
    }
    rebuildAlertsAndSync(doc, provider, { editorForConsole: ed });
  });

  const selectionListener = vscode.window.onDidChangeTextEditorSelection((e) => {
    if (ignoreNextSelection) {
      ignoreNextSelection = false;
      return;
    }
    const doc = e.textEditor.document;
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") {
      return;
    }
    const cached = lastAlertsByDocUri.get(doc.uri.toString());
    if (!cached || cached.length === 0) {
      return;
    }
    const line0 = e.textEditor.selection.active.line;
    try {
      doc.lineAt(line0);
    } catch {
      return;
    }
    maybeSpeakSabinaForCursor(doc);
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(WEBVIEW_VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    docListener,
    diagnosticListener,
    activeEditorListener,
    selectionListener
  );

  const boot = vscode.window.activeTextEditor;
  if (boot && (boot.document.uri.scheme === "file" || boot.document.uri.scheme === "untitled")) {
    rebuildAlertsAndSync(boot.document, provider, { editorForConsole: boot, skipVoice: true });
  }
}

export function deactivate(): void {
  if (aiAnalysisTimeout !== undefined) {
    clearTimeout(aiAnalysisTimeout);
    aiAnalysisTimeout = undefined;
  }
  if (cursorMovementTimeout) {
    clearTimeout(cursorMovementTimeout);
    cursorMovementTimeout = null;
  }
  if (speakSabinaDelayTimeout) {
    clearTimeout(speakSabinaDelayTimeout);
    speakSabinaDelayTimeout = null;
  }
  if (diagnosticTimeout) {
    clearTimeout(diagnosticTimeout);
    diagnosticTimeout = null;
  }
}
