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
import {
  buildHeaderList,
  guessColumnMapping,
  inspectSpreadsheetInput,
  mapSpreadsheetRows,
  suggestHeaderRowIndex,
  type SpreadsheetColumnMapping,
  type SpreadsheetDateFormat,
  type SpreadsheetHeaderInfo,
} from "@/lib/spreadsheet-mapper";

export interface ImportCsvResult {
  success: boolean;
  batchId?: string;
  fileName?: string;
  totalRows?: number;
  importedCount?: number;
  duplicateCount?: number;
  unclassifiedCount?: number;
  createdCategoriesCount?: number;
  householdLinkedCount?: number;
  suggestions?: RuleSuggestion[];
  batches?: Awaited<ReturnType<typeof store.getBatches>>;
  error?: string;
}

export interface InspectSpreadsheetResult {
  success: boolean;
  sourceFormat?: "xlsx" | "delimited";
  sheetNames?: string[];
  activeSheetName?: string;
  headerRowIndex?: number;
  headers?: SpreadsheetHeaderInfo[];
  totalRawRows?: number;
  suggestedMapping?: SpreadsheetColumnMapping;
  error?: string;
}

export interface PreviewMappedSpreadsheetResult {
  success: boolean;
  totalMappedRows?: number;
  newRowsCount?: number;
  duplicateCount?: number;
  skippedRowsCount?: number;
  totalInflow?: number;
  totalOutflow?: number;
  newCategoriesToCreate?: string[];
  householdShareCount?: number;
  sampleRows?: Array<{
    date: string;
    amount: number;
    cleanDescription: string;
    categoryLabel: string;
    categorySource: "sheet" | "new" | "rule" | "none";
    notes: string;
    shareInHousehold: boolean;
    isDuplicate: boolean;
  }>;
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

    const existingBatches = await store.getBatches();
    const targetBatch = existingBatches.find((b) => b.id === batchId);
    const preserveAccountBalance = targetBatch?.bankFormat === "spreadsheet_historical";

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
      const res = await reverseTransactionAction(
        tx.id,
        `Reversed CSV import batch ${batchId.slice(0, 8)}`,
        { preserveAccountBalance }
      );
      if (res.success) reversedCount += 1;
    }

    await store.markImportBatchReversed(batchId);
    revalidatePath("/ingest");
    revalidatePath("/transactions");
    revalidatePath("/budgets");
    revalidatePath("/household");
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

const IMPORT_CATEGORY_PALETTE = [
  "#6366f1",
  "#10b981",
  "#0ea5e9",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
];

async function readSpreadsheetFromFormData(formData: FormData): Promise<{
  workbook: ReturnType<typeof inspectSpreadsheetInput>;
  fileName: string;
  fileHash: string;
}> {
  const file = formData.get("file") as File | null;
  const pastedText = (formData.get("pastedText") as string | null) || "";

  if (file && file.size > 0) {
    const fileBuffer = Buffer.from(await file.arrayBuffer());
    return {
      workbook: inspectSpreadsheetInput({ fileBuffer, fileName: file.name }),
      fileName: file.name,
      fileHash: computeFileHash(fileBuffer),
    };
  }

  if (pastedText.trim().length > 0) {
    return {
      workbook: inspectSpreadsheetInput({ pastedText }),
      fileName: "Pasted_Spreadsheet.tsv",
      fileHash: computeFileHash(pastedText),
    };
  }

  throw new Error("Upload a spreadsheet (.xlsx, .csv, .tsv) or paste rows from Excel/Google Sheets.");
}

/**
 * Inspects an uploaded `.xlsx` / `.csv` / `.tsv` file or pasted rows and
 * returns worksheet tabs, detected headers, sample values, and smart mapping guesses.
 */
