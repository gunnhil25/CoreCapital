import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  auditLogs,
  budgets,
  cashFlowScheduledItems,
  categories,
  classificationRules,
  fhssContributions,
  householdEntries,
  householdMembers,
  importBatches,
  ledgerEntries,
  propertyGoals,
  subscriptions,
  taxAssets,
  taxProfiles,
  transactions,
} from "@/db/schema";
import { defaultAccounts, defaultCategories, defaultRules } from "../initial-data";
import { computeDeduplicationHash } from "../csv-engine";
import {
  calculateAnnualizedSubscriptionCost,
  calculateStampDuty,
} from "../australian-finance";
import { hashPassword } from "../auth";
import {
  DEFAULT_USER_ID,
  toUuid,
  type AccountRecord,
  type AuditLogItem,
  type CashFlowScheduledItemRecord,
  type CategoryRecord,
  type FhssContributionRecord,
  type HouseholdEntryRecord,
  type HouseholdMemberRecord,
  type ImportBatchItem,
  type PropertyGoalConfig,
  type RuleRecord,
  type SubscriptionItem,
  type TaxAssetRecord,
  type TaxProfileRecord,
  type TransactionWithLedger,
  type UserRecord,
} from "./types";

// Historical baseline offsets for demo budgets (identified by startDate === "2026-10-01")
export const DEMO_BUDGET_BASELINES_BY_SLUG: Record<string, number> = {
  groceries: 528.3, // + $114.20 from demo tx-2 = $642.50
  dining: 385.0,
  utilities: 210.0,
  subscriptions: 78.48,
  transport: 295.4,
};

export interface InMemoryBudgetConfig {
  id: string;
  userId: string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  categoryColor: string;
  period: "monthly" | "weekly" | "yearly";
  allocatedAmount: number;
  alertThresholdPct: number;
  startDate: string;
}

// In-memory state used as fallback when PostgreSQL is unavailable or in test/E2E mode.
// Stored on globalThis so Next.js dev/standalone route chunks share one consistent workspace.
export interface InMemoryStoreState {
  users: UserRecord[];
  accounts: AccountRecord[];
  categories: CategoryRecord[];
  rules: RuleRecord[];
  transactions: TransactionWithLedger[];
  batches: ImportBatchItem[];
  auditLogs: AuditLogItem[];
  budgetConfigs: InMemoryBudgetConfig[];
  subscriptions: SubscriptionItem[];
  cashFlowItems: CashFlowScheduledItemRecord[];
  goalConfigs: Map<string, PropertyGoalConfig>;
  fhssContributions: FhssContributionRecord[];
  taxProfiles: TaxProfileRecord[];
  taxAssets: TaxAssetRecord[];
  householdMembers: HouseholdMemberRecord[];
  householdEntries: HouseholdEntryRecord[];
  initializedForTest: boolean;
}

const globalForStore = globalThis as typeof globalThis & {
  __coreCapitalInMemoryStore?: InMemoryStoreState;
};

export const memStore: InMemoryStoreState =
  globalForStore.__coreCapitalInMemoryStore ??
  (globalForStore.__coreCapitalInMemoryStore = {
    users: [],
    accounts: [],
    categories: [],
    rules: [],
    transactions: [],
    batches: [],
    auditLogs: [],
    budgetConfigs: [],
    subscriptions: [],
    cashFlowItems: [],
    goalConfigs: new Map<string, PropertyGoalConfig>(),
    fhssContributions: [],
    taxProfiles: [],
    taxAssets: [],
    householdMembers: [],
    householdEntries: [],
    initializedForTest: false,
  });

export const inMemoryUsers = memStore.users;
export const inMemoryAccounts = memStore.accounts;
export const inMemoryCategories = memStore.categories;
export const inMemoryRules = memStore.rules;
export const inMemoryTransactions = memStore.transactions;
export const inMemoryBatches = memStore.batches;
export const inMemoryAuditLogs = memStore.auditLogs;
export const inMemoryBudgetConfigs = memStore.budgetConfigs;
export const inMemorySubscriptions = memStore.subscriptions;
export const inMemoryCashFlowItems = memStore.cashFlowItems;
export const inMemoryGoalConfigs = memStore.goalConfigs;
export const inMemoryFhssContributions = memStore.fhssContributions;
export const inMemoryTaxProfiles = memStore.taxProfiles;
export const inMemoryTaxAssets = memStore.taxAssets;
export const inMemoryHouseholdMembers = memStore.householdMembers;
export const inMemoryHouseholdEntries = memStore.householdEntries;

export function formatLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function slugifyCategoryName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "category";
}

export function clampBudgetThreshold(pct?: number): number {
  if (pct === undefined || !Number.isFinite(pct)) return 80;
  return Math.min(100, Math.max(10, Math.round(pct)));
}

export function applyInMemoryAccountBalanceDelta(
  userId: string,
  accountId: string,
  amountStr: string
): void {
  const account = inMemoryAccounts.find(
    (a) => a.id === accountId && a.userId === userId
  );
  if (account) {
    const nextBalance =
      (parseFloat(account.currentBalance) || 0) + (parseFloat(amountStr) || 0);
    account.currentBalance = nextBalance.toFixed(2);
  }
}

