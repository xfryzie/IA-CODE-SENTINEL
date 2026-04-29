import { useCallback, useState, type MouseEvent, type ReactNode } from "react";
import { AlertTriangle, AlertCircle, Check, CheckCircle, Copy, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ExtensionAlertSeverityLabel } from "@/types/webviewMessages";

export type Severity = "critical" | "warning" | "info" | "success";

interface AlertCardProps {
  severity: Severity;
  title: string;
  /** Texto de explicación (tutor / diagnóstico); nunca mezclar con código de solución. */
  description: string;
  solution?: string;
  line?: number;
  file?: string;
  timestamp?: string;
  issueTag?: string;
  /** Severidad del protocolo para TTS al navegar (solo `Advertencia` habla). */
  extensionSeverity?: ExtensionAlertSeverityLabel;
  /** Clases en el contenedor raíz (p. ej. transición al retirar tarjetas de celebración). */
  cardWrapClassName?: string;
  onGoToLine?: (payload: {
    line: number;
    file?: string;
    description: string;
    issueTag?: string;
    extensionSeverity: ExtensionAlertSeverityLabel;
  }) => void;
}

const TUTOR_SENTINEL_BLOCK_MARKER = "\n\nTutor Sentinel:";

function splitCriticalDescription(description: string): { native: string; ai?: string } {
  const idx = description.indexOf(TUTOR_SENTINEL_BLOCK_MARKER);
  if (idx < 0) {
    return { native: description };
  }
  const native = description.slice(0, idx).trim();
  let ai = description.slice(idx + TUTOR_SENTINEL_BLOCK_MARKER.length).trim();
  ai = ai.replace(/^\s*Tutor\s+Sentinel:\s*/i, "").trim();
  return { native, ai: ai || undefined };
}

/** Resalta fragmentos `código` y **negrita** en el texto del tutor. */
function renderAiExplanationHighlights(text: string): ReactNode {
  const cleaned = text.replace(/^\s*Tutor\s+Sentinel:\s*/i, "").trim();
  if (!cleaned) {
    return null;
  }
  const out: ReactNode[] = [];
  let last = 0;
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(cleaned)) !== null) {
    if (m.index > last) {
      out.push(
        <span key={`ai-t-${key++}`} className="text-sm leading-relaxed text-foreground/95">
          {cleaned.slice(last, m.index)}
        </span>
      );
    }
    if (m[1]) {
      out.push(
        <strong key={`ai-b-${key++}`} className="font-semibold text-foreground">
          {m[1]}
        </strong>
      );
    } else if (m[2]) {
      out.push(
        <strong key={`ai-c-${key++}`} className="font-mono font-semibold text-foreground">
          {m[2]}
        </strong>
      );
    }
    last = m.index + m[0].length;
  }
  if (last < cleaned.length) {
    out.push(
      <span key={`ai-t-${key++}`} className="text-sm leading-relaxed text-foreground/95">
        {cleaned.slice(last)}
      </span>
    );
  }
  return out.length > 0 ? out : cleaned;
}

function CriticalExplanationSection({ description }: { description: string }) {
  const { native, ai } = splitCriticalDescription(description);
  return (
    <>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Explicación</p>
      <p className="mt-1 text-sm leading-relaxed text-foreground/80">{native}</p>
      {ai ? (
        <>
          <hr className="my-3 border-t border-destructive/15" />
          <div className="space-y-2">
            <span className="inline-flex items-center rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              🤖 Análisis de Sentinel
            </span>
            <div className="text-sm leading-relaxed text-foreground/95">{renderAiExplanationHighlights(ai)}</div>
          </div>
        </>
      ) : null}
    </>
  );
}

