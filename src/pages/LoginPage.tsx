import { type FormEvent, useCallback, useState } from "react";
import { Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useVSCodeApi, useVSCodeMessage } from "@/hooks/useVSCodeApi";
import { cn } from "@/lib/utils";

type AuthResultPayload = { ok: true; userId: number } | { ok: false; error?: string };

function isLoginResult(data: unknown): data is { type: "LOGIN_RESULT"; payload: AuthResultPayload } {
  if (typeof data !== "object" || data === null || (data as { type?: string }).type !== "LOGIN_RESULT") {
    return false;
  }
  const p = (data as { payload?: unknown }).payload;
  if (typeof p !== "object" || p === null) {
    return false;
  }
  const pl = p as { ok?: unknown; userId?: unknown };
  if (pl.ok === true) {
    return typeof pl.userId === "number" && Number.isFinite(pl.userId);
  }
  if (pl.ok === false) {
    return true;
  }
  return false;
}

function isRegisterResult(data: unknown): data is { type: "REGISTER_RESULT"; payload: AuthResultPayload } {
  if (typeof data !== "object" || data === null || (data as { type?: string }).type !== "REGISTER_RESULT") {
    return false;
  }
  const p = (data as { payload?: unknown }).payload;
  if (typeof p !== "object" || p === null) {
    return false;
  }
  const pl = p as { ok?: unknown; userId?: unknown };
  if (pl.ok === true) {
    return typeof pl.userId === "number" && Number.isFinite(pl.userId);
  }
  if (pl.ok === false) {
    return true;
  }
  return false;
}

export type LoginPageProps = {
  onAuthenticated?: (userId: number) => void;
};

/**
 * Pantalla de bloqueo: inicio de sesión o registro (`LOGIN_REQ` / `REGISTER_REQ`).
 */
