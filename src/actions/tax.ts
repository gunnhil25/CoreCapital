"use server";

import { revalidatePath } from "next/cache";
import {
  buildAtoDeductionsCsv,
  buildDepreciationScheduleCsv,
  calculateActualCostHomeOffice,
  calculateClaimableAmount,
  calculateDepreciationSchedule,
  calculateFixedRateHomeOffice,
  calculateLaundryDeduction,
  calculateLifetimeSchedule,
  calculateTaxSummary,
  generatePrintableTaxSummaryHtml,
  getAvailableFYs,
  getFinancialYear,
  getHomeOfficeFixedRateForFY,
  isAtoDeductionCategory,
  isDateInFY,
  type AssetDepreciationYear,
  type AtoDeductionCategory,
  type DepreciationMethod,
  type HomeOfficeCalculation,
  type HomeOfficeMethod,
  type LaundryCalculation,
  type TaxDeductionItem,
  type TaxSummaryResult,
} from "@/lib/australian-tax";
import {
  store,
  type TaxAssetRecord,
  type TaxProfileRecord,
  type TransactionWithLedger,
} from "@/lib/store";

export interface TaxAssetWithSchedule extends TaxAssetRecord {
  currentYearDepreciation: AssetDepreciationYear | null;
  lifetimeSchedule: AssetDepreciationYear[];
}

export interface TaxWorkspaceData {
  financialYear: string;
  availableFYs: string[];
  baseCurrency: string;
  profile: TaxProfileRecord;
  ledgerIncomeTotal: number;
  effectiveGrossIncome: number;
  fhssConcessionalFyTotal: number;
  homeOfficeRate: number;
  homeOfficeCalc: HomeOfficeCalculation;
  laundryCalc: LaundryCalculation;
  taggedTransactions: TransactionWithLedger[];
  candidateExpenses: TransactionWithLedger[];
  deductions: TaxDeductionItem[];
  assets: TaxAssetWithSchedule[];
  totalAssetClaimableFy: number;
  summary: TaxSummaryResult;
}

export interface SaveTaxProfileInput {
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
  notes?: string | null;
}

export interface CreateTaxAssetInput {
  purchaseDate: string;
  cost: number;
  effectiveLifeYears: number;
  method: DepreciationMethod;
  workUsePercent: number;
  description: string;
  notes?: string | null;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map((part) => parseInt(part, 10));
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
}

function buildDefaultTaxProfile(userId: string, financialYear: string): TaxProfileRecord {
  return {
    id: "",
    userId,
    financialYear,
    grossIncomeOverride: null,
    taxWithheld: 0,
    frankingCredits: 0,
    fitoOffset: 0,
    medicareExempt: false,
    medicareDaysNotExempt: 365,
    homeOfficeMethod: "fixedRate",
    wfhHours: 0,
    homeOfficeActualCost: 0,
    homeOfficeWorkPercent: 0,
    laundryLoads: 0,
    laundryMixed: false,
    superNoticeSubmitted: false,
    includeFhssConcessional: true,
    notes: null,
  };
}

