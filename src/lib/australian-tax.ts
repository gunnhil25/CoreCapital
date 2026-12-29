/**
 * Australian Individual Tax Return Engine (ATO-aligned, FY 2024-25+)
 *
 * Ported & modernized from AusTaxTrack for native CoreCapital integration:
 * - Stage 3 resident income tax brackets (FY 2024-25+)
 * - Medicare Levy with full and partial-year (0-365 days) exemptions
 * - ATO deduction labels (D1-D12) with work-use % apportionment
 * - Asset depreciation engine (> $300): Diminishing Value & Prime Cost schedules
 * - Home Office calculator ($0.70/hr FY24-25+ fixed rate & actual cost)
 * - Uniform/Protective Laundry calculator ($1.00 / $0.50 per load + $150 ATO alert)
 * - ATO-ready CSV & printable myTax summary pack generators
 */

import { formatCurrency } from "./utils";

// ============================================================================
// 1. CONSTANTS & ATO CATEGORIES
// ============================================================================

export type AtoDeductionCategory = "D1" | "D2" | "D3" | "D4" | "D5" | "D9" | "D12";

export type DepreciationMethod = "diminishing" | "primeCost";

export type HomeOfficeMethod = "fixedRate" | "actualCost";

export const ATO_DEDUCTION_CATEGORIES: AtoDeductionCategory[] = [
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D9",
  "D12",
];

export const ATO_CATEGORY_LABELS: Record<AtoDeductionCategory, string> = {
  D1: "D1 — Work-Related Car Expenses",
  D2: "D2 — Work-Related Travel Expenses",
  D3: "D3 — Work-Related Clothing & Laundry",
  D4: "D4 — Work-Related Self-Education",
  D5: "D5 — Other Work-Related Expenses",
  D9: "D9 — Gifts & Donations (DGR)",
  D12: "D12 — Personal Super Contributions",
};

export const ATO_CATEGORY_SHORT_LABELS: Record<AtoDeductionCategory, string> = {
  D1: "Car Expenses",
  D2: "Travel",
  D3: "Clothing & Laundry",
  D4: "Self-Education",
  D5: "Other Work / WFH / Assets",
  D9: "Gifts & Donations",
  D12: "Personal Super",
};

export const ATO_CATEGORY_COLORS: Record<AtoDeductionCategory, string> = {
  D1: "#3b82f6", // blue
  D2: "#8b5cf6", // violet
  D3: "#ec4899", // pink
  D4: "#f59e0b", // amber
  D5: "#10b981", // emerald
  D9: "#f97316", // orange
  D12: "#06b6d4", // cyan
};

export function isAtoDeductionCategory(value: unknown): value is AtoDeductionCategory {
  return (
    typeof value === "string" &&
    (ATO_DEDUCTION_CATEGORIES as string[]).includes(value)
  );
}

/**
 * ATO Resident Individual Tax Brackets (Stage 3 tax cuts, effective 1 July 2024 / FY 2024-25+)
 */
export const ATO_STAGE3_TAX_BRACKETS = [
  { threshold: 0, max: 18200, rate: 0, base: 0 },
  { threshold: 18200, max: 45000, rate: 0.16, base: 0 },
  { threshold: 45000, max: 135000, rate: 0.30, base: 4288 },
  { threshold: 135000, max: 190000, rate: 0.37, base: 31288 },
  { threshold: 190000, max: Infinity, rate: 0.45, base: 51638 },
] as const;

export const MEDICARE_LEVY_RATE = 0.02;

// ATO Laundry standard rates
export const LAUNDRY_RATE_UNIFORM_ONLY = 1.0; // $1.00 per load
export const LAUNDRY_RATE_MIXED = 0.5; // $0.50 per load
export const LAUNDRY_NO_RECORDS_THRESHOLD = 150; // Written diary required above $150

