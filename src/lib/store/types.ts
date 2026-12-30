import crypto from "crypto";
import type { AtoDeductionCategory, DepreciationMethod, HomeOfficeMethod } from "../australian-tax";
import type { DhoasConfigMode, PropertyLocationCode } from "../australian-finance";
import type { CloudBackupConfig } from "../backup-engine";

export const DEFAULT_USER_ID = "usr-00000000-0000-0000-0000-000000000000";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Deterministically converts non-UUID string identifiers (e.g. "cat-1", "tx-1")
 * into valid RFC-4122 UUIDs for PostgreSQL uuid columns. Passes valid UUIDs through unchanged.
 */
export function toUuid(id: string): string {
  if (UUID_REGEX.test(id)) return id.toLowerCase();
  const hex = crypto.createHash("sha256").update(id).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: "admin" | "user";
  isActive: boolean;
  sessionVersion: number;
  baseCurrency: string;
  cloudConfig?: CloudBackupConfig;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccountRecord {
  id: string;
  userId: string;
  name: string;
  institution: string;
  accountType: string;
  accountNumberLast4: string;
  currency: string;
  currentBalance: string;
  isOffsetAccount: boolean;
  interestRatePct: string;
  isActive: boolean;
}

export interface CategoryRecord {
  id: string;
  userId: string;
  name: string;
  slug: string;
  parentId: string | null;
  type: string;
  color: string;
  icon: string;
  sortOrder: number;
}

export interface RuleRecord {
  id: string;
  userId: string;
  name: string;
  priority: number;
  field: string;
  matchType: string;
  matchValue: string;
  targetCategoryId: string;
  autoApply: boolean;
  isActive: boolean;
  matchCount: number;
}

export interface TransactionWithLedger {
  id: string;
  userId: string;
  accountId: string;
  accountName?: string;
  importBatchId?: string | null;
  date: string;
  postedDate?: string | null;
  amount: string; // numeric(12, 2)
  currency: string;
  merchant?: string | null;
  cleanDescription: string;
  rawDescription: string;
  status: "pending" | "posted" | "reversed";
  isSplit: boolean;
  isReversal: boolean;
  reversesTransactionId?: string | null;
  reversalReason?: string | null;
  deduplicationHash?: string | null;
  notes?: string | null;
  taxDeductionCategory?: AtoDeductionCategory | null;
  workUsePercent?: number;
  createdAt: string;
  ledgerEntries: {
    id: string;
    transactionId: string;
    accountId: string;
    categoryId?: string | null;
    categoryName?: string;
    categoryColor?: string;
    entryType: "debit" | "credit";
    amount: string;
    description?: string | null;
    isReversal: boolean;
    reversedEntryId?: string | null;
    sequenceIndex: number;
  }[];
}

export interface TransactionQueryFilters {
  accountId?: string;
  categoryId?: string;
  search?: string;
  status?: string;
  excludeReversals?: boolean;
  type?: "all" | "expense" | "income" | "transfer" | "split";
  dateFrom?: string;
  dateTo?: string;
}

export interface TransactionCursor {
  date: string; // YYYY-MM-DD
  createdAt: string; // ISO-8601
  id: string;
}

export interface PaginatedTransactionsQuery extends TransactionQueryFilters {
  limit?: number;
  cursor?: TransactionCursor | string | null;
  includeSubcategories?: boolean;
}

export interface PaginatedTransactionsResult {
  items: TransactionWithLedger[];
  nextCursor: string | null;
  hasMore: boolean;
  totalMatchingCount: number;
  summary: {
    activeCount: number;
    totalInflow: number;
    totalOutflow: number;
    netCashFlow: number;
  };
  ledgerStats: {
    total: number;
    posted: number;
    reversed: number;
    reversals: number;
  };
}

export function encodeTransactionCursor(cursor: TransactionCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeTransactionCursor(
  raw?: TransactionCursor | string | null
): TransactionCursor | null {
  if (!raw) return null;
  try {
    const parsed =
      typeof raw === "string"
        ? (JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<TransactionCursor>)
        : raw;

    if (
      !parsed ||
      typeof parsed.date !== "string" ||
      !ISO_DATE_REGEX.test(parsed.date) ||
      typeof parsed.createdAt !== "string" ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== "string" ||
      !parsed.id.trim()
    ) {
      return null;
    }

    return {
      date: parsed.date,
      createdAt: parsed.createdAt,
      id: parsed.id,
    };
  } catch {
    return null;
  }
}

export type BudgetPeriodScope = "all" | "current_period";

export interface BudgetQueryOptions {
  scope?: BudgetPeriodScope;
  referenceDate?: string; // YYYY-MM-DD
}

export interface BudgetPeriodWindow {
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  label: string;
}

export interface BudgetItem {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  parentCategoryId: string | null;
  parentCategoryName: string | null;
  alertThresholdPct: number;
  period: "monthly" | "weekly" | "yearly";
  allocatedAmount: number;
  spentAmount: number;
  remainingAmount: number;
  percentageSpent: number;
  status: "normal" | "warning" | "overrun";
}

export interface CategoryUsageCount {
  transactions: number;
  rules: number;
  budgets: number;
}

export interface SubscriptionItem {
  id: string;
  userId?: string;
  name: string;
  merchant?: string;
  amount: number;
  billingCycle: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually";
  annualizedAmount: number;
  startDate: string;
  nextBillingDate: string;
  categoryId?: string;
  categoryName?: string;
  categoryColor?: string;
  isActive: boolean;
  notes?: string;
}

export interface FhssContributionRecord {
  id: string;
  userId?: string;
  amount: number;
  contributionType: "concessional" | "non_concessional";
  date: string;
  financialYear: string;
  fundName: string;
  bpayRef?: string;
}

export type CashFlowFrequency =
  | "weekly"
  | "fortnightly"
  | "monthly"
  | "quarterly"
  | "annually"
  | "one_off";

export interface CashFlowScheduledItemRecord {
  id: string;
  userId: string;
  accountId: string;
  accountName?: string;
  name: string;
  type: "income" | "expense";
  amount: number;
  frequency: CashFlowFrequency;
  startDate: string;
  endDate?: string | null;
  nextOccurrenceDate: string;
  isActive: boolean;
}

export interface PropertyGoalConfig {
  userId?: string;
  goalName: string;
  targetDate: string; // YYYY-MM-DD
  targetYear: number;
  locationCode: PropertyLocationCode;
  targetCity: string;
  customLocationName?: string | null;
  isFirstHomeBuyer: boolean;
  targetPrice: number;
  depositPct: number;
  customStampDuty: number | null;
  conveyancingFees: number;
  estimatedLmi: number;
  useLiveLiquidSavings: boolean;
  currentSavingsAllocated: number;
  monthlySavingsPace: number;
  useFhss: boolean;
  fhssMarginalTaxRatePct: number;
  useDhoas: boolean;
  dhoasMode: DhoasConfigMode;
  dhoasEnlistmentDate: string;
  dhoasServiceType: "permanent" | "reserve";
  dhoasMonthlySubsidy: number | null;
  dhoasLoanCap: number | null;
  dhoasLumpSumAmount: number;
  notes?: string | null;
}

export interface ImportBatchItem {
  id: string;
  userId: string;
  accountId: string;
  fileName: string;
  fileHash: string;
  bankFormat: string;
  totalRows: number;
  importedRows: number;
  duplicateRows: number;
  status: string;
  importedAt: string;
}

export interface AuditLogItem {
  id: string;
  userId?: string;
  entityType: string;
  entityId: string;
  action: string;
  reason: string;
  timestamp: string;
}

export interface TaxProfileRecord {
  id: string;
  userId: string;
  financialYear: string;
  grossIncomeOverride: number | null;
  taxWithheld: number;
  frankingCredits: number;
  fitoOffset: number;
  medicareExempt: boolean;
  medicareDaysNotExempt: number;
  homeOfficeMethod: HomeOfficeMethod;
  wfhHours: number;
  homeOfficeActualCost: number;
  homeOfficeWorkPercent: number;
  laundryLoads: number;
  laundryMixed: boolean;
  superNoticeSubmitted: boolean;
  includeFhssConcessional: boolean;
  notes: string | null;
}

export interface TaxAssetRecord {
  id: string;
  userId: string;
  purchaseDate: string;
  financialYear: string;
  cost: number;
  effectiveLifeYears: number;
  method: DepreciationMethod;
  workUsePercent: number;
  description: string;
  notes: string | null;
}

export type HouseholdEntryType = "expense" | "income" | "settlement";

export interface HouseholdMemberRecord {
  id: string;
  userId: string;
  name: string;
  isSelf: boolean;
  color: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HouseholdEntryRecord {
  id: string;
  userId: string;
  memberId: string;
  memberName?: string;
  memberColor?: string;
  recipientMemberId?: string | null;
  recipientMemberName?: string | null;
  categoryId?: string | null;
  categoryNameFallback?: string | null;
  categoryName?: string;
  categoryColor?: string;
  linkedTransactionId?: string | null;
  linkedAccountName?: string | null;
  entryType: HouseholdEntryType;
  amount: string; // CoreCapital sign: negative = expense/settlement, positive = income
  date: string; // YYYY-MM-DD
  description: string;
  notes?: string | null;
  status: "active" | "reversed";
  createdAt: string;
  updatedAt: string;
}

export interface HouseholdTransactionLinkSummary {
  entryId: string;
  transactionId: string;
  memberId: string;
  memberName: string;
  entryType: HouseholdEntryType;
  recipientMemberId?: string | null;
  amount: string;
}
