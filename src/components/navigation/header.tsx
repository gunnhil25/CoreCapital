"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  Plus,
  Upload,
  Sparkles,
  Calendar,
  Clock,
  Settings,
  LogOut,
  UserCheck,
  Wifi,
  WifiOff,
  RefreshCw,
  Download,
  Menu,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { useOfflineSync } from "@/components/pwa/offline-sync-provider";
import { clearOfflineClientData } from "@/lib/offline-sync";
import { navItems } from "@/components/navigation/sidebar";
import { logoutAction, SafeUser } from "@/actions/auth";
import { cn } from "@/lib/utils";

export function Header({ user }: { user: SafeUser }) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const [now, setNow] = useState<Date | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);
  const {
    isOnline,
    outbox,
    isSyncing,
    canInstallPwa,
    isStandalonePwa,
    triggerInstallPwa,
    syncNow,
  } = useOfflineSync();

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const dateLabel = now
    ? new Intl.DateTimeFormat("en-AU", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(now)
    : "Loading date...";

  const timeLabel = now
    ? new Intl.DateTimeFormat("en-AU", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }).format(now)
    : "--:--:--";

  const handleLogout = () => {
    startTransition(async () => {
      await clearOfflineClientData();
      await logoutAction();
      router.push("/login");
      router.refresh();
    });
  };

  return (
    <header className="h-16 border-b bg-card/75 backdrop-blur-xl px-4 sm:px-6 flex items-center justify-between sticky top-0 z-40">
      {/* Mobile Branding / Desktop Breadcrumb */}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open navigation menu"
          className="lg:hidden h-8 w-8 text-muted-foreground hover:text-foreground"
        >
          <Menu className="h-5 w-5" />
        </Button>
        <div className="lg:hidden flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-[#6d5dfc] to-[#27c6a5] flex items-center justify-center text-white shadow-sm shadow-[#6d5dfc]/20">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="font-bold text-base bg-gradient-to-r from-[#6d5dfc] to-[#27c6a5] bg-clip-text text-transparent">
            CoreCapital
          </span>
        </div>
        <div className="hidden sm:flex items-center gap-2.5 h-8 text-xs text-muted-foreground font-mono tabular-nums bg-muted/60 border border-border/60 px-3 rounded-lg">
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>{dateLabel}</span>
          </span>
          <span className="h-3.5 w-px bg-border" aria-hidden="true" />
          <span className="inline-flex items-center gap-1.5 text-foreground/90">
            <Clock className="h-3.5 w-3.5 text-primary shrink-0" />
            <span suppressHydrationWarning>{timeLabel}</span>
          </span>
        </div>
      </div>

      {/* Global Action Bar & Profile Controls */}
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
                ? "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300"
                : "border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-300 hover:bg-sky-500/25"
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
                  : "Offline Mode"
                : `Sync ${outbox.length} queued`}
            </span>
          </button>
        )}

        {isOnline && outbox.length === 0 && (
          <span
            data-testid="online-indicator"
            className="hidden xl:inline-flex items-center gap-1 h-8 text-[11px] font-mono text-emerald-600 dark:text-emerald-400 px-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20"
          >
            <Wifi className="h-3 w-3" />
            Synced
          </span>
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
            Install App
          </Button>
        )}

        <Button variant="outline" size="sm" asChild className="hidden md:inline-flex">
          <Link href="/ingest">
            <Upload className="h-3.5 w-3.5 mr-1.5" />
            Import CSV
          </Link>
        </Button>
        <Button size="sm" asChild className="shadow-sm hidden sm:inline-flex">
          <Link href="/transactions?action=new">
            <Plus className="h-4 w-4 mr-1" />
            New Entry
          </Link>
        </Button>

        <div className="h-5 w-px bg-border mx-1 hidden sm:block" />

        <ThemeToggle variant="icon" className="lg:hidden" />

        <Link
          href="/settings"
          className="h-8 flex items-center gap-2 px-3 rounded-lg border bg-background/60 hover:bg-muted/60 transition-colors text-xs"
          title="Settings & User Management"
        >
          <UserCheck className="h-3.5 w-3.5 text-sky-500 shrink-0" />
          <span className="hidden sm:inline font-medium max-w-[110px] truncate">
            {user.name}
          </span>
          <Badge
            variant={user.role === "admin" ? "info" : "outline"}
            className="text-[10px] px-2 py-0.5 font-mono uppercase hidden md:inline-flex"
          >
            {user.role}
          </Badge>
          <Settings className="h-3.5 w-3.5 text-muted-foreground ml-0.5 lg:hidden" />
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
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/60 backdrop-blur-sm flex cc-animate-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="w-72 max-w-[85vw] h-full bg-card border-r shadow-2xl flex flex-col">
            <div className="h-16 px-4 border-b flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-[#6d5dfc] to-[#27c6a5] flex items-center justify-center text-white">
                  <Sparkles className="h-4 w-4" />
                </div>
                <span className="font-bold text-base bg-gradient-to-r from-[#6d5dfc] to-[#27c6a5] bg-clip-text text-transparent">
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
                  <h4 className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/70 px-3">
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
                              ? "bg-primary/10 text-primary border border-primary/20 font-semibold"
                              : "border border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/60"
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
      )}
    </header>
  );
}
