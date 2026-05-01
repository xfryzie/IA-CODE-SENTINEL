import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, RotateCw } from "lucide-react";
import logoSentinel from "@/assets/LogoSentinel.png";
import StatsGrid from "@/components/StatsGrid";
import type { DashboardLiveFilterKey } from "@/components/StatsGrid";
import AlertCard from "@/components/AlertCard";
import AnalyzerPanel from "@/components/AnalyzerPanel";
import type { Severity } from "@/components/AlertCard";
import {
  useVSCodeMessage,
  isAiAnalysisStateMessage,
  isAnalyzerUpdateMessage,
  isConfigDataMessage,
  isNewAlertMessage,
  isAlertsSyncMessage,
  isSessionResolvedCountMessage,
  useVSCodeApi,
} from "@/hooks/useVSCodeApi";
import { useVoiceAssistant } from "@/hooks/useVoiceAssistant";
import type { AnalyzerStatusPayload, AnalyzerTokenPayload, ExtensionAlertSeverityLabel } from "@/types/webviewMessages";
import { extensionSeverityToUi } from "@/types/webviewMessages";
import { sabinaWarningTtsScript } from "@/core/ttsScript";
import { cn } from "@/lib/utils";

const CELEBRATION_LINGER_MS = 4000;

type DashboardAlert = {
  id: string;
  severity: Severity;
  title: string;
  description: string;
  solution?: string;
  line?: number;
  file?: string;
  timestamp?: string;
  issueTag?: string;
  extensionSeverity?: ExtensionAlertSeverityLabel;
};