// ATO Home Office Fixed Rate ($0.70/hr from 1 July 2024 / FY 2024-25; $0.67/hr for FY 2022-23 & 2023-24)
export const HOME_OFFICE_FIXED_RATE_2024_25 = 0.70;
export const HOME_OFFICE_FIXED_RATE_LEGACY = 0.67;

export const LOW_COST_ASSET_THRESHOLD = 300;

function roundCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

// ============================================================================
// 2. AUSTRALIAN FINANCIAL YEAR UTILITIES (1 July – 30 June)
// ============================================================================

export function parseIsoDateParts(
  date: Date | string
): { year: number; month: number; day: number } {
  if (typeof date === "string") {
    const clean = date.split("T")[0];
    const parts = clean.split("-");
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10);
      const day = parseInt(parts[2], 10);
      if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
        return { year, month, day };
      }
    }
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) {
      return {
        year: parsed.getFullYear(),
        month: parsed.getMonth() + 1,
        day: parsed.getDate(),
      };
    }
  }
  const d = date instanceof Date ? date : new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

/**
 * Determine the Australian Financial Year (1 July – 30 June) for a given date.
 * E.g., "2025-06-23" => "2024-25", "2025-07-10" => "2025-26"
 */
export function getFinancialYear(date: Date | string = new Date()): string {
  const { year, month } = parseIsoDateParts(date);
  const fyStartYear = month >= 7 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return `${fyStartYear}-${String(fyEndYear).slice(-2)}`;
}

export function getFYLabel(fy: string): string {
  const parts = fy.split("-");
  if (parts.length !== 2) return `FY ${fy}`;
  return `FY ${parts[0]}–${parts[1]}`;
}

export function getAvailableFYs(referenceDate: Date = new Date()): string[] {
  const currentStartYear = parseInt(getFinancialYear(referenceDate).split("-")[0], 10);
  const fys: string[] = [];
  for (let y = currentStartYear + 1; y >= currentStartYear - 5; y--) {
    fys.push(`${y}-${String(y + 1).slice(-2)}`);
  }
  return fys;
}

export function isDateInFY(date: Date | string, fy: string): boolean {
  const startYear = parseInt(fy.split("-")[0], 10);
  if (!Number.isFinite(startYear)) return false;

  const fyStartUTC = Date.UTC(startYear, 6, 1); // 1 July
  const fyEndUTC = Date.UTC(startYear + 1, 5, 30); // 30 June
  const { year, month, day } = parseIsoDateParts(date);
  const targetUTC = Date.UTC(year, month - 1, day);

  return targetUTC >= fyStartUTC && targetUTC <= fyEndUTC;
}

/**
 * Calculate inclusive days an asset was held during a given financial year (capped at 365).
 */
export function getDaysHeldInFY(purchaseDate: string, fy: string): number {
  const startYear = parseInt(fy.split("-")[0], 10);
  if (!Number.isFinite(startYear)) return 0;

  const fyStartUTC = Date.UTC(startYear, 6, 1); // 1 July
  const fyEndUTC = Date.UTC(startYear + 1, 5, 30); // 30 June

  const { year, month, day } = parseIsoDateParts(purchaseDate);
  const purchaseUTC = Date.UTC(year, month - 1, day);

  if (purchaseUTC > fyEndUTC) return 0;

  const effectiveStartUTC = purchaseUTC > fyStartUTC ? purchaseUTC : fyStartUTC;
  const diffDays = Math.round((fyEndUTC - effectiveStartUTC) / (1000 * 60 * 60 * 24)) + 1;

  return Math.max(0, Math.min(diffDays, 365));
}

export function getHomeOfficeFixedRateForFY(fy: string): number {
  const startYear = parseInt(fy.split("-")[0], 10);
  if (Number.isFinite(startYear) && startYear < 2024) {
    return HOME_OFFICE_FIXED_RATE_LEGACY;
  }
  return HOME_OFFICE_FIXED_RATE_2024_25;
}

