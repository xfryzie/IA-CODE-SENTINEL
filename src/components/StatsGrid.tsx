import { Shield, Zap, CheckCircle, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Severity } from "@/components/AlertCard";

export type StatsFilterSeverity = Extract<Severity, "critical" | "warning" | "success">;

/** Filtros del listado en vivo del dashboard (solo rojo y amarillo). */
export type DashboardLiveFilterKey = Extract<StatsFilterSeverity, "critical" | "warning">;

export interface StatsGridProps {
  /** Crítico / error en el protocolo (`critical` en el UI). */
  errorCount: number;
  /** Advertencia / warning. */
  suggestionCount: number;
  /** Total de problemas resueltos en la sesión (host), no las tarjetas verdes fugaces. */
  sessionResolvedCount: number;
  /** Score 0–100 según reglas del dashboard. */
  securityScore: number;
  /** Filtros activos para Errores y Sugerencias. */
  activeLiveFilters: DashboardLiveFilterKey[];
  onToggleLiveFilter: (severity: DashboardLiveFilterKey) => void;
  /** Ir al historial con filtro verde / resueltos. */
  onResolvedClick: () => void;
}

const StatsGrid = ({
  errorCount,
  suggestionCount,
  sessionResolvedCount,
  securityScore,
  activeLiveFilters,
  onToggleLiveFilter,
  onResolvedClick,
}: StatsGridProps) => {
  const filterTiles: {
    key: DashboardLiveFilterKey;
    label: string;
    value: string;
    icon: typeof AlertTriangle;
    color: string;
    activeRing: string;
    inactiveBorder: string;
  }[] = [
    {
      key: "critical",
      label: "Errores",
      value: String(errorCount),
      icon: AlertTriangle,
      color: "text-destructive",
      activeRing: "border-destructive/60 bg-destructive/15 ring-2 ring-destructive/35",
      inactiveBorder: "border-border hover:border-destructive/35",
    },
    {
      key: "warning",
      label: "Sugerencias",
      value: String(suggestionCount),
      icon: Zap,
      color: "text-warning",
      activeRing: "border-warning/60 bg-warning/15 ring-2 ring-warning/35",
      inactiveBorder: "border-border hover:border-warning/35",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2">
      {filterTiles.map(({ key, label, value, icon: Icon, color, activeRing, inactiveBorder }) => {
        const on = activeLiveFilters.includes(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => onToggleLiveFilter(key)}
            className={cn(
              "rounded-lg border bg-card p-3 text-left transition-all",
              on ? activeRing : cn("opacity-90", inactiveBorder)
            )}
          >
            <div className="flex items-center gap-1.5">
              <Icon className={cn("h-3.5 w-3.5 shrink-0", color)} aria-hidden />
              <span className="truncate text-[10px] text-muted-foreground">{label}</span>
            </div>
            <p className={cn("mt-1.5 truncate text-lg font-mono font-bold leading-none", color)}>{value}</p>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onResolvedClick}
        className="rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-success/40"
      >
        <div className="flex items-center gap-1.5">
          <CheckCircle className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
          <span className="truncate text-[10px] text-muted-foreground">Resueltos</span>
        </div>
        <p className="mt-1.5 truncate text-lg font-mono font-bold leading-none text-success">
          {String(sessionResolvedCount)}
        </p>
      </button>
      <div
        className="rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/40"
        aria-hidden
      >
        <div className="flex items-center gap-1.5">
          <Shield className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate text-[10px] text-muted-foreground">Seguridad</span>
        </div>
        <p className="mt-1.5 truncate text-lg font-mono font-bold leading-none text-primary">{securityScore}%</p>
      </div>
    </div>
  );
};

export default StatsGrid;