function newAlertId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `live-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const Dashboard = () => {
  const navigate = useNavigate();
  const [activeLiveFilters, setActiveLiveFilters] = useState<DashboardLiveFilterKey[]>(["critical", "warning"]);
  const [sessionResolvedTotal, setSessionResolvedTotal] = useState(0);
  const [voiceResponsesOn, setVoiceResponsesOn] = useState(false);
  /** Último ALERTS_SYNC / mensajes equivalentes (sin incluir linger). */
  const [syncedAlerts, setSyncedAlerts] = useState<DashboardAlert[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzerTokens, setAnalyzerTokens] = useState<AnalyzerTokenPayload[]>([]);
  const [analyzerStatus, setAnalyzerStatus] = useState<AnalyzerStatusPayload>({
    lexical: true,
    syntactic: true,
  });
  const [activeCelebrationIds, setActiveCelebrationIds] = useState<string[]>([]);
  const knownCelebrationIdsRef = useRef<Set<string>>(new Set());
  const celebrationTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const successIds = syncedAlerts.filter((a) => a.severity === "success").map((a) => a.id);
    for (const id of successIds) {
      if (knownCelebrationIdsRef.current.has(id)) {
        continue;
      }
      knownCelebrationIdsRef.current.add(id);
      setActiveCelebrationIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      const timeoutId = window.setTimeout(() => {
        setActiveCelebrationIds((prev) => prev.filter((x) => x !== id));
        celebrationTimersRef.current.delete(id);
      }, CELEBRATION_LINGER_MS);
      celebrationTimersRef.current.set(id, timeoutId);
    }
  }, [syncedAlerts]);

  useEffect(
    () => () => {
      for (const timeoutId of celebrationTimersRef.current.values()) {
        window.clearTimeout(timeoutId);
      }
      celebrationTimersRef.current.clear();
    },
    []
  );

  const displayAlerts = useMemo((): DashboardAlert[] => {
    const merged = syncedAlerts.filter((a) => a.severity !== "success" || activeCelebrationIds.includes(a.id));
    merged.sort((x, y) => (x.line ?? 0) - (y.line ?? 0));
    return merged;
  }, [syncedAlerts, activeCelebrationIds]);

  const { speak, ttsSupported } = useVoiceAssistant();

  const { postToExtension } = useVSCodeApi();

  useEffect(() => {
    postToExtension({ type: "GET_CONFIG_DATA" });
  }, [postToExtension]);

  useEffect(() => {
    postToExtension({ type: "SYNC_CURRENT_STATE" });
    // Solo al montar el Dashboard: repoblar alertas tras cambiar de pestaña en el webview.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dependencias vacías solicitadas
  }, []);

  const handleGoToLine = useCallback(
    (payload: {
      line: number;
      file?: string;
      description: string;
      issueTag?: string;
      extensionSeverity: ExtensionAlertSeverityLabel;
    }) => {
      postToExtension({
        type: "GO_TO_LINE",
        payload: {
          line: payload.line,
          file: payload.file,
          description: payload.description,
          issueTag: payload.issueTag,
          forceSpeak: true,
          extensionSeverity: payload.extensionSeverity,
        },
      });
    },
    [postToExtension]
  );

  const toggleLiveFilter = useCallback((severity: DashboardLiveFilterKey) => {
    setActiveLiveFilters((prev) =>
      prev.includes(severity) ? prev.filter((s) => s !== severity) : [...prev, severity]
    );
  }, []);

  const goToHistoryResolved = useCallback(() => {
    navigate("/history", { state: { historyFilter: "success" as const } });
  }, [navigate]);

  const voiceResponsesOnRef = useRef(voiceResponsesOn);
  voiceResponsesOnRef.current = voiceResponsesOn;

  const onExtensionMessage = useCallback(
    (data: unknown) => {
      if (isAiAnalysisStateMessage(data)) {
        setIsAnalyzing(data.payload.analyzing);
        return;
      }
      if (isSessionResolvedCountMessage(data)) {
        setSessionResolvedTotal(Math.max(0, Math.floor(data.payload.total)));
        return;
      }
      if (isAnalyzerUpdateMessage(data)) {
        setAnalyzerTokens(data.payload.tokens);
        setAnalyzerStatus(data.payload.analyzerStatus);
        return;
      }
      if (
        typeof data === "object" &&
        data !== null &&
        (data as { type?: string }).type === "SHOW_GREEN_CARD"
      ) {
        const d = data as { payload?: { title?: string; message?: string } };
        const title = typeof d.payload?.title === "string" ? d.payload.title : "Problema resuelto";
        const message =
          typeof d.payload?.message === "string"
            ? d.payload.message
            : "¡Excelente! Has solucionado este problema.";
        setSyncedAlerts((prev) => [
          {
            id: newAlertId(),
            severity: "success",
            title,
            description: message,
            timestamp: "en vivo",
            issueTag: "show_green_legacy",
            extensionSeverity: "Correcto",
          },
          ...prev,
        ]);
        return;
      }
      if (isAlertsSyncMessage(data)) {
        const mapped: DashboardAlert[] = data.payload.alerts.map((payload, i) => ({
          id: `sync-${(payload.file ?? "doc").replace(/[^\w.-]+/g, "_")}-${payload.line}-${i}`,
          severity: extensionSeverityToUi(payload.severity),
          title: payload.title,
          description: payload.description,
          solution: payload.solution,
          line: payload.line,
          file: payload.file,
          issueTag: payload.issueTag,
          extensionSeverity: payload.severity,
          timestamp: "en vivo",
        }));
        setSyncedAlerts(mapped);
        return;
      }
      if (isConfigDataMessage(data)) {
        setVoiceResponsesOn(data.payload.voiceEnabled);
        return;
      }
      if (!isNewAlertMessage(data)) {
        return;
      }
      const { payload } = data;
      if (voiceResponsesOnRef.current && ttsSupported && payload.severity === "Advertencia") {
        speak(sabinaWarningTtsScript(payload.description), { extensionSeverity: "Advertencia" });
      }
      setSyncedAlerts((prev) => [
        {
          id: newAlertId(),
          severity: extensionSeverityToUi(payload.severity),
          title: payload.title,
          description: payload.description,
          solution: payload.solution,
          line: payload.line,
          file: payload.file,
          issueTag: payload.issueTag,
          extensionSeverity: payload.severity,
          timestamp: "en vivo",
        },
        ...prev,
      ]);
    },
    [speak, ttsSupported]
  );

  useVSCodeMessage(onExtensionMessage);

  const filtered = displayAlerts.filter((a) => {
    if (a.severity === "success") {
      return true;
    }
    return (
      (a.severity === "critical" || a.severity === "warning") && activeLiveFilters.includes(a.severity)
    );
  });
  const showEmptyCleanState = displayAlerts.length === 0;
  const showFilteredEmpty = displayAlerts.length > 0 && filtered.length === 0;

  const { errorCount, suggestionCount, securityScore } = useMemo(() => {
    const errors = displayAlerts.filter((a) => a.severity === "critical").length;
    const suggestions = displayAlerts.filter((a) => a.severity === "warning").length;
    const raw = 100 - 20 * errors - 10 * suggestions + 2 * Math.min(sessionResolvedTotal, 30);
    const security = Math.min(100, Math.max(0, raw));
    return {
      errorCount: errors,
      suggestionCount: suggestions,
      securityScore: security,
    };
  }, [displayAlerts, sessionResolvedTotal]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-3 pb-2 pt-3">
      <header className="flex shrink-0 items-center gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <img src={logoSentinel} alt="Sentinel Logo" className="h-8 w-8 shrink-0 object-contain" />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold leading-tight tracking-tight text-foreground">
              AI-CODE <span className="text-primary text-glow-primary">SENTINEL</span>
            </h1>
            <p className="truncate text-[10px] font-mono text-muted-foreground">Análisis local · Privado</p>
          </div>
        </div>
      </header>

      <div className="shrink-0">
        <StatsGrid
          errorCount={errorCount}
          suggestionCount={suggestionCount}
          sessionResolvedCount={sessionResolvedTotal}
          securityScore={securityScore}
          activeLiveFilters={activeLiveFilters}
          onToggleLiveFilter={toggleLiveFilter}
          onResolvedClick={goToHistoryResolved}
        />
      </div>

      <section className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" aria-labelledby="alerts-heading">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <h2 id="alerts-heading" className="min-w-0 truncate text-xs font-semibold text-foreground">
              Alertas y explicaciones
            </h2>
            {isAnalyzing ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-primary"
                role="status"
                aria-live="polite"
              >
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                <span className="animate-pulse">Analizando…</span>
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => postToExtension({ type: "MANUAL_SCAN" })}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/50 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-secondary hover:text-primary"
            title="Volver a analizar (diagnósticos + IA)"
            aria-label="Volver a analizar"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden pr-0.5">
          {showEmptyCleanState ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-success/25 bg-success/5 px-4 py-10 text-center"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center justify-center gap-2">
                {isAnalyzing ? (
                  <>
                    <span
                      className="relative flex h-2.5 w-2.5 shrink-0"
                      aria-hidden
                    >
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/70 opacity-75" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
                    </span>
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden />
                  </>
                ) : (
                  <span className="text-base" aria-hidden>
                    🟢
                  </span>
                )}
                <p className="text-sm font-medium leading-relaxed text-foreground">
                  {isAnalyzing ? "Sentinel Analizando…" : "Sistema Sentinel Activo. El código está limpio."}
                </p>
              </div>
              <p className="max-w-[18rem] text-[11px] leading-relaxed text-muted-foreground">
                {isAnalyzing
                  ? "La IA está revisando el fragmento bajo el cursor en el archivo activo."
                  : "No hay errores nativos en el archivo activo. Las alertas aparecerán aquí cuando el editor las reporte."}
              </p>
            </div>
          ) : showFilteredEmpty ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-muted/20 px-4 py-8 text-center"
              role="status"
            >
              <p className="text-xs font-medium text-muted-foreground">
                Ninguna alerta coincide con el filtro de severidad.
              </p>
              <p className="text-[10px] text-muted-foreground/90">
                Pulsa de nuevo los recuadros de Errores o Sugerencias para activar o quitar categorías.
              </p>
            </div>
          ) : (
            filtered.map((alert) => (
              <AlertCard
                key={alert.id}
                severity={alert.severity}
                title={alert.title}
                description={alert.description}
                solution={alert.solution}
                line={alert.line}
                file={alert.file}
                timestamp={alert.timestamp}
                issueTag={alert.issueTag}
                extensionSeverity={alert.extensionSeverity}
                cardWrapClassName={cn(alert.severity === "success" && "transition-opacity duration-300")}
                onGoToLine={handleGoToLine}
              />
            ))
          )}
        </div>
      </section>
      <AnalyzerPanel tokens={analyzerTokens} analyzerStatus={analyzerStatus} />
    </div>
  );
};

export default Dashboard;
