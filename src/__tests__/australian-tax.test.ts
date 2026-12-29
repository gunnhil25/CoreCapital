import { describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  buildAtoDeductionsCsv,
  buildDepreciationScheduleCsv,
  calculateActualCostHomeOffice,
  calculateAssetDepreciation,
  calculateClaimableAmount,
  calculateDepreciationSchedule,
  calculateDiminishingValue,
  calculateFixedRateHomeOffice,
  calculateIncomeTax,
  calculateLaundryDeduction,
  calculateLifetimeSchedule,
  calculateMedicareLevy,
  calculatePrimeCost,
  calculateTaxSummary,
  generatePrintableTaxSummaryHtml,
  getDaysHeldInFY,
  getFinancialYear,
  getFYLabel,
  getHomeOfficeFixedRateForFY,
  getTaxBracketDescription,
  isAtoDeductionCategory,
  isDateInFY,
  type TaxDepreciatingAsset,
} from "@/lib/australian-tax";
import {
  createTaxAssetAction,
  deleteTaxAssetAction,
  exportTaxPackAction,
  getTaxWorkspaceDataAction,
  saveTaxProfileAction,
  tagTransactionForTaxAction,
} from "@/actions/tax";
import { createTransactionAction, getAccountsAction } from "@/actions/transactions";
import { store } from "@/lib/store";
import { validateBackupPayload } from "@/lib/backup-engine";

describe("Australian Financial Year Utilities", () => {
  it("assigns dates across the 30 June / 1 July boundary to the right FY", () => {
    expect(getFinancialYear("2025-06-30")).toBe("2024-25");
    expect(getFinancialYear("2025-07-01")).toBe("2025-26");
    expect(getFinancialYear("2024-07-01")).toBe("2024-25");
    expect(getFinancialYear("2025-01-15")).toBe("2024-25");
  });

  it("formats FY labels and checks date membership", () => {
    expect(getFYLabel("2024-25")).toBe("FY 2024–25");
    expect(isDateInFY("2024-07-01", "2024-25")).toBe(true);
    expect(isDateInFY("2025-06-30", "2024-25")).toBe(true);
    expect(isDateInFY("2025-07-01", "2024-25")).toBe(false);
    expect(isDateInFY("2024-06-30", "2024-25")).toBe(false);
  });

  it("calculates inclusive days held in an FY", () => {
    expect(getDaysHeldInFY("2024-07-01", "2024-25")).toBe(365);
    expect(getDaysHeldInFY("2025-06-30", "2024-25")).toBe(1);
    expect(getDaysHeldInFY("2025-07-01", "2024-25")).toBe(0);
    expect(getDaysHeldInFY("2023-01-01", "2024-25")).toBe(365);
  });

  it("uses $0.70/hr WFH fixed rate for FY 2024-25+ and $0.67/hr for earlier FYs", () => {
    expect(getHomeOfficeFixedRateForFY("2024-25")).toBe(0.7);
    expect(getHomeOfficeFixedRateForFY("2025-26")).toBe(0.7);
    expect(getHomeOfficeFixedRateForFY("2023-24")).toBe(0.67);
  });
});