// ============================================================================
// 3. RESIDENT TAX ENGINE & MEDICARE LEVY
// ============================================================================

/**
 * Calculate Australian resident income tax using Stage 3 brackets (FY 2024-25+).
 */
export function calculateIncomeTax(taxableIncome: number): number {
  if (!Number.isFinite(taxableIncome) || taxableIncome <= 0) return 0;

  for (const bracket of ATO_STAGE3_TAX_BRACKETS) {
    if (taxableIncome <= bracket.max) {
      return roundCents(bracket.base + (taxableIncome - bracket.threshold) * bracket.rate);
    }
  }

  const top = ATO_STAGE3_TAX_BRACKETS[ATO_STAGE3_TAX_BRACKETS.length - 1];
  return roundCents(top.base + (taxableIncome - top.threshold) * top.rate);
}

/**
 * Calculate Medicare Levy (standard 2%, with full or partial-year exemption).
 * @param daysNotExempt Number of days in the FY NOT covered by a Medicare exemption (0-365).
 */
export function calculateMedicareLevy(
  taxableIncome: number,
  exempt: boolean,
  daysNotExempt: number = 365
): number {
  if (exempt || !Number.isFinite(taxableIncome) || taxableIncome <= 0) return 0;
  const clampedDays = Math.max(0, Math.min(365, Number.isFinite(daysNotExempt) ? daysNotExempt : 365));
  return roundCents(taxableIncome * MEDICARE_LEVY_RATE * (clampedDays / 365));
}

export function getTaxBracketDescription(taxableIncome: number): string {
  if (!Number.isFinite(taxableIncome) || taxableIncome <= 18200) {
    return "0% (Tax-Free Threshold)";
  }
  if (taxableIncome <= 45000) return "16%";
  if (taxableIncome <= 135000) return "30%";
  if (taxableIncome <= 190000) return "37%";
  return "45%";
}

export function getMarginalTaxRate(taxableIncome: number): number {
  if (!Number.isFinite(taxableIncome) || taxableIncome <= 18200) return 0;
  if (taxableIncome <= 45000) return 0.16;
  if (taxableIncome <= 135000) return 0.30;
  if (taxableIncome <= 190000) return 0.37;
  return 0.45;
}

export function calculateClaimableAmount(totalAmount: number, workUsePercent: number): number {
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) return 0;
  const pct = Math.max(0, Math.min(100, Number.isFinite(workUsePercent) ? workUsePercent : 100));
  return roundCents(totalAmount * (pct / 100));
}

// ============================================================================
// 4. LAUNDRY & HOME OFFICE CALCULATORS
// ============================================================================

export interface LaundryCalculation {
  loads: number;
  isMixed: boolean;
  ratePerLoad: number;
  totalCost: number;
  requiresRecords: boolean;
  warning?: string;
}

/**
 * Calculate ATO uniform/protective clothing laundry deduction.
 * - $1.00 per load for uniform/protective-only loads
 * - $0.50 per load for mixed loads
 * - Claims over $150 require written diary records
 */
export function calculateLaundryDeduction(
  loads: number,
  isMixed: boolean
): LaundryCalculation {
  const safeLoads = Math.max(0, Math.floor(Number.isFinite(loads) ? loads : 0));
  const ratePerLoad = isMixed ? LAUNDRY_RATE_MIXED : LAUNDRY_RATE_UNIFORM_ONLY;
  const totalCost = roundCents(safeLoads * ratePerLoad);
  const requiresRecords = totalCost > LAUNDRY_NO_RECORDS_THRESHOLD;

  return {
    loads: safeLoads,
    isMixed,
    ratePerLoad,
    totalCost,
    requiresRecords,
    warning: requiresRecords
      ? `Your laundry claim of $${totalCost.toFixed(2)} exceeds $${LAUNDRY_NO_RECORDS_THRESHOLD}. The ATO requires written records (e.g. a diary or receipts) to substantiate claims above $${LAUNDRY_NO_RECORDS_THRESHOLD}.`
      : undefined,
  };
}