export async function getTaxWorkspaceDataAction(
  requestedFY?: string
): Promise<TaxWorkspaceData> {
  const financialYear =
    requestedFY && /^\d{4}-\d{2}$/.test(requestedFY)
      ? requestedFY
      : getFinancialYear();

  const [
    savedProfile,
    allTransactions,
    categories,
    rawAssets,
    fhssContributions,
    activeUserId,
  ] = await Promise.all([
    store.getTaxProfile(financialYear),
    store.getTransactions(),
    store.getCategories(),
    store.getTaxAssets(),
    store.getFhssContributions(),
    store.resolveActiveUserId(),
  ]);

  const user = activeUserId ? await store.getUserById(activeUserId) : undefined;
  const baseCurrency = user?.baseCurrency || "AUD";
  const profile =
    savedProfile || buildDefaultTaxProfile(activeUserId || "", financialYear);

  const categoryTypeMap = new Map(categories.map((c) => [c.id, c.type]));

  // Active (non-reversed, non-reversal) transactions within the selected FY
  const fyTransactions = allTransactions.filter(
    (tx) =>
      tx.status !== "reversed" &&
      !tx.isReversal &&
      isDateInFY(tx.date, financialYear)
  );

  // Sum posted non-reversal ledger entries categorized as income (excludes transfers & expense refunds)
  const ledgerIncomeTotal =
    Math.round(
      fyTransactions.reduce((sum, tx) => {
        let txIncome = 0;
        for (const le of tx.ledgerEntries) {
          if (le.entryType !== "credit") continue;
          const catType = le.categoryId ? categoryTypeMap.get(le.categoryId) : undefined;
          if (catType !== "income") continue;
          const entryAmt = parseFloat(le.amount);
          if (Number.isFinite(entryAmt) && entryAmt > 0) {
            txIncome += entryAmt;
          }
        }
        return sum + txIncome;
      }, 0) * 100
    ) / 100;

  const effectiveGrossIncome =
    profile.grossIncomeOverride !== null &&
    Number.isFinite(profile.grossIncomeOverride)
      ? Math.max(0, profile.grossIncomeOverride)
      : ledgerIncomeTotal;

  // Tagged ledger transactions for this FY
  const taggedTransactions = fyTransactions.filter((tx) =>
    isAtoDeductionCategory(tx.taxDeductionCategory)
  );

  // Untagged debit transactions in this FY (candidates for quick-tagging)
  const candidateExpenses = fyTransactions
    .filter((tx) => {
      const amt = parseFloat(tx.amount);
      return (
        !isAtoDeductionCategory(tx.taxDeductionCategory) &&
        Number.isFinite(amt) &&
        amt < 0
      );
    })
    .slice(0, 50);

  // Build unified ATO deductions list
  const deductions: TaxDeductionItem[] = [];

  for (const tx of taggedTransactions) {
    const category = tx.taxDeductionCategory!;
    const totalAmount = Math.abs(parseFloat(tx.amount) || 0);
    const workUsePercent = tx.workUsePercent ?? 100;
    const claimableAmount = calculateClaimableAmount(totalAmount, workUsePercent);
    deductions.push({
      id: `tx-${tx.id}`,
      date: tx.date,
      category,
      merchant: tx.merchant || tx.cleanDescription,
      description: tx.cleanDescription,
      totalAmount,
      workUsePercent,
      claimableAmount,
      source: "ledger",
      notes: tx.notes,
    });
  }

  // Home Office calculator (D5)
  const homeOfficeRate = getHomeOfficeFixedRateForFY(financialYear);
  const homeOfficeCalc =
    profile.homeOfficeMethod === "actualCost"
      ? calculateActualCostHomeOffice(
          profile.homeOfficeActualCost,
          profile.homeOfficeWorkPercent
        )
      : calculateFixedRateHomeOffice(profile.wfhHours, homeOfficeRate);

  if (homeOfficeCalc.totalAmount > 0) {
    const fyEndYear = parseInt(financialYear.split("-")[0], 10) + 1;
    deductions.push({
      id: `wfh-${financialYear}`,
      date: `${fyEndYear}-06-30`,
      category: "D5",
      merchant: "Home Office",
      description:
        profile.homeOfficeMethod === "actualCost"
          ? `Home Office Actual Cost (${homeOfficeCalc.details})`
          : `Home Office Fixed Rate (${homeOfficeCalc.details})`,
      totalAmount:
        profile.homeOfficeMethod === "actualCost"
          ? profile.homeOfficeActualCost
          : homeOfficeCalc.totalAmount,
      workUsePercent:
        profile.homeOfficeMethod === "actualCost"
          ? profile.homeOfficeWorkPercent
          : 100,
      claimableAmount: homeOfficeCalc.totalAmount,
      source: "home_office",
    });
  }

  // Uniform / Protective Laundry calculator (D3)
  const laundryCalc = calculateLaundryDeduction(
    profile.laundryLoads,
    profile.laundryMixed
  );

  if (laundryCalc.totalCost > 0) {
    const fyEndYear = parseInt(financialYear.split("-")[0], 10) + 1;
    deductions.push({
      id: `laundry-${financialYear}`,
      date: `${fyEndYear}-06-30`,
      category: "D3",
      merchant: "Uniform Laundry",
      description: `${laundryCalc.loads} ${laundryCalc.isMixed ? "mixed" : "uniform-only"} loads × $${laundryCalc.ratePerLoad.toFixed(2)}`,
      totalAmount: laundryCalc.totalCost,
      workUsePercent: 100,
      claimableAmount: laundryCalc.totalCost,
      source: "laundry",
    });
  }

  // Asset Depreciation schedules (D5)
  const assets: TaxAssetWithSchedule[] = rawAssets.map((asset) => {
    const scheduleToFy = calculateDepreciationSchedule(asset, financialYear);
    const currentYearDepreciation =
      scheduleToFy.find((row) => row.financialYear === financialYear) || null;
    const lifetimeSchedule = calculateLifetimeSchedule(asset);
    return {
      ...asset,
      currentYearDepreciation,
      lifetimeSchedule,
    };
  });

  let totalAssetClaimableFy = 0;
  for (const asset of assets) {
    const dep = asset.currentYearDepreciation;
    if (dep && dep.claimableAmount > 0) {
      totalAssetClaimableFy =
        Math.round((totalAssetClaimableFy + dep.claimableAmount) * 100) / 100;
      const fyEndYear = parseInt(financialYear.split("-")[0], 10) + 1;
      deductions.push({
        id: `asset-${asset.id}-${financialYear}`,
        date: `${fyEndYear}-06-30`,
        category: "D5",
        merchant: "Asset Depreciation",
        description: `${asset.description} (${asset.method === "diminishing" ? "DV" : "Prime Cost"}, ${dep.daysHeld}d)`,
        totalAmount: dep.declineInValue,
        workUsePercent: asset.workUsePercent,
        claimableAmount: dep.claimableAmount,
        source: "depreciation",
        notes: asset.notes,
      });
    }
  }

  // FHSS Personal Concessional Super Contributions (D12)
  const fhssConcessionalFyTotal =
    Math.round(
      fhssContributions
        .filter(
          (c) =>
            c.financialYear === financialYear &&
            c.contributionType === "concessional"
        )
        .reduce((sum, c) => sum + Math.max(0, c.amount), 0) * 100
    ) / 100;

  if (
    profile.includeFhssConcessional &&
    profile.superNoticeSubmitted &&
    fhssConcessionalFyTotal > 0
  ) {
    const fyEndYear = parseInt(financialYear.split("-")[0], 10) + 1;
    deductions.push({
      id: `fhss-${financialYear}`,
      date: `${fyEndYear}-06-30`,
      category: "D12",
      merchant: "Personal Super (FHSS)",
      description: `Concessional personal super contributions (Notice of Intent submitted)`,
      totalAmount: fhssConcessionalFyTotal,
      workUsePercent: 100,
      claimableAmount: fhssConcessionalFyTotal,
      source: "fhss",
    });
  }

  const summary = calculateTaxSummary({
    financialYear,
    grossIncome: effectiveGrossIncome,
    taxWithheld: profile.taxWithheld,
    frankingCredits: profile.frankingCredits,
    fitoOffset: profile.fitoOffset,
    medicareExempt: profile.medicareExempt,
    medicareDaysNotExempt: profile.medicareDaysNotExempt,
    deductions,
  });

  const availableFYs = getAvailableFYs();
  if (!availableFYs.includes(financialYear)) {
    availableFYs.unshift(financialYear);
  }

  return {
    financialYear,
    availableFYs,
    baseCurrency,
    profile,
    ledgerIncomeTotal,
    effectiveGrossIncome,
    fhssConcessionalFyTotal,
    homeOfficeRate,
    homeOfficeCalc,
    laundryCalc,
    taggedTransactions,
    candidateExpenses,
    deductions,
    assets,
    totalAssetClaimableFy,
    summary,
  };
}

