import crypto from "crypto";
import { and, asc, eq, gte, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  budgets,
  cashFlowScheduledItems,
  categories,
  fhssContributions,
  ledgerEntries,
  propertyGoals,
  subscriptions,
  transactions,
} from "@/db/schema";
import {
  calculateAnnualizedSubscriptionCost,
  calculateStampDuty,
  isAustralianStateCode,
  type DhoasConfigMode,
  type PropertyLocationCode,
} from "../australian-finance";
import type { RawBudgetBackupRecord } from "../backup-engine";
import { getAccounts, getCategories } from "./accounts-categories-repo";
import { isDbReady } from "./db-lifecycle";
import {
  DEMO_BUDGET_BASELINES_BY_SLUG,
  clampBudgetThreshold,
  formatLocalIsoDate,
  inMemoryAccounts,
  inMemoryBudgetConfigs,
  inMemoryCashFlowItems,
  inMemoryCategories,
  inMemoryFhssContributions,
  inMemoryGoalConfigs,
  inMemorySubscriptions,
  inMemoryTransactions,
  type InMemoryBudgetConfig,
} from "./memory";
import {
  toUuid,
  type BudgetItem,
  type BudgetPeriodWindow,
  type BudgetQueryOptions,
  type CashFlowFrequency,
  type CashFlowScheduledItemRecord,
  type FhssContributionRecord,
  type PropertyGoalConfig,
  type SubscriptionItem,
} from "./types";
import { resolveActiveUserId } from "./users-repo";

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function parseLocalDate(referenceDateIso?: string): Date {
  if (referenceDateIso && /^\d{4}-\d{2}-\d{2}$/.test(referenceDateIso)) {
    const [y, m, d] = referenceDateIso.split("-").map((n) => Number.parseInt(n, 10));
    if (y >= 1970 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return new Date(y, m - 1, d);
    }
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Computes inclusive local ISO-date bounds for a budget period containing the reference date.
 * Weeks follow ISO Monday-Sunday boundaries.
 */
export function getBudgetPeriodDateWindow(
  period: "monthly" | "weekly" | "yearly",
  referenceDateIso?: string
): BudgetPeriodWindow {
  const ref = parseLocalDate(referenceDateIso);

  if (period === "weekly") {
    const dayOfWeek = (ref.getDay() + 6) % 7; // Monday = 0, Sunday = 6
    const monday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - dayOfWeek);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return {
      startDate: formatLocalIsoDate(monday),
      endDate: formatLocalIsoDate(sunday),
      label: `Week of ${monday.getDate()} ${SHORT_MONTHS[monday.getMonth()]} ${monday.getFullYear()}`,
    };
  }

  if (period === "yearly") {
    const year = ref.getFullYear();
    return {
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      label: `${year}`,
    };
  }

  const start = new Date(ref.getFullYear(), ref.getMonth(), 1);
  const end = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
  return {
    startDate: formatLocalIsoDate(start),
    endDate: formatLocalIsoDate(end),
    label: `${SHORT_MONTHS[ref.getMonth()]} ${ref.getFullYear()}`,
  };
}

/**
 * Aggregates net debit spend per category UUID directly in PostgreSQL SQL (GROUP BY)
 * or in memory, avoiding full-ledger row loads when evaluating budgets.
 */
async function getCategoryNetDebitTotals(params: {
  userId: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<Map<string, number>> {
  const totals = new Map<string, number>();

  if (await isDbReady()) {
    const dbUserId = toUuid(params.userId);
    const conditions: SQL[] = [
      eq(transactions.userId, dbUserId),
      eq(transactions.status, "posted"),
      eq(transactions.isReversal, false),
      isNotNull(ledgerEntries.categoryId),
    ];
    if (params.dateFrom) {
      conditions.push(gte(transactions.date, params.dateFrom));
    }
    if (params.dateTo) {
      conditions.push(lte(transactions.date, params.dateTo));
    }

    const rows = await db
      .select({
        categoryId: ledgerEntries.categoryId,
        netDebit: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.entryType} = 'debit' THEN ${ledgerEntries.amount}::numeric WHEN ${ledgerEntries.entryType} = 'credit' THEN -(${ledgerEntries.amount}::numeric) ELSE 0 END), 0)::text`,
      })
      .from(ledgerEntries)
      .innerJoin(transactions, eq(ledgerEntries.transactionId, transactions.id))
      .innerJoin(categories, eq(ledgerEntries.categoryId, categories.id))
      .where(
        and(
          ...conditions,
          sql`${categories.type} NOT IN ('transfer', 'income')`
        )
      )
      .groupBy(ledgerEntries.categoryId);

    for (const r of rows) {
      if (!r.categoryId) continue;
      totals.set(toUuid(r.categoryId), parseFloat(r.netDebit) || 0);
    }
    return totals;
  }

  const userCatTypeMap = new Map(
    inMemoryCategories
      .filter((c) => c.userId === params.userId)
      .map((c) => [toUuid(c.id), c.type])
  );

  for (const tx of inMemoryTransactions) {
    if (tx.userId !== params.userId) continue;
    if (tx.status !== "posted" || tx.isReversal) continue;
    if (params.dateFrom && tx.date < params.dateFrom) continue;
    if (params.dateTo && tx.date > params.dateTo) continue;

    for (const entry of tx.ledgerEntries) {
      if (!entry.categoryId) continue;
      const catKey = toUuid(entry.categoryId);
      const catType = userCatTypeMap.get(catKey);
      if (catType === "transfer" || catType === "income") continue;
      const amt = parseFloat(entry.amount) || 0;
      const delta =
        entry.entryType === "debit"
          ? amt
          : entry.entryType === "credit"
          ? -amt
          : 0;
      if (delta !== 0) {
        totals.set(catKey, (totals.get(catKey) ?? 0) + delta);
      }
    }
  }

  return totals;
}

function buildBudgetItemFromTotals(
  cfg: {
    id: string;
    categoryId: string;
    categoryName: string;
    categorySlug: string;
    categoryColor: string;
    parentCategoryId?: string | null;
    parentCategoryName?: string | null;
    alertThresholdPct?: number;
    period: "monthly" | "weekly" | "yearly";
    allocatedAmount: number;
    startDate: string;
  },
  categoryTotals: Map<string, number>,
  matchingCategoryIds?: Set<string>,
  window?: BudgetPeriodWindow
): BudgetItem {
  const includeDemoBaseline =
    cfg.id.startsWith("bud-") &&
    cfg.startDate === "2026-10-01" &&
    !cfg.parentCategoryId &&
    (!window || ("2026-10-01" >= window.startDate && "2026-10-01" <= window.endDate));
  const baseline = includeDemoBaseline
    ? DEMO_BUDGET_BASELINES_BY_SLUG[cfg.categorySlug] ?? 0
    : 0;

  const matchSet = matchingCategoryIds || new Set([toUuid(cfg.categoryId)]);
  const alertThresholdPct = clampBudgetThreshold(cfg.alertThresholdPct);

  let ledgerNet = 0;
  for (const catUuid of matchSet) {
    ledgerNet += categoryTotals.get(catUuid) ?? 0;
  }

  const spentAmount = Math.max(0, Math.round((baseline + ledgerNet) * 100) / 100);
  const remainingAmount = Math.round((cfg.allocatedAmount - spentAmount) * 100) / 100;
  const percentageSpent =
    cfg.allocatedAmount > 0
      ? Math.round((spentAmount / cfg.allocatedAmount) * 1000) / 10
      : 0;

  let status: "normal" | "warning" | "overrun" = "normal";
  if (percentageSpent > 100) {
    status = "overrun";
  } else if (percentageSpent >= alertThresholdPct) {
    status = "warning";
  }

  return {
    id: cfg.id,
    categoryId: cfg.categoryId,
    categoryName: cfg.categoryName,
    categoryColor: cfg.categoryColor,
    parentCategoryId: cfg.parentCategoryId ?? null,
    parentCategoryName: cfg.parentCategoryName ?? null,
    alertThresholdPct,
    period: cfg.period,
    allocatedAmount: cfg.allocatedAmount,
    spentAmount,
    remainingAmount,
    percentageSpent,
    status,
  };
}

export async function getRawBudgetConfigs(
  explicitUserId?: string
): Promise<RawBudgetBackupRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];

  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const [budgetRows, catRows] = await Promise.all([
      db.select().from(budgets).where(eq(budgets.userId, dbUserId)),
      db.select().from(categories).where(eq(categories.userId, dbUserId)),
    ]);
    const catMap = new Map(catRows.map((c) => [c.id, c]));
    return budgetRows.map((b) => {
      const cat = catMap.get(b.categoryId);
      return {
        id: b.id,
        userId: b.userId,
        categoryId: b.categoryId,
        categoryName: cat?.name || "Category",
        categorySlug: cat?.slug || "",
        categoryColor: cat?.color || "#0ea5e9",
        period: (b.period as "monthly" | "weekly" | "yearly") || "monthly",
        allocatedAmount: parseFloat(b.amount) || 0,
        alertThresholdPct: b.alertThresholdPct ?? 80,
        startDate: b.startDate,
      };
    });
  }

  return inMemoryBudgetConfigs
    .filter((b) => b.userId === userId)
    .map((b) => ({ ...b }));
}

export async function getSubscriptions(
  explicitUserId?: string
): Promise<SubscriptionItem[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const [subRows, catRows] = await Promise.all([
      db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, dbUserId))
        .orderBy(asc(subscriptions.name)),
      db.select().from(categories).where(eq(categories.userId, dbUserId)),
    ]);
    const catMap = new Map(catRows.map((c) => [c.id, c]));

    return subRows.map((s) => {
      const cat = s.categoryId ? catMap.get(s.categoryId) : undefined;
      return {
        id: s.id,
        userId: s.userId,
        name: s.name,
        merchant: s.merchant || undefined,
        amount: parseFloat(s.amount),
        billingCycle: s.billingCycle as SubscriptionItem["billingCycle"],
        annualizedAmount: parseFloat(s.annualizedAmount),
        startDate: s.startDate,
        nextBillingDate: s.nextBillingDate,
        categoryId: s.categoryId || undefined,
        categoryName: cat?.name || "Subscriptions & SaaS",
        categoryColor: cat?.color || "#ec4899",
        isActive: s.isActive,
        notes: s.notes || undefined,
      };
    });
  }
  return inMemorySubscriptions
    .filter((s) => s.userId === userId)
    .map((s) => ({ ...s }));
}

export async function getPropertyGoalConfig(
  explicitUserId?: string
): Promise<PropertyGoalConfig | null> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return null;

  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(propertyGoals)
      .where(eq(propertyGoals.userId, toUuid(userId)))
      .limit(1);
    if (rows.length === 0) return null;

    const g = rows[0];
    const rawLoc = g.locationCode || "";
    const locationCode: PropertyLocationCode =
      rawLoc === "CUSTOM"
        ? "CUSTOM"
        : isAustralianStateCode(rawLoc)
        ? rawLoc
        : g.targetCity === "Melbourne"
        ? "VIC"
        : "SA";
    const targetDate = g.targetDate || `${g.targetYear || 2029}-07-01`;
    const targetYear =
      g.targetYear || parseInt(targetDate.slice(0, 4), 10) || new Date().getFullYear() + 3;
    const validDhoasModes: DhoasConfigMode[] = ["auto", "tier1", "tier2", "tier3", "custom"];
    const dhoasMode: DhoasConfigMode = validDhoasModes.includes(g.dhoasMode as DhoasConfigMode)
      ? (g.dhoasMode as DhoasConfigMode)
      : "auto";

    return {
      userId,
      goalName: g.goalName || "Mortgage Deposit Goal",
      targetDate,
      targetYear,
      locationCode,
      targetCity: g.targetCity || (locationCode === "CUSTOM" ? "Custom Location" : "Adelaide"),
      customLocationName: g.customLocationName ?? null,
      isFirstHomeBuyer: g.isFirstHomeBuyer ?? true,
      targetPrice: parseFloat(g.targetPropertyPrice) || 0,
      depositPct: parseFloat(g.targetDepositPct) || 0,
      customStampDuty: g.customStampDuty !== null ? parseFloat(g.customStampDuty) : null,
      conveyancingFees: parseFloat(g.estimatedConveyancingAndFees) || 0,
      estimatedLmi: parseFloat(g.estimatedLmi) || 0,
      useLiveLiquidSavings: g.useLiveLiquidSavings ?? true,
      currentSavingsAllocated: parseFloat(g.currentSavingsAllocated) || 0,
      monthlySavingsPace: parseFloat(g.monthlySavingsContribution) || 0,
      useFhss: g.useFhss ?? false,
      fhssMarginalTaxRatePct: parseFloat(g.fhssMarginalTaxRatePct) || 32.5,
      useDhoas: g.useDhoas ?? false,
      dhoasMode,
      dhoasEnlistmentDate: g.dhoasEnlistmentDate || "2021-03-01",
      dhoasServiceType: g.dhoasServiceType === "reserve" ? "reserve" : "permanent",
      dhoasMonthlySubsidy:
        g.dhoasMonthlySubsidy !== null ? parseFloat(g.dhoasMonthlySubsidy) : null,
      dhoasLoanCap: g.dhoasLoanCap !== null ? parseFloat(g.dhoasLoanCap) : null,
      dhoasLumpSumAmount: parseFloat(g.dhoasLumpSumAmount) || 0,
      notes: g.notes ?? null,
    };
  }

  const existing = inMemoryGoalConfigs.get(userId);
  return existing ? { ...existing } : null;
}

export async function savePropertyGoalConfig(
  input: Omit<PropertyGoalConfig, "userId">,
  explicitUserId?: string
): Promise<PropertyGoalConfig> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) {
    throw new Error("Authentication required.");
  }

  const saved: PropertyGoalConfig = {
    ...input,
    userId,
  };

  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const stampDuty = calculateStampDuty(
      input.locationCode,
      input.targetPrice,
      input.isFirstHomeBuyer,
      input.customStampDuty
    );
    const depositAmount = (input.targetPrice * input.depositPct) / 100;

    const values = {
      goalName: input.goalName,
      targetDate: input.targetDate,
      targetYear: input.targetYear,
      locationCode: input.locationCode,
      targetCity: input.targetCity,
      customLocationName: input.customLocationName ?? null,
      isFirstHomeBuyer: input.isFirstHomeBuyer,
      targetPropertyPrice: input.targetPrice.toFixed(2),
      targetDepositPct: input.depositPct.toFixed(2),
      targetDepositAmount: depositAmount.toFixed(2),
      estimatedStampDuty: stampDuty.toFixed(2),
      customStampDuty:
        input.customStampDuty !== null ? input.customStampDuty.toFixed(2) : null,
      estimatedLmi: input.estimatedLmi.toFixed(2),
      estimatedConveyancingAndFees: input.conveyancingFees.toFixed(2),
      useLiveLiquidSavings: input.useLiveLiquidSavings,
      currentSavingsAllocated: input.currentSavingsAllocated.toFixed(2),
      monthlySavingsContribution: input.monthlySavingsPace.toFixed(2),
      useFhss: input.useFhss,
      fhssMarginalTaxRatePct: input.fhssMarginalTaxRatePct.toFixed(2),
      useDhoas: input.useDhoas,
      dhoasMode: input.dhoasMode,
      dhoasEnlistmentDate: input.dhoasEnlistmentDate || null,
      dhoasServiceType: input.dhoasServiceType,
      dhoasMonthlySubsidy:
        input.dhoasMonthlySubsidy !== null ? input.dhoasMonthlySubsidy.toFixed(2) : null,
      dhoasLoanCap: input.dhoasLoanCap !== null ? input.dhoasLoanCap.toFixed(2) : null,
      dhoasLumpSumAmount: input.dhoasLumpSumAmount.toFixed(2),
      notes: input.notes ?? null,
      updatedAt: new Date(),
    };

    const existingRows = await db
      .select({ id: propertyGoals.id })
      .from(propertyGoals)
      .where(eq(propertyGoals.userId, dbUserId))
      .limit(1);

    if (existingRows.length > 0) {
      await db
        .update(propertyGoals)
        .set(values)
        .where(eq(propertyGoals.userId, dbUserId));
    } else {
      await db.insert(propertyGoals).values({
        id: crypto.randomUUID(),
        userId: dbUserId,
        ...values,
      });
    }
    return saved;
  }

  inMemoryGoalConfigs.set(userId, saved);
  return { ...saved };
}

export async function getFhssContributions(
  explicitUserId?: string
): Promise<FhssContributionRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(fhssContributions)
      .where(eq(fhssContributions.userId, toUuid(userId)))
      .orderBy(asc(fhssContributions.contributionDate));
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      amount: parseFloat(r.amount),
      contributionType: r.contributionType as "concessional" | "non_concessional",
      date: r.contributionDate,
      financialYear: r.financialYear,
      fundName: r.superFundName,
      bpayRef: r.bpayReference || undefined,
    }));
  }
  return inMemoryFhssContributions
    .filter((c) => c.userId === userId)
    .map((c) => ({ ...c }));
}

export async function getCashFlowScheduledItems(
  explicitUserId?: string
): Promise<CashFlowScheduledItemRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];

  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const [rows, accountRows] = await Promise.all([
      db
        .select()
        .from(cashFlowScheduledItems)
        .where(eq(cashFlowScheduledItems.userId, dbUserId))
        .orderBy(asc(cashFlowScheduledItems.nextOccurrenceDate)),
      db.select().from(accounts).where(eq(accounts.userId, dbUserId)),
    ]);
    const accMap = new Map(accountRows.map((a) => [a.id, a.name]));

    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      accountId: r.accountId,
      accountName: accMap.get(r.accountId) || "Account",
      name: r.name,
      type: r.type === "income" ? "income" : "expense",
      amount: parseFloat(r.amount) || 0,
      frequency: r.frequency as CashFlowFrequency,
      startDate: r.startDate,
      endDate: r.endDate ?? null,
      nextOccurrenceDate: r.nextOccurrenceDate,
      isActive: r.isActive,
    }));
  }

  const userAccounts = inMemoryAccounts.filter((a) => a.userId === userId);
  const accMap = new Map(userAccounts.map((a) => [a.id, a.name]));
  return inMemoryCashFlowItems
    .filter((item) => item.userId === userId)
    .sort((a, b) => a.nextOccurrenceDate.localeCompare(b.nextOccurrenceDate))
    .map((item) => ({
      ...item,
      accountName: accMap.get(item.accountId) || item.accountName || "Account",
    }));
}

export const budgetsPlanningRepo = {
  getRawBudgetConfigs,

  getBudgets: async (
    explicitUserId?: string,
    options?: BudgetQueryOptions
  ): Promise<BudgetItem[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];

    const scope = options?.scope ?? "all";
    const isWindowed = scope === "current_period";

    const loadTotalsByPeriod = async (
      periods: Array<"monthly" | "weekly" | "yearly">
    ): Promise<{
      allTotals?: Map<string, number>;
      periodTotals: Map<
        "monthly" | "weekly" | "yearly",
        { window: BudgetPeriodWindow; totals: Map<string, number> }
      >;
    }> => {
      const periodTotals = new Map<
        "monthly" | "weekly" | "yearly",
        { window: BudgetPeriodWindow; totals: Map<string, number> }
      >();

      if (!isWindowed) {
        const allTotals = await getCategoryNetDebitTotals({ userId });
        return { allTotals, periodTotals };
      }

      const uniquePeriods = Array.from(new Set(periods));
      await Promise.all(
        uniquePeriods.map(async (p) => {
          const window = getBudgetPeriodDateWindow(p, options?.referenceDate);
          const totals = await getCategoryNetDebitTotals({
            userId,
            dateFrom: window.startDate,
            dateTo: window.endDate,
          });
          periodTotals.set(p, { window, totals });
        })
      );

      return { periodTotals };
    };

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const [budgetRows, categoryRows] = await Promise.all([
        db.select().from(budgets).where(eq(budgets.userId, dbUserId)),
        db.select().from(categories).where(eq(categories.userId, dbUserId)),
      ]);

      const periods = budgetRows.map(
        (b) => (b.period as "monthly" | "weekly" | "yearly") || "monthly"
      );
      const { allTotals, periodTotals } = await loadTotalsByPeriod(periods);

      const catMap = new Map(categoryRows.map((c) => [c.id, c]));
      const childrenByParent = new Map<string, string[]>();
      for (const c of categoryRows) {
        if (c.parentId) {
          const list = childrenByParent.get(c.parentId) || [];
          list.push(toUuid(c.id));
          childrenByParent.set(c.parentId, list);
        }
      }

      return budgetRows.map((b) => {
        const period = (b.period as "monthly" | "weekly" | "yearly") || "monthly";
        const cat = catMap.get(b.categoryId);
        const parent = cat?.parentId ? catMap.get(cat.parentId) : undefined;
        const matchSet = new Set<string>([
          toUuid(b.categoryId),
          ...(childrenByParent.get(b.categoryId) || []),
        ]);
        const bucket = isWindowed ? periodTotals.get(period) : undefined;
        return buildBudgetItemFromTotals(
          {
            id: b.id,
            categoryId: b.categoryId,
            categoryName: cat?.name || "Category",
            categorySlug: cat?.slug || "",
            categoryColor: cat?.color || "#0ea5e9",
            parentCategoryId: parent ? parent.id : null,
            parentCategoryName: parent ? parent.name : null,
            alertThresholdPct: b.alertThresholdPct ?? 80,
            period,
            allocatedAmount: parseFloat(b.amount),
            startDate: b.startDate,
          },
          bucket?.totals ?? allTotals ?? new Map<string, number>(),
          matchSet,
          bucket?.window
        );
      });
    }

    const userBudgets = inMemoryBudgetConfigs.filter((cfg) => cfg.userId === userId);
    const { allTotals, periodTotals } = await loadTotalsByPeriod(
      userBudgets.map((b) => b.period)
    );

    const userCats = inMemoryCategories.filter((c) => c.userId === userId);
    const catMap = new Map(userCats.map((c) => [c.id, c]));
    const childrenByParent = new Map<string, string[]>();
    for (const c of userCats) {
      if (c.parentId) {
        const list = childrenByParent.get(c.parentId) || [];
        list.push(toUuid(c.id));
        childrenByParent.set(c.parentId, list);
      }
    }

    return userBudgets.map((cfg) => {
      const cat = catMap.get(cfg.categoryId);
      const parent = cat?.parentId ? catMap.get(cat.parentId) : undefined;
      const matchSet = new Set<string>([
        toUuid(cfg.categoryId),
        ...(childrenByParent.get(cfg.categoryId) || []),
      ]);
      const bucket = isWindowed ? periodTotals.get(cfg.period) : undefined;
      return buildBudgetItemFromTotals(
        cat
          ? {
              ...cfg,
              categoryName: cat.name,
              categoryColor: cat.color,
              parentCategoryId: parent ? parent.id : null,
              parentCategoryName: parent ? parent.name : null,
            }
          : {
              ...cfg,
              parentCategoryId: null,
              parentCategoryName: null,
            },
        bucket?.totals ?? allTotals ?? new Map<string, number>(),
        matchSet,
        bucket?.window
      );
    });
  },

  addBudget: async (
    input: {
      categoryId: string;
      categoryName: string;
      categoryColor?: string;
      allocatedAmount: number;
      period: "monthly" | "weekly" | "yearly";
      alertThresholdPct?: number;
    },
    explicitUserId?: string
  ): Promise<BudgetItem> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const userCats = await getCategories(userId);
    const cat = userCats.find(
      (c) => c.id === input.categoryId || toUuid(c.id) === toUuid(input.categoryId)
    );
    const resolvedCategoryId = cat?.id || input.categoryId;
    const parent = cat?.parentId
      ? userCats.find((c) => c.id === cat.parentId)
      : undefined;
    const matchSet = new Set<string>([
      toUuid(resolvedCategoryId),
      ...userCats
        .filter((c) => c.parentId === resolvedCategoryId)
        .map((c) => toUuid(c.id)),
    ]);
    const alertThresholdPct = clampBudgetThreshold(input.alertThresholdPct);
    const startDate = formatLocalIsoDate(new Date());

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbCatId = toUuid(resolvedCategoryId);
      const existingRows = await db
        .select()
        .from(budgets)
        .where(and(eq(budgets.userId, dbUserId), eq(budgets.categoryId, dbCatId)))
        .limit(1);

      let budgetId: string;
      let effectiveStartDate = startDate;
      if (existingRows.length > 0) {
        budgetId = existingRows[0].id;
        effectiveStartDate = existingRows[0].startDate;
        await db
          .update(budgets)
          .set({
            period: input.period,
            amount: input.allocatedAmount.toFixed(2),
            alertThresholdPct,
            updatedAt: new Date(),
          })
          .where(eq(budgets.id, budgetId));
      } else {
        budgetId = crypto.randomUUID();
        await db.insert(budgets).values({
          id: budgetId,
          userId: dbUserId,
          categoryId: dbCatId,
          period: input.period,
          amount: input.allocatedAmount.toFixed(2),
          alertThresholdPct,
          startDate,
        });
      }

      const categoryTotals = await getCategoryNetDebitTotals({ userId });
      return buildBudgetItemFromTotals(
        {
          id: budgetId,
          categoryId: resolvedCategoryId,
          categoryName: cat?.name || input.categoryName,
          categorySlug: cat?.slug || "",
          categoryColor: cat?.color || input.categoryColor || "#0ea5e9",
          parentCategoryId: parent ? parent.id : null,
          parentCategoryName: parent ? parent.name : null,
          alertThresholdPct,
          period: input.period,
          allocatedAmount: input.allocatedAmount,
          startDate: effectiveStartDate,
        },
        categoryTotals,
        matchSet
      );
    }

    const existingCfg = inMemoryBudgetConfigs.find(
      (cfg) =>
        cfg.userId === userId &&
        (cfg.categoryId === resolvedCategoryId ||
          toUuid(cfg.categoryId) === toUuid(resolvedCategoryId))
    );

    let cfg: InMemoryBudgetConfig;
    if (existingCfg) {
      existingCfg.categoryName = cat?.name || input.categoryName;
      existingCfg.categorySlug = cat?.slug || existingCfg.categorySlug;
      existingCfg.categoryColor =
        cat?.color || input.categoryColor || existingCfg.categoryColor;
      existingCfg.period = input.period;
      existingCfg.allocatedAmount = input.allocatedAmount;
      existingCfg.alertThresholdPct = alertThresholdPct;
      cfg = existingCfg;
    } else {
      cfg = {
        id: crypto.randomUUID(),
        userId,
        categoryId: resolvedCategoryId,
        categoryName: cat?.name || input.categoryName,
        categorySlug: cat?.slug || "",
        categoryColor: cat?.color || input.categoryColor || "#0ea5e9",
        period: input.period,
        allocatedAmount: input.allocatedAmount,
        alertThresholdPct,
        startDate,
      };
      inMemoryBudgetConfigs.push(cfg);
    }

    const categoryTotals = await getCategoryNetDebitTotals({ userId });
    return buildBudgetItemFromTotals(
      {
        ...cfg,
        parentCategoryId: parent ? parent.id : null,
        parentCategoryName: parent ? parent.name : null,
      },
      categoryTotals,
      matchSet
    );
  },

  updateBudget: async (
    id: string,
    input: {
      allocatedAmount: number;
      period: "monthly" | "weekly" | "yearly";
      alertThresholdPct?: number;
    },
    explicitUserId?: string
  ): Promise<BudgetItem | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const userCats = await getCategories(userId);
    const alertThresholdPct = clampBudgetThreshold(input.alertThresholdPct);

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const [updated] = await db
        .update(budgets)
        .set({
          amount: input.allocatedAmount.toFixed(2),
          period: input.period,
          alertThresholdPct,
          updatedAt: new Date(),
        })
        .where(and(eq(budgets.id, toUuid(id)), eq(budgets.userId, dbUserId)))
        .returning();

      if (!updated) return null;

      const cat = userCats.find((c) => toUuid(c.id) === toUuid(updated.categoryId));
      const parent = cat?.parentId
        ? userCats.find((c) => c.id === cat.parentId)
        : undefined;
      const matchSet = new Set<string>([
        toUuid(updated.categoryId),
        ...userCats
          .filter((c) => c.parentId && toUuid(c.parentId) === toUuid(updated.categoryId))
          .map((c) => toUuid(c.id)),
      ]);
      const categoryTotals = await getCategoryNetDebitTotals({ userId });

      return buildBudgetItemFromTotals(
        {
          id: updated.id,
          categoryId: updated.categoryId,
          categoryName: cat?.name || "Category",
          categorySlug: cat?.slug || "",
          categoryColor: cat?.color || "#0ea5e9",
          parentCategoryId: parent ? parent.id : null,
          parentCategoryName: parent ? parent.name : null,
          alertThresholdPct: updated.alertThresholdPct ?? alertThresholdPct,
          period: (updated.period as "monthly" | "weekly" | "yearly") || "monthly",
          allocatedAmount: parseFloat(updated.amount),
          startDate: updated.startDate,
        },
        categoryTotals,
        matchSet
      );
    }

    const cfg = inMemoryBudgetConfigs.find((b) => b.id === id && b.userId === userId);
    if (!cfg) return null;

    cfg.allocatedAmount = input.allocatedAmount;
    cfg.period = input.period;
    cfg.alertThresholdPct = alertThresholdPct;

    const cat = userCats.find((c) => c.id === cfg.categoryId);
    const parent = cat?.parentId
      ? userCats.find((c) => c.id === cat.parentId)
      : undefined;
    const matchSet = new Set<string>([
      toUuid(cfg.categoryId),
      ...userCats
        .filter((c) => c.parentId === cfg.categoryId)
        .map((c) => toUuid(c.id)),
    ]);
    const categoryTotals = await getCategoryNetDebitTotals({ userId });

    return buildBudgetItemFromTotals(
      {
        ...cfg,
        categoryName: cat?.name || cfg.categoryName,
        categoryColor: cat?.color || cfg.categoryColor,
        parentCategoryId: parent ? parent.id : null,
        parentCategoryName: parent ? parent.name : null,
      },
      categoryTotals,
      matchSet
    );
  },

  deleteBudget: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      await db
        .delete(budgets)
        .where(and(eq(budgets.id, toUuid(id)), eq(budgets.userId, toUuid(userId))));
      return;
    }

    const idx = inMemoryBudgetConfigs.findIndex((b) => b.id === id && b.userId === userId);
    if (idx !== -1) {
      inMemoryBudgetConfigs.splice(idx, 1);
    }
  },

  getSubscriptions,

  addSubscription: async (
    input: {
      name: string;
      merchant?: string;
      amount: number;
      billingCycle: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually";
      startDate: string;
      nextBillingDate: string;
      categoryName?: string;
      categoryId?: string;
      notes?: string;
    },
    explicitUserId?: string
  ): Promise<SubscriptionItem> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    const id = crypto.randomUUID();
    const annualized = calculateAnnualizedSubscriptionCost(input.amount, input.billingCycle);
    const cats = await getCategories(userId);
    const matchedCat =
      (input.categoryId ? cats.find((c) => c.id === input.categoryId) : undefined) ||
      cats.find((c) => c.name === (input.categoryName || "Subscriptions & SaaS"));

    const newSub: SubscriptionItem = {
      id,
      userId,
      name: input.name,
      merchant: input.merchant || input.name,
      amount: input.amount,
      billingCycle: input.billingCycle,
      annualizedAmount: annualized,
      startDate: input.startDate,
      nextBillingDate: input.nextBillingDate,
      categoryId: matchedCat?.id,
      categoryName: matchedCat?.name || input.categoryName || "Subscriptions & SaaS",
      categoryColor: matchedCat?.color || "#ec4899",
      isActive: true,
      notes: input.notes?.trim() || undefined,
    };

    if (await isDbReady()) {
      await db.insert(subscriptions).values({
        id,
        userId: toUuid(userId),
        categoryId: matchedCat ? toUuid(matchedCat.id) : null,
        name: newSub.name,
        merchant: newSub.merchant || null,
        amount: newSub.amount.toFixed(2),
        billingCycle: newSub.billingCycle,
        annualizedAmount: newSub.annualizedAmount.toFixed(2),
        startDate: newSub.startDate,
        nextBillingDate: newSub.nextBillingDate,
        isActive: true,
        notes: newSub.notes || null,
      });
    } else {
      inMemorySubscriptions.push(newSub);
    }

    return newSub;
  },

  updateSubscription: async (
    id: string,
    input: {
      name: string;
      merchant?: string;
      amount: number;
      billingCycle: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually";
      startDate: string;
      nextBillingDate: string;
      categoryId?: string | null;
      notes?: string | null;
    },
    explicitUserId?: string
  ): Promise<SubscriptionItem | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    const annualized = calculateAnnualizedSubscriptionCost(input.amount, input.billingCycle);
    const cats = await getCategories(userId);
    const matchedCat = input.categoryId
      ? cats.find((c) => c.id === input.categoryId || toUuid(c.id) === toUuid(input.categoryId!))
      : undefined;

    if (await isDbReady()) {
      const [updated] = await db
        .update(subscriptions)
        .set({
          name: input.name.trim(),
          merchant: input.merchant?.trim() || input.name.trim(),
          amount: input.amount.toFixed(2),
          billingCycle: input.billingCycle,
          annualizedAmount: annualized.toFixed(2),
          startDate: input.startDate,
          nextBillingDate: input.nextBillingDate,
          categoryId: matchedCat ? toUuid(matchedCat.id) : null,
          notes: input.notes?.trim() || null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(subscriptions.id, toUuid(id)),
            eq(subscriptions.userId, toUuid(userId))
          )
        )
        .returning();

      if (!updated) return null;
      return {
        id: updated.id,
        userId: updated.userId,
        name: updated.name,
        merchant: updated.merchant || undefined,
        amount: parseFloat(updated.amount),
        billingCycle: updated.billingCycle as SubscriptionItem["billingCycle"],
        annualizedAmount: parseFloat(updated.annualizedAmount),
        startDate: updated.startDate,
        nextBillingDate: updated.nextBillingDate,
        categoryId: updated.categoryId || undefined,
        categoryName: matchedCat?.name || "Subscriptions & SaaS",
        categoryColor: matchedCat?.color || "#ec4899",
        isActive: updated.isActive,
        notes: updated.notes || undefined,
      };
    }

    const sub = inMemorySubscriptions.find((s) => s.id === id && s.userId === userId);
    if (!sub) return null;
    sub.name = input.name.trim();
    sub.merchant = input.merchant?.trim() || input.name.trim();
    sub.amount = input.amount;
    sub.billingCycle = input.billingCycle;
    sub.annualizedAmount = annualized;
    sub.startDate = input.startDate;
    sub.nextBillingDate = input.nextBillingDate;
    sub.categoryId = matchedCat?.id;
    sub.categoryName = matchedCat?.name || "Subscriptions & SaaS";
    sub.categoryColor = matchedCat?.color || "#ec4899";
    sub.notes = input.notes?.trim() || undefined;
    return { ...sub };
  },

  deleteSubscription: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    if (await isDbReady()) {
      await db
        .delete(subscriptions)
        .where(
          and(
            eq(subscriptions.id, toUuid(id)),
            eq(subscriptions.userId, toUuid(userId))
          )
        );
      return;
    }
    const idx = inMemorySubscriptions.findIndex((s) => s.id === id && s.userId === userId);
    if (idx !== -1) {
      inMemorySubscriptions.splice(idx, 1);
    }
  },

  toggleSubscription: async (
    id: string,
    isActive: boolean,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;
    if (await isDbReady()) {
      await db
        .update(subscriptions)
        .set({ isActive, updatedAt: new Date() })
        .where(
          and(
            eq(subscriptions.id, toUuid(id)),
            eq(subscriptions.userId, toUuid(userId))
          )
        );
      return;
    }

    const sub = inMemorySubscriptions.find((s) => s.id === id && s.userId === userId);
    if (sub) {
      sub.isActive = isActive;
    }
  },

  getPropertyGoalConfig,
  savePropertyGoalConfig,

  deletePropertyGoalConfig: async (explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    if (await isDbReady()) {
      await db.delete(propertyGoals).where(eq(propertyGoals.userId, toUuid(userId)));
      return;
    }
    inMemoryGoalConfigs.delete(userId);
  },

  getFhssContributions,

  addFhssContribution: async (
    input: {
      amount: number;
      financialYear: string;
      contributionType: "concessional" | "non_concessional";
      fundName: string;
      bpayRef?: string;
    },
    explicitUserId?: string
  ): Promise<FhssContributionRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    const newRecord: FhssContributionRecord = {
      id: crypto.randomUUID(),
      userId,
      amount: input.amount,
      contributionType: input.contributionType,
      date: new Date().toISOString().split("T")[0],
      financialYear: input.financialYear,
      fundName: input.fundName || "ADF Super",
      bpayRef: input.bpayRef || `BPAY-${Math.floor(10000 + Math.random() * 90000)}`,
    };

    if (await isDbReady()) {
      await db.insert(fhssContributions).values({
        id: newRecord.id,
        userId: toUuid(userId),
        financialYear: newRecord.financialYear,
        contributionDate: newRecord.date,
        amount: newRecord.amount.toFixed(2),
        contributionType: newRecord.contributionType,
        superFundName: newRecord.fundName,
        bpayReference: newRecord.bpayRef || null,
      });
    } else {
      inMemoryFhssContributions.push(newRecord);
    }

    return newRecord;
  },

  deleteFhssContribution: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    if (await isDbReady()) {
      await db
        .delete(fhssContributions)
        .where(
          and(
            eq(fhssContributions.id, toUuid(id)),
            eq(fhssContributions.userId, toUuid(userId))
          )
        );
      return;
    }

    const idx = inMemoryFhssContributions.findIndex(
      (c) => c.id === id && c.userId === userId
    );
    if (idx !== -1) {
      inMemoryFhssContributions.splice(idx, 1);
    }
  },

  getCashFlowScheduledItems,

  addCashFlowScheduledItem: async (
    input: {
      accountId?: string;
      name: string;
      type: "income" | "expense";
      amount: number;
      frequency: CashFlowFrequency;
      nextOccurrenceDate: string;
      startDate?: string;
      endDate?: string | null;
    },
    explicitUserId?: string
  ): Promise<CashFlowScheduledItemRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const userAccounts = await getAccounts(userId);
    const matchedAccount =
      (input.accountId ? userAccounts.find((a) => a.id === input.accountId) : undefined) ||
      userAccounts[0];
    if (!matchedAccount) {
      throw new Error("No active account found.");
    }

    const startDate = input.startDate || input.nextOccurrenceDate;
    const newItem: CashFlowScheduledItemRecord = {
      id: crypto.randomUUID(),
      userId,
      accountId: matchedAccount.id,
      accountName: matchedAccount.name,
      name: input.name.trim(),
      type: input.type,
      amount: Math.round(input.amount * 100) / 100,
      frequency: input.frequency,
      startDate,
      endDate: input.endDate ?? null,
      nextOccurrenceDate: input.nextOccurrenceDate,
      isActive: true,
    };

    if (await isDbReady()) {
      await db.insert(cashFlowScheduledItems).values({
        id: newItem.id,
        userId: toUuid(userId),
        accountId: toUuid(newItem.accountId),
        name: newItem.name,
        type: newItem.type,
        amount: newItem.amount.toFixed(2),
        frequency: newItem.frequency,
        startDate: newItem.startDate,
        endDate: newItem.endDate,
        nextOccurrenceDate: newItem.nextOccurrenceDate,
        isActive: true,
      });
    } else {
      inMemoryCashFlowItems.push(newItem);
    }

    return newItem;
  },

  updateCashFlowScheduledItem: async (
    id: string,
    input: {
      accountId?: string;
      name: string;
      type: "income" | "expense";
      amount: number;
      frequency: CashFlowFrequency;
      nextOccurrenceDate: string;
      endDate?: string | null;
    },
    explicitUserId?: string
  ): Promise<CashFlowScheduledItemRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const userAccounts = await getAccounts(userId);
    const matchedAccount =
      (input.accountId ? userAccounts.find((a) => a.id === input.accountId) : undefined) ||
      userAccounts[0];
    if (!matchedAccount) {
      throw new Error("No active account found.");
    }

    const roundedAmount = Math.round(input.amount * 100) / 100;
    if (await isDbReady()) {
      const [updated] = await db
        .update(cashFlowScheduledItems)
        .set({
          accountId: toUuid(matchedAccount.id),
          name: input.name.trim(),
          type: input.type,
          amount: roundedAmount.toFixed(2),
          frequency: input.frequency,
          nextOccurrenceDate: input.nextOccurrenceDate,
          endDate: input.endDate ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(cashFlowScheduledItems.id, toUuid(id)),
            eq(cashFlowScheduledItems.userId, toUuid(userId))
          )
        )
        .returning();

      if (!updated) return null;
      return {
        id: updated.id,
        userId: updated.userId,
        accountId: updated.accountId,
        accountName: matchedAccount.name,
        name: updated.name,
        type: updated.type === "income" ? "income" : "expense",
        amount: parseFloat(updated.amount) || 0,
        frequency: updated.frequency as CashFlowFrequency,
        startDate: updated.startDate,
        endDate: updated.endDate ?? null,
        nextOccurrenceDate: updated.nextOccurrenceDate,
        isActive: updated.isActive,
      };
    }

    const item = inMemoryCashFlowItems.find((i) => i.id === id && i.userId === userId);
    if (!item) return null;
    item.accountId = matchedAccount.id;
    item.accountName = matchedAccount.name;
    item.name = input.name.trim();
    item.type = input.type;
    item.amount = roundedAmount;
    item.frequency = input.frequency;
    item.nextOccurrenceDate = input.nextOccurrenceDate;
    item.endDate = input.endDate ?? null;
    return { ...item };
  },

  toggleCashFlowScheduledItem: async (
    id: string,
    isActive: boolean,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      await db
        .update(cashFlowScheduledItems)
        .set({ isActive, updatedAt: new Date() })
        .where(
          and(
            eq(cashFlowScheduledItems.id, toUuid(id)),
            eq(cashFlowScheduledItems.userId, toUuid(userId))
          )
        );
      return;
    }

    const item = inMemoryCashFlowItems.find((i) => i.id === id && i.userId === userId);
    if (item) {
      item.isActive = isActive;
    }
  },

  deleteCashFlowScheduledItem: async (
    id: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      await db
        .delete(cashFlowScheduledItems)
        .where(
          and(
            eq(cashFlowScheduledItems.id, toUuid(id)),
            eq(cashFlowScheduledItems.userId, toUuid(userId))
          )
        );
      return;
    }

    const idx = inMemoryCashFlowItems.findIndex((i) => i.id === id && i.userId === userId);
    if (idx !== -1) {
      inMemoryCashFlowItems.splice(idx, 1);
    }
  },
};