export function createDemoWorkspacePayload(userId: string, preserveLegacyTestIds: boolean) {
  const catMap = new Map<string, { id: string; name: string; slug: string; color: string }>();

  const seededCategories: CategoryRecord[] = defaultCategories.map((c, idx) => {
    const id = preserveLegacyTestIds ? c.id : crypto.randomUUID();
    catMap.set(c.id, { id, name: c.name, slug: c.slug, color: c.color });
    return {
      id,
      userId,
      name: c.name,
      slug: c.slug,
      parentId: null,
      type: c.type,
      color: c.color,
      icon: c.icon,
      sortOrder: idx * 10,
    };
  });

  const accMap = new Map<string, { id: string; name: string }>();
  const seededAccounts: AccountRecord[] = defaultAccounts.map((a) => {
    const id = preserveLegacyTestIds ? a.id : crypto.randomUUID();
    accMap.set(a.id, { id, name: a.name });
    return {
      id,
      userId,
      name: a.name,
      institution: a.institution,
      accountType: a.accountType,
      accountNumberLast4: a.accountNumberLast4,
      currency: a.currency,
      currentBalance: a.currentBalance,
      isOffsetAccount: a.isOffsetAccount,
      interestRatePct: a.interestRatePct,
      isActive: a.isActive,
    };
  });

  const seededRules: RuleRecord[] = defaultRules.map((r) => ({
    id: preserveLegacyTestIds ? r.id : crypto.randomUUID(),
    userId,
    name: r.name,
    priority: r.priority,
    field: r.field,
    matchType: r.matchType,
    matchValue: r.matchValue,
    targetCategoryId: catMap.get(r.targetCategoryId)?.id || seededCategories[0].id,
    autoApply: r.autoApply,
    isActive: r.isActive,
    matchCount: r.matchCount,
  }));

  const acc1 = accMap.get("acc-11111111-1111-1111-1111-111111111111")!;
  const acc2 = accMap.get("acc-22222222-2222-2222-2222-222222222222")!;
  const cat1 = catMap.get("cat-1")!;
  const cat2 = catMap.get("cat-2")!;
  const cat5 = catMap.get("cat-5")!;
  const cat6 = catMap.get("cat-6")!;
  const cat7 = catMap.get("cat-7")!;
  const cat8 = catMap.get("cat-8")!;
  const cat9 = catMap.get("cat-9")!;
  const cat10 = catMap.get("cat-10")!;

  const tx1Id = preserveLegacyTestIds ? "tx-1" : crypto.randomUUID();
  const tx2Id = preserveLegacyTestIds ? "tx-2" : crypto.randomUUID();
  const tx3Id = preserveLegacyTestIds ? "tx-3" : crypto.randomUUID();

  const seededTransactions: TransactionWithLedger[] = [
    {
      id: tx1Id,
      userId,
      accountId: acc1.id,
      accountName: acc1.name,
      date: "2026-10-10",
      postedDate: "2026-10-10",
      amount: "3850.00",
      currency: "AUD",
      merchant: "Defence Force Payroll",
      cleanDescription: "Defence Force Payroll",
      rawDescription: "DIRECT CREDIT DEFENCE PAYROLL",
      status: "posted",
      isSplit: false,
      isReversal: false,
      deduplicationHash: computeDeduplicationHash(
        acc1.id,
        "2026-10-10",
        3850.0,
        "DIRECT CREDIT DEFENCE PAYROLL"
      ),
      createdAt: new Date("2026-10-10T09:00:00Z").toISOString(),
      ledgerEntries: [
        {
          id: preserveLegacyTestIds ? "led-1" : crypto.randomUUID(),
          transactionId: tx1Id,
          accountId: acc1.id,
          categoryId: cat1.id,
          categoryName: cat1.name,
          categoryColor: cat1.color,
          entryType: "credit",
          amount: "3850.00",
          description: "Fortnightly Salary",
          isReversal: false,
          sequenceIndex: 0,
        },
      ],
    },
    {
      id: tx2Id,
      userId,
      accountId: acc1.id,
      accountName: acc1.name,
      date: "2026-10-08",
      postedDate: "2026-10-08",
      amount: "-164.20",
      currency: "AUD",
      merchant: "Woolworths Unley",
      cleanDescription: "Woolworths Unley SA",
      rawDescription: "VISA PURCHASE WOOLWORTHS UNLEY SA AUS",
      status: "posted",
      isSplit: true,
      isReversal: false,
      deduplicationHash: computeDeduplicationHash(
        acc1.id,
        "2026-10-08",
        -164.2,
        "VISA PURCHASE WOOLWORTHS UNLEY SA AUS"
      ),
      createdAt: new Date("2026-10-08T14:30:00Z").toISOString(),
      ledgerEntries: [
        {
          id: preserveLegacyTestIds ? "led-2" : crypto.randomUUID(),
          transactionId: tx2Id,
          accountId: acc1.id,
          categoryId: cat2.id,
          categoryName: cat2.name,
          categoryColor: cat2.color,
          entryType: "debit",
          amount: "114.20",
          description: "Weekly Fresh Groceries",
          isReversal: false,
          sequenceIndex: 0,
        },
        {
          id: preserveLegacyTestIds ? "led-3" : crypto.randomUUID(),
          transactionId: tx2Id,
          accountId: acc1.id,
          categoryId: cat9.id,
          categoryName: cat9.name,
          categoryColor: cat9.color,
          entryType: "debit",
          amount: "50.00",
          description: "Cleaning & Kitchen Items",
          isReversal: false,
          sequenceIndex: 1,
        },
      ],
    },
    {
      id: tx3Id,
      userId,
      accountId: acc2.id,
      accountName: acc2.name,
      date: "2026-10-01",
      postedDate: "2026-10-01",
      amount: "-1250.00",
      currency: "AUD",
      merchant: "ADF Super FHSS BPAY",
      cleanDescription: "ATO Super BPAY (FHSS Voluntary)",
      rawDescription: "BPAY TO ADF SUPER FHSS VOLUNTARY CONTRIB",
      status: "posted",
      isSplit: false,
      isReversal: false,
      deduplicationHash: computeDeduplicationHash(
        acc2.id,
        "2026-10-01",
        -1250.0,
        "BPAY TO ADF SUPER FHSS VOLUNTARY CONTRIB"
      ),
      createdAt: new Date("2026-10-01T10:00:00Z").toISOString(),
      ledgerEntries: [
        {
          id: preserveLegacyTestIds ? "led-4" : crypto.randomUUID(),
          transactionId: tx3Id,
          accountId: acc2.id,
          categoryId: cat8.id,
          categoryName: cat8.name,
          categoryColor: cat8.color,
          entryType: "debit",
          amount: "1250.00",
          description: "FHSS FY26-27 Voluntary Concessional",
          isReversal: false,
          sequenceIndex: 0,
        },
      ],
    },
  ];

  const seededBatches: ImportBatchItem[] = [
    {
      id: preserveLegacyTestIds ? "batch-1" : crypto.randomUUID(),
      userId,
      accountId: acc1.id,
      fileName: "CBA_October_Statement.csv",
      fileHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      bankFormat: "commbank",
      totalRows: 24,
      importedRows: 23,
      duplicateRows: 1,
      status: "completed",
      importedAt: new Date("2026-10-09T08:00:00Z").toISOString(),
    },
  ];

  const seededBudgets: InMemoryBudgetConfig[] = [
    {
      id: preserveLegacyTestIds ? "bud-1" : crypto.randomUUID(),
      userId,
      categoryId: cat2.id,
      categoryName: cat2.name,
      categorySlug: cat2.slug,
      categoryColor: cat2.color,
      period: "monthly",
      allocatedAmount: 850.0,
      alertThresholdPct: 80,
      startDate: "2026-10-01",
    },
    {
      id: preserveLegacyTestIds ? "bud-2" : crypto.randomUUID(),
      userId,
      categoryId: catMap.get("cat-3")!.id,
      categoryName: catMap.get("cat-3")!.name,
      categorySlug: catMap.get("cat-3")!.slug,
      categoryColor: catMap.get("cat-3")!.color,
      period: "monthly",
      allocatedAmount: 400.0,
      alertThresholdPct: 80,
      startDate: "2026-10-01",
    },
    {
      id: preserveLegacyTestIds ? "bud-3" : crypto.randomUUID(),
      userId,
      categoryId: cat5.id,
      categoryName: cat5.name,
      categorySlug: cat5.slug,
      categoryColor: cat5.color,
      period: "monthly",
      allocatedAmount: 350.0,
      alertThresholdPct: 80,
      startDate: "2026-10-01",
    },
    {
      id: preserveLegacyTestIds ? "bud-4" : crypto.randomUUID(),
      userId,
      categoryId: cat6.id,
      categoryName: cat6.name,
      categorySlug: cat6.slug,
      categoryColor: cat6.color,
      period: "monthly",
      allocatedAmount: 80.0,
      alertThresholdPct: 80,
      startDate: "2026-10-01",
    },
    {
      id: preserveLegacyTestIds ? "bud-5" : crypto.randomUUID(),
      userId,
      categoryId: cat7.id,
      categoryName: cat7.name,
      categorySlug: cat7.slug,
      categoryColor: cat7.color,
      period: "monthly",
      allocatedAmount: 250.0,
      alertThresholdPct: 80,
      startDate: "2026-10-01",
    },
  ];

  const seededSubscriptions: SubscriptionItem[] = [
    {
      id: preserveLegacyTestIds ? "sub-1" : crypto.randomUUID(),
      userId,
      name: "Netflix Standard Plan",
      merchant: "Netflix",
      amount: 22.99,
      billingCycle: "monthly",
      annualizedAmount: calculateAnnualizedSubscriptionCost(22.99, "monthly"),
      startDate: "2024-03-15",
      nextBillingDate: "2026-11-15",
      categoryId: cat6.id,
      categoryName: cat6.name,
      categoryColor: cat6.color,
      isActive: true,
    },
    {
      id: preserveLegacyTestIds ? "sub-2" : crypto.randomUUID(),
      userId,
      name: "Anytime Fitness Adelaide",
      merchant: "Anytime Fitness",
      amount: 19.95,
      billingCycle: "weekly",
      annualizedAmount: calculateAnnualizedSubscriptionCost(19.95, "weekly"),
      startDate: "2025-01-10",
      nextBillingDate: "2026-10-18",
      categoryId: cat10.id,
      categoryName: cat10.name,
      categoryColor: cat10.color,
      isActive: true,
    },
    {
      id: preserveLegacyTestIds ? "sub-3" : crypto.randomUUID(),
      userId,
      name: "Proxmox Backup / Cloud VPS",
      merchant: "Hetzner Cloud",
      amount: 14.5,
      billingCycle: "monthly",
      annualizedAmount: calculateAnnualizedSubscriptionCost(14.5, "monthly"),
      startDate: "2025-06-01",
      nextBillingDate: "2026-11-01",
      categoryId: cat5.id,
      categoryName: cat5.name,
      categoryColor: cat5.color,
      isActive: true,
    },
    {
      id: preserveLegacyTestIds ? "sub-4" : crypto.randomUUID(),
      userId,
      name: "Spotify Duo",
      merchant: "Spotify",
      amount: 20.99,
      billingCycle: "monthly",
      annualizedAmount: calculateAnnualizedSubscriptionCost(20.99, "monthly"),
      startDate: "2023-11-01",
      nextBillingDate: "2026-11-01",
      categoryId: cat6.id,
      categoryName: cat6.name,
      categoryColor: cat6.color,
      isActive: true,
    },
    {
      id: preserveLegacyTestIds ? "sub-5" : crypto.randomUUID(),
      userId,
      name: "RAA Roadside Assistance (Adelaide)",
      merchant: "RAA Insurance",
      amount: 135.0,
      billingCycle: "annually",
      annualizedAmount: calculateAnnualizedSubscriptionCost(135.0, "annually"),
      startDate: "2025-08-20",
      nextBillingDate: "2027-08-20",
      categoryId: cat7.id,
      categoryName: cat7.name,
      categoryColor: cat7.color,
      isActive: true,
    },
  ];

  const seededGoal: PropertyGoalConfig = {
    userId,
    goalName: "First Home Deposit Goal",
    targetDate: "2029-07-01",
    targetYear: 2029,
    locationCode: "SA",
    targetCity: "Adelaide",
    customLocationName: null,
    isFirstHomeBuyer: true,
    targetPrice: 850000,
    depositPct: 20,
    customStampDuty: null,
    conveyancingFees: 3850,
    estimatedLmi: 0,
    useLiveLiquidSavings: true,
    currentSavingsAllocated: 0,
    monthlySavingsPace: 2100,
    useFhss: true,
    fhssMarginalTaxRatePct: 32.5,
    useDhoas: true,
    dhoasMode: "auto",
    dhoasEnlistmentDate: "2021-03-01",
    dhoasServiceType: "permanent",
    dhoasMonthlySubsidy: null,
    dhoasLoanCap: null,
    dhoasLumpSumAmount: 0,
    notes: null,
  };

  const seededFhss: FhssContributionRecord[] = [
    {
      id: preserveLegacyTestIds ? "fhss-1" : crypto.randomUUID(),
      userId,
      amount: 15000,
      contributionType: "concessional",
      date: "2025-05-12",
      financialYear: "2024-25",
      fundName: "ADF Super",
      bpayRef: "BPAY-99214-4412",
    },
    {
      id: preserveLegacyTestIds ? "fhss-2" : crypto.randomUUID(),
      userId,
      amount: 15000,
      contributionType: "concessional",
      date: "2026-04-18",
      financialYear: "2025-26",
      fundName: "ADF Super",
      bpayRef: "BPAY-99214-5109",
    },
  ];

  const today = new Date();
  const payDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 4);
  const rentDate = new Date(today.getFullYear(), today.getMonth() + 1, 1);
  const todayIso = formatLocalIsoDate(today);

  const seededCashFlowItems: CashFlowScheduledItemRecord[] = [
    {
      id: preserveLegacyTestIds ? "cf-1" : crypto.randomUUID(),
      userId,
      accountId: acc1.id,
      accountName: acc1.name,
      name: "Defence Force Salary",
      type: "income",
      amount: 3850,
      frequency: "fortnightly",
      startDate: todayIso,
      endDate: null,
      nextOccurrenceDate: formatLocalIsoDate(payDate),
      isActive: true,
    },
    {
      id: preserveLegacyTestIds ? "cf-2" : crypto.randomUUID(),
      userId,
      accountId: acc1.id,
      accountName: acc1.name,
      name: "Monthly Rent",
      type: "expense",
      amount: 1650,
      frequency: "monthly",
      startDate: todayIso,
      endDate: null,
      nextOccurrenceDate: formatLocalIsoDate(rentDate),
      isActive: true,
    },
  ];

  const nowIso = new Date().toISOString();
  const selfMemberId = preserveLegacyTestIds ? "hh-mem-self" : crypto.randomUUID();
  const partnerMemberId = preserveLegacyTestIds ? "hh-mem-partner" : crypto.randomUUID();

  const seededHouseholdMembers: HouseholdMemberRecord[] = [
    {
      id: selfMemberId,
      userId,
      name: "You",
      isSelf: true,
      color: "#6366f1",
      sortOrder: 0,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: partnerMemberId,
      userId,
      name: "Partner",
      isSelf: false,
      color: "#10b981",
      sortOrder: 10,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];

  const seededHouseholdEntries: HouseholdEntryRecord[] = [
    {
      id: preserveLegacyTestIds ? "hh-entry-1" : crypto.randomUUID(),
      userId,
      memberId: selfMemberId,
      memberName: "You",
      memberColor: "#6366f1",
      recipientMemberId: null,
      recipientMemberName: null,
      categoryId: cat2.id,
      categoryNameFallback: cat2.name,
      categoryName: cat2.name,
      categoryColor: cat2.color,
      linkedTransactionId: tx2Id,
      linkedAccountName: acc1.name,
      entryType: "expense",
      amount: "-164.20",
      date: "2026-10-08",
      description: "Woolworths Unley SA",
      notes: "Linked from Everyday Checking",
      status: "active",
      createdAt: new Date("2026-10-08T14:30:00Z").toISOString(),
      updatedAt: new Date("2026-10-08T14:30:00Z").toISOString(),
    },
    {
      id: preserveLegacyTestIds ? "hh-entry-2" : crypto.randomUUID(),
      userId,
      memberId: partnerMemberId,
      memberName: "Partner",
      memberColor: "#10b981",
      recipientMemberId: null,
      recipientMemberName: null,
      categoryId: cat5.id,
      categoryNameFallback: cat5.name,
      categoryName: cat5.name,
      categoryColor: cat5.color,
      linkedTransactionId: null,
      linkedAccountName: null,
      entryType: "expense",
      amount: "-145.00",
      date: "2026-10-05",
      description: "Electricity Bill",
      notes: "Paid from partner account",
      status: "active",
      createdAt: new Date("2026-10-05T11:00:00Z").toISOString(),
      updatedAt: new Date("2026-10-05T11:00:00Z").toISOString(),
    },
    {
      id: preserveLegacyTestIds ? "hh-entry-3" : crypto.randomUUID(),
      userId,
      memberId: selfMemberId,
      memberName: "You",
      memberColor: "#6366f1",
      recipientMemberId: null,
      recipientMemberName: null,
      categoryId: cat1.id,
      categoryNameFallback: "DHA Rent Assistance",
      categoryName: "DHA Rent Assistance",
      categoryColor: "#10b981",
      linkedTransactionId: null,
      linkedAccountName: null,
      entryType: "income",
      amount: "420.00",
      date: "2026-10-02",
      description: "DHA Rent Assistance",
      notes: "Shared housing allowance",
      status: "active",
      createdAt: new Date("2026-10-02T09:00:00Z").toISOString(),
      updatedAt: new Date("2026-10-02T09:00:00Z").toISOString(),
    },
  ];

  return {
    seededCategories,
    seededAccounts,
    seededRules,
    seededTransactions,
    seededBatches,
    seededBudgets,
    seededSubscriptions,
    seededCashFlowItems,
    seededGoal,
    seededFhss,
    seededHouseholdMembers,
    seededHouseholdEntries,
  };
}

