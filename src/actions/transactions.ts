"use server";

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import {
  AccountRecord,
  AuditLogItem,
  CategoryRecord,
  HouseholdMemberRecord,
  HouseholdTransactionLinkSummary,
  PaginatedTransactionsQuery,
  PaginatedTransactionsResult,
  store,
  TransactionWithLedger,
} from "@/lib/store";
import { computeDeduplicationHash } from "@/lib/csv-engine";
import { formatCategoryDisplayLabel } from "@/lib/category-utils";
import {
  buildSingleTransactionRuleSuggestion,
  type LearnOnEditSuggestion,
} from "@/lib/rule-engine";
import {
  isAtoDeductionCategory,
  type AtoDeductionCategory,
} from "@/lib/australian-tax";

export interface SplitItemInput {
  categoryId: string;
  amount: number;
  description?: string;
}

export interface CreateTransactionInput {
  accountId: string;
  date: string;
  amount: number; // positive = credit/inflow, negative = debit/outflow
  cleanDescription: string;
  merchant?: string;
  rawDescription?: string;
  categoryId?: string; // used for single transaction
  isSplit?: boolean;
  splits?: SplitItemInput[]; // used for split transaction
  notes?: string;
  taxDeductionCategory?: AtoDeductionCategory | null;
  workUsePercent?: number;
  shareInHousehold?: boolean;
  householdMemberId?: string;
  householdEntryType?: "auto" | "settlement";
  householdRecipientMemberId?: string;
}

export interface EditTransactionInput {
  transactionId: string;
  accountId: string;
  date: string;
  amount: number; // positive = credit/inflow, negative = debit/outflow
  cleanDescription: string;
  merchant?: string;
  categoryId?: string;
  isSplit?: boolean;
  splits?: SplitItemInput[];
  notes?: string;
  taxDeductionCategory?: AtoDeductionCategory | null;
  workUsePercent?: number;
  shareInHousehold?: boolean;
  householdMemberId?: string;
  householdEntryType?: "auto" | "settlement";
  householdRecipientMemberId?: string;
  editReason?: string;
}

const DEFAULT_TRANSACTIONS_PAGE_SIZE = 50;

export interface TransactionsPageData {
  transactions: TransactionWithLedger[];
  auditLogs: AuditLogItem[];
  accounts: AccountRecord[];
  categories: CategoryRecord[];
  householdMembers: HouseholdMemberRecord[];
  householdLinks: Record<string, HouseholdTransactionLinkSummary>;
  baseCurrency: string;
  pagination: {
    nextCursor: string | null;
    hasMore: boolean;
    totalMatchingCount: number;
    summary: PaginatedTransactionsResult["summary"];
    ledgerStats: PaginatedTransactionsResult["ledgerStats"];
  };
}

function formatLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function computeReversalHash(
  originalTxId: string,
  reversalTxId: string,
  reversalAmount: number,
  reason: string
): string {
  return crypto
    .createHash("sha256")
    .update(
      `REVERSAL|${originalTxId}|${reversalTxId}|${reversalAmount.toFixed(2)}|${reason.trim()}`
    )
    .digest("hex");
}

function computeFallbackLedgerHash(tx: TransactionWithLedger): string {
  return crypto
    .createHash("sha256")
    .update(
      `LEDGER|${tx.id}|${tx.date}|${tx.amount}|${tx.rawDescription || tx.cleanDescription}`
    )
    .digest("hex");
}

function revalidateLedgerDependentPaths() {
  revalidatePath("/transactions");
  revalidatePath("/budgets");
  revalidatePath("/property-goals");
  revalidatePath("/cash-flow");
  revalidatePath("/subscriptions");
  revalidatePath("/tax");
  revalidatePath("/household");
  revalidatePath("/");
}

