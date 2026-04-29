import { LayoutDashboard, History, Settings } from "lucide-react";
import { NavLink } from "react-router-dom";

const navItems = [
  { to: "/", icon: LayoutDashboard, label: "Dashboard" },
  { to: "/history", icon: History, label: "Historial" },
  { to: "/settings", icon: Settings, label: "Configuración" },
] as const;

const AppBottomNav = () => {
  return (
    <nav
      className="flex shrink-0 items-stretch justify-around border-t border-border bg-sidebar/95 px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1 backdrop-blur-sm"
      aria-label="Navegación principal"
    >
      {navItems.map(({ to, icon: Icon, label }) => (
        <NavLink
          key={to}
          to={to}
          end={to === "/"}
          title={label}
          className={({ isActive }) =>
            `flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg py-2 text-[10px] font-medium transition-colors ${
              isActive
                ? "text-primary glow-primary"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            }`
          }
        >
          <Icon className="h-5 w-5 shrink-0" aria-hidden />
          <span className="truncate px-0.5 text-center leading-tight">{label}</span>
        </NavLink>
      ))}
    </nav>
  );
};

export default AppBottomNav;
