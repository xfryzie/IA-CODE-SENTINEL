import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle, Database, ListFilter, Loader2, Zap } from "lucide-react";
import type { HistoryRow } from "@/types/webviewMessages";
import { isHistoryDataMessage, useVSCodeApi, useVSCodeMessage } from "@/hooks/useVSCodeApi";
import type { StatsFilterSeverity } from "@/components/StatsGrid";
import { cn } from "@/lib/utils";

function basenameFromPath(p: string | undefined): string {
  if (!p || !p.trim()) {
    return "—";
  }
  const normalized = p.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return name.length > 0 ? name : "—";
}

function formatHistoryDate(raw: string | null | undefined): string {
  if (!raw || !String(raw).trim()) {
    return "—";
  }
  const s = String(raw).trim();
  const isoish = s.includes("T") ? s : s.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/, "$1T$2");
  const d = new Date(isoish);
  if (Number.isNaN(d.getTime())) {
    return s;
  }
  return new Intl.DateTimeFormat("es-ES", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(d);
}

type SeverityTone = "critical" | "warning" | "success" | "muted";

function isResolvedRow(row: HistoryRow): boolean {
  const r = row.resuelto;
  return r === true || r === 1 || Number(r) === 1;
}

/** Categoría para filtros alineados con el dashboard (Verde = resuelto en BD). */
function rowFilterCategory(row: HistoryRow): StatsFilterSeverity | "other" {
  if (isResolvedRow(row)) {
    return "success";
  }
  const s = (row.severidad ?? "").toLowerCase();
  if (s.includes("roj")) {
    return "critical";
  }
  if (s.includes("amar")) {
    return "warning";
  }
  return "other";
}

function severityToneForRow(row: HistoryRow): SeverityTone {
  if (isResolvedRow(row)) {
    return "success";
  }
  return severityToneFromLabel(row.severidad);
}

function severityToneFromLabel(sev: string | undefined): SeverityTone {
  const s = (sev ?? "").toLowerCase();
  if (s.includes("roj") || s === "error" || s === "crítico" || s === "critico") {
    return "critical";
  }
  if (s.includes("amar") || s.includes("advert") || s === "warning") {
    return "warning";
  }
  if (s.includes("verd") || s === "success") {
    return "success";
  }
  return "muted";
}

const severityStyles: Record<SeverityTone, string> = {
  critical: "border-destructive/40 bg-destructive/10 text-destructive",
  warning: "border-warning/40 bg-warning/10 text-warning",
  success: "border-success/40 bg-success/10 text-success",
  muted: "border-border bg-muted/30 text-muted-foreground",
};