export async function saveTaxProfileAction(
  input: SaveTaxProfileInput
): Promise<{ success: boolean; error?: string; profile?: TaxProfileRecord }> {
  try {
    if (!/^\d{4}-\d{2}$/.test(input.financialYear)) {
      return { success: false, error: "Invalid financial year format (expected YYYY-YY)." };
    }

    const saved = await store.saveTaxProfile({
      financialYear: input.financialYear,
      grossIncomeOverride:
        input.grossIncomeOverride !== null && Number.isFinite(input.grossIncomeOverride)
          ? Math.max(0, input.grossIncomeOverride)
          : null,
      taxWithheld: Math.max(0, Number.isFinite(input.taxWithheld) ? input.taxWithheld : 0),
      frankingCredits: Math.max(0, Number.isFinite(input.frankingCredits) ? input.frankingCredits : 0),
      fitoOffset: Math.max(0, Number.isFinite(input.fitoOffset) ? input.fitoOffset : 0),
      medicareExempt: Boolean(input.medicareExempt),
      medicareDaysNotExempt: Math.max(
        0,
        Math.min(365, Math.round(Number.isFinite(input.medicareDaysNotExempt) ? input.medicareDaysNotExempt : 365))
      ),
      homeOfficeMethod:
        input.homeOfficeMethod === "actualCost" ? "actualCost" : "fixedRate",
      wfhHours: Math.max(0, Number.isFinite(input.wfhHours) ? input.wfhHours : 0),
      homeOfficeActualCost: Math.max(
        0,
        Number.isFinite(input.homeOfficeActualCost) ? input.homeOfficeActualCost : 0
      ),
      homeOfficeWorkPercent: Math.max(
        0,
        Math.min(100, Number.isFinite(input.homeOfficeWorkPercent) ? input.homeOfficeWorkPercent : 0)
      ),
      laundryLoads: Math.max(0, Math.floor(Number.isFinite(input.laundryLoads) ? input.laundryLoads : 0)),
      laundryMixed: Boolean(input.laundryMixed),
      superNoticeSubmitted: Boolean(input.superNoticeSubmitted),
      includeFhssConcessional: Boolean(input.includeFhssConcessional),
      notes: input.notes?.trim() || null,
    });

    revalidatePath("/tax");
    return { success: true, profile: saved };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to save tax settings.",
    };
  }
}