export interface HomeOfficeCalculation {
  method: HomeOfficeMethod;
  ratePerHour?: number;
  totalAmount: number;
  details: string;
}

/**
 * Calculate home office deduction using ATO Fixed Rate method.
 * Defaults to $0.70/hr for FY 2024-25+ (or $0.67/hr for earlier FYs).
 */
export function calculateFixedRateHomeOffice(
  totalHours: number,
  ratePerHour: number = HOME_OFFICE_FIXED_RATE_2024_25
): HomeOfficeCalculation {
  const safeHours = Math.max(0, Number.isFinite(totalHours) ? totalHours : 0);
  const safeRate = Math.max(0, Number.isFinite(ratePerHour) ? ratePerHour : HOME_OFFICE_FIXED_RATE_2024_25);
  const totalAmount = roundCents(safeHours * safeRate);

  return {
    method: "fixedRate",
    ratePerHour: safeRate,
    totalAmount,
    details: `${safeHours} hrs × $${safeRate.toFixed(2)}/hr = $${totalAmount.toFixed(2)}`,
  };
}

/**
 * Calculate home office deduction using Actual Cost apportionment.
 */
export function calculateActualCostHomeOffice(
  actualCost: number,
  workPercent: number
): HomeOfficeCalculation {
  const safeCost = Math.max(0, Number.isFinite(actualCost) ? actualCost : 0);
  const safePct = Math.max(0, Math.min(100, Number.isFinite(workPercent) ? workPercent : 0));
  const claimable = roundCents(safeCost * (safePct / 100));

  return {
    method: "actualCost",
    totalAmount: claimable,
    details: `$${safeCost.toFixed(2)} × ${safePct}% work use = $${claimable.toFixed(2)}`,
  };
}

// ============================================================================
// 5. ASSET DEPRECIATION ENGINE (> $300)
// ============================================================================

export interface TaxDepreciatingAsset {
  id: string;
  purchaseDate: string;
  financialYear: string;
  cost: number;
  effectiveLifeYears: number;
  method: DepreciationMethod;
  workUsePercent: number;
  description: string;
  notes?: string | null;
}

export interface AssetDepreciationYear {
  assetId: string;
  financialYear: string;
  openingWDV: number;
  daysHeld: number;
  declineInValue: number;
  closingWDV: number;
  claimableAmount: number;
}

/**
 * Diminishing Value formula:
 * Base Value × (Days held / 365) × (200% / Effective life in years)
 */
export function calculateDiminishingValue(
  baseValue: number,
  daysHeld: number,
  effectiveLifeYears: number
): number {
  if (effectiveLifeYears <= 0 || daysHeld <= 0 || baseValue <= 0) return 0;
  const decline = baseValue * (daysHeld / 365) * (2 / effectiveLifeYears);
  return Math.min(decline, baseValue);
}

/**
 * Prime Cost formula:
 * Asset Cost × (Days held / 365) × (100% / Effective life in years)
 */
export function calculatePrimeCost(
  cost: number,
  daysHeld: number,
  effectiveLifeYears: number
): number {
  if (effectiveLifeYears <= 0 || daysHeld <= 0 || cost <= 0) return 0;
  return cost * (daysHeld / 365) * (1 / effectiveLifeYears);
}

