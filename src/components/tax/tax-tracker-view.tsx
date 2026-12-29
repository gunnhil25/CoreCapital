"use client";

import React, { useState, useTransition } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  FileText,
  Home,
  Laptop,
  Pencil,
  Plus,
  Printer,
  Save,
  ShieldCheck,
  Shirt,
  Tag,
  Trash2,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  createTaxAssetAction,
  deleteTaxAssetAction,
  exportTaxPackAction,
  getTaxWorkspaceDataAction,
  saveTaxProfileAction,
  tagTransactionForTaxAction,
  updateTaxAssetAction,
  type TaxWorkspaceData,
} from "@/actions/tax";
import {
  ATO_CATEGORY_COLORS,
  ATO_CATEGORY_LABELS,
  ATO_DEDUCTION_CATEGORIES,
  calculateActualCostHomeOffice,
  calculateClaimableAmount,
  calculateFixedRateHomeOffice,
  calculateLaundryDeduction,
  getFYLabel,
  type AtoDeductionCategory,
  type DepreciationMethod,
  type HomeOfficeMethod,
} from "@/lib/australian-tax";
import { formatCurrency, formatDate } from "@/lib/utils";

interface TaxTrackerViewProps {
  initialData: TaxWorkspaceData;
}

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs font-medium shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

