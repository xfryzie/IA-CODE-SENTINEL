import { useCallback, useEffect, useMemo, useRef } from "react";
import type {
  AnalyzerStatusPayload,
  AnalyzerTokenPayload,
  ConfigDataPayload,
  HistoryRow,
  NewAlertPayload,
  ProfileDataPayload,
  WebviewToExtensionMessage,
} from "@/types/webviewMessages";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNewAlertPayload(value: unknown): value is NewAlertPayload {
  if (!isRecord(value)) return false;
  if (
    value.severity !== "Advertencia" &&
    value.severity !== "error" &&
    value.severity !== "Correcto"
  ) {
    return false;
  }
  if (typeof value.line !== "number" || typeof value.title !== "string" || typeof value.description !== "string") {
    return false;
  }
  if (value.solution !== undefined && typeof value.solution !== "string") {
    return false;
  }
  if (value.issueTag !== undefined && typeof value.issueTag !== "string") {
    return false;
  }
  return true;
}

export interface VsCodeApiShape {
  postMessage(message: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare global {
  interface Window {
    __vscode?: VsCodeApiShape;
  }
}

let vsCodeApiSingleton: VsCodeApiShape | null | undefined;

/**
 * `acquireVsCodeApi()` solo puede llamarse una vez por sesión del webview.
 * La extensión ya inyecta `globalThis.__vscode`; si no existe, se adquiere una sola vez y se cachea.
 */
function getVsCodeApi(): VsCodeApiShape | undefined {
  if (vsCodeApiSingleton !== undefined) {
    return vsCodeApiSingleton ?? undefined;
  }
  if (typeof window === "undefined") {
    vsCodeApiSingleton = null;
    return undefined;
  }
  if (window.__vscode) {
    vsCodeApiSingleton = window.__vscode;
    return vsCodeApiSingleton;
  }
  const acquire = (window as unknown as { acquireVsCodeApi?: () => VsCodeApiShape }).acquireVsCodeApi;
  if (typeof acquire === "function") {
    const api = acquire();
    window.__vscode = api;
    vsCodeApiSingleton = api;
    return vsCodeApiSingleton;
  }
  vsCodeApiSingleton = null;
  return undefined;
}

export function useVSCodeApi() {
  const api = useMemo(() => getVsCodeApi(), []);

  const postToExtension = useCallback(
    (message: WebviewToExtensionMessage) => {
      if (message.type === "CLEAR_HISTORY_REQ") {
        console.log("[Sentinel UI] postToExtension CLEAR_HISTORY_REQ", message, "| vscode API:", api ? "ok" : "no disponible");
      }
      api?.postMessage(message);
    },
    [api]
  );

  return { api, postToExtension };
}

/**
 * Suscripción a `window` message desde la extensión.
 */
export function useVSCodeMessage(handler: (data: unknown) => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      handlerRef.current(event.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}

export function isNewAlertMessage(data: unknown): data is { type: "NEW_ALERT"; payload: NewAlertPayload } {
  if (!isRecord(data)) return false;
  if (data.type !== "NEW_ALERT") return false;
  return isNewAlertPayload(data.payload);
}

export function isAlertsSyncMessage(
  data: unknown
): data is { type: "ALERTS_SYNC"; payload: { alerts: NewAlertPayload[] } } {
  if (!isRecord(data)) return false;
  if (data.type !== "ALERTS_SYNC") return false;
  const payload = data.payload;
  if (!isRecord(payload)) return false;
  const alerts = payload.alerts;
  if (!Array.isArray(alerts)) return false;
  return alerts.every((a) => isNewAlertPayload(a));
}

export function isHistoryDataMessage(data: unknown): data is { type: "HISTORY_DATA"; payload: HistoryRow[] } {
  if (!isRecord(data)) return false;
  if (data.type !== "HISTORY_DATA") return false;
  return Array.isArray(data.payload);
}

export function isConfigDataMessage(data: unknown): data is { type: "CONFIG_DATA"; payload: ConfigDataPayload } {
  if (!isRecord(data) || data.type !== "CONFIG_DATA") return false;
  const p = data.payload;
  if (!isRecord(p)) return false;
  if (typeof p.nombrePerfil !== "string" || typeof p.voiceEnabled !== "boolean") return false;
  if (p.dbStatus !== "ok" && p.dbStatus !== "error") return false;
  if (typeof p.extensionVersion !== "string") return false;
  return true;
}

export function isProfileDataResponseMessage(
  data: unknown
): data is { type: "PROFILE_DATA_RESPONSE"; payload: ProfileDataPayload } {
  if (!isRecord(data) || data.type !== "PROFILE_DATA_RESPONSE") return false;
  const p = data.payload;
  if (!isRecord(p) || typeof p.nombrePerfil !== "string") return false;
  const uid = p.userId;
  if (uid !== null && (typeof uid !== "number" || !Number.isFinite(uid))) return false;
  return true;
}

/** Éxito: mensaje solo `{ type: "CLEAR_HISTORY_OK" }` o `payload: { ok: true }`. */
export function isClearHistoryOkMessage(
  data: unknown
): data is
  | { type: "CLEAR_HISTORY_OK" }
  | { type: "CLEAR_HISTORY_OK"; payload: { ok: true } | { ok: false; error: string } } {
  if (!isRecord(data) || data.type !== "CLEAR_HISTORY_OK") return false;
  if (!("payload" in data)) return true;
  const p = data.payload;
  if (!isRecord(p) || typeof p.ok !== "boolean") return false;
  return true;
}

export function isAiAnalysisStateMessage(
  data: unknown
): data is { type: "AI_ANALYSIS_STATE"; payload: { analyzing: boolean } } {
  if (!isRecord(data) || data.type !== "AI_ANALYSIS_STATE") return false;
  const p = data.payload;
  return isRecord(p) && typeof p.analyzing === "boolean";
}

export function isSessionResolvedCountMessage(
  data: unknown
): data is { type: "SESSION_RESOLVED_COUNT"; payload: { total: number } } {
  if (!isRecord(data) || data.type !== "SESSION_RESOLVED_COUNT") return false;
  const p = data.payload;
  return isRecord(p) && typeof p.total === "number" && Number.isFinite(p.total);
}

function isAnalyzerTokenPayload(data: unknown): data is AnalyzerTokenPayload {
  if (!isRecord(data)) return false;
  const line = data.line;
  const column = data.column;
  const start = data.start;
  const end = data.end;
  return (
    typeof data.text === "string" &&
    typeof data.type === "string" &&
    typeof data.originalType === "string" &&
    (line === undefined || typeof line === "number") &&
    (column === undefined || typeof column === "number") &&
    (start === undefined || typeof start === "number") &&
    (end === undefined || typeof end === "number")
  );
}

function isAnalyzerStatusPayload(data: unknown): data is AnalyzerStatusPayload {
  if (!isRecord(data)) return false;
  return typeof data.lexical === "boolean" && typeof data.syntactic === "boolean";
}

export function isAnalyzerUpdateMessage(
  data: unknown
): data is {
  type: "ANALYZER_UPDATE";
  payload: { tokens: AnalyzerTokenPayload[]; analyzerStatus: AnalyzerStatusPayload };
} {
  if (!isRecord(data) || data.type !== "ANALYZER_UPDATE") return false;
  const payload = data.payload;
  if (!isRecord(payload)) return false;
  if (!Array.isArray(payload.tokens) || !payload.tokens.every((token) => isAnalyzerTokenPayload(token))) {
    return false;
  }
  return isAnalyzerStatusPayload(payload.analyzerStatus);
}