export function calculateAssetDepreciation(
  asset: TaxDepreciatingAsset,
  fy: string,
  previousClosingWDV?: number
): AssetDepreciationYear {
  const daysHeld = getDaysHeldInFY(asset.purchaseDate, fy);
  const openingWDV = previousClosingWDV !== undefined ? previousClosingWDV : asset.cost;

  let rawDecline: number;
  if (
    asset.cost <= LOW_COST_ASSET_THRESHOLD &&
    fy === asset.financialYear &&
    daysHeld > 0
  ) {
    // Immediate 100% write-off for low-cost work assets <= $300 (ATO rule)
    rawDecline = openingWDV;
  } else {
    rawDecline =
      asset.method === "diminishing"
        ? calculateDiminishingValue(openingWDV, daysHeld, asset.effectiveLifeYears)
        : calculatePrimeCost(asset.cost, daysHeld, asset.effectiveLifeYears);
  }

  rawDecline = Math.min(rawDecline, openingWDV);
  const declineInValue = roundCents(Math.max(0, rawDecline));
  const closingWDV = roundCents(Math.max(0, openingWDV - declineInValue));
  const claimableAmount = calculateClaimableAmount(declineInValue, asset.workUsePercent);

  return {
    assetId: asset.id,
    financialYear: fy,
    openingWDV: roundCents(openingWDV),
    daysHeld,
    declineInValue,
    closingWDV,
    claimableAmount,
  };
}

export function calculateDepreciationSchedule(
  asset: TaxDepreciatingAsset,
  upToFY: string
): AssetDepreciationYear[] {
  const schedule: AssetDepreciationYear[] = [];
  const purchaseYear = parseInt(asset.financialYear.split("-")[0], 10);
  const upToYear = parseInt(upToFY.split("-")[0], 10);
  if (!Number.isFinite(purchaseYear) || !Number.isFinite(upToYear)) return schedule;

  let previousClosingWDV: number | undefined;

  for (let year = purchaseYear; year <= upToYear; year++) {
    const fy = `${year}-${String(year + 1).slice(-2)}`;
    const yearCalc = calculateAssetDepreciation(asset, fy, previousClosingWDV);

    if (yearCalc.daysHeld > 0 && yearCalc.openingWDV > 0) {
      schedule.push(yearCalc);
      previousClosingWDV = yearCalc.closingWDV;
    }

    if (yearCalc.closingWDV <= 0) break;
  }

  return schedule;
}

export function calculateLifetimeSchedule(
  asset: TaxDepreciatingAsset
): AssetDepreciationYear[] {
  const schedule: AssetDepreciationYear[] = [];
  const purchaseYear = parseInt(asset.financialYear.split("-")[0], 10);
  if (!Number.isFinite(purchaseYear)) return schedule;

  let previousClosingWDV: number | undefined;
  const maxYears = Math.min(20, Math.ceil(Math.max(1, asset.effectiveLifeYears)) + 5);

  for (let year = purchaseYear; year <= purchaseYear + maxYears; year++) {
    const fy = `${year}-${String(year + 1).slice(-2)}`;
    const yearCalc = calculateAssetDepreciation(asset, fy, previousClosingWDV);

    if (yearCalc.daysHeld > 0 && yearCalc.openingWDV > 0) {
      schedule.push(yearCalc);
      previousClosingWDV = yearCalc.closingWDV;
    }

    if (yearCalc.closingWDV <= 0.05) break;
  }

  return schedule;
}

// ============================================================================
// 6. FULL FINANCIAL YEAR TAX SUMMARY
// ============================================================================

export interface TaxDeductionItem {
  id: string;
  date: string;
  category: AtoDeductionCategory;
  merchant: string;
  description: string;
  totalAmount: number;
  workUsePercent: number;
  claimableAmount: number;
  source: "ledger" | "home_office" | "laundry" | "depreciation" | "fhss";
  notes?: string | null;
}

export interface TaxSummaryInput {
  financialYear: string;
  grossIncome: number;
  taxWithheld: number;
  frankingCredits: number;
  fitoOffset: number;
  medicareExempt: boolean;
  medicareDaysNotExempt: number;
  deductions: TaxDeductionItem[];
}

export interface TaxCategoryBreakdown {
  category: AtoDeductionCategory;
  label: string;
  shortLabel: string;
  color: string;
  amount: number;
  itemCount: number;
}

