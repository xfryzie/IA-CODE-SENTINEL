import * as path from "path";
import * as fs from "fs";
import * as vscode from "vscode";
import { Parser, Language, type Point, type Node } from "web-tree-sitter";
import { SENTINEL_TUTOR_SYSTEM_PROMPT } from "./ai";
import { archivoAfectadoParaHistorial, logAlertToHistory, tutorJsonToHistorialFields } from "../lib/db";

/**
 * Reglas manuales Tree-sitter (var, ==, etc.) desactivadas temporalmente (Capa Roja = diagnósticos nativos).
 * La base WASM + parser se mantiene para uso futuro (p. ej. recorte de contexto).
 *
 * --- Referencia desactivada ---
 * export const VAR_ALERT_TEXT = ...
 * export const WEAK_EQUALITY_ALERT_TEXT = ...
 * function nodeUsesVarKeyword / binaryExpressionUsesWeakEquality / collectWeakEqualityBinaryNodes
 * y el bucle sobre variable_declaration + weak binary nodes en analyzeCode.
 * --- Fin referencia ---
 */

export interface AstVarAlert {
  /** Línea 1-based en el documento (coincide con VS Code `lineAt` + 1). */
  line: number;
  text: string;
}

const WASM_DIR = path.join(__dirname, "..", "..", "resources", "wasm");

let initPromise: Promise<void> | null = null;
let jsLanguage: Language | null = null;
let cachedParser: Parser | null = null;

function wasmPath(name: string): string {
  return path.join(WASM_DIR, name);
}

function ensureWasmArtifacts(): void {
  const runtime = wasmPath("web-tree-sitter.wasm");
  const lang = wasmPath("tree-sitter-javascript.wasm");
  if (!fs.existsSync(runtime) || !fs.existsSync(lang)) {
    throw new Error(
      "Faltan archivos .wasm en resources/wasm. Ejecuta: npm run fetch:wasm (o npm install para postinstall)."
    );
  }
}

async function ensureJavaScriptLanguage(): Promise<Language> {
  ensureWasmArtifacts();
  if (!initPromise) {
    initPromise = Parser.init({
      locateFile: (file: string) => wasmPath(file),
    });
  }
  await initPromise;
  if (!jsLanguage) {
    jsLanguage = await Language.load(wasmPath("tree-sitter-javascript.wasm"));
  }
  return jsLanguage;
}

async function getParser(): Promise<Parser> {
  const lang = await ensureJavaScriptLanguage();
  if (!cachedParser) {
    cachedParser = new Parser();
    cachedParser.setLanguage(lang);
  }
  return cachedParser;
}

const OLLAMA_GENERATE_URL = "http://127.0.0.1:11434/api/generate";
const OLLAMA_MODEL = "qwen2.5-coder:1.5b";

const MAX_CHUNK_CHARS = 12000;
let isAiAnalyzing = false;

const AI_ALERT_TITLE = "Tutor Sentinel";

