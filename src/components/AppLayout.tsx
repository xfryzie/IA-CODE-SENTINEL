import { Outlet } from "react-router-dom";
import AppBottomNav from "./AppBottomNav";

const AppLayout = () => {
  return (
    <div className="flex h-screen min-h-0 w-full max-w-full flex-col overflow-hidden bg-background">
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <Outlet />
      </main>
      <AppBottomNav />
    </div>
  );
};

export default AppLayout;