const HistoryPage = () => {
  const { postToExtension } = useVSCodeApi();
  const location = useLocation();
  const navigate = useNavigate();
  const appliedNavFilterRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [filter, setFilter] = useState<"all" | StatsFilterSeverity>("all");

  useEffect(() => {
    if (appliedNavFilterRef.current) {
      return;
    }
    const st = location.state as { historyFilter?: StatsFilterSeverity } | null | undefined;
    if (st?.historyFilter === "success") {
      setFilter("success");
      appliedNavFilterRef.current = true;
      navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
    }
  }, [location, navigate]);

  const onMessage = useCallback((data: unknown) => {
    if (!isHistoryDataMessage(data)) {
      return;
    }
    setRows(data.payload);
    setLoading(false);
  }, []);

  useVSCodeMessage(onMessage);

  useEffect(() => {
    setLoading(true);
    postToExtension({ type: "FETCH_HISTORY" });
  }, [postToExtension]);

  useEffect(() => {
    const onHistoryCleared = () => {
      console.log("[Sentinel UI] Historial: vaciando tabla local tras CLEAR_HISTORY_OK");
      setRows([]);
      setLoading(false);
    };
    window.addEventListener("sentinel-history-cleared", onHistoryCleared);
    return () => window.removeEventListener("sentinel-history-cleared", onHistoryCleared);
  }, []);

  const filteredRows = useMemo(() => {
    if (filter === "all") {
      return rows;
    }
    return rows.filter((row) => rowFilterCategory(row) === filter);
  }, [rows, filter]);

  const counts = useMemo(() => {
    let c = 0;
    let w = 0;
    let g = 0;
    for (const row of rows) {
      const cat = rowFilterCategory(row);
      if (cat === "critical") {
        c += 1;
      } else if (cat === "warning") {
        w += 1;
      } else if (cat === "success") {
        g += 1;
      }
    }
    return { critical: c, warning: w, success: g };
  }, [rows]);

  const filterChips: { key: "all" | StatsFilterSeverity; label: string; count: number; icon: typeof AlertTriangle }[] =
    [
      { key: "all", label: "Todos", count: rows.length, icon: ListFilter },
      { key: "critical", label: "Rojo", count: counts.critical, icon: AlertTriangle },
      { key: "warning", label: "Amarillo", count: counts.warning, icon: Zap },
      { key: "success", label: "Verde", count: counts.success, icon: CheckCircle },
    ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-3 pb-2 pt-3">
      <div className="shrink-0">
        <h1 className="text-base font-bold leading-tight tracking-tight text-foreground">
          <span className="text-warning">Historial</span>
        </h1>
        <p className="mt-0.5 text-[10px] font-mono text-muted-foreground">Últimas sugerencias guardadas en SQLite</p>
      </div>

      {!loading && rows.length > 0 ? (
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {filterChips.map(({ key, label, count, icon: Icon }) => {
            const on = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(key)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors",
                  on ? "border-primary/50 bg-primary/15 text-primary" : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/50"
                )}
              >
                <Icon className="h-3 w-3 shrink-0" aria-hidden />
                {label}
                <span className="font-mono opacity-80">({count})</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {loading ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card/50 px-4 py-12 text-center"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="h-9 w-9 shrink-0 animate-spin text-primary" aria-hidden />
          <p className="text-sm font-medium text-foreground">Cargando…</p>
          <p className="max-w-[16rem] text-[11px] leading-relaxed text-muted-foreground">
            Leyendo registros desde la base de datos local.
          </p>
        </div>
      ) : rows.length === 0 ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card/50 px-4 py-12 text-center"
          role="status"
        >
          <Database className="h-10 w-10 shrink-0 text-muted-foreground/70" aria-hidden />
          <div className="max-w-[16rem] space-y-1.5">
            <p className="text-sm font-medium text-foreground">Sin registros</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Aún no hay entradas en el historial. Las alertas y sugerencias de IA se guardan aquí al analizar código.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card/40">
          <div className="shrink-0 border-b border-border bg-muted/20 px-2 py-2">
            <p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
              {filteredRows.length} registro{filteredRows.length === 1 ? "" : "s"} mostrados (máx. 50 en BD)
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead className="sticky top-0 z-[1] border-b border-border bg-card/95 backdrop-blur-sm">
                <tr className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground">
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Severidad</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Archivo</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Fecha</th>
                  <th className="min-w-[8rem] px-2 py-2 font-medium">Explicación</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row, idx) => {
                  const tone = severityToneForRow(row);
                  const label = isResolvedRow(row)
                    ? "Correcto"
                    : (row.severidad ?? "—").trim() || "—";
                  const rowSuccess = tone === "success";
                  return (
                    <tr
                      key={row.id != null ? String(row.id) : `h-${idx}`}
                      className={cn(
                        "border-b border-border/60 transition-colors",
                        rowSuccess ? "bg-success/5 hover:bg-success/10" : "hover:bg-muted/15"
                      )}
                    >
                      <td className="align-top px-2 py-2">
                        <span
                          className={`inline-block max-w-[6rem] truncate rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${severityStyles[tone]}`}
                          title={label}
                        >
                          {label}
                        </span>
                      </td>
                      <td className="align-top px-2 py-2 font-mono text-foreground" title={row.archivo_afectado}>
                        {basenameFromPath(row.archivo_afectado)}
                      </td>
                      <td className="align-top whitespace-nowrap px-2 py-2 font-mono text-muted-foreground">
                        {formatHistoryDate(row.fecha_hora)}
                      </td>
                      <td
                        className={cn(
                          "align-top px-2 py-2 leading-relaxed",
                          rowSuccess ? "text-success font-medium" : "text-foreground"
                        )}
                      >
                        {(row.explicacion ?? "").trim() || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default HistoryPage;