function formatDiagnosticLabel(d: vscode.Diagnostic): string {
  const parts: string[] = [];
  if (d.source?.trim()) {
    parts.push(`[${d.source.trim()}]`);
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
  return parts.length > 0 ? parts.join(" ") : "diagnóstico";
}

/**
 * Mensajes de error/advertencia del editor que intersectan el rango de líneas del bloque analizado.
 */
function collectNativeDiagnosticsContext(
  documentUri: vscode.Uri,
  chunkStartLine0: number,
  chunkEndLine0: number
): string {
  const diagnostics = vscode.languages.getDiagnostics(documentUri);
  const start = Math.min(chunkStartLine0, chunkEndLine0);
  const end = Math.max(chunkStartLine0, chunkEndLine0);
  const lines: string[] = [];
  for (const d of diagnostics) {
    if (d.severity !== vscode.DiagnosticSeverity.Error && d.severity !== vscode.DiagnosticSeverity.Warning) {
      continue;
    }
    const d0 = d.range.start.line;
    const d1 = d.range.end.line;
    if (d1 < start || d0 > end) {
      continue;
    }
    const sevLabel = d.severity === vscode.DiagnosticSeverity.Error ? "error" : "advertencia";
    const head = formatDiagnosticLabel(d);
    const msg = d.message.replace(/\s+/g, " ").trim();
    lines.push(`- (${sevLabel}) Línea ${d0 + 1}${d1 !== d0 ? `–${d1 + 1}` : ""}: ${head} ${msg}`);
  }
  return lines.join("\n");
}

function buildPromptWithNativeContext(codeChunk: string, nativeBlock: string): string {
  const chunk = codeChunk.trim();
  if (!nativeBlock.trim()) {
    return chunk;
  }
  return (
    "Diagnósticos nativos del editor en el bloque analizado (líneas del fragmento):\n" +
    nativeBlock +
    "\n\n--- Código a revisar ---\n" +
    chunk
  );
}

const TRIVIAL_NODE_TYPES = new Set<string>([
  "identifier",
  "property_identifier",
  "shorthand_property_identifier_pattern",
  "number",
  "string",
  "string_fragment",
  "regex",
  "true",
  "false",
  "null",
  "undefined",
  "this",
  "super",
]);

export type AiChunkAnalysisResult =
  | { hasSuggestions: false }
  | { hasSuggestions: true; title: string; description: string; solution: string };

function climbToMeaningfulChunkNode(node: Node): Node {
  let current: Node = node;
  while (current.parent) {
    const small = current.text.length < 120;
    const trivial = TRIVIAL_NODE_TYPES.has(current.type);
    if (!small && !trivial) {
      break;
    }
    current = current.parent;
  }
  return current;
}

export interface CursorChunkExtraction {
  text: string;
  /** Línea inicial 0-based del nodo en el documento (inclusive). */
  startLine0: number;
  /** Línea final 0-based del nodo en el documento (inclusive). */
  endLine0: number;
}

/**
 * Extrae el texto del nodo/bloque Tree-sitter que envuelve el cursor (gramática JS/TS vía tree-sitter-javascript).
 */
export async function extractCursorChunkForAI(
  fullSource: string,
  languageId: string,
  line0: number,
  column0: number
): Promise<CursorChunkExtraction | null> {
  const lang = languageId.toLowerCase();
  if (lang !== "javascript" && lang !== "typescript" && lang !== "typescriptreact" && lang !== "javascriptreact") {
    return null;
  }
  if (!fullSource.trim()) {
    return null;
  }

  let parser: Parser;
  try {
    parser = await getParser();
  } catch {
    return null;
  }

  const tree = parser.parse(fullSource);
  try {
    const root = tree.rootNode;
    const point: Point = { row: line0, column: column0 };
    let node = root.namedDescendantForPosition(point);
    if (!node || node.isError) {
      return null;
    }
    node = climbToMeaningfulChunkNode(node);
    const startLine0 = node.startPosition.row;
    const endLine0 = node.endPosition.row;
    let text = node.text;
    if (text.length > MAX_CHUNK_CHARS) {
      text = text.slice(0, MAX_CHUNK_CHARS);
    }
    const trimmed = text.trim();
    console.log("📦 [SENTINEL] CHUNK EXTRAÍDO PARA IA:\n", text);
    if (trimmed.length === 0) {
      return null;
    }
    return { text: trimmed, startLine0, endLine0 };
  } finally {
    tree.delete();
  }
}

/** Quita cercos ``` / ```json que a veces envuelve la respuesta del modelo. */
function stripMarkdownCodeFences(s: string): string {
  let t = s.trim();
  if (!t.startsWith("```")) {
    return t;
  }
  const firstLineBreak = t.indexOf("\n");
  t = firstLineBreak >= 0 ? t.slice(firstLineBreak + 1) : t.replace(/^```[a-zA-Z0-9]*\s*/, "");
  t = t.replace(/\n?```\s*$/s, "").trim();
  return t;
}

/**
 * Elimina caracteres de control problemáticos y normaliza saltos de línea (sin tocar el contenido JSON válido entre comillas de forma perfecta).
 */
function sanitizeJsonCandidateText(s: string): string {
  return s
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

/** Extrae el primer bloque que parece un objeto JSON `{ ... }` (por si hay texto antes/después o markdown). */
function extractJsonObjectWithRegex(s: string): string | undefined {
  const m = s.match(/\{[\s\S]*\}/);
  return m ? m[0] : undefined;
}

/** Extrae desde la primera "{" hasta la última "}" como red de seguridad adicional. */
function extractBetweenFirstAndLastBrace(s: string): string | undefined {
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return undefined;
  }
  return s.slice(start, end + 1);
}

function parseJsonFromModelText(raw: string): unknown | undefined {
  const trimmed = raw
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .replace(/\bjson\b/gi, "")
    .trim();
  if (!trimmed) {
    return undefined;
  }
  console.log("📝 [SENTINEL] TEXTO RAW ANTES DE PARSEAR:", trimmed);

  const tryParse = (candidate: string, label: string): unknown | undefined => {
    const s = sanitizeJsonCandidateText(candidate).trim();
    if (!s) {
      return undefined;
    }
    try {
      return JSON.parse(s);
    } catch (error) {
      console.error(`❌ [SENTINEL] Parse JSON fallido (${label})`, error);
      return undefined;
    }
  };

  let parsed = tryParse(trimmed, "raw");
  if (parsed !== undefined) {
    return parsed;
  }

  const withoutFences = stripMarkdownCodeFences(trimmed);
  if (withoutFences !== trimmed) {
    parsed = tryParse(withoutFences, "sin-markdown");
    if (parsed !== undefined) {
      return parsed;
    }
  }

  const prepared = sanitizeJsonCandidateText(stripMarkdownCodeFences(trimmed)).trim();
  const extracted = extractJsonObjectWithRegex(prepared);
  if (extracted) {
    parsed = tryParse(extracted, "regex-{...}");
    if (parsed !== undefined) {
      return parsed;
    }
  }

  const betweenBraces = extractBetweenFirstAndLastBrace(prepared);
  if (betweenBraces) {
    parsed = tryParse(betweenBraces, "first-last-brace");
    if (parsed !== undefined) {
      return parsed;
    }
  }

  return undefined;
}

/**
 * Consulta Ollama (API local) con contexto de diagnósticos nativos del editor en el rango del fragmento.
 * @param documentVersionAtSend `TextDocument.version` justo antes del `await` de la petición; si cambia, no se persiste ni se devuelve sugerencia positiva.
 * @param idUsuarioSesion `readStoredActiveUserId(context)`; si es `null`, no se escribe historial.
 */
export async function analyzeChunkWithAI(
  codeChunk: string,
  document: vscode.TextDocument,
  chunkStartLine0: number,
  chunkEndLine0: number,
  documentVersionAtSend: number,
  idUsuarioSesion: number | null
): Promise<AiChunkAnalysisResult | undefined> {
  if (isAiAnalyzing) {
    console.log("[SENTINEL] IA ocupada: se omite análisis concurrente.");
    return undefined;
  }
  const chunk = codeChunk.trim();
  if (!chunk) {
    return { hasSuggestions: false };
  }
  isAiAnalyzing = true;
  try {

    const nativeBlock = collectNativeDiagnosticsContext(document.uri, chunkStartLine0, chunkEndLine0);
    const prompt = buildPromptWithNativeContext(chunk, nativeBlock);

    let res: Response;
    try {
      res = await fetch(OLLAMA_GENERATE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          system: SENTINEL_TUTOR_SYSTEM_PROMPT,
          prompt,
          stream: false,
        }),
      });
    } catch (error) {
      console.error("❌ [SENTINEL] ERROR EN IA:", error);
      return undefined;
    }

    if (!res.ok) {
      console.error("❌ [SENTINEL] ERROR EN IA:", new Error(`Ollama respondió HTTP ${res.status} ${res.statusText}`));
      return undefined;
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch (error) {
      console.error("❌ [SENTINEL] ERROR EN IA:", error);
      return undefined;
    }

    const responseText =
      typeof body === "object" &&
      body !== null &&
      "response" in body &&
      typeof (body as { response: unknown }).response === "string"
        ? (body as { response: string }).response
        : undefined;
    if (responseText === undefined) {
      console.error("❌ [SENTINEL] ERROR EN IA:", new Error("La respuesta de Ollama no incluye el campo 'response' como texto"));
      return undefined;
    }

    const parsed = parseJsonFromModelText(responseText);
    if (!parsed || typeof parsed !== "object" || parsed === null) {
      console.error("❌ [SENTINEL] ERROR EN IA:", new Error("No se pudo parsear el JSON del modelo (responseText)"));
      return { hasSuggestions: false };
    }

    console.log("🧠 [SENTINEL] RESPUESTA RAW DE QWEN:", parsed);

    const tutorFields = tutorJsonToHistorialFields(parsed);
    if (!tutorFields) {
      console.error("❌ [SENTINEL] ERROR EN IA:", new Error("JSON del tutor inválido: se requieren cadenas explicacion y solucion"));
      return { hasSuggestions: false };
    }

    const explicacionTrim = tutorFields.explicacion;
    const solucionTrim = tutorFields.solucion;
    if (!solucionTrim) {
      return { hasSuggestions: false };
    }
    if (!explicacionTrim) {
      return { hasSuggestions: false };
    }

    /** Normaliza espacios/saltos para comparar fragmento analizado vs solución del tutor. */
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    if (norm(solucionTrim) === norm(chunk)) {
      console.log("[SENTINEL] IA: solución idéntica al código actual — falso positivo descartado.");
      return { hasSuggestions: false };
    }

    const securityRiskInChunk = /\beval\s*\(|innerHTML|document\.write\s*\(/i.test(chunk);
    if (!securityRiskInChunk) {
      const loopNarrative = /\b(bucle|bucles|loops?|loop\b|anidad|anidados|complejidad\s*cuadr|infinito)\b|o\s*\(\s*n\s*²|o\(n2\)/i.test(
        `${explicacionTrim} ${solucionTrim}`
      );
      const chunkHasLoopConstruct = /\bfor\s*\(|\bwhile\s*\(|\.map\s*\(|\.forEach\s*\(/i.test(chunk);
      if (loopNarrative && !chunkHasLoopConstruct) {
        console.log("[SENTINEL] IA: sugerencia descartada (menciona bucles pero el fragmento no contiene for/while/.map/.forEach).");
        return { hasSuggestions: false };
      }
    }

    const aiBlob = `${explicacionTrim} ${solucionTrim}`.toLowerCase();
    const chunkLower = chunk.toLowerCase();
    const hallucinationKeywords = ["math.pow"];
    for (const kw of hallucinationKeywords) {
      if (aiBlob.includes(kw) && !chunkLower.includes(kw)) {
        return { hasSuggestions: false };
      }
    }

    const edGuard = vscode.window.activeTextEditor;
    if (!edGuard || edGuard.document.uri.toString() !== document.uri.toString() || edGuard.document.version !== documentVersionAtSend) {
      return undefined;
    }

    const archivoHistorial = archivoAfectadoParaHistorial(document);
    if (typeof idUsuarioSesion === "number" && Number.isFinite(idUsuarioSesion) && idUsuarioSesion >= 1) {
      void logAlertToHistory(idUsuarioSesion, archivoHistorial, "Amarilla", explicacionTrim, solucionTrim).catch((err) =>
        console.error("❌ [SENTINEL] Error al guardar historial:", err)
      );
    }

    return {
      hasSuggestions: true,
      title: AI_ALERT_TITLE,
      description: explicacionTrim,
      solution: solucionTrim,
    };
  } finally {
    isAiAnalyzing = false;
  }
}

/**
 * Inicializa Tree-sitter y parsea el código (sin reglas manuales por ahora).
 * Devuelve [] — las alertas de error nativo vienen de `vscode.languages.getDiagnostics`.
 */
export async function analyzeCode(code: string, language: string): Promise<AstVarAlert[]> {
  if (language.toLowerCase() !== "javascript") {
    return [];
  }
  if (!code.trim()) {
    return [];
  }

  let parser: Parser;
  try {
    parser = await getParser();
  } catch {
    return [];
  }

  const tree = parser.parse(code);
  tree.delete();

  return [];
}