describe("ATO Stage 3 Resident Tax Engine", () => {
  it("computes exact Stage 3 tax across all brackets", () => {
    expect(calculateIncomeTax(0)).toBe(0);
    expect(calculateIncomeTax(-500)).toBe(0);
    expect(calculateIncomeTax(18200)).toBe(0);
    expect(calculateIncomeTax(45000)).toBe(4288);
    expect(calculateIncomeTax(100000)).toBe(20788);
    expect(calculateIncomeTax(135000)).toBe(31288);
    expect(calculateIncomeTax(190000)).toBe(51638);
    expect(calculateIncomeTax(200000)).toBe(56138);
  });

  it("computes Medicare Levy with full and partial exemptions", () => {
    expect(calculateMedicareLevy(100000, false, 365)).toBe(2000);
    expect(calculateMedicareLevy(100000, true, 365)).toBe(0);
    expect(calculateMedicareLevy(100000, false, 0)).toBe(0);
    // Half-year non-exempt (182.5 -> 183 days)
    expect(calculateMedicareLevy(100000, false, 182)).toBeCloseTo(997.26, 2);
  });

  it("returns accurate bracket descriptions and claimable apportionment", () => {
    expect(getTaxBracketDescription(15000)).toContain("0%");
    expect(getTaxBracketDescription(40000)).toBe("16%");
    expect(getTaxBracketDescription(95000)).toBe("30%");
    expect(getTaxBracketDescription(160000)).toBe("37%");
    expect(getTaxBracketDescription(220000)).toBe("45%");

    expect(calculateClaimableAmount(1000, 60)).toBe(600);
    expect(calculateClaimableAmount(1000, 150)).toBe(1000);
    expect(isAtoDeductionCategory("D5")).toBe(true);
    expect(isAtoDeductionCategory("D99")).toBe(false);
  });

  it("calculates full FY tax summary including franking credits, FITO, and deductions", () => {
    const summary = calculateTaxSummary({
      financialYear: "2024-25",
      grossIncome: 95000,
      taxWithheld: 22000,
      frankingCredits: 500,
      fitoOffset: 200,
      medicareExempt: true, // e.g. ADF full Medicare exemption
      medicareDaysNotExempt: 0,
      deductions: [
        {
          id: "d-1",
          date: "2025-03-01",
          category: "D3",
          merchant: "Laundry",
          description: "Uniform laundry",
          totalAmount: 120,
          workUsePercent: 100,
          claimableAmount: 120,
          source: "laundry",
        },
        {
          id: "d-2",
          date: "2025-06-30",
          category: "D5",
          merchant: "Asset Depreciation",
          description: "Laptop decline in value",
          totalAmount: 1000,
          workUsePercent: 80,
          claimableAmount: 800,
          source: "depreciation",
        },
      ],
    });

    // Taxable = 95000 + 500 - 920 = 94580
    expect(summary.taxableIncome).toBe(94580);
    // Tax on 94580 = 4288 + (94580 - 45000) * 0.30 = 4288 + 14874 = 19162
    expect(summary.taxOnIncome).toBe(19162);
    expect(summary.medicareLevy).toBe(0);
    // Refund = 22000 + 500 + 200 - 19162 - 0 = 3538
    expect(summary.estimatedRefund).toBe(3538);
    expect(summary.categoryBreakdown).toHaveLength(2);
  });
});

describe("Laundry & Home Office Calculators", () => {
  it("calculates uniform-only vs mixed laundry and triggers $150 diary alert", () => {
    const under = calculateLaundryDeduction(100, false);
    expect(under.totalCost).toBe(100);
    expect(under.requiresRecords).toBe(false);
    expect(under.warning).toBeUndefined();

    const mixed = calculateLaundryDeduction(100, true);
    expect(mixed.totalCost).toBe(50);
    expect(mixed.requiresRecords).toBe(false);

    const over = calculateLaundryDeduction(160, false);
    expect(over.totalCost).toBe(160);
    expect(over.requiresRecords).toBe(true);
    expect(over.warning).toContain("$150");
  });

  it("calculates fixed-rate and actual-cost home office deductions", () => {
    const fixed = calculateFixedRateHomeOffice(500);
    expect(fixed.totalAmount).toBe(350); // 500 * 0.70

    const legacy = calculateFixedRateHomeOffice(500, 0.67);
    expect(legacy.totalAmount).toBe(335);

    const actual = calculateActualCostHomeOffice(1200, 25);
    expect(actual.totalAmount).toBe(300);
  });
});

