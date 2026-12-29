"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Receipt,
  PlusCircle,
  PieChart,
  WalletCards,
} from "lucide-react";
import { cn } from "@/lib/utils";

const mobileItems = [
  { name: "Overview", href: "/", icon: LayoutDashboard },
  { name: "Ledger", href: "/transactions", icon: Receipt },
  { name: "Add", href: "/transactions?action=new", icon: PlusCircle, isPrimary: true },
  { name: "Budgets", href: "/budgets", icon: PieChart },
  { name: "Accounts", href: "/accounts", icon: WalletCards },
];

export function MobileNav() {
  const pathname = usePathname();

  const handlePrimaryClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (pathname === "/transactions") {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("cc:open-new-transaction"));
    }
  };

  return (
    <nav
      aria-label="Mobile quick navigation"
      className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/80 pb-[max(0.35rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex items-center justify-around h-16 px-2">
        {mobileItems.map((item) => {
          const isActive = pathname === item.href && !item.isPrimary;
          const Icon = item.icon;

          if (item.isPrimary) {
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={handlePrimaryClick}
                className="flex flex-col items-center justify-center -mt-5"
              >
                <div className="h-12 w-12 rounded-full bg-gradient-to-tr from-indigo-500 to-emerald-500 text-white flex items-center justify-center shadow-lg shadow-indigo-500/25 active:scale-95 transition-transform">
                  <Icon className="h-6 w-6" />
                </div>
                <span className="text-[10px] font-medium mt-1 text-foreground">
                  {item.name}
                </span>
              </Link>
            );
          }

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex flex-col items-center justify-center py-1 px-3 rounded-lg transition-colors",
                isActive
                  ? "text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="h-5 w-5" />
              <span className="text-[10px] mt-1">{item.name}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
