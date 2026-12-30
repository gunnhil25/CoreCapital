"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Receipt,
  UploadCloud,
  Repeat,
  TrendingUp,
  Home,
  Calculator,
  FileSpreadsheet,
  SlidersHorizontal,
  PieChart,
  Settings,
  Users,
  WalletCards,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import type { SafeUser } from "@/actions/auth";

export const navItems = [
  {
    title: "Overview",
    items: [
      { name: "Dashboard", href: "/", icon: LayoutDashboard },
      { name: "Accounts & Categories", href: "/accounts", icon: WalletCards },
      { name: "Transactions & Ledger", href: "/transactions", icon: Receipt },
      { name: "Household", href: "/household", icon: Users },
      { name: "Import Statements", href: "/ingest", icon: UploadCloud },
    ],
  },
  {
    title: "Planning",
    items: [
      { name: "Budgets & Caps", href: "/budgets", icon: PieChart },
      { name: "Subscriptions", href: "/subscriptions", icon: Repeat },
      { name: "Cash Flow", href: "/cash-flow", icon: TrendingUp },
      { name: "Property Goal", href: "/property-goals", icon: Home },
    ],
  },
  {
    title: "Tax & Automation",
    items: [
      { name: "Tax Return (ATO)", href: "/tax", icon: FileSpreadsheet },
      { name: "Classification Rules", href: "/rules", icon: SlidersHorizontal },
      { name: "DHA Rent Allowance", href: "/ra-calculator", icon: Calculator },
    ],
  },
  {
    title: "Workspace",
    items: [
      { name: "Settings & Users", href: "/settings", icon: Settings },
    ],
  },
];

export function Sidebar({ user }: { user: SafeUser }) {
  const pathname = usePathname();

  return (
    <aside className="hidden lg:flex w-64 flex-col border-r border-border/80 bg-card h-screen sticky top-0 shrink-0 select-none">
      {/* Brand Header */}
      <div className="h-16 shrink-0 flex items-center px-5 border-b border-border/70">
        <Link href="/" className="flex items-center gap-2.5 font-bold text-lg tracking-tight group">
          <div className="h-8 w-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-emerald-500 flex items-center justify-center text-white shadow-sm transition-transform duration-150 group-hover:scale-105">
            <span className="font-extrabold text-sm leading-none">C</span>
          </div>
          <span className="font-extrabold tracking-tight text-foreground">
            CoreCapital
          </span>
        </Link>
      </div>

      {/* Navigation Sections */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Primary navigation">
        {navItems.map((section) => (
          <div key={section.title} className="space-y-1">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 px-3 mb-1.5">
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
                    className={cn(
                      "relative flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-[transform,background-color,color,border-color] duration-150 active:scale-[0.98] group",
                      isActive
                        ? "bg-primary/10 text-primary font-semibold"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                    )}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-1 rounded-r-full bg-gradient-to-b from-indigo-500 to-emerald-500"
                      />
                    )}
                    <Icon
                      className={cn(
                        "h-4 w-4 shrink-0 transition-transform duration-150 group-hover:scale-105",
                        isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground"
                      )}
                    />
                    <span className="truncate">{item.name}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Theme Switcher & Compact Account Link */}
      <div className="p-3.5 border-t border-border/70 bg-muted/20 space-y-2.5 shrink-0">
        <ThemeToggle variant="sidebar" />
        <Link
          href="/settings"
          className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-2 hover:bg-muted/60 transition-colors"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold truncate">{user.name}</p>
            <p className="text-[11px] text-muted-foreground truncate">{user.email}</p>
          </div>
          <span className="text-[10px] font-medium uppercase px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
            {user.role}
          </span>
        </Link>
      </div>
    </aside>
  );
}