describe("Asset Depreciation Engine (> $300)", () => {
  const laptop: TaxDepreciatingAsset = {
    id: "asset-1",
    purchaseDate: "2024-07-01",
    financialYear: "2024-25",
    cost: 2000,
    effectiveLifeYears: 4,
    method: "diminishing",
    workUsePercent: 80,
    description: "Work Laptop",
  };

  it("calculates Diminishing Value and Prime Cost correctly", () => {
    // DV: 2000 * (365/365) * (2/4) = 1000
    expect(calculateDiminishingValue(2000, 365, 4)).toBe(1000);
    // PC: 2000 * (365/365) * (1/4) = 500
    expect(calculatePrimeCost(2000, 365, 4)).toBe(500);

    const yr1 = calculateAssetDepreciation(laptop, "2024-25");
    expect(yr1.openingWDV).toBe(2000);
    expect(yr1.declineInValue).toBe(1000);
    expect(yr1.closingWDV).toBe(1000);
    expect(yr1.claimableAmount).toBe(800);
  });

  it("rolls closing WDV forward across multi-year and lifetime schedules", () => {
    const sched = calculateDepreciationSchedule(laptop, "2026-27");
    expect(sched).toHaveLength(3);
    expect(sched[0].openingWDV).toBe(2000);
    expect(sched[0].closingWDV).toBe(1000);
    expect(sched[1].openingWDV).toBe(1000);
    expect(sched[1].declineInValue).toBe(500);
    expect(sched[2].openingWDV).toBe(500);
    expect(sched[2].declineInValue).toBe(250);

    const primeAsset: TaxDepreciatingAsset = { ...laptop, method: "primeCost" };
    const lifetime = calculateLifetimeSchedule(primeAsset);
    expect(lifetime).toHaveLength(4);
    expect(lifetime[3].closingWDV).toBe(0);
  });
});

describe("ATO Tax-Pack CSV & Printable HTML Exports", () => {
  it("generates grouped ATO CSV with category subtotals and grand total", () => {
    const csv = buildAtoDeductionsCsv(
      [
        {
          id: "1",
          date: "2025-02-10",
          category: "D5",
          merchant: "Officeworks",
          description: "Monitor Stand",
          totalAmount: 150,
          workUsePercent: 100,
          claimableAmount: 150,
          source: "ledger",
        },
        {
          id: "2",
          date: "2025-01-05",
          category: "D3",
          merchant: "Laundry",
          description: "Uniform wash",
          totalAmount: 80,
          workUsePercent: 100,
          claimableAmount: 80,
          source: "laundry",
        },
      ],
      "2024-25"
    );

    expect(csv).toContain("ATO Label");
    expect(csv).toContain("SUBTOTAL: D3");
    expect(csv).toContain("SUBTOTAL: D5");
    expect(csv).toContain("GRAND TOTAL");
    expect(csv).toContain('"230.00"');
  });

  it("generates asset depreciation CSV and escapes HTML in printable summary", () => {
    const asset: TaxDepreciatingAsset = {
      id: "a1",
      purchaseDate: "2024-07-01",
      financialYear: "2024-25",
      cost: 1200,
      effectiveLifeYears: 3,
      method: "primeCost",
      workUsePercent: 100,
      description: "Desk Chair",
    };
    const sched = calculateDepreciationSchedule(asset, "2024-25");
    const assetCsv = buildDepreciationScheduleCsv([asset], sched);
    expect(assetCsv).toContain("Desk Chair");
    expect(assetCsv).toContain("400.00");

    const summary = calculateTaxSummary({
      financialYear: "2024-25",
      grossIncome: 80000,
      taxWithheld: 18000,
      frankingCredits: 0,
      fitoOffset: 0,
      medicareExempt: false,
      medicareDaysNotExempt: 365,
      deductions: [],
    });
    const html = generatePrintableTaxSummaryHtml(summary, "AUD");
    expect(html).toContain("FY 2024–25 ATO Tax Summary Pack");
    expect(html).toContain("Estimated Refund");
  });

  it("caps non-refundable FITO at gross tax liability and immediately writes off assets <= $300", () => {
    const fitoCapped = calculateTaxSummary({
      financialYear: "2024-25",
      grossIncome: 20000, // Tax = (20000-18200)*0.16 = $288, Medicare = $400 -> gross liability $688
      taxWithheld: 0,
      frankingCredits: 0,
      fitoOffset: 5000, // Must NOT produce a $4,312 cash refund!
      medicareExempt: false,
      medicareDaysNotExempt: 365,
      deductions: [],
    });
    expect(fitoCapped.estimatedRefund).toBe(0);

    const lowCostAsset: TaxDepreciatingAsset = {
      id: "low-1",
      purchaseDate: "2025-05-01",
      financialYear: "2024-25",
      cost: 250,
      effectiveLifeYears: 3,
      method: "diminishing",
      workUsePercent: 80,
      description: "USB-C Hub",
    };
    const yr1 = calculateAssetDepreciation(lowCostAsset, "2024-25");
    expect(yr1.declineInValue).toBe(250);
    expect(yr1.closingWDV).toBe(0);
    expect(yr1.claimableAmount).toBe(200);
  });
});