export async function tagTransactionForTaxAction(input: {
  transactionId: string;
  taxDeductionCategory: AtoDeductionCategory | null;
  workUsePercent?: number;
}): Promise<{ success: boolean; error?: string }> {
  try {
    if (!input.transactionId) {
      return { success: false, error: "Transaction ID is required." };
    }
    if (
      input.taxDeductionCategory !== null &&
      !isAtoDeductionCategory(input.taxDeductionCategory)
    ) {
      return { success: false, error: "Invalid ATO deduction category." };
    }

    const workUsePercent =
      input.workUsePercent !== undefined && Number.isFinite(input.workUsePercent)
        ? Math.max(0, Math.min(100, input.workUsePercent))
        : 100;

    const updated = await store.updateTransactionTaxTag(
      input.transactionId,
      input.taxDeductionCategory,
      workUsePercent
    );
    if (!updated) {
      return { success: false, error: "Transaction not found." };
    }

    revalidatePath("/tax");
    revalidatePath("/transactions");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update transaction tax tag.",
    };
  }
}

export async function createTaxAssetAction(
  input: CreateTaxAssetInput
): Promise<{ success: boolean; error?: string; asset?: TaxAssetRecord }> {
  try {
    if (!input.description?.trim()) {
      return { success: false, error: "Asset description is required." };
    }
    if (!isValidIsoDate(input.purchaseDate)) {
      return { success: false, error: "Valid purchase date (YYYY-MM-DD) is required." };
    }
    if (!Number.isFinite(input.cost) || input.cost <= 0) {
      return { success: false, error: "Asset cost must be greater than $0." };
    }
    if (!Number.isFinite(input.effectiveLifeYears) || input.effectiveLifeYears <= 0) {
      return { success: false, error: "Effective life (years) must be greater than 0." };
    }

    const financialYear = getFinancialYear(input.purchaseDate);
    const asset = await store.addTaxAsset({
      purchaseDate: input.purchaseDate,
      financialYear,
      cost: Math.round(input.cost * 100) / 100,
      effectiveLifeYears: Math.round(input.effectiveLifeYears * 100) / 100,
      method: input.method === "primeCost" ? "primeCost" : "diminishing",
      workUsePercent: Math.max(
        0,
        Math.min(100, Number.isFinite(input.workUsePercent) ? input.workUsePercent : 100)
      ),
      description: input.description.trim(),
      notes: input.notes?.trim() || null,
    });

    revalidatePath("/tax");
    return { success: true, asset };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to add depreciating asset.",
    };
  }
}

