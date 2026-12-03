import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Sidebar, SidebarFooter, SidebarNav, Brand } from "./sidebar";
import { Topbar } from "./topbar";
import { MobileTabBar } from "./mobile-tab-bar";
import { findNavItem } from "./nav-items";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TransactionDialog } from "@/components/transactions/transaction-dialog";
import { OnboardingDialog } from "@/components/onboarding/onboarding-dialog";
import { useUIStore } from "@/state/ui";

export function AppShell() {
  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const setSidebarOpen = useUIStore((s) => s.setSidebarOpen);
  const [addOpen, setAddOpen] = useState(false);
  const location = useLocation();
  const current = findNavItem(location.pathname);
  const routeLabel =
    current?.label ??
    (location.pathname === "/reports" ? "Reports" : "Page not found");

  useEffect(() => {
    document.title = `${routeLabel} · budgIT`;
  }, [routeLabel]);

  return (
    <div className="flex min-h-dvh bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-lg"
      >
        Skip to main content
      </a>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {routeLabel}
      </span>

      <Sidebar />

      <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <SheetContent side="left" aria-describedby={undefined}>
          <div className="border-b border-sidebar-border px-4 py-4">
            <Brand />
            <SheetTitle className="sr-only">Navigation</SheetTitle>
          </div>
          <SidebarNav onNavigate={() => setSidebarOpen(false)} />
          <SidebarFooter />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onAddTransaction={() => setAddOpen(true)} />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 px-3 py-4 pb-24 outline-none sm:px-4 sm:py-5 lg:px-6 lg:pb-8"
        >
          <Outlet />
        </main>
        <MobileTabBar />
      </div>

      <TransactionDialog open={addOpen} onOpenChange={setAddOpen} />
      <OnboardingDialog />
    </div>
  );
}