export function createCleanWorkspacePayload(userId: string) {
  const catMap = new Map<string, string>();
  const seededCategories: CategoryRecord[] = defaultCategories.map((c, idx) => {
    const id = crypto.randomUUID();
    catMap.set(c.id, id);
    return {
      id,
      userId,
      name: c.name,
      slug: c.slug,
      parentId: null,
      type: c.type,
      color: c.color,
      icon: c.icon,
      sortOrder: idx * 10,
    };
  });

  const seededAccounts: AccountRecord[] = [
    {
      id: crypto.randomUUID(),
      userId,
      name: "Primary Checking",
      institution: "Australian Bank",
      accountType: "checking",
      accountNumberLast4: "0001",
      currency: "AUD",
      currentBalance: "0.00",
      isOffsetAccount: false,
      interestRatePct: "0.00",
      isActive: true,
    },
  ];

  const seededRules: RuleRecord[] = defaultRules.map((r) => ({
    id: crypto.randomUUID(),
    userId,
    name: r.name,
    priority: r.priority,
    field: r.field,
    matchType: r.matchType,
    matchValue: r.matchValue,
    targetCategoryId: catMap.get(r.targetCategoryId) || seededCategories[0].id,
    autoApply: r.autoApply,
    isActive: r.isActive,
    matchCount: 0,
  }));

  return {
    seededCategories,
    seededAccounts,
    seededRules,
    seededHouseholdMembers: [
      {
        id: crypto.randomUUID(),
        userId,
        name: "You",
        isSelf: true,
        color: "#6366f1",
        sortOrder: 0,
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        userId,
        name: "Partner",
        isSelf: false,
        color: "#10b981",
        sortOrder: 10,
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ] as HouseholdMemberRecord[],
  };
}

export function seedInMemoryWorkspace(
  userId: string,
  seedMode: "clean" | "demo",
  preserveLegacyTestIds: boolean = false
): void {
  if (seedMode === "demo") {
    const demo = createDemoWorkspacePayload(userId, preserveLegacyTestIds);
    inMemoryCategories.push(...demo.seededCategories);
    inMemoryAccounts.push(...demo.seededAccounts);
    inMemoryRules.push(...demo.seededRules);
    inMemoryTransactions.push(...demo.seededTransactions);
    inMemoryBatches.push(...demo.seededBatches);
    inMemoryBudgetConfigs.push(...demo.seededBudgets);
    inMemorySubscriptions.push(...demo.seededSubscriptions);
    inMemoryCashFlowItems.push(...demo.seededCashFlowItems);
    inMemoryGoalConfigs.set(userId, demo.seededGoal);
    inMemoryFhssContributions.push(...demo.seededFhss);
    inMemoryHouseholdMembers.push(...demo.seededHouseholdMembers);
    inMemoryHouseholdEntries.push(...demo.seededHouseholdEntries);
    inMemoryAuditLogs.push({
      id: crypto.randomUUID(),
      userId,
      entityType: "account",
      entityId: userId,
      action: "INSERT",
      reason: "Initialized demo workspace",
      timestamp: new Date().toISOString(),
    });
  } else {
    const clean = createCleanWorkspacePayload(userId);
    inMemoryCategories.push(...clean.seededCategories);
    inMemoryAccounts.push(...clean.seededAccounts);
    inMemoryRules.push(...clean.seededRules);
    inMemoryHouseholdMembers.push(...clean.seededHouseholdMembers);
  }
}

export async function seedDbWorkspace(userId: string, seedMode: "clean" | "demo"): Promise<void> {
  const dbUserId = toUuid(userId);

  if (seedMode === "demo") {
    const demo = createDemoWorkspacePayload(dbUserId, false);
    if (demo.seededCategories.length > 0) {
      await db.insert(categories).values(
        demo.seededCategories.map((c) => ({
          id: toUuid(c.id),
          userId: dbUserId,
          name: c.name,
          slug: c.slug,
          parentId: c.parentId ? toUuid(c.parentId) : null,
          type: c.type,
          color: c.color,
          icon: c.icon,
          isSystem: true,
          sortOrder: c.sortOrder,
        }))
      );
    }

    if (demo.seededAccounts.length > 0) {
      await db.insert(accounts).values(
        demo.seededAccounts.map((a) => ({
          id: toUuid(a.id),
          userId: dbUserId,
          name: a.name,
          institution: a.institution,
          accountType: a.accountType,
          accountNumberLast4: a.accountNumberLast4,
          currency: a.currency,
          currentBalance: a.currentBalance,
          isOffsetAccount: a.isOffsetAccount,
          interestRatePct: a.interestRatePct,
          isActive: a.isActive,
        }))
      );
    }

    if (demo.seededRules.length > 0) {
      await db.insert(classificationRules).values(
        demo.seededRules.map((r) => ({
          id: toUuid(r.id),
          userId: dbUserId,
          name: r.name,
          priority: r.priority,
          field: r.field,
          matchType: r.matchType,
          matchValue: r.matchValue,
          targetCategoryId: toUuid(r.targetCategoryId),
          autoApply: r.autoApply,
          isActive: r.isActive,
          matchCount: r.matchCount,
        }))
      );
    }

    if (demo.seededBatches.length > 0) {
      await db.insert(importBatches).values(
        demo.seededBatches.map((b) => ({
          id: toUuid(b.id),
          userId: dbUserId,
          accountId: toUuid(b.accountId),
          fileName: b.fileName,
          fileHash: b.fileHash,
          bankFormat: b.bankFormat,
          totalRows: b.totalRows,
          importedRows: b.importedRows,
          duplicateRows: b.duplicateRows,
          status: b.status,
          importedAt: new Date(b.importedAt),
        }))
      );
    }

    for (const tx of demo.seededTransactions) {
      const dbTxId = toUuid(tx.id);
      const dbAccountId = toUuid(tx.accountId);
      await db.insert(transactions).values({
        id: dbTxId,
        userId: dbUserId,
        accountId: dbAccountId,
        importBatchId: tx.importBatchId ? toUuid(tx.importBatchId) : null,
        date: tx.date,
        postedDate: tx.postedDate || tx.date,
        amount: tx.amount,
        currency: tx.currency,
        merchant: tx.merchant || null,
        cleanDescription: tx.cleanDescription,
        rawDescription: tx.rawDescription,
        status: tx.status,
        isSplit: tx.isSplit,
        isReversal: tx.isReversal,
        deduplicationHash: tx.deduplicationHash || null,
        createdAt: new Date(tx.createdAt),
      });

      await db.insert(ledgerEntries).values(
        tx.ledgerEntries.map((le) => ({
          id: toUuid(le.id),
          transactionId: dbTxId,
          accountId: dbAccountId,
          categoryId: le.categoryId ? toUuid(le.categoryId) : null,
          entryType: le.entryType,
          amount: le.amount,
          description: le.description || null,
          isReversal: le.isReversal,
          sequenceIndex: le.sequenceIndex,
        }))
      );
    }

    if (demo.seededBudgets.length > 0) {
      await db.insert(budgets).values(
        demo.seededBudgets.map((b) => ({
          id: toUuid(b.id),
          userId: dbUserId,
          categoryId: toUuid(b.categoryId),
          period: b.period,
          amount: b.allocatedAmount.toFixed(2),
          alertThresholdPct: b.alertThresholdPct,
          startDate: b.startDate,
        }))
      );
    }

    if (demo.seededSubscriptions.length > 0) {
      await db.insert(subscriptions).values(
        demo.seededSubscriptions.map((s) => ({
          id: toUuid(s.id),
          userId: dbUserId,
          categoryId: s.categoryId ? toUuid(s.categoryId) : null,
          name: s.name,
          merchant: s.merchant || null,
          amount: s.amount.toFixed(2),
          billingCycle: s.billingCycle,
          annualizedAmount: s.annualizedAmount.toFixed(2),
          startDate: s.startDate,
          nextBillingDate: s.nextBillingDate,
          isActive: s.isActive,
        }))
      );
    }

    if (demo.seededCashFlowItems.length > 0) {
      await db.insert(cashFlowScheduledItems).values(
        demo.seededCashFlowItems.map((cf) => ({
          id: toUuid(cf.id),
          userId: dbUserId,
          accountId: toUuid(cf.accountId),
          name: cf.name,
          type: cf.type,
          amount: cf.amount.toFixed(2),
          frequency: cf.frequency,
          startDate: cf.startDate,
          endDate: cf.endDate ?? null,
          nextOccurrenceDate: cf.nextOccurrenceDate,
          isActive: cf.isActive,
        }))
      );
    }

    const initialStampDuty = calculateStampDuty(
      demo.seededGoal.locationCode,
      demo.seededGoal.targetPrice,
      demo.seededGoal.isFirstHomeBuyer,
      demo.seededGoal.customStampDuty
    );
    await db.insert(propertyGoals).values({
      id: crypto.randomUUID(),
      userId: dbUserId,
      goalName: demo.seededGoal.goalName,
      targetDate: demo.seededGoal.targetDate,
      targetYear: demo.seededGoal.targetYear,
      locationCode: demo.seededGoal.locationCode,
      targetCity: demo.seededGoal.targetCity,
      customLocationName: demo.seededGoal.customLocationName ?? null,
      isFirstHomeBuyer: demo.seededGoal.isFirstHomeBuyer,
      targetPropertyPrice: demo.seededGoal.targetPrice.toFixed(2),
      targetDepositPct: demo.seededGoal.depositPct.toFixed(2),
      targetDepositAmount: (
        (demo.seededGoal.targetPrice * demo.seededGoal.depositPct) /
        100
      ).toFixed(2),
      estimatedStampDuty: initialStampDuty.toFixed(2),
      customStampDuty:
        demo.seededGoal.customStampDuty !== null
          ? demo.seededGoal.customStampDuty.toFixed(2)
          : null,
      estimatedLmi: demo.seededGoal.estimatedLmi.toFixed(2),
      estimatedConveyancingAndFees: demo.seededGoal.conveyancingFees.toFixed(2),
      useLiveLiquidSavings: demo.seededGoal.useLiveLiquidSavings,
      currentSavingsAllocated: demo.seededGoal.currentSavingsAllocated.toFixed(2),
      monthlySavingsContribution: demo.seededGoal.monthlySavingsPace.toFixed(2),
      useFhss: demo.seededGoal.useFhss,
      fhssMarginalTaxRatePct: demo.seededGoal.fhssMarginalTaxRatePct.toFixed(2),
      useDhoas: demo.seededGoal.useDhoas,
      dhoasMode: demo.seededGoal.dhoasMode,
      dhoasEnlistmentDate: demo.seededGoal.dhoasEnlistmentDate,
      dhoasServiceType: demo.seededGoal.dhoasServiceType,
      dhoasMonthlySubsidy:
        demo.seededGoal.dhoasMonthlySubsidy !== null
          ? demo.seededGoal.dhoasMonthlySubsidy.toFixed(2)
          : null,
      dhoasLoanCap:
        demo.seededGoal.dhoasLoanCap !== null
          ? demo.seededGoal.dhoasLoanCap.toFixed(2)
          : null,
      dhoasLumpSumAmount: demo.seededGoal.dhoasLumpSumAmount.toFixed(2),
      notes: demo.seededGoal.notes ?? null,
    });

    if (demo.seededFhss.length > 0) {
      await db.insert(fhssContributions).values(
        demo.seededFhss.map((c) => ({
          id: toUuid(c.id),
          userId: dbUserId,
          financialYear: c.financialYear,
          contributionDate: c.date,
          amount: c.amount.toFixed(2),
          contributionType: c.contributionType,
          superFundName: c.fundName,
          bpayReference: c.bpayRef || null,
        }))
      );
    }

    if (demo.seededHouseholdMembers.length > 0) {
      await db.insert(householdMembers).values(
        demo.seededHouseholdMembers.map((m) => ({
          id: toUuid(m.id),
          userId: dbUserId,
          name: m.name,
          isSelf: m.isSelf,
          color: m.color,
          sortOrder: m.sortOrder,
          isActive: m.isActive,
        }))
      );
    }

    if (demo.seededHouseholdEntries.length > 0) {
      await db.insert(householdEntries).values(
        demo.seededHouseholdEntries.map((e) => ({
          id: toUuid(e.id),
          userId: dbUserId,
          memberId: toUuid(e.memberId),
          recipientMemberId: e.recipientMemberId ? toUuid(e.recipientMemberId) : null,
          categoryId: e.categoryId ? toUuid(e.categoryId) : null,
          categoryNameFallback: e.categoryNameFallback ?? null,
          linkedTransactionId: e.linkedTransactionId ? toUuid(e.linkedTransactionId) : null,
          entryType: e.entryType,
          amount: e.amount,
          date: e.date,
          description: e.description,
          notes: e.notes ?? null,
          status: e.status,
          createdAt: new Date(e.createdAt),
          updatedAt: new Date(e.updatedAt),
        }))
      );
    }
  } else {
    const clean = createCleanWorkspacePayload(dbUserId);
    await db.insert(categories).values(
      clean.seededCategories.map((c) => ({
        id: toUuid(c.id),
        userId: dbUserId,
        name: c.name,
        slug: c.slug,
        parentId: c.parentId ? toUuid(c.parentId) : null,
        type: c.type,
        color: c.color,
        icon: c.icon,
        isSystem: true,
        sortOrder: c.sortOrder,
      }))
    );

    await db.insert(accounts).values(
      clean.seededAccounts.map((a) => ({
        id: toUuid(a.id),
        userId: dbUserId,
        name: a.name,
        institution: a.institution,
        accountType: a.accountType,
        accountNumberLast4: a.accountNumberLast4,
        currency: a.currency,
        currentBalance: a.currentBalance,
        isOffsetAccount: a.isOffsetAccount,
        interestRatePct: a.interestRatePct,
        isActive: a.isActive,
      }))
    );

    await db.insert(classificationRules).values(
      clean.seededRules.map((r) => ({
        id: toUuid(r.id),
        userId: dbUserId,
        name: r.name,
        priority: r.priority,
        field: r.field,
        matchType: r.matchType,
        matchValue: r.matchValue,
        targetCategoryId: toUuid(r.targetCategoryId),
        autoApply: r.autoApply,
        isActive: r.isActive,
        matchCount: r.matchCount,
      }))
    );

    if (clean.seededHouseholdMembers.length > 0) {
      await db.insert(householdMembers).values(
        clean.seededHouseholdMembers.map((m) => ({
          id: toUuid(m.id),
          userId: dbUserId,
          name: m.name,
          isSelf: m.isSelf,
          color: m.color,
          sortOrder: m.sortOrder,
          isActive: m.isActive,
        }))
      );
    }
  }
}

export function wipeInMemoryUserWorkspace(userId: string): void {
  const removeMatching = <T extends { userId?: string }>(arr: T[]) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].userId === userId) {
        arr.splice(i, 1);
      }
    }
  };

  removeMatching(inMemoryTransactions);
  removeMatching(inMemoryBatches);
  removeMatching(inMemoryBudgetConfigs);
  removeMatching(inMemorySubscriptions);
  removeMatching(inMemoryCashFlowItems);
  removeMatching(inMemoryFhssContributions);
  removeMatching(inMemoryTaxProfiles);
  removeMatching(inMemoryTaxAssets);
  removeMatching(inMemoryHouseholdEntries);
  removeMatching(inMemoryHouseholdMembers);
  removeMatching(inMemoryRules);
  removeMatching(inMemoryAccounts);
  removeMatching(inMemoryCategories);
  removeMatching(inMemoryAuditLogs);
  inMemoryGoalConfigs.delete(userId);
}