export async function updateTaxAssetAction(
  assetId: string,
  input: CreateTaxAssetInput
): Promise<{ success: boolean; error?: string; asset?: TaxAssetRecord }> {
  try {
    if (!assetId) {
      return { success: false, error: "Asset ID is required." };
    }
    if (!input.description?.trim()) {
      return { success: false, error: "Asset description is required." };
    }
    if (!isValidIsoDate(input.purchaseDate)) {
      return { success: false, error: "Valid purchase date (YYYY-MM-DD) is required." };
    }
    if (!Number.isFinite(input.cost) || input.cost <= 0) {
      return { success: false, error: "Asset cost must be greater than $0." };
    }
    if (!Number.isFinite(input.effectiveLifeYears) || input.effectiveLifeYears <= 0) {
      return { success: false, error: "Effective life (years) must be greater than 0." };
    }

    const financialYear = getFinancialYear(input.purchaseDate);
    const asset = await store.updateTaxAsset(assetId, {
      purchaseDate: input.purchaseDate,
      financialYear,
      cost: Math.round(input.cost * 100) / 100,
      effectiveLifeYears: Math.round(input.effectiveLifeYears * 100) / 100,
      method: input.method === "primeCost" ? "primeCost" : "diminishing",
      workUsePercent: Math.max(
        0,
        Math.min(100, Number.isFinite(input.workUsePercent) ? input.workUsePercent : 100)
      ),
      description: input.description.trim(),
      notes: input.notes?.trim() || null,
    });
    if (!asset) {
      return { success: false, error: "Asset not found." };
    }

    revalidatePath("/tax");
    return { success: true, asset };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update depreciating asset.",
    };
  }
}

export async function deleteTaxAssetAction(
  assetId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!assetId) {
      return { success: false, error: "Asset ID is required." };
    }
    await store.deleteTaxAsset(assetId);
    revalidatePath("/tax");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to delete asset.",
    };
  }
}

export async function exportTaxPackAction(
  financialYear: string,
  format: "deductions_csv" | "assets_csv" | "summary_html"
): Promise<{
  success: boolean;
  filename?: string;
  mimeType?: string;
  content?: string;
  error?: string;
}> {
  try {
    const data = await getTaxWorkspaceDataAction(financialYear);
    if (format === "deductions_csv") {
      return {
        success: true,
        filename: `corecapital-ato-deductions-${data.financialYear}.csv`,
        mimeType: "text/csv;charset=utf-8",
        content: buildAtoDeductionsCsv(data.deductions, data.financialYear),
      };
    }

    if (format === "assets_csv") {
      const allSchedules = data.assets.flatMap((a) => a.lifetimeSchedule);
      return {
        success: true,
        filename: `corecapital-depreciation-schedule-${data.financialYear}.csv`,
        mimeType: "text/csv;charset=utf-8",
        content: buildDepreciationScheduleCsv(data.assets, allSchedules),
      };
    }

    return {
      success: true,
      filename: `corecapital-tax-summary-${data.financialYear}.html`,
      mimeType: "text/html;charset=utf-8",
      content: generatePrintableTaxSummaryHtml(data.summary, data.baseCurrency),
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to export tax pack.",
    };
  }
}