export function TaxTrackerView({ initialData }: TaxTrackerViewProps) {
  const [data, setData] = useState<TaxWorkspaceData>(initialData);
  const [isPending, startTransition] = useTransition();
  const [statusMessage, setStatusMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Profile form state synced to selected FY
  const [grossOverride, setGrossOverride] = useState(
    initialData.profile.grossIncomeOverride !== null
      ? String(initialData.profile.grossIncomeOverride)
      : ""
  );
  const [taxWithheld, setTaxWithheld] = useState(String(initialData.profile.taxWithheld));
  const [frankingCredits, setFrankingCredits] = useState(
    String(initialData.profile.frankingCredits)
  );
  const [fitoOffset, setFitoOffset] = useState(String(initialData.profile.fitoOffset));
  const [medicareExempt, setMedicareExempt] = useState(initialData.profile.medicareExempt);
  const [medicareDays, setMedicareDays] = useState(
    String(initialData.profile.medicareDaysNotExempt)
  );
  const [homeOfficeMethod, setHomeOfficeMethod] = useState<HomeOfficeMethod>(
    initialData.profile.homeOfficeMethod
  );
  const [wfhHours, setWfhHours] = useState(String(initialData.profile.wfhHours));
  const [homeOfficeActualCost, setHomeOfficeActualCost] = useState(
    String(initialData.profile.homeOfficeActualCost)
  );
  const [homeOfficeWorkPercent, setHomeOfficeWorkPercent] = useState(
    String(initialData.profile.homeOfficeWorkPercent)
  );
  const [laundryLoads, setLaundryLoads] = useState(String(initialData.profile.laundryLoads));
  const [laundryMixed, setLaundryMixed] = useState(initialData.profile.laundryMixed);
  const [superNoticeSubmitted, setSuperNoticeSubmitted] = useState(
    initialData.profile.superNoticeSubmitted
  );
  const [includeFhssConcessional, setIncludeFhssConcessional] = useState(
    initialData.profile.includeFhssConcessional
  );

  // Quick-tag expense state
  const [quickTagSearch, setQuickTagSearch] = useState("");
  const [quickTagTxId, setQuickTagTxId] = useState(
    initialData.candidateExpenses[0]?.id || ""
  );
  const [quickTagCategory, setQuickTagCategory] = useState<AtoDeductionCategory>("D5");
  const [quickTagWorkPct, setQuickTagWorkPct] = useState("100");

  // New / Edit Asset state
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [assetDescription, setAssetDescription] = useState("");
  const [assetPurchaseDate, setAssetPurchaseDate] = useState(() => {
    const startYear = parseInt(initialData.financialYear.split("-")[0], 10);
    return `${startYear}-07-15`;
  });
  const [assetCost, setAssetCost] = useState("");
  const [assetLifeYears, setAssetLifeYears] = useState("4");
  const [assetMethod, setAssetMethod] = useState<DepreciationMethod>("diminishing");
  const [assetWorkPct, setAssetWorkPct] = useState("100");
  const [assetNotes, setAssetNotes] = useState("");
  const [expandedAssetId, setExpandedAssetId] = useState<string | null>(null);

  const fmt = (val: number) => formatCurrency(val, data.baseCurrency);

  const syncFormFromWorkspace = (next: TaxWorkspaceData) => {
    setData(next);
    setGrossOverride(
      next.profile.grossIncomeOverride !== null
        ? String(next.profile.grossIncomeOverride)
        : ""
    );
    setTaxWithheld(String(next.profile.taxWithheld));
    setFrankingCredits(String(next.profile.frankingCredits));
    setFitoOffset(String(next.profile.fitoOffset));
    setMedicareExempt(next.profile.medicareExempt);
    setMedicareDays(String(next.profile.medicareDaysNotExempt));
    setHomeOfficeMethod(next.profile.homeOfficeMethod);
    setWfhHours(String(next.profile.wfhHours));
    setHomeOfficeActualCost(String(next.profile.homeOfficeActualCost));
    setHomeOfficeWorkPercent(String(next.profile.homeOfficeWorkPercent));
    setLaundryLoads(String(next.profile.laundryLoads));
    setLaundryMixed(next.profile.laundryMixed);
    setSuperNoticeSubmitted(next.profile.superNoticeSubmitted);
    setIncludeFhssConcessional(next.profile.includeFhssConcessional);
    setQuickTagTxId(next.candidateExpenses[0]?.id || "");
  };

  const refreshWorkspace = async (fy: string) => {
    const next = await getTaxWorkspaceDataAction(fy);
    syncFormFromWorkspace(next);
  };

  const handleFYChange = (nextFY: string) => {
    setStatusMessage(null);
    startTransition(async () => {
      await refreshWorkspace(nextFY);
    });
  };

  const handleSaveProfile = () => {
    setStatusMessage(null);
    startTransition(async () => {
      const parsedGross = grossOverride.trim() === "" ? null : parseFloat(grossOverride);
      const res = await saveTaxProfileAction({
        financialYear: data.financialYear,
        grossIncomeOverride:
          parsedGross !== null && Number.isFinite(parsedGross) ? parsedGross : null,
        taxWithheld: parseFloat(taxWithheld) || 0,
        frankingCredits: parseFloat(frankingCredits) || 0,
        fitoOffset: parseFloat(fitoOffset) || 0,
        medicareExempt,
        medicareDaysNotExempt: (() => {
          const parsed = parseInt(medicareDays, 10);
          return Number.isFinite(parsed) ? parsed : 365;
        })(),
        homeOfficeMethod,
        wfhHours: parseFloat(wfhHours) || 0,
        homeOfficeActualCost: parseFloat(homeOfficeActualCost) || 0,
        homeOfficeWorkPercent: parseFloat(homeOfficeWorkPercent) || 0,
        laundryLoads: parseInt(laundryLoads, 10) || 0,
        laundryMixed,
        superNoticeSubmitted,
        includeFhssConcessional,
      });

      if (res.success) {
        await refreshWorkspace(data.financialYear);
        setStatusMessage({
          type: "success",
          text: `Saved ${getFYLabel(data.financialYear)} tax settings and recalculated estimate.`,
        });
      } else {
        setStatusMessage({
          type: "error",
          text: res.error || "Failed to save tax settings.",
        });
      }
    });
  };

  const handleQuickTagExpense = () => {
    if (!quickTagTxId) return;
    setStatusMessage(null);
    startTransition(async () => {
      const parsedWorkPct = parseFloat(quickTagWorkPct);
      const res = await tagTransactionForTaxAction({
        transactionId: quickTagTxId,
        taxDeductionCategory: quickTagCategory,
        workUsePercent: Number.isFinite(parsedWorkPct) ? parsedWorkPct : 100,
      });
      if (res.success) {
        await refreshWorkspace(data.financialYear);
        setStatusMessage({
          type: "success",
          text: `Tagged transaction as ${quickTagCategory} (${quickTagWorkPct}% work use).`,
        });
      } else {
        setStatusMessage({
          type: "error",
          text: res.error || "Failed to tag transaction.",
        });
      }
    });
  };

  const handleClearTransactionTag = (transactionId: string) => {
    setStatusMessage(null);
    startTransition(async () => {
      const res = await tagTransactionForTaxAction({
        transactionId,
        taxDeductionCategory: null,
        workUsePercent: 100,
      });
      if (res.success) {
        await refreshWorkspace(data.financialYear);
        setStatusMessage({
          type: "success",
          text: "Removed ATO deduction tag from transaction.",
        });
      } else {
        setStatusMessage({
          type: "error",
          text: res.error || "Failed to clear tag.",
        });
      }
    });
  };

  const handleAddAsset = (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMessage(null);
    startTransition(async () => {
      const parsedAssetWorkPct = parseFloat(assetWorkPct);
      const payload = {
        purchaseDate: assetPurchaseDate,
        cost: parseFloat(assetCost) || 0,
        effectiveLifeYears: parseFloat(assetLifeYears) || 1,
        method: assetMethod,
        workUsePercent: Number.isFinite(parsedAssetWorkPct) ? parsedAssetWorkPct : 100,
        description: assetDescription,
        notes: assetNotes,
      };
      const res = editingAssetId
        ? await updateTaxAssetAction(editingAssetId, payload)
        : await createTaxAssetAction(payload);
      if (res.success) {
        setEditingAssetId(null);
        setAssetDescription("");
        setAssetCost("");
        setAssetNotes("");
        await refreshWorkspace(data.financialYear);
        setStatusMessage({
          type: "success",
          text: editingAssetId
            ? "Updated depreciating asset and recalculated FY tax summary."
            : "Added depreciating asset and updated FY tax summary.",
        });
      } else {
        setStatusMessage({
          type: "error",
          text: res.error || "Failed to save asset.",
        });
      }
    });
  };

  const handleStartEditAsset = (asset: TaxWorkspaceData["assets"][number]) => {
    setEditingAssetId(asset.id);
    setAssetDescription(asset.description);
    setAssetPurchaseDate(asset.purchaseDate);
    setAssetCost(String(asset.cost));
    setAssetLifeYears(String(asset.effectiveLifeYears));
    setAssetMethod(asset.method);
    setAssetWorkPct(String(asset.workUsePercent));
    setAssetNotes(asset.notes || "");
  };

  const handleDeleteAsset = (assetId: string) => {
    setStatusMessage(null);
    startTransition(async () => {
      const res = await deleteTaxAssetAction(assetId);
      if (res.success) {
        await refreshWorkspace(data.financialYear);
        setStatusMessage({
          type: "success",
          text: "Deleted depreciating asset.",
        });
      } else {
        setStatusMessage({
          type: "error",
          text: res.error || "Failed to delete asset.",
        });
      }
    });
  };

  const handleExport = (
    format: "deductions_csv" | "assets_csv" | "summary_html",
    openPrintWindow = false
  ) => {
    setStatusMessage(null);
    startTransition(async () => {
      const res = await exportTaxPackAction(data.financialYear, format);
      if (!res.success || !res.content || !res.filename) {
        setStatusMessage({
          type: "error",
          text: res.error || "Export failed.",
        });
        return;
      }

      if (format === "summary_html" && openPrintWindow) {
        const win = window.open("", "_blank");
        if (win) {
          win.document.write(res.content);
          win.document.close();
          return;
        }
      }

      const blob = new Blob([res.content], {
        type: res.mimeType || "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  // Live preview calculations for calculators before saving
  const liveWfhPreview =
    homeOfficeMethod === "actualCost"
      ? calculateActualCostHomeOffice(
          parseFloat(homeOfficeActualCost) || 0,
          parseFloat(homeOfficeWorkPercent) || 0
        )
      : calculateFixedRateHomeOffice(parseFloat(wfhHours) || 0, data.homeOfficeRate);

  const liveLaundryPreview = calculateLaundryDeduction(
    parseInt(laundryLoads, 10) || 0,
    laundryMixed
  );

  const isRefund = data.summary.estimatedRefund >= 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Australian Tax Return (ATO)
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            {getFYLabel(data.financialYear)} (1 July – 30 June) • Stage 3 brackets, Medicare Levy exemption, ledger deductions &amp; asset depreciation
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label="Financial Year"
            value={data.financialYear}
            onChange={(e) => handleFYChange(e.target.value)}
            disabled={isPending}
            className="h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs font-semibold shadow-sm"
          >
            {data.availableFYs.map((fy) => (
              <option key={fy} value={fy}>
                {getFYLabel(fy)}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleExport("deductions_csv")}
            disabled={isPending}
            className="gap-1.5"
          >
            <Download className="h-3.5 w-3.5" />
            ATO CSV
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => handleExport("summary_html", true)}
            disabled={isPending}
            className="gap-1.5"
          >
            <Printer className="h-3.5 w-3.5" />
            Print myTax Pack
          </Button>
        </div>
      </div>

      {/* Status Notification */}
      {statusMessage && (
        <div
          className={`p-3 rounded-lg border text-xs sm:text-sm flex items-center justify-between ${
            statusMessage.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
              : "bg-destructive/10 border-destructive/30 text-destructive"
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMessage.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-xs opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className="border-border/60">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs uppercase tracking-wider">
              Gross Income ({getFYLabel(data.financialYear)})
            </CardDescription>
            <CardTitle className="text-2xl font-bold font-mono">
              {fmt(data.summary.grossIncome)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-muted-foreground">
            {data.profile.grossIncomeOverride !== null
              ? `Manual gross override (Ledger inflows: ${fmt(data.ledgerIncomeTotal)})`
              : "Auto-summed from non-transfer ledger inflows"}
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs uppercase tracking-wider">
              Total ATO Deductions
            </CardDescription>
            <CardTitle className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {fmt(data.summary.totalDeductions)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-muted-foreground">
            {data.deductions.length} claimable items across{" "}
            {data.summary.categoryBreakdown.length} ATO labels
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs uppercase tracking-wider">
              Taxable Income
            </CardDescription>
            <CardTitle className="text-2xl font-bold font-mono">
              {fmt(data.summary.taxableIncome)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <span>Marginal bracket:</span>
            <Badge variant="outline" className="text-[10px] font-mono">
              {data.summary.marginalBracket}
            </Badge>
          </CardContent>
        </Card>

        <Card
          className={`border ${
            isRefund
              ? "border-emerald-500/40 bg-emerald-500/5"
              : "border-amber-500/40 bg-amber-500/5"
          }`}
        >
          <CardHeader className="pb-2">
            <CardDescription className="text-xs uppercase tracking-wider">
              Estimated {isRefund ? "Tax Refund" : "Tax Owing"}
            </CardDescription>
            <CardTitle
              className={`text-2xl font-bold font-mono ${
                isRefund
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-amber-600 dark:text-amber-400"
              }`}
            >
              {fmt(Math.abs(data.summary.estimatedRefund))}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-muted-foreground">
            Tax {fmt(data.summary.taxOnIncome)} + Medicare {fmt(data.summary.medicareLevy)}
          </CardContent>
        </Card>
      </div>

      {/* Main Workspace Tabs */}
      <Tabs defaultValue="estimator" className="space-y-4">
        <TabsList className="flex flex-wrap h-auto gap-1 w-fit">
          <TabsTrigger value="estimator" className="gap-1.5">
            <Calculator className="h-3.5 w-3.5" />
            Tax Estimator
          </TabsTrigger>
          <TabsTrigger value="deductions" className="gap-1.5">
            <Tag className="h-3.5 w-3.5" />
            Deductions &amp; Calculators
          </TabsTrigger>
          <TabsTrigger value="assets" className="gap-1.5">
            <Laptop className="h-3.5 w-3.5" />
            Asset Depreciation ({data.assets.length})
          </TabsTrigger>
          <TabsTrigger value="export" className="gap-1.5">
            <FileSpreadsheet className="h-3.5 w-3.5" />
            ATO Tax Pack
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: TAX ESTIMATOR */}
        <TabsContent value="estimator" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Income, Offsets & Medicare Settings */}
            <Card className="lg:col-span-7 border-border/60">
              <CardHeader>
                <CardTitle className="text-base">
                  Income, PAYG Withheld &amp; Medicare Levy Settings
                </CardTitle>
                <CardDescription className="text-xs">
                  Bank deposits are net pay — enter your gross pre-tax income &amp; PAYG withheld from your ATO Income Statement for an accurate refund estimate.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="tax-gross">
                      Gross Pre-Tax Income Override ($)
                    </Label>
                    <Input
                      id="tax-gross"
                      type="number"
                      min="0"
                      step="100"
                      placeholder={`Auto: ${data.ledgerIncomeTotal.toFixed(2)}`}
                      value={grossOverride}
                      onChange={(e) => setGrossOverride(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="tax-payg">PAYG Tax Withheld ($)</Label>
                    <Input
                      id="tax-payg"
                      type="number"
                      min="0"
                      step="100"
                      value={taxWithheld}
                      onChange={(e) => setTaxWithheld(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="tax-franking">
                      Franking / Imputation Credits ($)
                    </Label>
                    <Input
                      id="tax-franking"
                      type="number"
                      min="0"
                      step="10"
                      value={frankingCredits}
                      onChange={(e) => setFrankingCredits(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="tax-fito">
                      Foreign Income Tax Offset (FITO) ($)
                    </Label>
                    <Input
                      id="tax-fito"
                      type="number"
                      min="0"
                      step="10"
                      value={fitoOffset}
                      onChange={(e) => setFitoOffset(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                </div>

                {/* Medicare Levy Exemption */}
                <div className="rounded-lg border p-3.5 bg-muted/30 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                        Medicare Levy Exemption (ADF / Medical / Non-Resident)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Toggle full 0% exemption or set non-exempt days for partial-year exemption.
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={medicareExempt}
                        onChange={(e) => setMedicareExempt(e.target.checked)}
                        className="rounded border-input"
                      />
                      Full Exempt
                    </label>
                  </div>

                  {!medicareExempt && (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">
                          Days NOT exempt from Medicare Levy
                        </span>
                        <span className="font-mono font-semibold">
                          {medicareDays} / 365 days
                        </span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="365"
                        value={medicareDays}
                        onChange={(e) => setMedicareDays(e.target.value)}
                        className="w-full accent-primary"
                      />
                    </div>
                  )}
                </div>

                <Button
                  type="button"
                  onClick={handleSaveProfile}
                  disabled={isPending}
                  className="gap-1.5"
                >
                  <Save className="h-4 w-4" />
                  Save {getFYLabel(data.financialYear)} Settings
                </Button>
              </CardContent>
            </Card>

            {/* Tax Calculation Breakdown & Category Distribution */}
            <div className="lg:col-span-5 space-y-4">
              <Card className="border-border/60">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Stage 3 Tax Calculation Breakdown
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">Gross Income</span>
                    <span className="font-mono font-medium">
                      {fmt(data.summary.grossIncome)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">+ Franking Credits</span>
                    <span className="font-mono font-medium">
                      {fmt(data.summary.frankingCredits)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">− Total Deductions</span>
                    <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                      −{fmt(data.summary.totalDeductions)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 font-semibold border-b">
                    <span>Taxable Income</span>
                    <span className="font-mono">{fmt(data.summary.taxableIncome)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">Income Tax (Stage 3)</span>
                    <span className="font-mono">{fmt(data.summary.taxOnIncome)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">+ Medicare Levy</span>
                    <span className="font-mono">{fmt(data.summary.medicareLevy)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">− PAYG Tax Withheld</span>
                    <span className="font-mono">−{fmt(data.summary.taxWithheld)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/50">
                    <span className="text-muted-foreground">
                      − Franking &amp; FITO Offsets
                    </span>
                    <span className="font-mono">
                      −{fmt(data.summary.frankingCredits + data.summary.fitoOffset)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 text-sm font-bold">
                    <span>Estimated {isRefund ? "Refund" : "Tax Owing"}</span>
                    <span
                      className={`font-mono ${
                        isRefund
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {fmt(Math.abs(data.summary.estimatedRefund))}
                    </span>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-border/60">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    Deductions by ATO Label
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {data.summary.categoryBreakdown.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No deductions recorded for {getFYLabel(data.financialYear)} yet.
                    </p>
                  ) : (
                    data.summary.categoryBreakdown.map((item) => {
                      const pct =
                        data.summary.totalDeductions > 0
                          ? (item.amount / data.summary.totalDeductions) * 100
                          : 0;
                      return (
                        <div key={item.category} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium flex items-center gap-1.5">
                              <span
                                className="h-2.5 w-2.5 rounded-full inline-block"
                                style={{ backgroundColor: item.color }}
                              />
                              <span>
                                {item.category} — {item.shortLabel}
                              </span>
                            </span>
                            <span className="font-mono font-semibold">
                              {fmt(item.amount)}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, pct)}%`,
                                backgroundColor: item.color,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: DEDUCTIONS & CALCULATORS */}
        <TabsContent value="deductions" className="space-y-4">
          {/* Calculators Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Home Office Calculator */}
            <Card className="border-border/60">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Home className="h-4 w-4 text-emerald-500" />
                  Home Office (D5)
                </CardTitle>
                <CardDescription className="text-[11px]">
                  ATO Fixed Rate (${data.homeOfficeRate.toFixed(2)}/hr for{" "}
                  {getFYLabel(data.financialYear)}) or Actual Cost
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <select
                  value={homeOfficeMethod}
                  onChange={(e) =>
                    setHomeOfficeMethod(e.target.value as HomeOfficeMethod)
                  }
                  className={SELECT_CLS}
                >
                  <option value="fixedRate">
                    Fixed Rate (${data.homeOfficeRate.toFixed(2)}/hr)
                  </option>
                  <option value="actualCost">Actual Cost Apportionment</option>
                </select>

                {homeOfficeMethod === "fixedRate" ? (
                  <div className="space-y-1">
                    <Label className="text-xs">Total WFH Hours in FY</Label>
                    <Input
                      type="number"
                      min="0"
                      step="1"
                      value={wfhHours}
                      onChange={(e) => setWfhHours(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Actual Bills ($)</Label>
                      <Input
                        type="number"
                        min="0"
                        step="10"
                        value={homeOfficeActualCost}
                        onChange={(e) => setHomeOfficeActualCost(e.target.value)}
                        className="h-9 text-xs font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Work Use (%)</Label>
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        step="5"
                        value={homeOfficeWorkPercent}
                        onChange={(e) => setHomeOfficeWorkPercent(e.target.value)}
                        className="h-9 text-xs font-mono"
                      />
                    </div>
                  </div>
                )}

                <div className="rounded-md bg-muted/40 p-2.5 text-xs flex justify-between items-center">
                  <span className="text-muted-foreground">Claimable (D5):</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    {fmt(liveWfhPreview.totalAmount)}
                  </span>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleSaveProfile}
                  disabled={isPending}
                  className="w-full gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Home Office Claim
                </Button>
              </CardContent>
            </Card>

            {/* Laundry Calculator */}
            <Card className="border-border/60">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Shirt className="h-4 w-4 text-pink-500" />
                  Uniform Laundry (D3)
                </CardTitle>
                <CardDescription className="text-[11px]">
                  ATO rates: $1.00/load uniform-only, $0.50/load mixed
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label className="text-xs">Wash Loads in FY</Label>
                  <Input
                    type="number"
                    min="0"
                    step="1"
                    value={laundryLoads}
                    onChange={(e) => setLaundryLoads(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={laundryMixed}
                    onChange={(e) => setLaundryMixed(e.target.checked)}
                    className="rounded border-input"
                  />
                  Mixed loads with personal clothing ($0.50/load)
                </label>

                <div className="rounded-md bg-muted/40 p-2.5 text-xs flex justify-between items-center">
                  <span className="text-muted-foreground">Claimable (D3):</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    {fmt(liveLaundryPreview.totalCost)}
                  </span>
                </div>

                {liveLaundryPreview.warning && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] text-amber-700 dark:text-amber-400 flex gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{liveLaundryPreview.warning}</span>
                  </div>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleSaveProfile}
                  disabled={isPending}
                  className="w-full gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Laundry Claim
                </Button>
              </CardContent>
            </Card>

            {/* D12 Personal Super / FHSS Integration */}
            <Card className="border-border/60">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-cyan-500" />
                  Personal Super (D12 / FHSS)
                </CardTitle>
                <CardDescription className="text-[11px]">
                  Links directly with CoreCapital&apos;s FHSS tracker for{" "}
                  {getFYLabel(data.financialYear)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="rounded-md bg-muted/40 p-2.5 text-xs flex justify-between items-center">
                  <span className="text-muted-foreground">
                    FHSS Concessional ({getFYLabel(data.financialYear)}):
                  </span>
                  <span className="font-mono font-bold">
                    {fmt(data.fhssConcessionalFyTotal)}
                  </span>
                </div>

                <label className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={superNoticeSubmitted}
                    onChange={(e) => setSuperNoticeSubmitted(e.target.checked)}
                    className="rounded border-input mt-0.5"
                  />
                  <span>
                    Notice of Intent to Claim submitted &amp; acknowledged by super fund
                  </span>
                </label>

                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeFhssConcessional}
                    onChange={(e) => setIncludeFhssConcessional(e.target.checked)}
                    className="rounded border-input"
                  />
                  Include FHSS concessional contributions in D12
                </label>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleSaveProfile}
                  disabled={isPending}
                  className="w-full gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Super Compliance
                </Button>
              </CardContent>
            </Card>
          </div>

          {/* Quick-Tag Ledger Transaction */}
          <Card className="border-border/60">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Tag Existing Ledger Expense for ATO Deductions
              </CardTitle>
              <CardDescription className="text-xs">
                Tag imported bank expenses from CoreCapital&apos;s ledger directly — no double entry required.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.candidateExpenses.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No untagged debit transactions found in {getFYLabel(data.financialYear)}. You can also tag transactions directly from the Transactions page.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-5 space-y-1">
                    <Label className="text-xs">Expense Transaction</Label>
                    <Input
                      placeholder="Filter expenses by merchant or description..."
                      value={quickTagSearch}
                      onChange={(e) => setQuickTagSearch(e.target.value)}
                      className="h-8 text-xs mb-1"
                    />
                    <select
                      value={quickTagTxId}
                      onChange={(e) => setQuickTagTxId(e.target.value)}
                      className={SELECT_CLS}
                    >
                      {data.candidateExpenses
                        .filter((tx) => {
                          if (!quickTagSearch.trim()) return true;
                          const q = quickTagSearch.trim().toLowerCase();
                          return (
                            tx.cleanDescription.toLowerCase().includes(q) ||
                            (tx.merchant || "").toLowerCase().includes(q)
                          );
                        })
                        .map((tx) => (
                          <option key={tx.id} value={tx.id}>
                            {tx.date} • {tx.cleanDescription} ({fmt(Math.abs(parseFloat(tx.amount)))})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="md:col-span-4 space-y-1">
                    <Label className="text-xs">ATO Label</Label>
                    <select
                      value={quickTagCategory}
                      onChange={(e) =>
                        setQuickTagCategory(e.target.value as AtoDeductionCategory)
                      }
                      className={SELECT_CLS}
                    >
                      {ATO_DEDUCTION_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {ATO_CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-1 space-y-1">
                    <Label className="text-xs">Work %</Label>
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="5"
                      value={quickTagWorkPct}
                      onChange={(e) => setQuickTagWorkPct(e.target.value)}
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleQuickTagExpense}
                      disabled={isPending || !quickTagTxId}
                      className="w-full h-9 gap-1.5"
                    >
                      <Tag className="h-3.5 w-3.5" />
                      Tag Expense
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Tagged Ledger Transactions Table */}
          <Card className="border-border/60">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Tagged Ledger Deductions ({data.taggedTransactions.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>ATO Label</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Work %</TableHead>
                    <TableHead className="text-right">Claimable</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.taggedTransactions.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center py-8 text-xs text-muted-foreground"
                      >
                        No ledger transactions tagged for {getFYLabel(data.financialYear)} yet.
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.taggedTransactions.map((tx) => {
                      const total = Math.abs(parseFloat(tx.amount) || 0);
                      const pct = tx.workUsePercent ?? 100;
                      const claimable = calculateClaimableAmount(total, pct);
                      const cat = tx.taxDeductionCategory!;
                      return (
                        <TableRow key={tx.id}>
                          <TableCell className="font-mono text-xs whitespace-nowrap">
                            {formatDate(tx.date)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className="text-[10px] font-mono"
                              style={{
                                borderColor: ATO_CATEGORY_COLORS[cat],
                                color: ATO_CATEGORY_COLORS[cat],
                              }}
                            >
                              {cat}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs font-medium">
                            {tx.cleanDescription}
                            {tx.merchant && (
                              <span className="block text-[11px] text-muted-foreground">
                                {tx.merchant}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs">
                            {fmt(total)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs">
                            {pct}%
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                            {fmt(claimable)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => handleClearTransactionTag(tx.id)}
                              disabled={isPending}
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                            >
                              Remove
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 3: ASSET DEPRECIATION */}
        <TabsContent value="assets" className="space-y-4">
          {/* Add Asset Form */}
          <Card className="border-border/60">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Add Depreciating Asset (&gt; $300)
              </CardTitle>
              <CardDescription className="text-xs">
                ATO Diminishing Value (200% / effective life) or Prime Cost (100% / effective life). Claims automatically flow into D5 for each FY.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={handleAddAsset}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
              >
                <div className="lg:col-span-2 space-y-1">
                  <Label className="text-xs">Asset Description</Label>
                  <Input
                    required
                    placeholder="e.g. MacBook Pro 14-inch"
                    value={assetDescription}
                    onChange={(e) => setAssetDescription(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Purchase Date</Label>
                  <Input
                    required
                    type="date"
                    value={assetPurchaseDate}
                    onChange={(e) => setAssetPurchaseDate(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Cost ($)</Label>
                  <Input
                    required
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="2499.00"
                    value={assetCost}
                    onChange={(e) => setAssetCost(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Effective Life (yrs)</Label>
                  <Input
                    required
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={assetLifeYears}
                    onChange={(e) => setAssetLifeYears(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Method</Label>
                  <select
                    value={assetMethod}
                    onChange={(e) =>
                      setAssetMethod(e.target.value as DepreciationMethod)
                    }
                    className={SELECT_CLS}
                  >
                    <option value="diminishing">Diminishing Value</option>
                    <option value="primeCost">Prime Cost</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Work Use (%)</Label>
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    step="5"
                    value={assetWorkPct}
                    onChange={(e) => setAssetWorkPct(e.target.value)}
                    className="h-9 text-xs font-mono"
                  />
                </div>
                <div className="lg:col-span-3 space-y-1">
                  <Label className="text-xs">Notes (optional)</Label>
                  <Input
                    placeholder="Serial number, receipt ref..."
                    value={assetNotes}
                    onChange={(e) => setAssetNotes(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
                <div className="lg:col-span-2 flex gap-1.5">
                  <Button
                    type="submit"
                    disabled={isPending}
                    className="flex-1 h-9 gap-1.5"
                  >
                    <Plus className="h-4 w-4" />
                    {editingAssetId ? "Save Asset" : "Add Asset"}
                  </Button>
                  {editingAssetId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 px-2.5 text-xs"
                      onClick={() => {
                        setEditingAssetId(null);
                        setAssetDescription("");
                        setAssetCost("");
                        setAssetNotes("");
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Assets Table */}
          <Card className="border-border/60">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base">
                  Capital Equipment Schedule ({getFYLabel(data.financialYear)})
                </CardTitle>
                <CardDescription className="text-xs">
                  Claimable this FY: {fmt(data.totalAssetClaimableFy)}
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Asset</TableHead>
                    <TableHead>Purchased</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead className="text-right">Opening WDV</TableHead>
                    <TableHead className="text-right">Days</TableHead>
                    <TableHead className="text-right">Decline</TableHead>
                    <TableHead className="text-right">Closing WDV</TableHead>
                    <TableHead className="text-right">Claimable</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.assets.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={10}
                        className="text-center py-8 text-xs text-muted-foreground"
                      >
                        No depreciating assets recorded yet.
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.assets.map((asset) => {
                      const dep = asset.currentYearDepreciation;
                      const isExpanded = expandedAssetId === asset.id;
                      return (
                        <React.Fragment key={asset.id}>
                          <TableRow>
                            <TableCell className="font-medium text-xs">
                              {asset.description}
                              <span className="block text-[10px] text-muted-foreground">
                                {asset.effectiveLifeYears} yrs • {asset.workUsePercent}% work use
                              </span>
                            </TableCell>
                            <TableCell className="font-mono text-xs whitespace-nowrap">
                              {formatDate(asset.purchaseDate)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {fmt(asset.cost)}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="text-[10px]">
                                {asset.method === "diminishing" ? "DV 200%" : "Prime 100%"}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {dep ? fmt(dep.openingWDV) : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {dep ? dep.daysHeld : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {dep ? fmt(dep.declineInValue) : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {dep ? fmt(dep.closingWDV) : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                              {dep ? fmt(dep.claimableAmount) : fmt(0)}
                            </TableCell>
                            <TableCell className="text-right whitespace-nowrap">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => handleStartEditAsset(asset)}
                                className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                                title="Edit asset"
                                aria-label={`Edit ${asset.description}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  setExpandedAssetId(isExpanded ? null : asset.id)
                                }
                                className="h-7 w-7 p-0"
                                title="View multi-year schedule"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDeleteAsset(asset.id)}
                                disabled={isPending}
                                className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                                title="Delete asset"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TableCell>
                          </TableRow>
                          {isExpanded && (
                            <TableRow className="bg-muted/20">
                              <TableCell colSpan={10} className="p-4">
                                <p className="text-xs font-semibold mb-2">
                                  Lifetime Depreciation Forecast — {asset.description}
                                </p>
                                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                                  {asset.lifetimeSchedule.map((row) => (
                                    <div
                                      key={row.financialYear}
                                      className={`rounded-lg border p-3 text-[11px] ${
                                        row.financialYear === data.financialYear
                                          ? "border-primary bg-primary/5"
                                          : "bg-background"
                                      }`}
                                    >
                                      <div className="font-semibold">
                                        {getFYLabel(row.financialYear)}
                                      </div>
                                      <div className="text-muted-foreground">
                                        Claim: <span className="font-mono text-foreground">{fmt(row.claimableAmount)}</span>
                                      </div>
                                      <div className="text-muted-foreground">
                                        End WDV: <span className="font-mono">{fmt(row.closingWDV)}</span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 4: ATO TAX PACK EXPORT */}
        <TabsContent value="export" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <FileSpreadsheet className="h-4 w-4 text-emerald-500" />
                  ATO Deductions CSV
                </CardTitle>
                <CardDescription className="text-xs">
                  Grouped by ATO myTax labels (D1–D12) with category subtotals and grand total for {getFYLabel(data.financialYear)}.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleExport("deductions_csv")}
                  disabled={isPending}
                  className="w-full gap-1.5"
                >
                  <Download className="h-4 w-4" />
                  Download Deductions CSV
                </Button>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Laptop className="h-4 w-4 text-sky-500" />
                  Depreciation Schedule CSV
                </CardTitle>
                <CardDescription className="text-xs">
                  Multi-year Opening WDV, Decline in Value, Closing WDV &amp; work-use claims across all assets.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleExport("assets_csv")}
                  disabled={isPending}
                  className="w-full gap-1.5"
                >
                  <Download className="h-4 w-4" />
                  Download Asset Schedule CSV
                </Button>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  Printable myTax Summary Pack
                </CardTitle>
                <CardDescription className="text-xs">
                  One-page formatted summary of gross income, Medicare levy, offsets &amp; D1–D12 totals ready for myGov / myTax.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex gap-2">
                <Button
                  type="button"
                  onClick={() => handleExport("summary_html", true)}
                  disabled={isPending}
                  className="flex-1 gap-1.5"
                >
                  <Printer className="h-4 w-4" />
                  Print / Save PDF
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleExport("summary_html", false)}
                  disabled={isPending}
                  title="Download HTML file"
                >
                  <Download className="h-4 w-4" />
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
