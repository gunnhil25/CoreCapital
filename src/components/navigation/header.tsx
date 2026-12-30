"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import {
  Plus,
  Calendar,
  Settings,
  LogOut,
  UserCheck,
  WifiOff,
  RefreshCw,
  Download,
  Menu,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalPortal } from "@/components/ui/modal-portal";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { useOfflineSync } from "@/components/pwa/offline-sync-provider";
import { clearOfflineClientData } from "@/lib/offline-sync";
import { navItems } from "@/components/navigation/sidebar";
import { logoutAction, SafeUser } from "@/actions/auth";
import { cn } from "@/lib/utils";

const ROUTE_TITLES: Record<string, string> = {
  "/": "Overview",
  "/accounts": "Accounts & Categories",
  "/transactions": "Transactions",
  "/household": "Household",
  "/ingest": "Import Statements",
  "/budgets": "Budgets",
  "/subscriptions": "Subscriptions",
  "/cash-flow": "Cash Flow",
  "/property-goals": "Property Goal",
  "/tax": "Tax Return (ATO)",
  "/rules": "Classification Rules",
  "/ra-calculator": "DHA Rent Allowance",
  "/settings": "Settings",
};

export function Header({ user }: { user: SafeUser }) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Zero-idle-CPU static date label (no 1Hz setInterval re-render loop)
  const dateLabel = useMemo(() => {
    try {
      return new Intl.DateTimeFormat("en-AU", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(new Date());
    } catch {
      return "";
    }
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileMenuOpen]);

  const {
    isOnline,
    outbox,
    isSyncing,
    canInstallPwa,
    isStandalonePwa,
    triggerInstallPwa,
    syncNow,
  } = useOfflineSync();

  const handleLogout = () => {
    startTransition(async () => {
      await clearOfflineClientData();
      await logoutAction();
      router.push("/login");
      router.refresh();
    });
  };

  const handleNewEntryClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (pathname === "/transactions") {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("cc:open-new-transaction"));
    }
  };

  const sectionTitle = ROUTE_TITLES[pathname] || "CoreCapital";

  return (
    <header className="h-16 border-b border-border/70 bg-card/85 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between sticky top-0 z-30">
      {/* Left: Mobile drawer button + branding OR Desktop context + static date */}
      <div className="flex items-center gap-3 min-w-0">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open navigation menu"
          className="lg:hidden h-9 w-9 text-muted-foreground hover:text-foreground shrink-0"
        >
          <Menu className="h-5 w-5" />
        </Button>

        <Link href="/" className="lg:hidden flex items-center gap-2 shrink-0">
          <div className="h-8 w-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-emerald-500 flex items-center justify-center text-white shadow-sm">
            <span className="font-extrabold text-sm leading-none">C</span>
          </div>
          <span className="font-extrabold text-base tracking-tight text-foreground">
            CoreCapital
          </span>
        </Link>

        <div className="hidden lg:flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold text-foreground truncate">
            {sectionTitle}
          </span>
          {dateLabel && (
            <span
              suppressHydrationWarning
              className="inline-flex items-center gap-1.5 h-7 text-xs text-muted-foreground bg-muted/60 border border-border/60 px-2.5 rounded-md tabular-nums"
            >
              <Calendar className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>{dateLabel}</span>
            </span>
          )}
        </div>
      </div>

      {/* Right: Sync warning (only when offline/queued), install, primary action, profile, logout */}
      <div className="flex items-center gap-2">
        {(!isOnline || outbox.length > 0) && (
          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={!isOnline || isSyncing}
            data-testid="sync-status-pill"
            className={cn(
              "inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium border transition-colors",
              !isOnline
                ? "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
            )}
            title={
              !isOnline
                ? "Offline mode — new entries are saved locally and sync when reconnected"
                : "Click to sync queued offline transactions"
            }
          >
            {!isOnline ? (
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <RefreshCw className={cn("h-3.5 w-3.5 shrink-0", isSyncing && "animate-spin")} />
            )}
            <span>
              {!isOnline
                ? outbox.length > 0
                  ? `Offline (${outbox.length} queued)`
                  : "Offline"
                : `Sync ${outbox.length}`}
            </span>
          </button>
        )}

        {canInstallPwa && !isStandalonePwa && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void triggerInstallPwa()}
            className="hidden md:inline-flex gap-1.5"
          >
            <Download className="h-3.5 w-3.5" />
            Install
          </Button>
        )}

        {pathname !== "/" && (
          <Button size="sm" asChild className="shadow-sm hidden sm:inline-flex">
            <Link href="/transactions?action=new" onClick={handleNewEntryClick}>
              <Plus className="h-4 w-4 mr-1" />
              New Entry
            </Link>
          </Button>
        )}

        <ThemeToggle variant="icon" className="lg:hidden" />

        <Link
          href="/settings"
          className="h-8 flex items-center gap-2 px-2.5 rounded-lg border border-border/70 bg-background/70 hover:bg-muted/60 transition-colors text-xs"
          title="Settings & User Management"
        >
          <UserCheck className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="hidden sm:inline font-medium max-w-[110px] truncate">
            {user.name}
          </span>
          <Settings className="h-3.5 w-3.5 text-muted-foreground lg:hidden" />
        </Link>

        <Button
          variant="ghost"
          size="icon"
          onClick={handleLogout}
          disabled={isPending}
          title="Sign Out"
          aria-label="Sign Out"
          className="h-8 w-8 text-muted-foreground hover:text-destructive"
        >
          <LogOut className="h-4 w-4" />
        </Button>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <ModalPortal>
        <div
          className="fixed inset-0 z-[60] lg:hidden bg-black/60 backdrop-blur-[2px] flex cc-animate-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="w-72 max-w-[85vw] h-full bg-card border-r shadow-2xl flex flex-col"
          >
            <div className="h-16 px-4 border-b flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-emerald-500 flex items-center justify-center text-white">
                  <span className="font-extrabold text-sm leading-none">C</span>
                </div>
                <span className="font-extrabold text-base tracking-tight text-foreground">
                  CoreCapital
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="h-8 w-8"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
              {navItems.map((section) => (
                <div key={section.title} className="space-y-1">
                  <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70 px-3">
                    {section.title}
                  </h4>
                  <div className="space-y-0.5">
                    {section.items.map((item) => {
                      const isActive = pathname === item.href;
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileMenuOpen(false)}
                          className={cn(
                            "flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors",
                            isActive
                              ? "bg-primary/10 text-primary font-semibold"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                          )}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span>{item.name}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 border-t bg-muted/20 shrink-0">
              <ThemeToggle variant="sidebar" />
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
    </header>
  );
}