export async function wipeDbUserWorkspace(userId: string): Promise<void> {
  const dbUserId = toUuid(userId);
  await db.delete(transactions).where(eq(transactions.userId, dbUserId));
  await db.delete(importBatches).where(eq(importBatches.userId, dbUserId));
  await db.delete(budgets).where(eq(budgets.userId, dbUserId));
  await db.delete(subscriptions).where(eq(subscriptions.userId, dbUserId));
  await db.delete(cashFlowScheduledItems).where(eq(cashFlowScheduledItems.userId, dbUserId));
  await db.delete(propertyGoals).where(eq(propertyGoals.userId, dbUserId));
  await db.delete(fhssContributions).where(eq(fhssContributions.userId, dbUserId));
  await db.delete(taxProfiles).where(eq(taxProfiles.userId, dbUserId));
  await db.delete(taxAssets).where(eq(taxAssets.userId, dbUserId));
  await db.delete(householdEntries).where(eq(householdEntries.userId, dbUserId));
  await db.delete(householdMembers).where(eq(householdMembers.userId, dbUserId));
  await db.delete(classificationRules).where(eq(classificationRules.userId, dbUserId));
  await db.delete(accounts).where(eq(accounts.userId, dbUserId));
  await db.delete(categories).where(eq(categories.userId, dbUserId));
  await db.delete(auditLogs).where(eq(auditLogs.userId, dbUserId));
}

// Initialize a default admin + demo workspace ONLY during automated test runs so
// existing ledger unit tests start ready, while dev/docker instances launch /setup.
if (process.env.NODE_ENV === "test" && !memStore.initializedForTest) {
  memStore.initializedForTest = true;
  const nowIso = new Date().toISOString();
  inMemoryUsers.push({
    id: DEFAULT_USER_ID,
    email: "admin@corecapital.local",
    name: "CoreCapital Test Admin",
    passwordHash: hashPassword("TestAdmin123!"),
    role: "admin",
    isActive: true,
    sessionVersion: 1,
    baseCurrency: "AUD",
    lastLoginAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  seedInMemoryWorkspace(DEFAULT_USER_ID, "demo", true);
}
