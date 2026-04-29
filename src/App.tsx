import { useCallback, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Route, Routes } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useVSCodeApi, useVSCodeMessage } from "@/hooks/useVSCodeApi";
import AppLayout from "./components/AppLayout";
import Index from "./pages/Index";
import HistoryPage from "./pages/HistoryPage";
import LoginPage from "./pages/LoginPage";
import SettingsPage from "./pages/SettingsPage";
import NotFound from "./pages/NotFound";

const queryClient = new QueryClient();

function isSessionStatus(data: unknown): data is { type: "SESSION_STATUS"; payload: { activeUserId: number | null } } {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const o = data as { type?: string; payload?: unknown };
  if (o.type !== "SESSION_STATUS") {
    return false;
  }
  const p = o.payload;
  if (typeof p !== "object" || p === null) {
    return false;
  }
  const id = (p as { activeUserId?: unknown }).activeUserId;
  return id === null || (typeof id === "number" && Number.isFinite(id));
}

const App = () => {
  const { postToExtension } = useVSCodeApi();
  const [activeUser, setActiveUser] = useState<number | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);

  useEffect(() => {
    postToExtension({ type: "CHECK_SESSION_REQ" });
  }, [postToExtension]);

  useVSCodeMessage(
    useCallback((data: unknown) => {
      if (typeof data === "object" && data !== null && (data as { type?: string }).type === "LOGOUT_OK") {
        setActiveUser(null);
        return;
      }
      if (typeof data === "object" && data !== null && (data as { type?: string }).type === "REGISTER_RESULT") {
        const p = (data as { payload?: { ok?: boolean; userId?: number } }).payload;
        if (p && typeof p === "object" && p.ok === true && typeof p.userId === "number") {
          setActiveUser(p.userId);
        }
        return;
      }
      if (!isSessionStatus(data)) {
        return;
      }
      setActiveUser(data.payload.activeUserId);
      setSessionChecked(true);
    }, [])
  );

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        {!sessionChecked ? (
          <div className="min-h-screen w-full bg-background" aria-busy="true" aria-label="Comprobando sesión" />
        ) : activeUser === null ? (
          <LoginPage onAuthenticated={(userId) => setActiveUser(userId)} />
        ) : (
          <HashRouter>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="/" element={<Index />} />
                <Route path="/history" element={<HistoryPage />} />
                <Route path="/settings" element={<SettingsPage />} />
              </Route>
              <Route path="*" element={<NotFound />} />
            </Routes>
          </HashRouter>
        )}
      </TooltipProvider>
    </QueryClientProvider>
  );
};

export default App;
