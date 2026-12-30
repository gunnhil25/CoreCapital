import type { HouseholdEntryType } from "@/lib/store/types";

export interface SettlementMemberInput {
  id: string;
  name: string;
  color: string;
  isSelf: boolean;
  isActive: boolean;
}

export interface SettlementEntryInput {
  id: string;
  memberId: string;
  recipientMemberId?: string | null;
  entryType: HouseholdEntryType;
  amount: string | number;
  date: string;
  status: "active" | "reversed";
  categoryName?: string | null;
  categoryColor?: string | null;
}

export interface MemberSettlementSummary {
  memberId: string;
  memberName: string;
  color: string;
  isSelf: boolean;
  expensesPaid: number; // negative (<= 0)
  incomeReceived: number; // positive (>= 0)
  settlementsSent: number; // negative (<= 0)
  settlementsReceived: number; // positive (>= 0)
  netCashFlow: number; // expensesPaid + incomeReceived + settlementsSent + settlementsReceived
  targetShare: number; // householdNetCashFlow / activeMembers.length
  settlementDelta: number; // targetShare - netCashFlow (> 0 = gets back, < 0 = owes)
}

export interface SuggestedSettlementTransfer {
  fromMemberId: string;
  fromMemberName: string;
  toMemberId: string;
  toMemberName: string;
  amount: number; // positive dollar amount
}

export interface HouseholdSettlementResult {
  totalExpenses: number; // negative (<= 0)
  totalIncome: number; // positive (>= 0)
  householdNetCashFlow: number; // totalExpenses + totalIncome (excludes settlements)
  targetSharePerMember: number;
  memberSummaries: MemberSettlementSummary[];
  suggestedTransfers: SuggestedSettlementTransfer[];
  activeEntryCount: number;
}

export interface HouseholdCategorySlice {
  name: string;
  value: number; // positive magnitude for donut chart
  color: string;
  count: number;
}

export interface HouseholdMonthlyTrendPoint {
  monthKey: string;
  month: string;
  expenses: number; // positive magnitude for bar chart
  income: number; // positive magnitude for bar chart
  net: number; // income - expenses (signed CoreCapital net)
}

export interface HouseholdAnalyticsResult {
  expenseCategories: HouseholdCategorySlice[];
  incomeCategories: HouseholdCategorySlice[];
  monthlyTrend: HouseholdMonthlyTrendPoint[];
  totalExpenseMagnitude: number;
  totalIncomeMagnitude: number;
}

export interface MatchableHouseholdEntry {
  id: string;
  memberId: string;
  entryType: HouseholdEntryType;
  amount: string | number;
  date: string;
  description: string;
  linkedTransactionId?: string | null;
  status: "active" | "reversed";
}

export interface MatchableTransaction {
  id: string;
  accountId: string;
  accountName?: string;
  date: string;
  amount: string | number;
  cleanDescription: string;
  status: "pending" | "posted" | "reversed";
  isReversal: boolean;
}

export interface ParsedCoreNestBackup {
  members: string[];
  categories: Array<{ name: string; color: string; icon?: string }>;
  entries: Array<{
    date: string; // YYYY-MM-DD
    amount: number; // CoreCapital sign: negative = expense, positive = income
    entryType: "expense" | "income";
    payer: string;
    category: string;
    description: string;
    notes?: string;
  }>;
}

const FALLBACK_COLORS = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#0ea5e9",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
];