function buildLedgerEntriesForTx(params: {
  transactionId: string;
  accountId: string;
  amount: number;
  cleanDescription: string;
  categoryId?: string;
  isSplit: boolean;
  splits: SplitItemInput[];
  categories: CategoryRecord[];
}): { entries?: TransactionWithLedger["ledgerEntries"]; error?: string } {
  const {
    transactionId,
    accountId,
    amount,
    cleanDescription,
    categoryId,
    isSplit,
    splits,
    categories,
  } = params;

  if (isSplit) {
    if (!splits || splits.length < 2) {
      return { error: "Split transactions require at least 2 split items." };
    }
    for (const s of splits) {
      if (!Number.isFinite(s.amount) || s.amount <= 0) {
        return { error: "Every split item must have a positive amount." };
      }
    }
    const splitTotalCents = splits.reduce((sum, s) => sum + Math.round(s.amount * 100), 0);
    const absAmountCents = Math.round(Math.abs(amount) * 100);

    if (splitTotalCents !== absAmountCents) {
      return {
        error: `Split sum ($${(splitTotalCents / 100).toFixed(2)}) must equal transaction absolute amount ($${(absAmountCents / 100).toFixed(2)}).`,
      };
    }

    return {
      entries: splits.map((split, idx) => {
        const cat = categories.find((c) => c.id === split.categoryId);
        return {
          id: crypto.randomUUID(),
          transactionId,
          accountId,
          categoryId: split.categoryId || null,
          categoryName: cat ? formatCategoryDisplayLabel(cat.id, categories) : "Uncategorized",
          categoryColor: cat?.color || "#64748b",
          entryType: amount > 0 ? "credit" : "debit",
          amount: split.amount.toFixed(2),
          description: split.description || cleanDescription,
          isReversal: false,
          sequenceIndex: idx,
        };
      }),
    };
  }

  const cat = categories.find((c) => c.id === categoryId);
  return {
    entries: [
      {
        id: crypto.randomUUID(),
        transactionId,
        accountId,
        categoryId: categoryId || null,
        categoryName: cat ? formatCategoryDisplayLabel(cat.id, categories) : "Uncategorized",
        categoryColor: cat?.color || "#64748b",
        entryType: amount > 0 ? "credit" : "debit",
        amount: Math.abs(amount).toFixed(2),
        description: cleanDescription,
        isReversal: false,
        sequenceIndex: 0,
      },
    ],
  };
}

function buildOffsettingReversalTransaction(
  originalTx: TransactionWithLedger,
  reason: string,
  createdAtIso: string
): TransactionWithLedger {
  const originalAmountNum = parseFloat(originalTx.amount);
  const reversalAmount = -originalAmountNum;
  const reversalTxId = crypto.randomUUID();
  const todayIso = formatLocalIsoDate(new Date());
  const trimmedReason = reason.trim();

  const reversalLedgerEntries: TransactionWithLedger["ledgerEntries"] =
    originalTx.ledgerEntries.map((entry, idx) => ({
      id: crypto.randomUUID(),
      transactionId: reversalTxId,
      accountId: entry.accountId,
      categoryId: entry.categoryId,
      categoryName: entry.categoryName,
      categoryColor: entry.categoryColor,
      entryType: entry.entryType === "debit" ? "credit" : "debit",
      amount: entry.amount,
      description: `REVERSAL: ${entry.description || originalTx.cleanDescription} [${trimmedReason}]`,
      isReversal: true,
      reversedEntryId: entry.id,
      sequenceIndex: idx,
    }));

  return {
    id: reversalTxId,
    userId: originalTx.userId,
    accountId: originalTx.accountId,
    accountName: originalTx.accountName,
    date: originalTx.date,
    postedDate: todayIso,
    amount: reversalAmount.toFixed(2),
    currency: originalTx.currency,
    merchant: originalTx.merchant,
    cleanDescription: `REVERSAL: ${originalTx.cleanDescription}`,
    rawDescription: `REVERSAL ENTRY FOR TX ${originalTx.id} - REASON: ${trimmedReason}`,
    status: "posted",
    isSplit: originalTx.isSplit,
    isReversal: true,
    reversesTransactionId: originalTx.id,
    reversalReason: trimmedReason,
    deduplicationHash: computeReversalHash(
      originalTx.id,
      reversalTxId,
      reversalAmount,
      trimmedReason
    ),
    notes: `Reversed original transaction ${originalTx.id}: ${trimmedReason}`,
    createdAt: createdAtIso,
    ledgerEntries: reversalLedgerEntries,
  };
}

/**
 * Creates a single or split transaction with atomic immutable ledger entries
 */
