import fs from "fs/promises";
import path from "path";
import type {
  AccountRecord,
  BudgetItem,
  CashFlowScheduledItemRecord,
  CategoryRecord,
  FhssContributionRecord,
  HouseholdEntryRecord,
  HouseholdMemberRecord,
  PropertyGoalConfig,
  RuleRecord,
  SubscriptionItem,
  TaxAssetRecord,
  TaxProfileRecord,
  TransactionWithLedger,
} from "@/lib/store";
import type { AtoDeductionCategory } from "@/lib/australian-tax";
import { formatCurrency, formatDate, summarizeAccountNetWorth } from "@/lib/utils";

export interface CloudBackupConfig {
  dropboxEnabled: boolean;
  dropboxAccessToken?: string;
  dropboxFolder: string;
  gdriveEnabled: boolean;
  gdriveAccessToken?: string;
  gdriveFolderId?: string;
  webdavEnabled: boolean;
  webdavUrl?: string;
  webdavUsername?: string;
  webdavPassword?: string;
  lastCloudSyncAt?: string;
  lastCloudProvider?: string;
}

export interface MaskedCloudBackupConfig {
  dropboxEnabled: boolean;
  dropboxHasToken: boolean;
  dropboxFolder: string;
  gdriveEnabled: boolean;
  gdriveHasToken: boolean;
  gdriveFolderId: string;
  webdavEnabled: boolean;
  webdavUrl: string;
  webdavUsername: string;
  webdavHasPassword: boolean;
  lastCloudSyncAt?: string;
  lastCloudProvider?: string;
}