export async function inspectSpreadsheetAction(
  formData: FormData
): Promise<InspectSpreadsheetResult> {
  try {
    const { workbook } = await readSpreadsheetFromFormData(formData);
    const requestedSheet = (formData.get("sheetName") as string | null) || "";
    const activeSheetName =
      requestedSheet && workbook.sheets[requestedSheet]
        ? requestedSheet
        : workbook.sheetNames[0];
    const sheetRows = workbook.sheets[activeSheetName] || [];

    const rawHeaderIdx = formData.get("headerRowIndex");
    const headerRowIndex =
      rawHeaderIdx !== null && rawHeaderIdx !== ""
        ? parseInt(String(rawHeaderIdx), 10)
        : suggestHeaderRowIndex(sheetRows);

    const headers = buildHeaderList(sheetRows, headerRowIndex);
    const sampleDataRows = sheetRows.slice(headerRowIndex >= 0 ? headerRowIndex + 1 : 0, 25);
    const suggestedMapping = guessColumnMapping(headers, sampleDataRows);

    return {
      success: true,
      sourceFormat: workbook.sourceFormat,
      sheetNames: workbook.sheetNames,
      activeSheetName,
      headerRowIndex,
      headers,
      totalRawRows: sheetRows.length,
      suggestedMapping,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Could not read spreadsheet.",
    };
  }
}

/**
 * Dry-run preview of a mapped custom spreadsheet import without modifying the ledger.
 */
export async function previewMappedSpreadsheetAction(
  formData: FormData
): Promise<PreviewMappedSpreadsheetResult> {
  try {
    const accountId = (formData.get("accountId") as string | null) || "";
    const mappingJson = (formData.get("mapping") as string | null) || "";
    if (!accountId || !mappingJson) {
      return {
        success: false,
        error: "Select a destination account and configure column mapping first.",
      };
    }

    const mapping = JSON.parse(mappingJson) as SpreadsheetColumnMapping;
    const requestedSheet = (formData.get("sheetName") as string | null) || "";
    const headerRowIndex = parseInt(String(formData.get("headerRowIndex") ?? "0"), 10);
    const dateFormat =
      ((formData.get("dateFormat") as string | null) as SpreadsheetDateFormat) || "auto_au";
    const autoCreateCategories = formData.get("autoCreateCategories") !== "false";
    const shareAllInHousehold = formData.get("shareAllInHousehold") === "true";

    const { workbook } = await readSpreadsheetFromFormData(formData);
    const activeSheetName =
      requestedSheet && workbook.sheets[requestedSheet]
        ? requestedSheet
        : workbook.sheetNames[0];
    const sheetRows = workbook.sheets[activeSheetName] || [];

    const { rows: mappedRows, skippedRowsCount } = mapSpreadsheetRows({
      allRows: sheetRows,
      accountId,
      mapping,
      headerRowIndex,
      dateFormat,
      shareAllInHousehold,
    });

    if (mappedRows.length === 0) {
      return {
        success: false,
        skippedRowsCount,
        error:
          "No valid transaction rows matched your mapping. Check the Date, Description, and Amount columns.",
      };
    }

    const [categories, rules] = await Promise.all([
      store.getCategories(),
      store.getRules(),
    ]);
    const catByKey = new Map<string, (typeof categories)[number]>();
    for (const c of categories) {
      catByKey.set(c.name.trim().toLowerCase(), c);
      catByKey.set(c.slug.trim().toLowerCase(), c);
    }

    let duplicateCount = 0;
    let totalInflow = 0;
    let totalOutflow = 0;
    let householdShareCount = 0;
    const newCategoriesSet = new Set<string>();
    const sampleRows: NonNullable<PreviewMappedSpreadsheetResult["sampleRows"]> = [];

    for (let i = 0; i < mappedRows.length; i++) {
      const row = mappedRows[i];
      const isDuplicate = await store.hasDeduplicationHash(row.deduplicationHash);

      let categoryLabel = "Uncategorized";
      let categorySource: "sheet" | "new" | "rule" | "none" = "none";

      if (row.categoryFromSheet) {
        const hit = catByKey.get(row.categoryFromSheet.trim().toLowerCase());
        if (hit) {
          categoryLabel = formatCategoryDisplayLabel(hit.id, categories);
          categorySource = "sheet";
        } else if (autoCreateCategories) {
          categoryLabel = row.categoryFromSheet.trim();
          categorySource = "new";
          if (!isDuplicate) newCategoriesSet.add(categoryLabel);
        }
      }

      if (categorySource === "none") {
        const matchedRule = findMatchingRule(row, rules);
        if (matchedRule) {
          categoryLabel = formatCategoryDisplayLabel(
            matchedRule.targetCategoryId,
            categories
          );
          categorySource = "rule";
        }
      }

      if (isDuplicate) {
        duplicateCount += 1;
      } else {
        if (row.amount > 0) totalInflow += row.amount;
        else totalOutflow += Math.abs(row.amount);
        if (row.shareInHousehold) householdShareCount += 1;
      }

      if (i < 10) {
        sampleRows.push({
          date: row.date,
          amount: row.amount,
          cleanDescription: row.cleanDescription,
          categoryLabel,
          categorySource,
          notes: row.notesFromSheet,
          shareInHousehold: row.shareInHousehold,
          isDuplicate,
        });
      }
    }

    return {
      success: true,
      totalMappedRows: mappedRows.length,
      newRowsCount: mappedRows.length - duplicateCount,
      duplicateCount,
      skippedRowsCount,
      totalInflow: Math.round(totalInflow * 100) / 100,
      totalOutflow: Math.round(totalOutflow * 100) / 100,
      newCategoriesToCreate: Array.from(newCategoriesSet),
      householdShareCount,
      sampleRows,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to preview mapped spreadsheet.",
    };
  }
}