export interface TaxSummaryResult {
  financialYear: string;
  grossIncome: number;
  totalDeductions: number;
  taxableIncome: number;
  marginalBracket: string;
  taxOnIncome: number;
  medicareLevy: number;
  frankingCredits: number;
  taxWithheld: number;
  fitoOffset: number;
  estimatedRefund: number; // positive = refund, negative = tax owing
  categoryBreakdown: TaxCategoryBreakdown[];
}

export function calculateTaxSummary(input: TaxSummaryInput): TaxSummaryResult {
  const grossIncome = roundCents(Math.max(0, input.grossIncome || 0));
  const frankingCredits = roundCents(Math.max(0, input.frankingCredits || 0));
  const taxWithheld = roundCents(Math.max(0, input.taxWithheld || 0));
  const fitoOffset = roundCents(Math.max(0, input.fitoOffset || 0));

  const totalDeductions = roundCents(
    input.deductions.reduce((sum, item) => sum + Math.max(0, item.claimableAmount || 0), 0)
  );

  // Taxable income = gross + franking credits - total deductions
  const taxableIncome = roundCents(Math.max(0, grossIncome + frankingCredits - totalDeductions));

  const taxOnIncome = calculateIncomeTax(taxableIncome);
  const medicareLevy = calculateMedicareLevy(
    taxableIncome,
    input.medicareExempt,
    input.medicareDaysNotExempt
  );

  // FITO is non-refundable under ATO Div 770 — it can only reduce tax + Medicare levy to $0
  const grossTaxLiability = roundCents(taxOnIncome + medicareLevy);
  const appliedFito = Math.min(fitoOffset, grossTaxLiability);
  const estimatedRefund = roundCents(
    taxWithheld + frankingCredits + appliedFito - grossTaxLiability
  );

  const categoryBreakdown: TaxCategoryBreakdown[] = ATO_DEDUCTION_CATEGORIES.map((cat) => {
    const items = input.deductions.filter((d) => d.category === cat);
    const amount = roundCents(items.reduce((sum, d) => sum + Math.max(0, d.claimableAmount), 0));
    return {
      category: cat,
      label: ATO_CATEGORY_LABELS[cat],
      shortLabel: ATO_CATEGORY_SHORT_LABELS[cat],
      color: ATO_CATEGORY_COLORS[cat],
      amount,
      itemCount: items.length,
    };
  }).filter((row) => row.amount > 0);

  return {
    financialYear: input.financialYear,
    grossIncome,
    totalDeductions,
    taxableIncome,
    marginalBracket: getTaxBracketDescription(taxableIncome),
    taxOnIncome,
    medicareLevy,
    frankingCredits,
    taxWithheld,
    fitoOffset,
    estimatedRefund,
    categoryBreakdown,
  };
}

// ============================================================================
// 7. ATO TAX-PACK EXPORTS (CSV & PRINTABLE HTML)
// ============================================================================

function csvCell(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  return `"${str.replace(/"/g, '""')}"`;
}

function escapeHtml(str: string | null | undefined): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Export ATO deductions CSV grouped by ATO myTax label (D1-D12) with category subtotals.
 */
export function buildAtoDeductionsCsv(
  deductions: TaxDeductionItem[],
  fy: string
): string {
  const headers = [
    "Financial Year",
    "ATO Label",
    "Category",
    "Date",
    "Merchant",
    "Description",
    "Source",
    "Total Amount",
    "Work Use %",
    "Claimable Amount",
    "Notes",
  ];

  const sorted = [...deductions].sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.date.localeCompare(b.date);
  });

  const rows = sorted.map((item) => [
    fy,
    item.category,
    ATO_CATEGORY_LABELS[item.category],
    item.date,
    item.merchant,
    item.description,
    item.source,
    item.totalAmount.toFixed(2),
    item.workUsePercent.toFixed(0),
    item.claimableAmount.toFixed(2),
    item.notes || "",
  ]);

  const summaryRows: string[][] = [];
  const presentCategories = [...new Set(sorted.map((d) => d.category))];
  for (const cat of presentCategories) {
    const subtotal = roundCents(
      sorted
        .filter((d) => d.category === cat)
        .reduce((sum, d) => sum + d.claimableAmount, 0)
    );
    summaryRows.push([
      fy,
      cat,
      `SUBTOTAL: ${ATO_CATEGORY_LABELS[cat]}`,
      "",
      "",
      "",
      "",
      "",
      "",
      subtotal.toFixed(2),
      "",
    ]);
  }

  const grandTotal = roundCents(sorted.reduce((sum, d) => sum + d.claimableAmount, 0));
  summaryRows.push([fy, "", "GRAND TOTAL", "", "", "", "", "", "", grandTotal.toFixed(2), ""]);

  const allRows = [headers, ...rows, [], ...summaryRows];
  return allRows.map((row) => row.map(csvCell).join(",")).join("\n");
}