const severityConfig = {
  critical: {
    icon: AlertCircle,
    containerClass: "border-destructive/30 bg-destructive/5",
    iconClass: "text-destructive",
    badgeClass: "bg-destructive/20 text-destructive",
    label: "Crítico",
  },
  warning: {
    icon: AlertTriangle,
    containerClass: "border-warning/30 bg-warning/5",
    iconClass: "text-warning",
    badgeClass: "bg-warning/20 text-warning",
    label: "Advertencia",
  },
  info: {
    icon: Info,
    containerClass: "border-info/30 bg-info/5",
    iconClass: "text-info",
    badgeClass: "bg-info/20 text-info",
    label: "Consejo",
  },
  success: {
    icon: CheckCircle,
    containerClass: "border-success/30 bg-success/5",
    iconClass: "text-success",
    badgeClass: "bg-success/20 text-success",
    label: "Correcto",
  },
};

const AlertCard = ({
  severity,
  title,
  description,
  solution,
  line,
  file,
  timestamp,
  issueTag,
  extensionSeverity,
  cardWrapClassName,
  onGoToLine,
}: AlertCardProps) => {
  const config = severityConfig[severity];
  const Icon = config.icon;
  const canNavigate = typeof line === "number" && line >= 1 && typeof onGoToLine === "function";
  const [copied, setCopied] = useState(false);
  const trimmedSolution = solution?.trim() ?? "";

  const emitGoToLine = (): void => {
    if (!canNavigate) {
      return;
    }
    onGoToLine({
      line,
      file,
      description,
      issueTag: issueTag ?? title,
      extensionSeverity: extensionSeverity ?? "error",
    });
  };

  const handleCopySolution = useCallback(
    async (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (!trimmedSolution || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        return;
      }
      try {
        await navigator.clipboard.writeText(trimmedSolution);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      } catch {
        setCopied(false);
      }
    },
    [trimmedSolution]
  );

  return (
    <div
      className={cn(
        "rounded-lg border p-3 transition-colors hover:brightness-[1.02]",
        config.containerClass,
        canNavigate ? "cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/40" : "",
        cardWrapClassName
      )}
      role={canNavigate ? "button" : undefined}
      tabIndex={canNavigate ? 0 : undefined}
      onClick={canNavigate ? emitGoToLine : undefined}
      onKeyDown={
        canNavigate
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                emitGoToLine();
              }
            }
          : undefined
      }
    >
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${config.iconClass}`} />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-2">
            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${config.badgeClass}`}>
              {config.label}
            </span>
            {line ? (
              <span className="font-mono text-[10px] text-muted-foreground">Línea {line}</span>
            ) : null}
          </div>
          <h4 className="text-sm font-semibold leading-snug text-foreground">{title}</h4>

          <div className="mt-2">
            {severity === "success" ? (
              <p className="text-sm font-medium leading-relaxed text-success">{description}</p>
            ) : severity === "critical" ? (
              <CriticalExplanationSection description={description} />
            ) : (
              <>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Explicación</p>
                <p className="mt-1 text-sm leading-relaxed text-foreground/90">{description}</p>
              </>
            )}
          </div>

          {trimmedSolution.length > 0 && severity !== "success" ? (
            <div
              className="relative mt-3 rounded-md border border-zinc-700/80 bg-zinc-950 shadow-inner"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              role="presentation"
            >
              <div className="flex items-center justify-between gap-2 border-b border-zinc-800/90 px-2 py-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Solución</span>
                <button
                  type="button"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-zinc-600/80 bg-zinc-900/90 px-2 text-[10px] font-medium text-zinc-200 transition-colors hover:border-primary/50 hover:bg-zinc-800 hover:text-primary"
                  onClick={handleCopySolution}
                  aria-label="Copiar código sugerido"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3" aria-hidden />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden />
                      Copiar
                    </>
                  )}
                </button>
              </div>
              <pre className="max-h-64 overflow-x-auto overflow-y-auto p-3 text-left">
                <code className="font-mono text-[11px] leading-relaxed text-emerald-100/95 [text-shadow:0_0_1px_rgba(16,185,129,0.15)]">
                  {trimmedSolution}
                </code>
              </pre>
            </div>
          ) : null}

          {file || timestamp ? (
            <div className="mt-2 flex items-center gap-3 font-mono text-[10px] text-muted-foreground">
              {file ? <span>{file}</span> : null}
              {timestamp ? <span>{timestamp}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default AlertCard;
