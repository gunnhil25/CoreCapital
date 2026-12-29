"use server";

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { store, TransactionWithLedger } from "@/lib/store";
import {
  parseBankStatementCsv,
  computeFileHash,
  SupportedBankFormat,
} from "@/lib/csv-engine";
import {
  findMatchingRule,
  generateRuleSuggestions,
  type RuleSuggestion,
} from "@/lib/rule-engine";
import { formatCategoryDisplayLabel } from "@/lib/category-utils";

export interface ImportCsvResult {
  success: boolean;
  batchId?: string;
  fileName?: string;
  totalRows?: number;
  importedCount?: number;
  duplicateCount?: number;
  unclassifiedCount?: number;
  suggestions?: RuleSuggestion[];
  batches?: Awaited<ReturnType<typeof store.getBatches>>;
  error?: string;
}

export interface PreviewCsvResult {
  success: boolean;
  totalRows?: number;
  newRowsCount?: number;
  duplicateCount?: number;
  totalInflow?: number;
  totalOutflow?: number;
  sampleRows?: Array<{
    date: string;
    amount: number;
    cleanDescription: string;
    isDuplicate: boolean;
  }>;
  error?: string;
}

/**
 * Dry-run CSV statement preview without writing anything to the ledger.
 */
export async function previewBankStatementCsvAction(
  formData: FormData
): Promise<PreviewCsvResult> {
  try {
    const file = formData.get("file") as File | null;
    const accountId = formData.get("accountId") as string | null;
    const bankFormat = (formData.get("bankFormat") as SupportedBankFormat) || "auto";

    if (!file || !accountId) {
      return { success: false, error: "Select a file and destination account to preview." };
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const csvContent = fileBuffer.toString("utf-8");
    const parsedRows = parseBankStatementCsv(csvContent, accountId, bankFormat);
    if (parsedRows.length === 0) {
      return { success: false, error: "No valid transaction rows found in this CSV." };
    }

    let duplicateCount = 0;
    let totalInflow = 0;
    let totalOutflow = 0;
    const sampleRows: NonNullable<PreviewCsvResult["sampleRows"]> = [];

    for (let i = 0; i < parsedRows.length; i++) {
      const row = parsedRows[i];
      const isDuplicate = await store.hasDeduplicationHash(row.deduplicationHash);
      if (isDuplicate) {
        duplicateCount++;
      } else if (row.amount > 0) {
        totalInflow += row.amount;
      } else {
        totalOutflow += Math.abs(row.amount);
      }
      if (i < 5) {
        sampleRows.push({
          date: row.date,
          amount: row.amount,
          cleanDescription: row.cleanDescription,
          isDuplicate,
        });
      }
    }

    return {
      success: true,
      totalRows: parsedRows.length,
      newRowsCount: parsedRows.length - duplicateCount,
      duplicateCount,
      totalInflow: Math.round(totalInflow * 100) / 100,
      totalOutflow: Math.round(totalOutflow * 100) / 100,
      sampleRows,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to preview CSV file." };
  }
}

export async function reverseImportBatchAction(batchId: string): Promise<{
  success: boolean;
  reversedCount?: number;
  batches?: Awaited<ReturnType<typeof store.getBatches>>;
  error?: string;
}> {
  try {
    const userId = await store.getVerifiedSessionUserId();
    if (!userId) return { success: false, error: "Authentication required." };
    if (!batchId) return { success: false, error: "Batch ID is required." };

    const allTxs = await store.getTransactions();
    const batchTxs = allTxs.filter(
      (t) => t.importBatchId === batchId && t.status === "posted" && !t.isReversal
    );
    if (batchTxs.length === 0) {
      return { success: false, error: "No active posted transactions remain in this import batch." };
    }

    const { reverseTransactionAction } = await import("@/actions/transactions");
    let reversedCount = 0;
    for (const tx of batchTxs) {
      const res = await reverseTransactionAction(tx.id, `Reversed CSV import batch ${batchId.slice(0, 8)}`);
      if (res.success) reversedCount += 1;
    }

    await store.markImportBatchReversed(batchId);
    revalidatePath("/ingest");
    revalidatePath("/transactions");
    revalidatePath("/budgets");
    revalidatePath("/");

    const batches = await store.getBatches();
    return { success: true, reversedCount, batches };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to reverse import batch." };
  }
}

/**
 * Server Action: Parses bank statement CSV, executes deduplication,
 * evaluates classification rules, and commits records to the immutable ledger.
 */
export async function importBankStatementCsvAction(formData: FormData): Promise<ImportCsvResult> {
  try {
    const file = formData.get("file") as File | null;
    const accountId = formData.get("accountId") as string | null;
    const bankFormat = (formData.get("bankFormat") as SupportedBankFormat) || "auto";

    if (!file || !accountId) {
      return { success: false, error: "Missing statement file or target account." };
    }

    const accounts = await store.getAccounts();
    const account = accounts.find((a) => a.id === accountId);
    if (!account) {
      return { success: false, error: "Target account not found." };
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const fileHash = computeFileHash(fileBuffer);
    const csvContent = fileBuffer.toString("utf-8");

    // Parse rows based on Australian bank schema
    const parsedRows = parseBankStatementCsv(csvContent, accountId, bankFormat);
    if (parsedRows.length === 0) {
      return { success: false, error: "No valid transaction rows found in the uploaded statement." };
    }

    const rules = await store.getRules();
    const categories = await store.getCategories();
    const batchId = crypto.randomUUID();

    let importedCount = 0;
    let duplicateCount = 0;
    let unclassifiedCount = 0;
    const transactionsToInsert: TransactionWithLedger[] = [];
    const ruleHitCounts = new Map<string, number>();

    for (const row of parsedRows) {
      // Check deduplication hash against active posted entries
      if (await store.hasDeduplicationHash(row.deduplicationHash)) {
        duplicateCount++;
        continue;
      }

      // Automatically evaluate classification rules
      const matchedRule = findMatchingRule(row, rules);
      const matchedCategory = matchedRule
        ? categories.find((c) => c.id === matchedRule.targetCategoryId)
        : null;

      if (matchedRule) {
        ruleHitCounts.set(matchedRule.id, (ruleHitCounts.get(matchedRule.id) || 0) + 1);
      } else {
        unclassifiedCount++;
      }

      const txId = crypto.randomUUID();
      const ledgerEntryId = crypto.randomUUID();

      transactionsToInsert.push({
        id: txId,
        userId: account.userId,
        accountId: account.id,
        accountName: account.name,
        importBatchId: batchId,
        date: row.date,
        postedDate: row.date,
        amount: row.amount.toFixed(2),
        currency: account.currency || "AUD",
        merchant: row.merchant,
        cleanDescription: row.cleanDescription,
        rawDescription: row.rawDescription,
        status: "posted",
        isSplit: false,
        isReversal: false,
        deduplicationHash: row.deduplicationHash,
        createdAt: new Date().toISOString(),
        ledgerEntries: [
          {
            id: ledgerEntryId,
            transactionId: txId,
            accountId: account.id,
            categoryId: matchedCategory?.id || null,
            categoryName: matchedCategory
              ? formatCategoryDisplayLabel(matchedCategory.id, categories)
              : "Uncategorized",
            categoryColor: matchedCategory?.color || "#64748b",
            entryType: row.amount > 0 ? "credit" : "debit",
            amount: Math.abs(row.amount).toFixed(2),
            description: row.cleanDescription,
            isReversal: false,
            sequenceIndex: 0,
          },
        ],
      });
      importedCount++;
    }

    // Commit batch row FIRST and all transactions atomically inside a single DB transaction
    await store.commitCsvImportBatch({
      batch: {
        id: batchId,
        userId: account.userId,
        accountId: account.id,
        fileName: file.name,
        fileHash,
        bankFormat,
        totalRows: parsedRows.length,
        importedRows: importedCount,
        duplicateRows: duplicateCount,
        status: "completed",
        importedAt: new Date().toISOString(),
      },
      transactionsToInsert,
    });

    for (const [ruleId, hits] of ruleHitCounts.entries()) {
      for (let i = 0; i < hits; i++) {
        await store.incrementRuleMatchCount(ruleId);
      }
    }

    revalidatePath("/transactions");
    revalidatePath("/ingest");
    revalidatePath("/budgets");
    revalidatePath("/rules");
    revalidatePath("/accounts");
    revalidatePath("/tax");
    revalidatePath("/");

    const [updatedTransactions, updatedRules, updatedBatches] = await Promise.all([
      store.getTransactions(),
      store.getRules(),
      store.getBatches(),
    ]);
    const suggestions = generateRuleSuggestions({
      transactions: updatedTransactions,
      rules: updatedRules,
      categories,
      onlyBatchId: batchId,
    });

    return {
      success: true,
      batchId,
      fileName: file.name,
      totalRows: parsedRows.length,
      importedCount,
      duplicateCount,
      unclassifiedCount,
      suggestions,
      batches: updatedBatches,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || "Failed to process bank statement." };
  }
}

export async function getImportBatchesAction() {
  return store.getBatches();
}