/**
 * Export asset depreciation schedule CSV.
 */
export function buildDepreciationScheduleCsv(
  assets: TaxDepreciatingAsset[],
  schedules: AssetDepreciationYear[]
): string {
  const headers = [
    "Asset",
    "Purchase Date",
    "Cost",
    "Effective Life (yrs)",
    "Method",
    "Work Use %",
    "FY",
    "Opening WDV",
    "Days Held",
    "Decline in Value",
    "Closing WDV",
    "Claimable Amount",
  ];

  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const rows = schedules.map((s) => {
    const asset = assetMap.get(s.assetId);
    return [
      asset?.description || "",
      asset?.purchaseDate || "",
      asset ? asset.cost.toFixed(2) : "",
      asset ? String(asset.effectiveLifeYears) : "",
      asset?.method || "",
      asset ? asset.workUsePercent.toFixed(0) : "",
      s.financialYear,
      s.openingWDV.toFixed(2),
      String(s.daysHeld),
      s.declineInValue.toFixed(2),
      s.closingWDV.toFixed(2),
      s.claimableAmount.toFixed(2),
    ];
  });

  return [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

/**
 * Generate a safe, self-contained printable HTML myTax summary pack.
 */
export function generatePrintableTaxSummaryHtml(
  summary: TaxSummaryResult,
  baseCurrency: string = "AUD"
): string {
  const fmt = (val: number) => formatCurrency(val, baseCurrency);
  const fyLabel = escapeHtml(getFYLabel(summary.financialYear));
  const isRefund = summary.estimatedRefund >= 0;

  const breakdownRows =
    summary.categoryBreakdown.length > 0
      ? summary.categoryBreakdown
          .map(
            (c) => `
          <tr>
            <td><strong>${escapeHtml(c.category)}</strong></td>
            <td>${escapeHtml(c.label)}</td>
            <td style="text-align:center">${c.itemCount}</td>
            <td style="text-align:right">${escapeHtml(fmt(c.amount))}</td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="4" style="text-align:center;color:#6b7280">No deductions recorded for ${fyLabel}</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>CoreCapital — ${fyLabel} ATO Tax Summary Pack</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 820px; margin: 0 auto; padding: 28px; color: #0f172a; line-height: 1.5; }
    h1 { color: #4f46e5; border-bottom: 2px solid #4f46e5; padding-bottom: 10px; font-size: 24px; margin-bottom: 6px; }
    h2 { color: #1e293b; margin-top: 28px; font-size: 16px; text-transform: uppercase; letter-spacing: 0.04em; }
    .meta { color: #64748b; font-size: 13px; margin-bottom: 20px; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; margin: 20px 0; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
    .card .label { font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .card .value { font-size: 22px; font-weight: 700; margin-top: 4px; }
    .refund { color: #059669; }
    .owing { color: #dc2626; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 14px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
    th { background: #f1f5f9; font-weight: 600; font-size: 12px; text-transform: uppercase; color: #475569; }
    .total-row td { font-weight: 700; border-top: 2px solid #334155; background: #f8fafc; }
    .footer { margin-top: 36px; padding-top: 14px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>
  <h1>CoreCapital — ${fyLabel} ATO Tax Summary Pack</h1>
  <div class="meta">Generated on ${escapeHtml(new Date().toLocaleDateString("en-AU", { dateStyle: "long" }))} • Marginal Bracket: ${escapeHtml(summary.marginalBracket)}</div>

  <div class="grid">
    <div class="card">
      <div class="label">Gross Income</div>
      <div class="value">${escapeHtml(fmt(summary.grossIncome))}</div>
    </div>
    <div class="card">
      <div class="label">Total Deductions</div>
      <div class="value">${escapeHtml(fmt(summary.totalDeductions))}</div>
    </div>
    <div class="card">
      <div class="label">Taxable Income</div>
      <div class="value">${escapeHtml(fmt(summary.taxableIncome))}</div>
    </div>
    <div class="card">
      <div class="label">Estimated ${isRefund ? "Refund" : "Tax Owing"}</div>
      <div class="value ${isRefund ? "refund" : "owing"}">${escapeHtml(fmt(Math.abs(summary.estimatedRefund)))}</div>
    </div>
  </div>

  <h2>Tax Calculation Breakdown</h2>
  <table>
    <tbody>
      <tr><td>Gross Income</td><td style="text-align:right">${escapeHtml(fmt(summary.grossIncome))}</td></tr>
      <tr><td>+ Franking Credits</td><td style="text-align:right">${escapeHtml(fmt(summary.frankingCredits))}</td></tr>
      <tr><td>&minus; Total Deductions</td><td style="text-align:right">${escapeHtml(fmt(summary.totalDeductions))}</td></tr>
      <tr class="total-row"><td>Taxable Income</td><td style="text-align:right">${escapeHtml(fmt(summary.taxableIncome))}</td></tr>
      <tr><td>Income Tax (Stage 3 Resident Rates)</td><td style="text-align:right">${escapeHtml(fmt(summary.taxOnIncome))}</td></tr>
      <tr><td>+ Medicare Levy</td><td style="text-align:right">${escapeHtml(fmt(summary.medicareLevy))}</td></tr>
      <tr><td>&minus; Tax Withheld (PAYG)</td><td style="text-align:right">${escapeHtml(fmt(summary.taxWithheld))}</td></tr>
      <tr><td>&minus; Franking Credits Offset</td><td style="text-align:right">${escapeHtml(fmt(summary.frankingCredits))}</td></tr>
      <tr><td>&minus; Foreign Income Tax Offset (FITO)</td><td style="text-align:right">${escapeHtml(fmt(summary.fitoOffset))}</td></tr>
      <tr class="total-row">
        <td>Estimated ${isRefund ? "Refund" : "Tax Owing"}</td>
        <td style="text-align:right" class="${isRefund ? "refund" : "owing"}">${escapeHtml(fmt(Math.abs(summary.estimatedRefund)))}</td>
      </tr>
    </tbody>
  </table>

  <h2>Deductions by ATO myTax Label</h2>
  <table>
    <thead>
      <tr>
        <th>Label</th>
        <th>Category</th>
        <th style="text-align:center">Items</th>
        <th style="text-align:right">Claimable</th>
      </tr>
    </thead>
    <tbody>
      ${breakdownRows}
      <tr class="total-row">
        <td></td>
        <td>Total Deductions</td>
        <td></td>
        <td style="text-align:right">${escapeHtml(fmt(summary.totalDeductions))}</td>
      </tr>
    </tbody>
  </table>

  <div class="footer">
    <p>This summary is an estimate for record-keeping and myTax preparation only, not formal tax advice. Verify figures against your ATO pre-fill and consult a registered tax agent if needed.</p>
    <p>Generated by CoreCapital — Personal Financial &amp; Tax Ledger Engine</p>
  </div>
</body>
</html>`;
}