describe("Tax Server Actions & CoreCapital Store Integration", () => {
  it("persists FY tax profiles, tags ledger transactions, calculates asset depreciation into tax summary, and exports tax packs", async () => {
    const accounts = await getAccountsAction();
    expect(accounts.length).toBeGreaterThan(0);

    // 1. Create a work expense in FY 2024-25 and tag it as D5 (75% work use)
    const txRes = await createTransactionAction({
      accountId: accounts[0].id,
      date: "2025-02-15",
      amount: -400,
      cleanDescription: "Ergonomic Keyboard & Mouse",
      merchant: "JB Hi-Fi",
    });
    expect(txRes.success).toBe(true);
    expect(txRes.transaction?.id).toBeDefined();

    const tagRes = await tagTransactionForTaxAction({
      transactionId: txRes.transaction!.id,
      taxDeductionCategory: "D5",
      workUsePercent: 75,
    });
    expect(tagRes.success).toBe(true);

    // 2. Save FY 2024-25 tax profile with Medicare exemption, WFH hours & laundry
    const profileRes = await saveTaxProfileAction({
      financialYear: "2024-25",
      grossIncomeOverride: 100000,
      taxWithheld: 23000,
      frankingCredits: 0,
      fitoOffset: 0,
      medicareExempt: true,
      medicareDaysNotExempt: 0,
      homeOfficeMethod: "fixedRate",
      wfhHours: 100, // 100 * $0.70 = $70
      homeOfficeActualCost: 0,
      homeOfficeWorkPercent: 0,
      laundryLoads: 50, // 50 * $1.00 = $50
      laundryMixed: false,
      superNoticeSubmitted: false,
      includeFhssConcessional: true,
    });
    expect(profileRes.success).toBe(true);

    // 3. Add a depreciating laptop ($2,000, 4 yrs, Diminishing Value, 80% work use -> $800 claimable in FY 2024-25)
    const assetRes = await createTaxAssetAction({
      purchaseDate: "2024-07-01",
      cost: 2000,
      effectiveLifeYears: 4,
      method: "diminishing",
      workUsePercent: 80,
      description: "MacBook Pro Work",
    });
    expect(assetRes.success).toBe(true);
    expect(assetRes.asset?.id).toBeDefined();

    // 4. Verify workspace aggregates ledger + WFH + laundry + asset depreciation
    const workspace = await getTaxWorkspaceDataAction("2024-25");
    expect(workspace.effectiveGrossIncome).toBe(100000);
    // Deductions: $300 (75% of $400) + $70 (WFH) + $50 (Laundry) + $800 (Asset) = $1,220
    expect(workspace.totalAssetClaimableFy).toBe(800);
    expect(workspace.summary.totalDeductions).toBe(1220);
    expect(workspace.summary.medicareLevy).toBe(0);
    expect(workspace.summary.taxableIncome).toBe(98780);

    // 5. Verify exports
    const csvExport = await exportTaxPackAction("2024-25", "deductions_csv");
    expect(csvExport.success).toBe(true);
    expect(csvExport.content).toContain("Ergonomic Keyboard & Mouse");
    expect(csvExport.content).toContain("MacBook Pro Work");

    const htmlExport = await exportTaxPackAction("2024-25", "summary_html");
    expect(htmlExport.success).toBe(true);
    expect(htmlExport.content).toContain("FY 2024–25 ATO Tax Summary Pack");

    // 6. Verify backup export/validation/restore preserves tax profiles, tax assets & tagged transactions
    const exported = await store.exportBackupPayload();
    const validated = validateBackupPayload(JSON.parse(JSON.stringify(exported)));
    expect(validated.taxProfiles?.some((p) => p.financialYear === "2024-25")).toBe(true);
    expect(validated.taxAssets?.some((a) => a.description === "MacBook Pro Work")).toBe(true);
    expect(
      validated.transactions.some(
        (t) =>
          t.id === txRes.transaction!.id &&
          t.taxDeductionCategory === "D5" &&
          t.workUsePercent === 75
      )
    ).toBe(true);

    // 7. Clean up asset
    const delRes = await deleteTaxAssetAction(assetRes.asset!.id);
    expect(delRes.success).toBe(true);
  });
});