export function roundCents(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseAmount(value: string | number): number {
  const n = typeof value === "number" ? value : parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function diffDaysIso(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${dateB.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.round((a - b) / 86_400_000));
}

/**
 * Computes household settlement balances using CoreCapital's sign convention:
 * - Income is positive (+)
 * - Expense is negative (-)
 * - Settlement transfer is negative (-) for sender and positive (+) for recipient
 *
 * Example (2 members, You & Partner):
 * - You pay $1,000 rent (-1000) -> You net = -1000, household net = -1000, target = -500.
 *   Delta(You) = -500 - (-1000) = +500 (gets back $500).
 *   Delta(Partner) = -500 - 0 = -500 (owes $500).
 * - You receive $400 DHA RA (+400) -> You net = -600, household net = -600, target = -300.
 *   Delta(You) = -300 - (-600) = +300 (gets back $300).
 *   Delta(Partner) = -300 - 0 = -300 (owes $300).
 * - Partner sends settlement of $300 (-300 from Partner to You) ->
 *   Household net stays -600 (target -300).
 *   You net = -600 + 300 = -300 (delta = 0).
 *   Partner net = 0 - 300 = -300 (delta = 0). Settled up!
 */
export function calculateHouseholdSettlement(
  members: SettlementMemberInput[],
  entries: SettlementEntryInput[]
): HouseholdSettlementResult {
  const activeMembers = members.filter((m) => m.isActive);
  const activeEntries = entries.filter((e) => e.status === "active");

  let totalExpenses = 0;
  let totalIncome = 0;

  const memberStats = new Map<
    string,
    {
      expensesPaid: number;
      incomeReceived: number;
      settlementsSent: number;
      settlementsReceived: number;
    }
  >();

  for (const m of activeMembers) {
    memberStats.set(m.id, {
      expensesPaid: 0,
      incomeReceived: 0,
      settlementsSent: 0,
      settlementsReceived: 0,
    });
  }

  for (const e of activeEntries) {
    const amt = parseAmount(e.amount);
    if (amt === 0) continue;

    if (e.entryType === "expense") {
      const signed = amt > 0 ? -amt : amt;
      totalExpenses += signed;
      const stats = memberStats.get(e.memberId);
      if (stats) stats.expensesPaid += signed;
    } else if (e.entryType === "income") {
      const signed = amt < 0 ? Math.abs(amt) : amt;
      totalIncome += signed;
      const stats = memberStats.get(e.memberId);
      if (stats) stats.incomeReceived += signed;
    } else if (e.entryType === "settlement") {
      const signedOutflow = -Math.abs(amt);
      const payerStats = memberStats.get(e.memberId);
      if (payerStats) payerStats.settlementsSent += signedOutflow;
      if (e.recipientMemberId) {
        const recStats = memberStats.get(e.recipientMemberId);
        if (recStats) recStats.settlementsReceived += Math.abs(amt);
      }
    }
  }

  totalExpenses = roundCents(totalExpenses);
  totalIncome = roundCents(totalIncome);
  const householdNetCashFlow = roundCents(totalExpenses + totalIncome);
  const targetSharePerMember =
    activeMembers.length > 0 ? roundCents(householdNetCashFlow / activeMembers.length) : 0;

  const memberSummaries: MemberSettlementSummary[] = activeMembers.map((m) => {
    const stats = memberStats.get(m.id)!;
    const expensesPaid = roundCents(stats.expensesPaid);
    const incomeReceived = roundCents(stats.incomeReceived);
    const settlementsSent = roundCents(stats.settlementsSent);
    const settlementsReceived = roundCents(stats.settlementsReceived);
    const netCashFlow = roundCents(
      expensesPaid + incomeReceived + settlementsSent + settlementsReceived
    );
    const rawDelta = roundCents(targetSharePerMember - netCashFlow);
    const settlementDelta = Math.abs(rawDelta) <= 0.01 ? 0 : rawDelta;

    return {
      memberId: m.id,
      memberName: m.name,
      color: m.color,
      isSelf: m.isSelf,
      expensesPaid,
      incomeReceived,
      settlementsSent,
      settlementsReceived,
      netCashFlow,
      targetShare: targetSharePerMember,
      settlementDelta,
    };
  });

  // Greedy settlement matching between debtors (< 0) and creditors (> 0)
  const debtors = memberSummaries
    .filter((m) => m.settlementDelta < -0.01)
    .map((m) => ({ ...m, remaining: Math.abs(m.settlementDelta) }))
    .sort((a, b) => b.remaining - a.remaining);

  const creditors = memberSummaries
    .filter((m) => m.settlementDelta > 0.01)
    .map((m) => ({ ...m, remaining: m.settlementDelta }))
    .sort((a, b) => b.remaining - a.remaining);

  const suggestedTransfers: SuggestedSettlementTransfer[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const amount = roundCents(Math.min(debtor.remaining, creditor.remaining));
    if (amount > 0.01) {
      suggestedTransfers.push({
        fromMemberId: debtor.memberId,
        fromMemberName: debtor.memberName,
        toMemberId: creditor.memberId,
        toMemberName: creditor.memberName,
        amount,
      });
    }
    debtor.remaining = roundCents(debtor.remaining - amount);
    creditor.remaining = roundCents(creditor.remaining - amount);
    if (debtor.remaining <= 0.01) i++;
    if (creditor.remaining <= 0.01) j++;
  }

  return {
    totalExpenses,
    totalIncome,
    householdNetCashFlow,
    targetSharePerMember,
    memberSummaries,
    suggestedTransfers,
    activeEntryCount: activeEntries.length,
  };
}

export function buildHouseholdAnalytics(
  entries: SettlementEntryInput[]
): HouseholdAnalyticsResult {
  const activeEntries = entries.filter(
    (e) => e.status === "active" && e.entryType !== "settlement"
  );

  const expenseMap = new Map<string, HouseholdCategorySlice>();
  const incomeMap = new Map<string, HouseholdCategorySlice>();
  const monthMap = new Map<string, { expenses: number; income: number }>();

  let totalExpenseMagnitude = 0;
  let totalIncomeMagnitude = 0;

  for (const e of activeEntries) {
    const amt = parseAmount(e.amount);
    const catName = (e.categoryName || "Uncategorized").trim() || "Uncategorized";
    const monthKey = e.date.slice(0, 7);

    if (/^\d{4}-\d{2}$/.test(monthKey)) {
      const mBucket = monthMap.get(monthKey) || { expenses: 0, income: 0 };
      if (e.entryType === "expense") {
        mBucket.expenses += Math.abs(amt);
      } else if (e.entryType === "income") {
        mBucket.income += Math.abs(amt);
      }
      monthMap.set(monthKey, mBucket);
    }

    if (e.entryType === "expense") {
      const mag = Math.abs(amt);
      totalExpenseMagnitude += mag;
      const existing = expenseMap.get(catName);
      if (existing) {
        existing.value = roundCents(existing.value + mag);
        existing.count += 1;
      } else {
        expenseMap.set(catName, {
          name: catName,
          value: roundCents(mag),
          color:
            e.categoryColor || FALLBACK_COLORS[expenseMap.size % FALLBACK_COLORS.length],
          count: 1,
        });
      }
    } else if (e.entryType === "income") {
      const mag = Math.abs(amt);
      totalIncomeMagnitude += mag;
      const existing = incomeMap.get(catName);
      if (existing) {
        existing.value = roundCents(existing.value + mag);
        existing.count += 1;
      } else {
        incomeMap.set(catName, {
          name: catName,
          value: roundCents(mag),
          color: e.categoryColor || "#10b981",
          count: 1,
        });
      }
    }
  }

  // Build 6-month rolling window anchored on the latest entry month (or current month)
  const now = new Date();
  let anchorYear = now.getFullYear();
  let anchorMonth = now.getMonth();
  const sortedMonthKeys = Array.from(monthMap.keys()).sort();
  if (sortedMonthKeys.length > 0) {
    const latest = sortedMonthKeys[sortedMonthKeys.length - 1];
    const [yStr, mStr] = latest.split("-");
    const y = parseInt(yStr, 10);
    const m = parseInt(mStr, 10);
    if (Number.isFinite(y) && Number.isFinite(m)) {
      anchorYear = y;
      anchorMonth = m - 1;
    }
  }

  const monthlyTrend: HouseholdMonthlyTrendPoint[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(anchorYear, anchorMonth - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const bucket = monthMap.get(key) || { expenses: 0, income: 0 };
    const expenses = roundCents(bucket.expenses);
    const income = roundCents(bucket.income);
    const label = d.toLocaleDateString("en-AU", { month: "short", year: "2-digit" });
    monthlyTrend.push({
      monthKey: key,
      month: label,
      expenses,
      income,
      net: roundCents(income - expenses),
    });
  }

  return {
    expenseCategories: Array.from(expenseMap.values()).sort((a, b) => b.value - a.value),
    incomeCategories: Array.from(incomeMap.values()).sort((a, b) => b.value - a.value),
    monthlyTrend,
    totalExpenseMagnitude: roundCents(totalExpenseMagnitude),
    totalIncomeMagnitude: roundCents(totalIncomeMagnitude),
  };
}

/**
 * Finds unlinked active household entries matching a bank transaction's amount
 * within ±dayWindow calendar days (default 3 days) to prevent double-counting.
 */
export function findMatchingUnlinkedHouseholdEntries<T extends MatchableHouseholdEntry>(
  transaction: { date: string; amount: string | number },
  entries: T[],
  options?: { memberId?: string; dayWindow?: number }
): T[] {
  const txAmt = parseAmount(transaction.amount);
  const dayWindow = options?.dayWindow ?? 3;

  return entries
    .filter((e) => {
      if (e.status !== "active") return false;
      if (e.linkedTransactionId) return false;
      if (e.entryType === "settlement") return false;
      if (options?.memberId && e.memberId !== options.memberId) return false;
      const entryAmt = parseAmount(e.amount);
      if (Math.abs(entryAmt - txAmt) > 0.01) return false;
      return diffDaysIso(e.date, transaction.date) <= dayWindow;
    })
    .sort((a, b) => diffDaysIso(a.date, transaction.date) - diffDaysIso(b.date, transaction.date));
}

/**
 * Finds unlinked active CoreCapital bank transactions matching a prospective
 * household entry's signed amount within ±dayWindow calendar days.
 */
export function findMatchingUnlinkedTransactions<T extends MatchableTransaction>(
  candidate: { date: string; amount: string | number },
  transactions: T[],
  linkedTransactionIds: Set<string>,
  options?: { dayWindow?: number }
): T[] {
  const targetAmt = parseAmount(candidate.amount);
  const dayWindow = options?.dayWindow ?? 3;

  return transactions
    .filter((tx) => {
      if (tx.status !== "posted" || tx.isReversal) return false;
      if (linkedTransactionIds.has(tx.id)) return false;
      const txAmt = parseAmount(tx.amount);
      if (Math.abs(txAmt - targetAmt) > 0.01) return false;
      return diffDaysIso(tx.date, candidate.date) <= dayWindow;
    })
    .sort((a, b) => diffDaysIso(a.date, candidate.date) - diffDaysIso(b.date, candidate.date));
}

/**
 * Parses a CoreNest backup JSON (`corenest-v1` or legacy `{ members, categories, expenses }`)
 * and inverts CoreNest's legacy sign convention into CoreCapital's standard sign convention:
 * - CoreNest positive expense (+1000) -> CoreCapital negative expense (-1000)
 * - CoreNest negative income (-400 DHA RA) -> CoreCapital positive income (+400)
 */
export function parseCoreNestBackupJson(rawText: string): ParsedCoreNestBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON file. Please provide a valid CoreNest backup export.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("CoreNest backup must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  const rawMembers = Array.isArray(obj.members) ? obj.members : [];
  const rawCategories = Array.isArray(obj.categories) ? obj.categories : [];
  const rawExpenses = Array.isArray(obj.expenses) ? obj.expenses : [];

  if (rawMembers.length === 0 && rawExpenses.length === 0) {
    throw new Error("Backup contains no household members or transactions to import.");
  }

  const memberSet = new Set<string>();
  const members: string[] = [];
  for (const m of rawMembers) {
    const name = typeof m === "string" ? m.trim() : "";
    if (name && !memberSet.has(name.toLowerCase())) {
      memberSet.add(name.toLowerCase());
      members.push(name);
    }
  }

  const categories: ParsedCoreNestBackup["categories"] = [];
  for (const c of rawCategories) {
    if (c && typeof c === "object") {
      const rec = c as Record<string, unknown>;
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      if (name) {
        categories.push({
          name,
          color:
            typeof rec.color === "string" && rec.color.trim()
              ? rec.color.trim()
              : "#6366f1",
          icon: typeof rec.icon === "string" ? rec.icon.trim() : undefined,
        });
      }
    }
  }

  const entries: ParsedCoreNestBackup["entries"] = [];
  for (const item of rawExpenses) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const legacyAmount = Number(e.amount);
    if (!Number.isFinite(legacyAmount) || legacyAmount === 0) continue;

    // Sign inversion: CoreNest (+) expense -> CoreCapital (-) expense
    //                 CoreNest (-) income  -> CoreCapital (+) income
    const signedAmount = roundCents(-legacyAmount);
    const entryType: "expense" | "income" = signedAmount > 0 ? "income" : "expense";

    const payer = typeof e.payer === "string" && e.payer.trim() ? e.payer.trim() : "You";
    if (!memberSet.has(payer.toLowerCase())) {
      memberSet.add(payer.toLowerCase());
      members.push(payer);
    }

    const category =
      typeof e.category === "string" && e.category.trim() ? e.category.trim() : "Other";
    const description =
      typeof e.desc === "string" && e.desc.trim()
        ? e.desc.trim()
        : typeof e.description === "string" && e.description.trim()
          ? e.description.trim()
          : category;

    const rawDate = typeof e.date === "string" ? e.date.trim() : "";
    const dateMatch = rawDate.match(/^\d{4}-\d{2}-\d{2}/);
    const date = dateMatch ? dateMatch[0] : new Date().toISOString().slice(0, 10);

    const recorderNote =
      typeof e.created_by_name === "string" && e.created_by_name.trim()
        ? `Imported from CoreNest (recorded by ${e.created_by_name.trim()})`
        : "Imported from CoreNest";

    entries.push({
      date,
      amount: signedAmount,
      entryType,
      payer,
      category,
      description,
      notes: recorderNote,
    });
  }

  return { members, categories, entries };
}
