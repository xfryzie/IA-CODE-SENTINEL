/** Coincide con `Severity` del UI (AlertCard). */
export type UiSeverity = "critical" | "warning" | "info" | "success";

/** Severidad enviada desde la extensión (Capa Roja = errores nativos; Amarillo = tutor; Verde = resuelto). */
export type ExtensionAlertSeverityLabel = "Advertencia" | "error" | "Correcto";

export interface NewAlertPayload {
  severity: ExtensionAlertSeverityLabel;
  line: number;
  title: string;
  description: string;
  /** Instrucción o snippet corregido (p. ej. sugerencia de IA). */
  solution?: string;
  file?: string;
  /** Clave estable del tipo de problema (p. ej. texto de regla AST o "console.log") para TTS / deduplicación. */
  issueTag?: string;
}

export type AnalyzerTokenPayload = {
  text: string;
  type: string;
  originalType: string;
  /** Posición 1-based de inicio del token en el documento. */
  line?: number;
  /** Posición 1-based de columna de inicio del token. */
  column?: number;
  /** Offset absoluto 0-based del inicio del token. */
  start?: number;
  /** Offset absoluto 0-based del final del token (exclusivo). */
  end?: number;
};

export type AnalyzerStatusPayload = {
  lexical: boolean;
  syntactic: boolean;
};

/** Fila de `Historial_Sugerencias` enviada al webview (campos según SQLite). */
export type HistoryRow = {
  id?: number;
  id_usuario?: number;
  archivo_afectado?: string;
  severidad?: string;
  explicacion?: string;
  solution?: string;
  estado?: string;
  fecha_hora?: string | null;
  /** 1 / true = el usuario resolvió la sugerencia (SQLite `resuelto`). */
  resuelto?: number | boolean;
};

/** Respuesta a GET_CONFIG_DATA (perfil, voz, diagnóstico DB). */
export type ConfigDataPayload = {
  nombrePerfil: string;
  voiceEnabled: boolean;
  dbStatus: "ok" | "error";
  /** Ruta absoluta de `sentinel.db` cuando `dbStatus === "ok"`. */
  dbPath?: string;
  dbErrorMessage?: string;
  extensionVersion: string;
};

/** Respuesta a GET_PROFILE_DATA_REQ (perfil según sesión en globalState). */
export type ProfileDataPayload = {
  nombrePerfil: string;
  userId: number | null;
  error?: string;
};

/** Mensajes que la extensión envía al webview vía `postMessage`. */
export type ExtensionToWebviewMessage =
  | { type: "NEW_ALERT"; payload: NewAlertPayload }
  | { type: "ALERTS_SYNC"; payload: { alerts: NewAlertPayload[] } }
  | { type: "SHOW_GREEN_CARD"; payload: { title: string; message: string } }
  | { type: "HISTORY_DATA"; payload: HistoryRow[] }
  | { type: "CONFIG_DATA"; payload: ConfigDataPayload }
  | { type: "CLEAR_HISTORY_OK" }
  | { type: "CLEAR_HISTORY_OK"; payload: { ok: true } | { ok: false; error: string } }
  | { type: "AI_ANALYSIS_STATE"; payload: { analyzing: boolean } }
  | {
      type: "ANALYZER_UPDATE";
      payload: { tokens: AnalyzerTokenPayload[]; analyzerStatus: AnalyzerStatusPayload };
    }
  /** Total acumulado de problemas resueltos en la sesión del host (extensión). */
  | { type: "SESSION_RESOLVED_COUNT"; payload: { total: number } }
  | { type: "pong" }
  | { type: "SESSION_STATUS"; payload: { activeUserId: number | null } }
  | { type: "LOGIN_RESULT"; payload: { ok: true; userId: number } | { ok: false; error?: string } }
  | { type: "REGISTER_RESULT"; payload: { ok: true; userId: number } | { ok: false; error?: string } }
  | { type: "LOGOUT_OK" }
  | { type: "PROFILE_DATA_RESPONSE"; payload: ProfileDataPayload };

/** Mensajes que el webview envía a la extensión vía `vscode.postMessage`. */
export type WebviewToExtensionMessage =
  | { type: "ping" }
  | { type: "CHECK_SESSION_REQ" }
  | { type: "LOGOUT_REQ" }
  | { type: "LOGIN_REQ"; payload: { perfil: string; pin: string } }
  | { type: "REGISTER_REQ"; payload: { perfil: string; pin: string } }
  | { type: "GET_CONFIG_DATA" }
  | { type: "GET_PROFILE_DATA_REQ" }
  | { type: "FETCH_HISTORY" }
  | { type: "MANUAL_SCAN" }
  | { type: "SYNC_CURRENT_STATE" }
  | { type: "CLEAR_HISTORY_REQ" }
  | {
      type: "TEXT_TO_SPEECH_REQUEST";
      payload: {
        text: string;
        /** Sabina solo procesa TTS del dashboard cuando es una alerta Amarilla (`Advertencia`). */
        extensionSeverity?: ExtensionAlertSeverityLabel;
      };
    }
  | { type: "UPDATE_CONFIG_DATA"; payload: { enabled: boolean } }
  | {
      type: "GO_TO_LINE";
      payload: {
        line: number;
        file?: string;
        description?: string;
        issueTag?: string;
        /** Si es true, Sabina habla aunque "Respuestas por voz" esté en OFF (clic en tarjeta). */
        forceSpeak?: boolean;
        /** Rojo (`error`) y verde nunca disparan voz; solo `Advertencia`. */
        extensionSeverity?: ExtensionAlertSeverityLabel;
      };
    };

/** Convierte la severidad del protocolo al `Severity` del UI. */
export function extensionSeverityToUi(severity: ExtensionAlertSeverityLabel): UiSeverity {
  switch (severity) {
    case "error":
      return "critical";
    case "Advertencia":
      return "warning";
    case "Correcto":
      return "success";
    default:
      return "info";
  }
}
