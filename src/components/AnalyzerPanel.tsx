import { useDeferredValue, useId, useMemo, useState } from "react";
import type { AnalyzerStatusPayload, AnalyzerTokenPayload } from "@/types/webviewMessages";

type AnalyzerPanelProps = {
  tokens: AnalyzerTokenPayload[];
  analyzerStatus: AnalyzerStatusPayload;
};

const TOKEN_BATCH_SIZE = 120;

function StatusLed({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="inline-flex items-center gap-2 rounded-md border border-border/70 bg-background/40 px-2 py-1">
      <span
        className={`h-2.5 w-2.5 rounded-full ${ok ? "bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.9)]" : "bg-red-400 shadow-[0_0_6px_rgba(248,113,113,0.9)]"}`}
        aria-hidden
      />
      <span className="text-[10px] font-medium text-muted-foreground">{label}</span>
    </div>
  );
}

export default function AnalyzerPanel({ tokens, analyzerStatus }: AnalyzerPanelProps) {
  const searchId = useId();
  const typeSelectId = useId();
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);
  const [selectedType, setSelectedType] = useState("all");
  const [viewMode, setViewMode] = useState<"chips" | "table" | "split">("split");
  const [visibleCount, setVisibleCount] = useState(TOKEN_BATCH_SIZE);
  const [selectedTokenKey, setSelectedTokenKey] = useState<string | null>(null);

  const tokenTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const token of tokens) {
      counts.set(token.type, (counts.get(token.type) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [tokens]);

  const filteredTokens = useMemo(() => {
    const normalizedQuery = deferredSearch.trim().toLowerCase();
    return tokens.filter((token) => {
      if (selectedType !== "all" && token.type !== selectedType) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const lineValue = token.line !== undefined ? String(token.line) : "";
      const columnValue = token.column !== undefined ? String(token.column) : "";
      return (
        token.text.toLowerCase().includes(normalizedQuery) ||
        token.type.toLowerCase().includes(normalizedQuery) ||
        token.originalType.toLowerCase().includes(normalizedQuery) ||
        lineValue.includes(normalizedQuery) ||
        columnValue.includes(normalizedQuery)
      );
    });
  }, [tokens, selectedType, deferredSearch]);

  const visibleTokens = useMemo(() => filteredTokens.slice(0, visibleCount), [filteredTokens, visibleCount]);
  const hasHiddenTokens = filteredTokens.length > visibleCount;

  const activeToken = useMemo(
    () =>
      visibleTokens.find(
        (token, index) => `${token.start ?? -1}-${token.end ?? -1}-${token.text}-${index}` === selectedTokenKey
      ) ?? null,
    [visibleTokens, selectedTokenKey]
  );

  const clearFilters = () => {
    setSearchQuery("");
    setSelectedType("all");
    setVisibleCount(TOKEN_BATCH_SIZE);
  };

  const showChips = viewMode === "chips" || viewMode === "split";
  const showTable = viewMode === "table" || viewMode === "split";

  return (
    <section className="shrink-0 border-t border-border/60 bg-[#0a0f1b]/95 px-3 py-2" aria-label="Analizador de sistemas">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-300">
            Analizador de sistemas
          </h3>
          <p className="text-[10px] text-slate-400">
            {filteredTokens.length}/{tokens.length} tokens
          </p>
        </div>
        <div className="flex items-center gap-2" role="status" aria-live="polite">
          <StatusLed label="Léxico" ok={analyzerStatus.lexical} />
          <StatusLed label="Sintáctico" ok={analyzerStatus.syntactic} />
        </div>
      </div>

      <div className="mb-2 grid grid-cols-1 gap-2 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={searchId} className="text-[10px] font-medium text-slate-300">
            Buscar token
          </label>
          <input
            id={searchId}
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setVisibleCount(TOKEN_BATCH_SIZE);
            }}
            placeholder="texto, tipo, línea, columna…"
            className="h-7 w-full rounded-md border border-slate-700/80 bg-slate-900/70 px-2 text-[11px] text-slate-100 outline-none placeholder:text-slate-500 focus:border-primary/60"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={typeSelectId} className="text-[10px] font-medium text-slate-300">
            Filtrar por tipo
          </label>
          <select
            id={typeSelectId}
            value={selectedType}
            onChange={(event) => {
              setSelectedType(event.target.value);
              setVisibleCount(TOKEN_BATCH_SIZE);
            }}
            className="h-7 w-full rounded-md border border-slate-700/80 bg-slate-900/70 px-2 text-[11px] text-slate-100 outline-none focus:border-primary/60"
          >
            <option value="all">Todos ({tokens.length})</option>
            {tokenTypes.map(([type, count]) => (
              <option key={type} value={type}>
                {type} ({count})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-1">
        {(["chips", "table", "split"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => setViewMode(mode)}
            aria-pressed={viewMode === mode}
            className={`rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
              viewMode === mode
                ? "border-primary/70 bg-primary/20 text-primary"
                : "border-slate-700/70 bg-slate-800/30 text-slate-300 hover:border-slate-500/80"
            }`}
          >
            {mode === "chips" ? "Chips" : mode === "table" ? "Tabla" : "Mixto"}
          </button>
        ))}
        <button
          type="button"
          onClick={clearFilters}
          className="rounded-md border border-slate-700/70 bg-slate-800/30 px-2 py-1 text-[10px] text-slate-300 hover:border-slate-500/80"
        >
          Limpiar
        </button>
      </div>

      {filteredTokens.length === 0 ? (
        <div className="rounded-md border border-slate-700/60 bg-slate-900/40 px-2 py-2 text-[10px] text-muted-foreground">
          Sin tokens para los filtros seleccionados.
        </div>
      ) : null}

      {showChips ? (
        <div
          className="mb-2 flex min-h-8 items-center gap-1 overflow-x-auto pb-1"
          role="list"
          aria-label="Vista de tokens por chips"
        >
          {visibleTokens.map((token, index) => {
            const tokenKey = `${token.start ?? -1}-${token.end ?? -1}-${token.text}-${index}`;
            const isActive = selectedTokenKey === tokenKey;
            const tokenTitle =
              token.line !== undefined && token.column !== undefined
                ? `${token.originalType} · L${token.line}:C${token.column}`
                : token.originalType;
            return (
              <button
                key={tokenKey}
                type="button"
                title={tokenTitle}
                onClick={() => setSelectedTokenKey(tokenKey)}
                className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                  isActive
                    ? "border-primary/70 bg-primary/25 text-primary"
                    : "border-slate-600/70 bg-slate-700/60 text-slate-200 hover:border-slate-500"
                }`}
              >
                {token.text || "<espacio>"}
              </button>
            );
          })}
        </div>
      ) : null}

      {showTable ? (
        <div className="max-h-36 overflow-auto rounded-md border border-slate-700/70">
          <table className="w-full border-collapse text-left font-mono text-[10px] text-slate-200">
            <thead className="sticky top-0 bg-slate-900/95 text-slate-300">
              <tr>
                <th scope="col" className="border-b border-slate-700 px-2 py-1">
                  Token
                </th>
                <th scope="col" className="border-b border-slate-700 px-2 py-1">
                  Tipo
                </th>
                <th scope="col" className="border-b border-slate-700 px-2 py-1">
                  Línea
                </th>
                <th scope="col" className="border-b border-slate-700 px-2 py-1">
                  Col
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleTokens.map((token, index) => {
                const tokenKey = `${token.start ?? -1}-${token.end ?? -1}-${token.text}-${index}`;
                const isActive = selectedTokenKey === tokenKey;
                return (
                  <tr
                    key={tokenKey}
                    className={`${isActive ? "bg-primary/10" : "odd:bg-slate-900/40 even:bg-slate-900/10"} cursor-pointer`}
                    onClick={() => setSelectedTokenKey(tokenKey)}
                  >
                    <td className="max-w-28 truncate border-b border-slate-800 px-2 py-1">{token.text || "<espacio>"}</td>
                    <td className="max-w-28 truncate border-b border-slate-800 px-2 py-1">{token.type}</td>
                    <td className="border-b border-slate-800 px-2 py-1">{token.line ?? "-"}</td>
                    <td className="border-b border-slate-800 px-2 py-1">{token.column ?? "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {activeToken ? (
        <div className="mt-2 rounded-md border border-slate-700/70 bg-slate-900/45 px-2 py-1 text-[10px] text-slate-300">
          <strong className="mr-1 text-slate-200">Seleccionado:</strong>
          <span className="font-mono">{activeToken.originalType}</span>
          {activeToken.line !== undefined && activeToken.column !== undefined ? (
            <span className="ml-2 font-mono text-slate-400">
              L{activeToken.line}:C{activeToken.column}
            </span>
          ) : null}
        </div>
      ) : null}

      {hasHiddenTokens ? (
        <div className="mt-2 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + TOKEN_BATCH_SIZE)}
            className="rounded-md border border-slate-700/70 bg-slate-800/30 px-2 py-1 text-[10px] text-slate-300 hover:border-slate-500/80"
          >
            Mostrar más ({filteredTokens.length - visibleCount} restantes)
          </button>
        </div>
      ) : null}
    </section>
  );
}
