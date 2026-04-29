import { useCallback, useEffect, useState } from "react";
import { Database, Loader2, LogOut, Trash2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ConfigDataPayload } from "@/types/webviewMessages";
import {
  isClearHistoryOkMessage,
  isConfigDataMessage,
  isProfileDataResponseMessage,
  useVSCodeApi,
  useVSCodeMessage,
} from "@/hooks/useVSCodeApi";

const SettingsPage = () => {
  const { postToExtension } = useVSCodeApi();
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<ConfigDataPayload | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [clearFeedback, setClearFeedback] = useState<string | null>(null);
  const [profileName, setProfileName] = useState("Cargando...");
  const [sessionUserId, setSessionUserId] = useState<number | null>(null);

  const onMessage = useCallback((data: unknown) => {
    if (isProfileDataResponseMessage(data)) {
      setProfileName(data.payload.nombrePerfil.trim() || "—");
      setSessionUserId(data.payload.userId);
      return;
    }
    if (isConfigDataMessage(data)) {
      setConfig(data.payload);
      setVoiceEnabled(data.payload.voiceEnabled);
      setLoading(false);
      return;
    }
    if (isClearHistoryOkMessage(data)) {
      console.log("[Sentinel UI] Response → CLEAR_HISTORY_OK recibido (flujo Request → DB → Response → UI)", data);
      const failed =
        "payload" in data &&
        data.payload &&
        typeof data.payload === "object" &&
        "ok" in data.payload &&
        data.payload.ok === false;
      if (failed && data.payload && typeof data.payload === "object" && "error" in data.payload) {
        const errMsg = typeof data.payload.error === "string" ? data.payload.error : String(data.payload.error);
        setLoading(false);
        setClearFeedback(`No se pudo borrar: ${errMsg}`);
        return;
      }
      setLoading(false);
      setClearFeedback("Historial borrado correctamente. La pestaña Historial se vacía al instante.");
      window.dispatchEvent(new Event("sentinel-history-cleared"));
      return;
    }
  }, []);

  useVSCodeMessage(onMessage);

  useEffect(() => {
    setLoading(true);
    setClearFeedback(null);
    setProfileName("Cargando...");
    setSessionUserId(null);
    postToExtension({ type: "GET_CONFIG_DATA" });
    postToExtension({ type: "GET_PROFILE_DATA_REQ" });
  }, [postToExtension]);

  const handleVoiceChange = (checked: boolean) => {
    setVoiceEnabled(checked);
    postToExtension({ type: "UPDATE_CONFIG_DATA", payload: { enabled: checked } });
    setConfig((prev) =>
      prev ? { ...prev, voiceEnabled: checked } : prev
    );
  };

  const handleClearHistory = () => {
    setLoading(true);
    postToExtension({ type: "CLEAR_HISTORY_REQ" });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden px-3 pb-3 pt-3">
      <div className="shrink-0 pb-1">
        <h1 className="text-base font-bold leading-tight tracking-tight text-foreground">
          <span className="text-primary text-glow-primary">Configuración</span>
        </h1>
        <p className="mt-0.5 text-[10px] font-mono text-muted-foreground">AI-Code Sentinel</p>
      </div>

      {loading && !config ? (
        <div
          className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card/50 px-4 py-10 text-center"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden />
          <p className="text-sm font-medium text-foreground">Cargando…</p>
        </div>
      ) : null}

      {config ? (
        <div className="flex flex-col gap-3">
          <section className="rounded-lg border border-border bg-card/50 p-3">
            <div className="mb-2 flex items-center gap-2">
              <User className="h-4 w-4 text-primary" aria-hidden />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Usuario</h2>
            </div>
            <p className="text-sm font-semibold text-foreground">{profileName}</p>
            <p className="mt-1 text-[10px] font-mono text-muted-foreground">
              Perfil local (id_usuario = {sessionUserId !== null ? sessionUserId : "—"})
            </p>
          </section>

          <section className="rounded-lg border border-border bg-card/50 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor="sentinel-voice" className="text-xs font-semibold text-foreground">
                  Voz de Sentinel
                </Label>
                <p className="text-[10px] leading-snug text-muted-foreground">
                  Sabina lee alertas nuevas cuando está activo. Se guarda en la base de datos.
                </p>
              </div>
              <Switch
                id="sentinel-voice"
                checked={voiceEnabled}
                onCheckedChange={handleVoiceChange}
                className="shrink-0"
              />
            </div>
          </section>

          <section className="rounded-lg border border-border bg-card/50 p-3">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Sistema</h2>
            <dl className="space-y-2 text-[11px]">
              <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-mono text-muted-foreground">Versión extensión</dt>
                <dd className="font-mono text-foreground">{config.extensionVersion}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="font-mono text-muted-foreground">sentinel.db</dt>
                <dd className="flex flex-col gap-1">
                  <span
                    className={`inline-flex w-fit items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                      config.dbStatus === "ok"
                        ? "border-success/40 bg-success/10 text-success"
                        : "border-destructive/40 bg-destructive/10 text-destructive"
                    }`}
                  >
                    {config.dbStatus === "ok" ? "Conectado" : "Error"}
                  </span>
                  {config.dbStatus === "ok" && config.dbPath ? (
                    <span className="break-all font-mono text-[10px] text-muted-foreground" title={config.dbPath}>
                      {config.dbPath}
                    </span>
                  ) : null}
                  {config.dbStatus === "error" && config.dbErrorMessage ? (
                    <span className="text-[10px] text-destructive">{config.dbErrorMessage}</span>
                  ) : null}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-lg border border-border bg-card/50 p-3">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Sesión</h2>
            <p className="mb-3 text-[10px] leading-relaxed text-muted-foreground">
              Cierra la sesión para iniciar con otro perfil y PIN. No borra el historial ni la base de datos.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full border-border/80 bg-background/50 text-foreground hover:bg-muted/50 sm:w-auto"
              onClick={() => postToExtension({ type: "LOGOUT_REQ" })}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden />
              Cerrar sesión
            </Button>
          </section>

          <section className="rounded-lg border border-destructive/25 bg-destructive/5 p-3">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-destructive">Zona peligrosa</h2>
            <p className="mb-3 text-[10px] leading-relaxed text-muted-foreground">
              Elimina todas las filas de <span className="font-mono text-foreground/90">Historial_Sugerencias</span>.
            </p>
            <button
              type="button"
              onClick={handleClearHistory}
              className="inline-flex items-center gap-2 rounded-md border border-destructive/50 bg-destructive/15 px-3 py-2 text-xs font-semibold text-destructive transition-colors hover:bg-destructive/25"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Limpiar historial
            </button>
            {clearFeedback ? (
              <p className="mt-2 text-[10px] text-muted-foreground" role="status">
                {clearFeedback}
              </p>
            ) : null}
          </section>
        </div>
      ) : !loading ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card/50 px-4 py-10 text-center">
          <Database className="h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="text-sm text-foreground">No se pudo cargar la configuración.</p>
        </div>
      ) : null}
    </div>
  );
};

export default SettingsPage;