/**
 * Commits a custom-mapped spreadsheet (`.xlsx`, `.csv`, `.tsv`, or pasted rows)
 * into the immutable ledger with optional category creation, Household linking,
 * and historical account-balance preservation.
 */
export async function importMappedSpreadsheetAction(
  formData: FormData
): Promise<ImportCsvResult> {
  try {
    const accountId = (formData.get("accountId") as string | null) || "";
    const mappingJson = (formData.get("mapping") as string | null) || "";
    if (!accountId || !mappingJson) {
      return {
        success: false,
        error: "Missing destination account or column mapping.",
      };
    }

    const accounts = await store.getAccounts();
    const account = accounts.find((a) => a.id === accountId);
    if (!account) {
      return { success: false, error: "Destination account not found." };
    }

    const mapping = JSON.parse(mappingJson) as SpreadsheetColumnMapping;
    const requestedSheet = (formData.get("sheetName") as string | null) || "";
    const headerRowIndex = parseInt(String(formData.get("headerRowIndex") ?? "0"), 10);
    const dateFormat =
      ((formData.get("dateFormat") as string | null) as SpreadsheetDateFormat) || "auto_au";
    const autoCreateCategories = formData.get("autoCreateCategories") !== "false";
    const shareAllInHousehold = formData.get("shareAllInHousehold") === "true";
    const householdMemberId =
      (formData.get("householdMemberId") as string | null) || undefined;
    const preserveAccountBalance = formData.get("preserveAccountBalance") === "true";

    const { workbook, fileName, fileHash } = await readSpreadsheetFromFormData(formData);
    const activeSheetName =
      requestedSheet && workbook.sheets[requestedSheet]
        ? requestedSheet
        : workbook.sheetNames[0];
    const sheetRows = workbook.sheets[activeSheetName] || [];

    const { rows: mappedRows } = mapSpreadsheetRows({
      allRows: sheetRows,
      accountId,
      mapping,
      headerRowIndex,
      dateFormat,
      shareAllInHousehold,
    });

    if (mappedRows.length === 0) {
      return {
        success: false,
        error: "No valid transaction rows matched your column mapping.",
      };
    }

    const [existingCategories, rules] = await Promise.all([
      store.getCategories(),
      store.getRules(),
    ]);
    const categories = [...existingCategories];
    const catByKey = new Map<string, (typeof categories)[number]>();
    for (const c of categories) {
      catByKey.set(c.name.trim().toLowerCase(), c);
      catByKey.set(c.slug.trim().toLowerCase(), c);
    }

    // Track net amount for new categories so income-only categories get type="income"
    const newCatNetMap = new Map<string, { label: string; net: number }>();
    const pendingRows: Array<{
      row: (typeof mappedRows)[number];
      isDuplicate: boolean;
    }> = [];

    for (const row of mappedRows) {
      const isDuplicate = await store.hasDeduplicationHash(row.deduplicationHash);
      pendingRows.push({ row, isDuplicate });
      if (isDuplicate) continue;
      if (autoCreateCategories && row.categoryFromSheet) {
        const key = row.categoryFromSheet.trim().toLowerCase();
        if (!catByKey.has(key)) {
          const prev = newCatNetMap.get(key) || {
            label: row.categoryFromSheet.trim(),
            net: 0,
          };
          prev.net += row.amount;
          newCatNetMap.set(key, prev);
        }
      }
    }

    let createdCategoriesCount = 0;
    for (const [key, info] of newCatNetMap.entries()) {
      const created = await store.addCategory({
        name: info.label,
        type: info.net > 0 ? "income" : "expense",
        color:
          IMPORT_CATEGORY_PALETTE[
            (categories.length + createdCategoriesCount) % IMPORT_CATEGORY_PALETTE.length
          ],
        icon: "Tag",
      });
      categories.push(created);
      catByKey.set(key, created);
      catByKey.set(created.slug.trim().toLowerCase(), created);
      createdCategoriesCount += 1;
    }

    const batchId = crypto.randomUUID();
    let importedCount = 0;
    let duplicateCount = 0;
    let unclassifiedCount = 0;
    const transactionsToInsert: TransactionWithLedger[] = [];
    const householdShareTargets: TransactionWithLedger[] = [];
    const ruleHitCounts = new Map<string, number>();

    for (const { row, isDuplicate } of pendingRows) {
      if (isDuplicate) {
        duplicateCount += 1;
        continue;
      }

      let matchedCategory =
        row.categoryFromSheet
          ? catByKey.get(row.categoryFromSheet.trim().toLowerCase()) || null
          : null;

      if (!matchedCategory) {
        const matchedRule = findMatchingRule(row, rules);
        if (matchedRule) {
          matchedCategory =
            categories.find((c) => c.id === matchedRule.targetCategoryId) || null;
          ruleHitCounts.set(matchedRule.id, (ruleHitCounts.get(matchedRule.id) || 0) + 1);
        }
      }

      if (!matchedCategory) {
        unclassifiedCount += 1;
      }

      const txId = crypto.randomUUID();
      const tx: TransactionWithLedger = {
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
        notes: row.notesFromSheet || null,
        createdAt: new Date().toISOString(),
        ledgerEntries: [
          {
            id: crypto.randomUUID(),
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
      };

      transactionsToInsert.push(tx);
      if (row.shareInHousehold) {
        householdShareTargets.push(tx);
      }
      importedCount += 1;
    }

    await store.commitCsvImportBatch({
      batch: {
        id: batchId,
        userId: account.userId,
        accountId: account.id,
        fileName:
          workbook.sourceFormat === "xlsx"
            ? `${fileName} [${activeSheetName}]`
            : fileName,
        fileHash,
        bankFormat: preserveAccountBalance ? "spreadsheet_historical" : "spreadsheet",
        totalRows: mappedRows.length,
        importedRows: importedCount,
        duplicateRows: duplicateCount,
        status: "completed",
        importedAt: new Date().toISOString(),
      },
      transactionsToInsert,
      preserveAccountBalance,
    });

    let householdLinkedCount = 0;
    for (const tx of householdShareTargets) {
      await store.upsertHouseholdLinkForTransaction({
        transaction: tx,
        memberId: householdMemberId,
      });
      householdLinkedCount += 1;
    }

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
    revalidatePath("/household");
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
      fileName,
      totalRows: mappedRows.length,
      importedCount,
      duplicateCount,
      unclassifiedCount,
      createdCategoriesCount,
      householdLinkedCount,
      suggestions,
      batches: updatedBatches,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to import mapped spreadsheet.",
    };
  }
}