export async function createTransactionAction(input: CreateTransactionInput) {
  try {
    const {
      accountId,
      date,
      amount,
      cleanDescription,
      merchant,
      rawDescription,
      categoryId,
      isSplit = false,
      splits = [],
      notes,
    } = input;

    if (!accountId || !date || !cleanDescription.trim() || !Number.isFinite(amount) || amount === 0) {
      return { success: false, error: "Invalid account, date, description, or amount provided." };
    }

    const [accounts, categories, activeUserId] = await Promise.all([
      store.getAllAccounts(),
      store.getCategories(),
      store.getVerifiedSessionUserId(),
    ]);
    const account = accounts.find((a) => a.id === accountId);
    if (!account) {
      return { success: false, error: "Account not found." };
    }

    const activeUser = activeUserId ? await store.getUserById(activeUserId) : undefined;
    const baseCurrency = activeUser?.baseCurrency || "AUD";

    const trimmedDesc = cleanDescription.trim();
    const effectiveRawDesc = rawDescription || trimmedDesc;
    const effectiveMerchant =
      merchant?.trim() || trimmedDesc.split(" ").slice(0, 3).join(" ");
    const deduplicationHash = computeDeduplicationHash(
      accountId,
      date,
      amount,
      effectiveRawDesc
    );

    const transactionId = crypto.randomUUID();
    const useSplit = Boolean(isSplit && splits.length > 0);
    const built = buildLedgerEntriesForTx({
      transactionId,
      accountId,
      amount,
      cleanDescription: trimmedDesc,
      categoryId,
      isSplit: useSplit,
      splits,
      categories,
    });
    if (built.error || !built.entries) {
      return { success: false, error: built.error || "Invalid ledger entries." };
    }

    const newTransaction: TransactionWithLedger = {
      id: transactionId,
      userId: account.userId,
      accountId,
      accountName: account.name,
      date,
      postedDate: date,
      amount: amount.toFixed(2),
      currency: account.currency || baseCurrency,
      merchant: effectiveMerchant,
      cleanDescription: trimmedDesc,
      rawDescription: effectiveRawDesc,
      status: "posted",
      isSplit: useSplit,
      isReversal: false,
      deduplicationHash,
      notes: notes?.trim() || null,
      taxDeductionCategory: isAtoDeductionCategory(input.taxDeductionCategory)
        ? input.taxDeductionCategory
        : null,
      workUsePercent:
        input.workUsePercent !== undefined && Number.isFinite(input.workUsePercent)
          ? Math.max(0, Math.min(100, input.workUsePercent))
          : 100,
      createdAt: new Date().toISOString(),
      ledgerEntries: built.entries,
    };

    await store.addTransaction(newTransaction);
    if (input.shareInHousehold) {
      await store.upsertHouseholdLinkForTransaction({
        transaction: newTransaction,
        memberId: input.householdMemberId,
        entryType: input.householdEntryType || "auto",
        recipientMemberId: input.householdRecipientMemberId || null,
      });
    }
    revalidateLedgerDependentPaths();

    let ruleSuggestion: LearnOnEditSuggestion | null = null;
    if (!useSplit && categoryId) {
      const [rules, recentPage] = await Promise.all([
        store.getRules(),
        store.getTransactionsPaginated({
          limit: 250,
          status: "posted",
          excludeReversals: true,
        }),
      ]);
      ruleSuggestion = buildSingleTransactionRuleSuggestion({
        transaction: newTransaction,
        categoryId,
        transactions: recentPage.items,
        rules,
        categories,
      });
    }

    return { success: true, transaction: newTransaction, ruleSuggestion };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to log transaction." };
  }
}

export interface CreateTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  date: string;
  description?: string;
  notes?: string;
}

/**
 * Records an atomic account-to-account transfer as a paired debit/credit entry
 * categorized under a `transfer`-type category so it updates both balances without
 * inflating Income, Expense, or Savings Rate metrics.
 */