export interface RawBudgetBackupRecord {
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

export interface CoreCapitalBackupPayload {
  schemaVersion: "corecapital-v1";
  exportedAt: string;
  baseCurrency: string;
  accounts: AccountRecord[];
  categories: CategoryRecord[];
  rules: RuleRecord[];
  transactions: TransactionWithLedger[];
  budgets: RawBudgetBackupRecord[];
  subscriptions: SubscriptionItem[];
  cashFlowItems: CashFlowScheduledItemRecord[];
  propertyGoal: PropertyGoalConfig | null;
  fhssContributions: FhssContributionRecord[];
  taxProfiles?: TaxProfileRecord[];
  taxAssets?: TaxAssetRecord[];
  householdMembers?: HouseholdMemberRecord[];
  householdEntries?: HouseholdEntryRecord[];
}

export interface ServerSnapshotMeta {
  filename: string;
  createdAt: string;
  sizeBytes: number;
  transactionCount: number;
  accountCount: number;
}

export interface OfflineSyncMutation {
  mutationId: string;
  kind: "create_transaction";
  createdAt: string;
  payload: {
    accountId: string;
    date: string;
    amount: number;
    cleanDescription: string;
    merchant?: string;
    categoryId?: string;
    isSplit?: boolean;
    splits?: Array<{ categoryId: string; amount: number; description?: string }>;
    notes?: string;
    taxDeductionCategory?: AtoDeductionCategory | null;
    workUsePercent?: number;
    shareInHousehold?: boolean;
    householdMemberId?: string;
  };
}

export type CsvExportType =
  | "transactions"
  | "ledger"
  | "accounts"
  | "budgets"
  | "subscriptions"
  | "cashflow"
  | "household";

const g = globalThis as typeof globalThis & {
  __coreCapitalMemorySnapshots?: Map<string, string>;
};

function getMemorySnapshots(): Map<string, string> {
  if (!g.__coreCapitalMemorySnapshots) {
    g.__coreCapitalMemorySnapshots = new Map();
  }
  return g.__coreCapitalMemorySnapshots;
}

export function getDefaultCloudBackupConfig(): CloudBackupConfig {
  return {
    dropboxEnabled: false,
    dropboxFolder: "/CoreCapital",
    gdriveEnabled: false,
    gdriveFolderId: "",
    webdavEnabled: false,
    webdavUrl: "",
    webdavUsername: "",
  };
}

export function maskCloudBackupConfig(
  cfg?: Partial<CloudBackupConfig> | null
): MaskedCloudBackupConfig {
  const merged = { ...getDefaultCloudBackupConfig(), ...(cfg || {}) };
  return {
    dropboxEnabled: Boolean(merged.dropboxEnabled && merged.dropboxAccessToken),
    dropboxHasToken: Boolean(merged.dropboxAccessToken),
    dropboxFolder: merged.dropboxFolder || "/CoreCapital",
    gdriveEnabled: Boolean(merged.gdriveEnabled && merged.gdriveAccessToken),
    gdriveHasToken: Boolean(merged.gdriveAccessToken),
    gdriveFolderId: merged.gdriveFolderId || "",
    webdavEnabled: Boolean(merged.webdavEnabled && merged.webdavUrl),
    webdavUrl: merged.webdavUrl || "",
    webdavUsername: merged.webdavUsername || "",
    webdavHasPassword: Boolean(merged.webdavPassword),
    lastCloudSyncAt: merged.lastCloudSyncAt,
    lastCloudProvider: merged.lastCloudProvider,
  };
}

export function getBackupDir(): string {
  return process.env.BACKUP_DIR || path.join(process.cwd(), "data", "backups");
}

export function isSafeSnapshotFilename(filename: string): boolean {
  return /^[a-zA-Z0-9._-]+\.json$/.test(filename);
}

export function getUserSnapshotPrefix(userId: string): string {
  const safeSlice = userId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "user";
  return `corecapital-snapshot-${safeSlice}-`;
}

export function validateBackupPayload(raw: unknown): CoreCapitalBackupPayload {
  if (!raw || typeof raw !== "object") {
    throw new Error("Backup payload must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== "corecapital-v1") {
    throw new Error("Unsupported backup schemaVersion. Expected 'corecapital-v1'.");
  }
  if (!Array.isArray(obj.accounts)) {
    throw new Error("Backup payload is missing 'accounts' array.");
  }
  if (!Array.isArray(obj.transactions)) {
    throw new Error("Backup payload is missing 'transactions' array.");
  }

  return {
    schemaVersion: "corecapital-v1",
    exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : new Date().toISOString(),
    baseCurrency: typeof obj.baseCurrency === "string" ? obj.baseCurrency : "AUD",
    accounts: obj.accounts as AccountRecord[],
    categories: Array.isArray(obj.categories) ? (obj.categories as CategoryRecord[]) : [],
    rules: Array.isArray(obj.rules) ? (obj.rules as RuleRecord[]) : [],
    transactions: obj.transactions as TransactionWithLedger[],
    budgets: Array.isArray(obj.budgets) ? (obj.budgets as RawBudgetBackupRecord[]) : [],
    subscriptions: Array.isArray(obj.subscriptions) ? (obj.subscriptions as SubscriptionItem[]) : [],
    cashFlowItems: Array.isArray(obj.cashFlowItems)
      ? (obj.cashFlowItems as CashFlowScheduledItemRecord[])
      : [],
    propertyGoal:
      obj.propertyGoal && typeof obj.propertyGoal === "object"
        ? (obj.propertyGoal as PropertyGoalConfig)
        : null,
    fhssContributions: Array.isArray(obj.fhssContributions)
      ? (obj.fhssContributions as FhssContributionRecord[])
      : [],
    taxProfiles: Array.isArray(obj.taxProfiles)
      ? (obj.taxProfiles as TaxProfileRecord[])
      : [],
    taxAssets: Array.isArray(obj.taxAssets)
      ? (obj.taxAssets as TaxAssetRecord[])
      : [],
    householdMembers: Array.isArray(obj.householdMembers)
      ? (obj.householdMembers as HouseholdMemberRecord[])
      : [],
    householdEntries: Array.isArray(obj.householdEntries)
      ? (obj.householdEntries as HouseholdEntryRecord[])
      : [],
  };
}

function csvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '""';
  return `"${String(val).replace(/"/g, '""')}"`;
}

export function buildCsvExport(params: {
  type: CsvExportType;
  accounts: AccountRecord[];
  transactions: TransactionWithLedger[];
  budgets: BudgetItem[];
  subscriptions: SubscriptionItem[];
  cashFlowItems: CashFlowScheduledItemRecord[];
  householdEntries?: HouseholdEntryRecord[];
}): string {
  const {
    type,
    accounts,
    transactions,
    budgets,
    subscriptions,
    cashFlowItems,
    householdEntries = [],
  } = params;
  const accountMap = new Map(accounts.map((a) => [a.id, a.name]));

  if (type === "household") {
    const header =
      "Date,Type,Description,Category,Member,Recipient,Amount,Linked_Bank_Tx,Notes";
    const rows = householdEntries.map((e) =>
      [
        e.date,
        e.entryType,
        e.description,
        e.categoryName || e.categoryNameFallback || "Uncategorized",
        e.memberName || "",
        e.recipientMemberName || "",
        parseFloat(e.amount).toFixed(2),
        e.linkedTransactionId || "",
        e.notes || "",
      ]
        .map(csvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }

  if (type === "accounts") {
    const header = "Name,Institution,Type,Last4,Currency,Balance,Offset,Interest_Rate_Pct,Active";
    const rows = accounts.map((a) =>
      [
        a.name,
        a.institution,
        a.accountType,
        a.accountNumberLast4,
        a.currency,
        a.currentBalance,
        a.isOffsetAccount,
        a.interestRatePct,
        a.isActive,
      ]
        .map(csvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }

  if (type === "budgets") {
    const header = "Category,Parent_Category,Period,Allocated,Spent,Remaining,Pct_Spent,Alert_Threshold_Pct,Status";
    const rows = budgets.map((b) =>
      [
        b.categoryName,
        b.parentCategoryName || "",
        b.period,
        b.allocatedAmount.toFixed(2),
        b.spentAmount.toFixed(2),
        b.remainingAmount.toFixed(2),
        b.percentageSpent.toFixed(1),
        b.alertThresholdPct,
        b.status,
      ]
        .map(csvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }

  if (type === "subscriptions") {
    const header = "Name,Merchant,Billing_Cycle,Amount,Annualized_Amount,Category,Next_Billing_Date,Active,Notes";
    const rows = subscriptions.map((s) =>
      [
        s.name,
        s.merchant || "",
        s.billingCycle,
        s.amount.toFixed(2),
        s.annualizedAmount.toFixed(2),
        s.categoryName || "",
        s.nextBillingDate,
        s.isActive,
        s.notes || "",
      ]
        .map(csvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }

  if (type === "cashflow") {
    const header = "Name,Type,Frequency,Amount,Account,Start_Date,Next_Occurrence_Date,End_Date,Active";
    const rows = cashFlowItems.map((cf) =>
      [
        cf.name,
        cf.type,
        cf.frequency,
        cf.amount.toFixed(2),
        cf.accountName || accountMap.get(cf.accountId) || "",
        cf.startDate,
        cf.nextOccurrenceDate,
        cf.endDate || "",
        cf.isActive,
      ]
        .map(csvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }

  if (type === "ledger") {
    const header =
      "Created_At,Date,Transaction_ID,Account,Status,Is_Reversal,Reverses_Transaction_ID,Reversal_Reason,Entry_Index,Entry_Type,Category,Entry_Amount,Description,Dedup_Hash";
    const rows: string[] = [];
    const sorted = [...transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const tx of sorted) {
      const accName = tx.accountName || accountMap.get(tx.accountId) || "";
      if (tx.ledgerEntries.length === 0) {
        rows.push(
          [
            tx.createdAt,
            tx.date,
            tx.id,
            accName,
            tx.status,
            tx.isReversal,
            tx.reversesTransactionId || "",
            tx.reversalReason || "",
            0,
            parseFloat(tx.amount) >= 0 ? "credit" : "debit",
            "Uncategorized",
            Math.abs(parseFloat(tx.amount) || 0).toFixed(2),
            tx.cleanDescription,
            tx.deduplicationHash || "",
          ]
            .map(csvCell)
            .join(",")
        );
      } else {
        for (const le of tx.ledgerEntries) {
          rows.push(
            [
              tx.createdAt,
              tx.date,
              tx.id,
              accName,
              tx.status,
              le.isReversal || tx.isReversal,
              tx.reversesTransactionId || "",
              tx.reversalReason || "",
              le.sequenceIndex,
              le.entryType,
              le.categoryName || "Uncategorized",
              le.amount,
              le.description || tx.cleanDescription,
              tx.deduplicationHash || "",
            ]
              .map(csvCell)
              .join(",")
          );
        }
      }
    }
    return [header, ...rows].join("\n");
  }

  // Default: active & posted transactions summary
  const header = "Date,Account,Description,Merchant,Category,Type,Amount,Currency,Status,Split,Notes";
  const rows = [...transactions]
    .filter((tx) => !tx.isReversal && tx.status !== "reversed")
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((tx) => {
      const amt = parseFloat(tx.amount) || 0;
      const categoryLabel = tx.isSplit
        ? `Split (${tx.ledgerEntries.map((le) => le.categoryName || "Uncategorized").join(" / ")})`
        : tx.ledgerEntries[0]?.categoryName || "Uncategorized";
      return [
        tx.date,
        tx.accountName || accountMap.get(tx.accountId) || "",
        tx.cleanDescription,
        tx.merchant || "",
        categoryLabel,
        amt >= 0 ? "Income" : "Expense",
        amt.toFixed(2),
        tx.currency,
        tx.status,
        tx.isSplit,
        tx.notes || "",
      ]
        .map(csvCell)
        .join(",");
    });
  return [header, ...rows].join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function generateFinancialReportMarkdown(params: {
  userName: string;
  baseCurrency: string;
  accounts: AccountRecord[];
  budgets: BudgetItem[];
  subscriptions: SubscriptionItem[];
  transactions: TransactionWithLedger[];
  propertyGoal: PropertyGoalConfig | null;
}): string {
  const { userName, baseCurrency, accounts, budgets, subscriptions, transactions, propertyGoal } = params;
  const activeAccounts = accounts.filter((a) => a.isActive);
  const nw = summarizeAccountNetWorth(activeAccounts);
  const activeSubs = subscriptions.filter((s) => s.isActive);
  const annualSubsTotal = activeSubs.reduce((s, sub) => s + sub.annualizedAmount, 0);
  const activeTx = transactions
    .filter((t) => !t.isReversal && t.status !== "reversed")
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 50);

  const lines: string[] = [];
  lines.push(`# CoreCapital Financial Report — ${userName}`);
  lines.push(`Generated on ${new Date().toISOString().slice(0, 10)} • Base Currency: ${baseCurrency}`);
  lines.push("");
  lines.push("## Accounts & Net Worth Summary");
  lines.push(`- **Active Accounts:** ${activeAccounts.length}`);
  lines.push(`- **Total Assets:** ${formatCurrency(nw.totalAssets, baseCurrency)}`);
  lines.push(`- **Total Liabilities:** ${formatCurrency(nw.totalLiabilities, baseCurrency)}`);
  lines.push(`- **Net Worth:** ${formatCurrency(nw.netWorth, baseCurrency)}`);
  lines.push("");
  if (activeAccounts.length > 0) {
    lines.push("| Account | Institution | Type | Balance |");
    lines.push("|---|---|---|---:|");
    for (const a of activeAccounts) {
      lines.push(
        `| ${a.name} | ${a.institution} | ${a.accountType} | ${formatCurrency(a.currentBalance, a.currency || baseCurrency)} |`
      );
    }
    lines.push("");
  }

  if (propertyGoal) {
    lines.push("## Property Goal");
    lines.push(`- **Goal:** ${propertyGoal.goalName} (${propertyGoal.targetCity}, ${propertyGoal.locationCode})`);
    lines.push(`- **Target Property Price:** ${formatCurrency(propertyGoal.targetPrice, baseCurrency)}`);
    lines.push(`- **Target Deposit (${propertyGoal.depositPct}%):** ${formatCurrency((propertyGoal.targetPrice * propertyGoal.depositPct) / 100, baseCurrency)}`);
    lines.push(`- **Target Date:** ${propertyGoal.targetDate}`);
    lines.push("");
  }

  lines.push("## Budgets & Caps");
  if (budgets.length === 0) {
    lines.push("_No budgets configured._");
  } else {
    lines.push("| Category | Period | Spent | Cap | Status |");
    lines.push("|---|---|---:|---:|---|");
    for (const b of budgets) {
      lines.push(
        `| ${b.parentCategoryName ? `${b.parentCategoryName} › ${b.categoryName}` : b.categoryName} | ${b.period} | ${formatCurrency(b.spentAmount, baseCurrency)} | ${formatCurrency(b.allocatedAmount, baseCurrency)} | ${b.status.toUpperCase()} (${b.percentageSpent.toFixed(1)}%) |`
      );
    }
  }
  lines.push("");

  lines.push(`## Active Subscriptions (${activeSubs.length} • ${formatCurrency(annualSubsTotal, baseCurrency)} / yr)`);
  if (activeSubs.length === 0) {
    lines.push("_No active subscriptions._");
  } else {
    lines.push("| Name | Cycle | Amount | Annualized | Next Billing |");
    lines.push("|---|---|---:|---:|---|");
    for (const s of activeSubs) {
      lines.push(
        `| ${s.name} | ${s.billingCycle} | ${formatCurrency(s.amount, baseCurrency)} | ${formatCurrency(s.annualizedAmount, baseCurrency)} | ${s.nextBillingDate} |`
      );
    }
  }
  lines.push("");

  lines.push(`## Recent Transactions (Latest ${activeTx.length})`);
  if (activeTx.length === 0) {
    lines.push("_No transactions recorded._");
  } else {
    lines.push("| Date | Account | Description | Category | Amount |");
    lines.push("|---|---|---|---|---:|");
    for (const tx of activeTx) {
      const catLabel = tx.isSplit
        ? `Split (${tx.ledgerEntries.length})`
        : tx.ledgerEntries[0]?.categoryName || "Uncategorized";
      lines.push(
        `| ${tx.date} | ${tx.accountName || "—"} | ${tx.cleanDescription} | ${catLabel} | ${formatCurrency(tx.amount, tx.currency || baseCurrency)} |`
      );
    }
  }

  return lines.join("\n");
}

export function generateFinancialReportHtml(params: {
  userName: string;
  baseCurrency: string;
  accounts: AccountRecord[];
  budgets: BudgetItem[];
  subscriptions: SubscriptionItem[];
  transactions: TransactionWithLedger[];
  propertyGoal: PropertyGoalConfig | null;
}): string {
  const { userName, baseCurrency, accounts, budgets, subscriptions, transactions, propertyGoal } = params;
  const activeAccounts = accounts.filter((a) => a.isActive);
  const netBalance = summarizeAccountNetWorth(activeAccounts).netWorth;
  const activeSubs = subscriptions.filter((s) => s.isActive);
  const annualSubsTotal = activeSubs.reduce((s, sub) => s + sub.annualizedAmount, 0);
  const activeTx = transactions
    .filter((t) => !t.isReversal && t.status !== "reversed")
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 75);

  const accountRows = activeAccounts
    .map(
      (a) => `<tr>
        <td><strong>${escapeHtml(a.name)}</strong></td>
        <td>${escapeHtml(a.institution)}</td>
        <td>${escapeHtml(a.accountType)}</td>
        <td class="num">${escapeHtml(formatCurrency(a.currentBalance, a.currency || baseCurrency))}</td>
      </tr>`
    )
    .join("");

  const budgetRows = budgets
    .map(
      (b) => `<tr>
        <td>${escapeHtml(b.parentCategoryName ? `${b.parentCategoryName} › ${b.categoryName}` : b.categoryName)}</td>
        <td>${escapeHtml(b.period)}</td>
        <td class="num">${escapeHtml(formatCurrency(b.spentAmount, baseCurrency))}</td>
        <td class="num">${escapeHtml(formatCurrency(b.allocatedAmount, baseCurrency))}</td>
        <td>${escapeHtml(b.status.toUpperCase())} (${b.percentageSpent.toFixed(1)}%)</td>
      </tr>`
    )
    .join("");

  const txRows = activeTx
    .map((tx) => {
      const catLabel = tx.isSplit
        ? `Split (${tx.ledgerEntries.length})`
        : tx.ledgerEntries[0]?.categoryName || "Uncategorized";
      return `<tr>
        <td>${escapeHtml(formatDate(tx.date))}</td>
        <td>${escapeHtml(tx.accountName || "—")}</td>
        <td><strong>${escapeHtml(tx.cleanDescription)}</strong></td>
        <td>${escapeHtml(catLabel)}</td>
        <td class="num">${escapeHtml(formatCurrency(tx.amount, tx.currency || baseCurrency))}</td>
      </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CoreCapital Financial Report — ${escapeHtml(userName)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 32px; line-height: 1.5; }
    h1 { margin: 0 0 4px; font-size: 24px; }
    h2 { margin: 28px 0 10px; font-size: 16px; }
    .sub { color: #475569; font-size: 13px; margin-bottom: 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 24px; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px 14px; background: #f8fafc; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #64748b; }
    .val { font-size: 18px; font-weight: 700; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    @media print { body { margin: 16px; } }
  </style>
</head>
<body>
  <h1>CoreCapital Financial Report</h1>
  <div class="sub">${escapeHtml(userName)} • Generated ${escapeHtml(formatDate(new Date()))} • Currency: ${escapeHtml(baseCurrency)}</div>

  <div class="grid">
    <div class="card"><div class="label">Active Accounts</div><div class="val">${activeAccounts.length}</div></div>
    <div class="card"><div class="label">Net Balance</div><div class="val">${escapeHtml(formatCurrency(netBalance, baseCurrency))}</div></div>
    <div class="card"><div class="label">Annual Subscriptions</div><div class="val">${escapeHtml(formatCurrency(annualSubsTotal, baseCurrency))}</div></div>
    ${
      propertyGoal
        ? `<div class="card"><div class="label">Property Target</div><div class="val">${escapeHtml(formatCurrency(propertyGoal.targetPrice, baseCurrency))}</div></div>`
        : ""
    }
  </div>

  <h2>Accounts</h2>
  <table>
    <thead><tr><th>Account</th><th>Institution</th><th>Type</th><th class="num">Balance</th></tr></thead>
    <tbody>${accountRows || '<tr><td colspan="4">No active accounts.</td></tr>'}</tbody>
  </table>

  <h2>Budgets &amp; Caps</h2>
  <table>
    <thead><tr><th>Category</th><th>Period</th><th class="num">Spent</th><th class="num">Cap</th><th>Status</th></tr></thead>
    <tbody>${budgetRows || '<tr><td colspan="5">No budgets configured.</td></tr>'}</tbody>
  </table>

  <h2>Recent Transactions (${activeTx.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Account</th><th>Description</th><th>Category</th><th class="num">Amount</th></tr></thead>
    <tbody>${txRows || '<tr><td colspan="5">No transactions logged.</td></tr>'}</tbody>
  </table>
</body>
</html>`;
}

export async function saveServerSnapshot(
  userId: string,
  payload: CoreCapitalBackupPayload
): Promise<ServerSnapshotMeta> {
  const prefix = getUserSnapshotPrefix(userId);
  const filename = `${prefix}${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const json = JSON.stringify(payload, null, 2);

  if (process.env.CORECAPITAL_USE_IN_MEMORY === "true" || process.env.NODE_ENV === "test") {
    getMemorySnapshots().set(filename, json);
  } else {
    const dir = getBackupDir();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, filename), json, "utf8");
  }

  return {
    filename,
    createdAt: new Date().toISOString(),
    sizeBytes: Buffer.byteLength(json, "utf8"),
    transactionCount: payload.transactions.length,
    accountCount: payload.accounts.length,
  };
}

export async function listServerSnapshots(userId: string): Promise<ServerSnapshotMeta[]> {
  const prefix = getUserSnapshotPrefix(userId);

  if (process.env.CORECAPITAL_USE_IN_MEMORY === "true" || process.env.NODE_ENV === "test") {
    const entries: ServerSnapshotMeta[] = [];
    for (const [filename, json] of getMemorySnapshots().entries()) {
      if (!filename.startsWith(prefix)) continue;
      try {
        const parsed = JSON.parse(json) as Partial<CoreCapitalBackupPayload>;
        entries.push({
          filename,
          createdAt: parsed.exportedAt || new Date().toISOString(),
          sizeBytes: Buffer.byteLength(json, "utf8"),
          transactionCount: Array.isArray(parsed.transactions) ? parsed.transactions.length : 0,
          accountCount: Array.isArray(parsed.accounts) ? parsed.accounts.length : 0,
        });
      } catch {
        // ignore invalid snapshot
      }
    }
    return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const dir = getBackupDir();
  try {
    const files = await fs.readdir(dir);
    const out: ServerSnapshotMeta[] = [];
    for (const f of files) {
      if (!isSafeSnapshotFilename(f) || !f.startsWith(prefix)) continue;
      const fullPath = path.join(dir, f);
      const stat = await fs.stat(fullPath);
      const raw = await fs.readFile(fullPath, "utf8");
      let transactionCount = 0;
      let accountCount = 0;
      try {
        const parsed = JSON.parse(raw) as Partial<CoreCapitalBackupPayload>;
        transactionCount = Array.isArray(parsed.transactions) ? parsed.transactions.length : 0;
        accountCount = Array.isArray(parsed.accounts) ? parsed.accounts.length : 0;
      } catch {
        // ignore
      }
      out.push({
        filename: f,
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        transactionCount,
        accountCount,
      });
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function readServerSnapshot(
  userId: string,
  filename: string
): Promise<CoreCapitalBackupPayload | null> {
  if (!isSafeSnapshotFilename(filename) || !filename.startsWith(getUserSnapshotPrefix(userId))) {
    return null;
  }

  let raw: string | null = null;
  if (process.env.CORECAPITAL_USE_IN_MEMORY === "true" || process.env.NODE_ENV === "test") {
    raw = getMemorySnapshots().get(filename) ?? null;
  } else {
    const dir = path.resolve(getBackupDir());
    const fullPath = path.resolve(dir, filename);
    if (!fullPath.startsWith(`${dir}${path.sep}`)) return null;
    try {
      raw = await fs.readFile(fullPath, "utf8");
    } catch {
      return null;
    }
  }

  if (!raw) return null;
  return validateBackupPayload(JSON.parse(raw));
}

export async function deleteServerSnapshot(userId: string, filename: string): Promise<boolean> {
  if (!isSafeSnapshotFilename(filename) || !filename.startsWith(getUserSnapshotPrefix(userId))) {
    return false;
  }

  if (process.env.CORECAPITAL_USE_IN_MEMORY === "true" || process.env.NODE_ENV === "test") {
    return getMemorySnapshots().delete(filename);
  }

  const dir = path.resolve(getBackupDir());
  const fullPath = path.resolve(dir, filename);
  if (!fullPath.startsWith(`${dir}${path.sep}`)) return false;
  try {
    await fs.unlink(fullPath);
    return true;
  } catch {
    return false;
  }
}

export async function pushBackupToDropbox(
  accessToken: string,
  folderPath: string,
  filename: string,
  jsonContent: string
): Promise<{ pathDisplay: string }> {
  const cleanFolder = folderPath.startsWith("/") ? folderPath : `/${folderPath || "CoreCapital"}`;
  const targetPath = `${cleanFolder.replace(/\/+$/, "")}/${filename}`;
  const res = await fetch("https://content.dropboxapi.com/2/files/upload", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/octet-stream",
      "Dropbox-API-Arg": JSON.stringify({
        path: targetPath,
        mode: "overwrite",
        autorename: false,
        mute: true,
      }),
    },
    body: jsonContent,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Dropbox upload failed (${res.status}): ${text.slice(0, 160)}`);
  }

  const data = (await res.json().catch(() => ({}))) as { path_display?: string };
  return { pathDisplay: data.path_display || targetPath };
}

export async function pushBackupToGoogleDrive(
  accessToken: string,
  folderId: string | undefined,
  filename: string,
  jsonContent: string
): Promise<{ fileId: string }> {
  const boundary = `corecapital_${Date.now()}`;
  const metadata: Record<string, unknown> = {
    name: filename,
    mimeType: "application/json",
  };
  if (folderId && folderId.trim()) {
    metadata.parents = [folderId.trim()];
  }

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Google Drive upload failed (${res.status}): ${text.slice(0, 160)}`);
  }

  const data = (await res.json().catch(() => ({}))) as { id?: string };
  return { fileId: data.id || "uploaded" };
}

function isBlockedPrivateHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^127\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const oct2 = Number.parseInt(m172[1], 10);
    if (oct2 >= 16 && oct2 <= 31) return true;
  }
  return false;
}

export async function pushBackupToWebdav(
  webdavUrl: string,
  username: string | undefined,
  password: string | undefined,
  filename: string,
  jsonContent: string
): Promise<{ targetUrl: string }> {
  const parsed = new URL(webdavUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("WebDAV URL must use http:// or https://");
  }
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_PRIVATE_WEBDAV_URLS !== "true" &&
    isBlockedPrivateHostname(parsed.hostname)
  ) {
    throw new Error(
      "WebDAV URL cannot target localhost or private network addresses in production."
    );
  }
  const base = webdavUrl.replace(/\/+$/, "");
  const targetUrl = `${base}/${filename}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (username) {
    const token = Buffer.from(`${username}:${password || ""}`, "utf8").toString("base64");
    headers.Authorization = `Basic ${token}`;
  }

  const res = await fetch(targetUrl, {
    method: "PUT",
    headers,
    body: jsonContent,
  });

  if (!res.ok) {
    throw new Error(`WebDAV upload failed (${res.status})`);
  }

  return { targetUrl };
}