export default function LoginPage({ onAuthenticated }: LoginPageProps) {
  const { postToExtension } = useVSCodeApi();
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [perfil, setPerfil] = useState("");
  const [pin, setPin] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  useVSCodeMessage(
    useCallback(
      (data: unknown) => {
        const applyAuthResult = (payload: AuthResultPayload, successCopy: string) => {
          setIsLoading(false);
          if (payload.ok === true) {
            setFeedback({ kind: "success", text: successCopy });
            onAuthenticated?.(payload.userId);
            return;
          }
          setFeedback({
            kind: "error",
            text: payload.error?.trim() ?? "Operación no completada.",
          });
        };

        if (isLoginResult(data)) {
          applyAuthResult(data.payload, "Acceso concedido.");
          return;
        }
        if (isRegisterResult(data)) {
          applyAuthResult(data.payload, "Perfil creado. Entrando…");
        }
      },
      [onAuthenticated]
    )
  );

  const handleLogin = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isLoading) {
      return;
    }
    setFeedback(null);
    setIsLoading(true);
    postToExtension({
      type: "LOGIN_REQ",
      payload: { perfil: perfil.trim(), pin },
    });
  };

  const handleRegister = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isLoading) {
      return;
    }
    setFeedback(null);
    setIsLoading(true);
    postToExtension({
      type: "REGISTER_REQ",
      payload: { perfil: perfil.trim(), pin },
    });
  };

  const onPinChange = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 4);
    setPin(digits);
  };

  return (
    <div
      className={cn(
        "relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden px-4",
        "bg-[#0d1117]",
        "before:pointer-events-none before:absolute before:inset-0 before:bg-[radial-gradient(ellipse_80%_50%_at_50%_-20%,hsl(185_80%_50%/0.12),transparent)]",
        "after:pointer-events-none after:absolute after:inset-0 after:bg-[linear-gradient(to_bottom,transparent_0%,hsl(220_20%_7%/0.85)_100%)]"
      )}
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage: `linear-gradient(hsl(210 15% 40%) 1px, transparent 1px),
            linear-gradient(90deg, hsl(210 15% 40%) 1px, transparent 1px)`,
          backgroundSize: "24px 24px",
        }}
      />

      <div className="relative z-10 w-full max-w-[400px]">
        <div
          className={cn(
            "rounded-xl border border-[#30363d] bg-[#161b22]/90 p-8 shadow-2xl backdrop-blur-sm",
            "ring-1 ring-white/[0.06]"
          )}
          style={{
            boxShadow:
              "0 0 0 1px hsl(210 15% 20% / 0.4), 0 24px 48px -12px hsl(0 0% 0% / 0.45), 0 0 80px -20px hsl(185 80% 45% / 0.12)",
          }}
        >
          <div className="mb-8 flex flex-col items-center gap-3 text-center">
            <div
              className={cn(
                "flex h-12 w-12 items-center justify-center rounded-lg",
                "border border-[#3794ff]/35 bg-[#1f6feb]/10",
                "text-[#3794ff]"
              )}
            >
              <Lock className="h-6 w-6" strokeWidth={1.75} aria-hidden />
            </div>
            <div>
              <h1
                className={cn(
                  "font-display text-2xl font-semibold tracking-tight",
                  "bg-gradient-to-br from-[#e6edf3] via-[#c9d1d9] to-[#8b949e] bg-clip-text text-transparent"
                )}
              >
                AI-Code Sentinel
              </h1>
              <p className="mt-1.5 text-sm text-[#8b949e]">
                {isRegisterMode ? "Crea un perfil local y un PIN de 4 dígitos" : "Inicia sesión para continuar"}
              </p>
            </div>
          </div>

          <form onSubmit={isRegisterMode ? handleRegister : handleLogin} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="sentinel-perfil" className="text-[13px] font-medium text-[#c9d1d9]">
                Nombre de Perfil
              </Label>
              <Input
                id="sentinel-perfil"
                name="perfil"
                autoComplete="username"
                value={perfil}
                onChange={(ev) => setPerfil(ev.target.value)}
                placeholder="Tu perfil"
                disabled={isLoading}
                className={cn(
                  "h-11 border-[#30363d] bg-[#0d1117] text-[#e6edf3] placeholder:text-[#6e7681]",
                  "focus-visible:border-[#1f6feb] focus-visible:ring-[#1f6feb]/40"
                )}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="sentinel-pin" className="text-[13px] font-medium text-[#c9d1d9]">
                PIN de seguridad
              </Label>
              <Input
                id="sentinel-pin"
                name="pin"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                autoComplete={isRegisterMode ? "new-password" : "current-password"}
                value={pin}
                onChange={(ev) => onPinChange(ev.target.value)}
                placeholder="••••"
                disabled={isLoading}
                className={cn(
                  "h-11 border-[#30363d] bg-[#0d1117] font-mono tracking-[0.35em] text-[#e6edf3] placeholder:tracking-normal placeholder:text-[#6e7681]",
                  "focus-visible:border-[#1f6feb] focus-visible:ring-[#1f6feb]/40"
                )}
              />
            </div>

            {feedback && (
              <p
                role="status"
                className={cn(
                  "text-center text-sm",
                  feedback.kind === "error" ? "text-[#f85149]" : "text-[#3fb950]"
                )}
              >
                {feedback.text}
              </p>
            )}

            <Button
              type="submit"
              disabled={isLoading || perfil.trim().length === 0 || pin.length !== 4}
              className={cn(
                "h-11 w-full font-medium",
                "bg-[#238636] text-white hover:bg-[#2ea043] focus-visible:ring-[#3fb950]/50",
                "disabled:opacity-60"
              )}
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {isRegisterMode ? "Registrando…" : "Comprobando…"}
                </>
              ) : isRegisterMode ? (
                "Registrar Perfil"
              ) : (
                "Acceder"
              )}
            </Button>
          </form>

          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs text-[#58a6ff] hover:text-[#79b8ff]"
              onClick={() => {
                setIsRegisterMode((v) => !v);
                setFeedback(null);
              }}
            >
              {isRegisterMode ? "Ya tengo un perfil, iniciar sesión" : "¿No tienes un perfil? Regístrate"}
            </Button>
          </div>
        </div>

        <p className="mt-6 text-center text-xs text-[#6e7681]">AI-Code Sentinel · VS Code</p>
      </div>
    </div>
  );
}