export async function createTransferAction(input: CreateTransferInput) {
  try {
    const absAmount = Math.round(Math.abs(input.amount) * 100) / 100;
    if (!input.fromAccountId || !input.toAccountId) {
      return { success: false, error: "Select both source and destination accounts." };
    }
    if (input.fromAccountId === input.toAccountId) {
      return { success: false, error: "Source and destination accounts must be different." };
    }
    if (!input.date || !Number.isFinite(absAmount) || absAmount <= 0) {
      return { success: false, error: "Enter a valid positive amount and transfer date." };
    }

    const [accounts, categories] = await Promise.all([
      store.getAccounts(),
      store.getCategories(),
    ]);
    const fromAccount = accounts.find((a) => a.id === input.fromAccountId);
    const toAccount = accounts.find((a) => a.id === input.toAccountId);
    if (!fromAccount || !toAccount) {
      return { success: false, error: "One or both selected accounts were not found." };
    }

    let transferCategory = categories.find((c) => c.type === "transfer");
    if (!transferCategory) {
      transferCategory = await store.addCategory({
        name: "Internal Transfer",
        type: "transfer",
        color: "#6366f1",
        icon: "ArrowLeftRight",
      });
    }

    const trimmedDesc = input.description?.trim();
    const outDesc = trimmedDesc || `Transfer to ${toAccount.name}`;
    const inDesc = trimmedDesc || `Transfer from ${fromAccount.name}`;
    const nowMs = Date.now();
    const outTxId = crypto.randomUUID();
    const inTxId = crypto.randomUUID();
    const outNotes = [
      input.notes?.trim() || null,
      `Paired transfer to ${toAccount.name} (TX ${inTxId.slice(0, 8)})`,
    ]
      .filter(Boolean)
      .join(" • ");
    const inNotes = [
      input.notes?.trim() || null,
      `Paired transfer from ${fromAccount.name} (TX ${outTxId.slice(0, 8)})`,
    ]
      .filter(Boolean)
      .join(" • ");

    const outgoingTx: TransactionWithLedger = {
      id: outTxId,
      userId: fromAccount.userId,
      accountId: fromAccount.id,
      accountName: fromAccount.name,
      date: input.date,
      postedDate: input.date,
      amount: (-absAmount).toFixed(2),
      currency: fromAccount.currency || "AUD",
      merchant: toAccount.name,
      cleanDescription: outDesc,
      rawDescription: outDesc,
      status: "posted",
      isSplit: false,
      isReversal: false,
      deduplicationHash: crypto
        .createHash("sha256")
        .update(`TRANSFER_OUT|${outTxId}|${fromAccount.id}|${input.date}|${absAmount.toFixed(2)}`)
        .digest("hex"),
      notes: outNotes,
      createdAt: new Date(nowMs).toISOString(),
      ledgerEntries: [
        {
          id: crypto.randomUUID(),
          transactionId: outTxId,
          accountId: fromAccount.id,
          categoryId: transferCategory.id,
          categoryName: transferCategory.name,
          categoryColor: transferCategory.color,
          entryType: "debit",
          amount: absAmount.toFixed(2),
          description: outDesc,
          isReversal: false,
          sequenceIndex: 0,
        },
      ],
    };

    const incomingTx: TransactionWithLedger = {
      id: inTxId,
      userId: toAccount.userId,
      accountId: toAccount.id,
      accountName: toAccount.name,
      date: input.date,
      postedDate: input.date,
      amount: absAmount.toFixed(2),
      currency: toAccount.currency || "AUD",
      merchant: fromAccount.name,
      cleanDescription: inDesc,
      rawDescription: inDesc,
      status: "posted",
      isSplit: false,
      isReversal: false,
      deduplicationHash: crypto
        .createHash("sha256")
        .update(`TRANSFER_IN|${inTxId}|${toAccount.id}|${input.date}|${absAmount.toFixed(2)}`)
        .digest("hex"),
      notes: inNotes,
      createdAt: new Date(nowMs + 1).toISOString(),
      ledgerEntries: [
        {
          id: crypto.randomUUID(),
          transactionId: inTxId,
          accountId: toAccount.id,
          categoryId: transferCategory.id,
          categoryName: transferCategory.name,
          categoryColor: transferCategory.color,
          entryType: "credit",
          amount: absAmount.toFixed(2),
          description: inDesc,
          isReversal: false,
          sequenceIndex: 0,
        },
      ],
    };

    await store.addTransferTransactions({ outgoingTx, incomingTx });
    revalidateLedgerDependentPaths();

    return { success: true, outgoingTx, incomingTx };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to record transfer." };
  }
}

/**
 * Enforces Architectural Principle 1: Immutable Ledger System
 * Reverses a transaction by posting an offsetting reversing entry. No hard SQL DELETE.
 */
