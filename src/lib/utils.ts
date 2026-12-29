import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function generateId(): string {
  if (typeof globalThis !== "undefined" && globalThis.crypto) {
    if (typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function formatCurrency(amount: number | string | null | undefined, currency: string = "AUD"): string {
  if (amount === null || amount === undefined) return "$0.00";
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  if (isNaN(num)) return "$0.00";
  
  return new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function getLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatDate(dateString: string | Date | null | undefined): string {
  if (!dateString) return "";
  let d: Date;
  if (typeof dateString === "string") {
    const match = dateString.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const y = Number.parseInt(match[1], 10);
      const m = Number.parseInt(match[2], 10);
      const day = Number.parseInt(match[3], 10);
      d = new Date(y, m - 1, day);
    } else {
      d = new Date(dateString);
    }
  } else {
    d = dateString;
  }
  if (isNaN(d.getTime())) return String(dateString);
  return new Intl.DateTimeFormat("en-AU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export interface NetWorthSummary {
  liquidAssets: number;
  investmentAssets: number;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  activeCount: number;
}

const LIQUID_TYPES = new Set(["checking", "savings", "offset"]);
const INVEST_TYPES = new Set(["investment", "superannuation"]);
const DEBT_TYPES = new Set(["credit_card", "loan"]);

/**
 * Computes Assets, Liabilities, and Net Worth across active accounts.
 * Negative balances on credit_card/loan accounts represent debt owed.
 */
export function summarizeAccountNetWorth(
  accounts: Array<{ accountType: string; currentBalance: string | number; isActive?: boolean }>
): NetWorthSummary {
  let liquidAssets = 0;
  let investmentAssets = 0;
  let totalLiabilities = 0;
  let activeCount = 0;

  for (const acc of accounts) {
    if (acc.isActive === false) continue;
    activeCount += 1;
    const bal =
      typeof acc.currentBalance === "number"
        ? acc.currentBalance
        : parseFloat(acc.currentBalance) || 0;

    if (LIQUID_TYPES.has(acc.accountType)) {
      if (bal >= 0) liquidAssets += bal;
      else totalLiabilities += Math.abs(bal);
    } else if (INVEST_TYPES.has(acc.accountType)) {
      if (bal >= 0) investmentAssets += bal;
      else totalLiabilities += Math.abs(bal);
    } else if (DEBT_TYPES.has(acc.accountType)) {
      if (bal < 0) totalLiabilities += Math.abs(bal);
      else liquidAssets += bal;
    } else {
      if (bal >= 0) liquidAssets += bal;
      else totalLiabilities += Math.abs(bal);
    }
  }

  liquidAssets = Math.round(liquidAssets * 100) / 100;
  investmentAssets = Math.round(investmentAssets * 100) / 100;
  totalLiabilities = Math.round(totalLiabilities * 100) / 100;
  const totalAssets = Math.round((liquidAssets + investmentAssets) * 100) / 100;
  const netWorth = Math.round((totalAssets - totalLiabilities) * 100) / 100;

  return {
    liquidAssets,
    investmentAssets,
    totalAssets,
    totalLiabilities,
    netWorth,
    activeCount,
  };
}