export async function reverseTransactionAction(
  transactionId: string,
  reason: string,
  options?: { preserveAccountBalance?: boolean }
) {
  try {
    if (!reason || reason.trim().length < 3) {
      return {
        success: false,
        error: "A valid audit reason is required to reverse a transaction.",
      };
    }

    const originalTx = await store.getTransactionById(transactionId);
    if (!originalTx) {
      return { success: false, error: "Original transaction not found in ledger." };
    }

    if (originalTx.status === "reversed") {
      return { success: false, error: "This transaction has already been reversed." };
    }

    if (originalTx.isReversal) {
      return { success: false, error: "Cannot reverse a reversal entry." };
    }

    const reversalTx = buildOffsettingReversalTransaction(
      originalTx,
      reason,
      new Date().toISOString()
    );

    await store.reverseTransactionImmutably({
      originalTransactionId: originalTx.id,
      reversalTx,
      preserveAccountBalance: options?.preserveAccountBalance,
    });
    revalidateLedgerDependentPaths();

    return { success: true, reversalTransaction: reversalTx };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to reverse transaction." };
  }
}

/**
 * Edits an active transaction while preserving immutable ledger guarantees:
 * atomically posts an offsetting reversal of the original entry, marks the original
 * reversed, and posts the updated replacement entry with full audit logging.
 */
export async function editTransactionAction(input: EditTransactionInput) {
  try {
    const {
      transactionId,
      accountId,
      date,
      amount,
      cleanDescription,
      merchant,
      categoryId,
      isSplit = false,
      splits = [],
      notes,
      editReason,
    } = input;

    const originalTx = await store.getTransactionById(transactionId);
    if (!originalTx) {
      return { success: false, error: "Original transaction not found in ledger." };
    }

    if (originalTx.status === "reversed") {
      return { success: false, error: "Cannot edit a reversed transaction." };
    }

    if (originalTx.isReversal) {
      return { success: false, error: "Cannot edit a reversal entry." };
    }

    const trimmedDesc = cleanDescription.trim();
    if (!accountId || !date || !trimmedDesc || !Number.isFinite(amount) || amount === 0) {
      return {
        success: false,
        error: "Invalid account, date, description, or amount provided.",
      };
    }

    const [accounts, categories, activeUserId] = await Promise.all([
      store.getAllAccounts(),
      store.getCategories(),
      store.getVerifiedSessionUserId(),
    ]);
    const account = accounts.find((a) => a.id === accountId);
    if (!account) {
      return { success: false, error: "Target account not found." };
    }

    const activeUser = activeUserId ? await store.getUserById(activeUserId) : undefined;
    const baseCurrency = activeUser?.baseCurrency || originalTx.currency || "AUD";

    const replacementTxId = crypto.randomUUID();
    const built = buildLedgerEntriesForTx({
      transactionId: replacementTxId,
      accountId,
      amount,
      cleanDescription: trimmedDesc,
      categoryId,
      isSplit: Boolean(isSplit),
      splits,
      categories,
    });
    if (built.error || !built.entries) {
      return { success: false, error: built.error || "Invalid split breakdown." };
    }

    const effectiveReason = editReason?.trim() || "Transaction edited by user";
    const nowMs = Date.now();
    const reversalCreatedAt = new Date(nowMs).toISOString();
    const replacementCreatedAt = new Date(nowMs + 1).toISOString();

    const reversalTx = buildOffsettingReversalTransaction(
      originalTx,
      effectiveReason,
      reversalCreatedAt
    );

    const resolvedMerchant =
      merchant !== undefined
        ? merchant.trim() || null
        : originalTx.merchant || trimmedDesc.split(" ").slice(0, 3).join(" ");

    const resolvedNotes =
      notes !== undefined ? notes.trim() || null : originalTx.notes ?? null;

    const resolvedTaxCategory =
      input.taxDeductionCategory !== undefined
        ? isAtoDeductionCategory(input.taxDeductionCategory)
          ? input.taxDeductionCategory
          : null
        : originalTx.taxDeductionCategory ?? null;

    const resolvedWorkUsePct =
      input.workUsePercent !== undefined && Number.isFinite(input.workUsePercent)
        ? Math.max(0, Math.min(100, input.workUsePercent))
        : originalTx.workUsePercent ?? 100;

    const replacementTx: TransactionWithLedger = {
      id: replacementTxId,
      userId: account.userId,
      accountId,
      accountName: account.name,
      date,
      postedDate: date,
      amount: amount.toFixed(2),
      currency: account.currency || baseCurrency,
      merchant: resolvedMerchant,
      cleanDescription: trimmedDesc,
      rawDescription: trimmedDesc,
      status: "posted",
      isSplit: Boolean(isSplit),
      isReversal: false,
      deduplicationHash: computeDeduplicationHash(accountId, date, amount, trimmedDesc),
      notes: resolvedNotes,
      taxDeductionCategory: resolvedTaxCategory,
      workUsePercent: resolvedWorkUsePct,
      createdAt: replacementCreatedAt,
      ledgerEntries: built.entries,
    };

    await store.replaceTransactionImmutably({
      originalTransactionId: originalTx.id,
      reversalTx,
      replacementTx,
      editReason: effectiveReason,
    });

    if (input.shareInHousehold === true) {
      await store.upsertHouseholdLinkForTransaction({
        transaction: replacementTx,
        memberId: input.householdMemberId,
        entryType: input.householdEntryType || "auto",
        recipientMemberId: input.householdRecipientMemberId || null,
      });
    } else if (input.shareInHousehold === false) {
      await store.unlinkHouseholdFromTransaction(replacementTx.id);
    }

    revalidateLedgerDependentPaths();

    let ruleSuggestion: LearnOnEditSuggestion | null = null;
    if (!isSplit && categoryId) {
      const [rules, recentPage] = await Promise.all([
        store.getRules(),
        store.getTransactionsPaginated({
          limit: 250,
          status: "posted",
          excludeReversals: true,
        }),
      ]);
      ruleSuggestion = buildSingleTransactionRuleSuggestion({
        transaction: replacementTx,
        categoryId,
        transactions: recentPage.items,
        rules,
        categories,
      });
    }

    return {
      success: true,
      transaction: replacementTx,
      reversalTransaction: reversalTx,
      originalTransactionId: originalTx.id,
      ruleSuggestion,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to edit transaction." };
  }
}

/**
 * Retrieves transactions filtered by account, category, or search
 */
export async function getTransactionsAction(filters?: {
  accountId?: string;
  categoryId?: string;
  search?: string;
  status?: string;
}) {
  return store.getTransactions(filters);
}

/**
 * Retrieves cursor-paginated transactions with server-side SQL filter pushdown
 */
export async function getTransactionsPaginatedAction(
  query?: PaginatedTransactionsQuery
): Promise<PaginatedTransactionsResult> {
  const result = await store.getTransactionsPaginated(query);
  return {
    ...result,
    items: result.items.map((tx) => ({
      ...tx,
      deduplicationHash: tx.deduplicationHash || computeFallbackLedgerHash(tx),
    })),
  };
}

/**
 * Retrieves separated page bundle with cursor pagination and deterministic hash fallback
 */
export async function getTransactionsPageDataAction(options?: {
  limit?: number;
}): Promise<TransactionsPageData> {
  const [paginated, auditLogs, accounts, categories, householdMembers, activeUserId] =
    await Promise.all([
      store.getTransactionsPaginated({
        limit: options?.limit ?? DEFAULT_TRANSACTIONS_PAGE_SIZE,
      }),
      store.getAuditLogs(),
      store.getAccounts(),
      store.getCategories(),
      store.getHouseholdMembers(),
      store.getVerifiedSessionUserId(),
    ]);

  const activeUser = activeUserId ? await store.getUserById(activeUserId) : undefined;
  const baseCurrency = activeUser?.baseCurrency || "AUD";

  const transactions = paginated.items.map((tx) => ({
    ...tx,
    deduplicationHash: tx.deduplicationHash || computeFallbackLedgerHash(tx),
  }));

  const householdLinks = await store.getHouseholdLinksByTransactionIds(
    transactions.map((t) => t.id)
  );

  return {
    transactions,
    auditLogs,
    accounts,
    categories,
    householdMembers,
    householdLinks,
    baseCurrency,
    pagination: {
      nextCursor: paginated.nextCursor,
      hasMore: paginated.hasMore,
      totalMatchingCount: paginated.totalMatchingCount,
      summary: paginated.summary,
      ledgerStats: paginated.ledgerStats,
    },
  };
}

export async function getAccountsAction() {
  return store.getAccounts();
}

export async function getCategoriesAction() {
  return store.getCategories();
}
