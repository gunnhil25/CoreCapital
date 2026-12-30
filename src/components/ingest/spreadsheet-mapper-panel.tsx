"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  ClipboardPaste,
  FileSpreadsheet,
  Sparkles,
  Table2,
  UploadCloud,
  Users,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  importMappedSpreadsheetAction,
  inspectSpreadsheetAction,
  previewMappedSpreadsheetAction,
  type ImportCsvResult,
  type InspectSpreadsheetResult,
  type PreviewMappedSpreadsheetResult,
} from "@/actions/csv-parser";
import type {
  SpreadsheetColumnMapping,
  SpreadsheetDateFormat,
} from "@/lib/spreadsheet-mapper";
import { formatDate } from "@/lib/utils";

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

const SAMPLE_BUDGET_TSV = `Purchase Date\tItem Details\tCost\tBudget Group\tMemo\tShared?
12/10/2026\tWoolworths Weekly Shop\t142.50\tGroceries\tFood & household\tYes
14/10/2026\tOrigin Energy Electricity\t218.00\tUtilities\tQuarterly bill\tYes
16/10/2026\tPetbarn Dog Food\t74.90\tPet Supplies\tKibble bag\tNo
18/10/2026\tLocal Cafe Coffee\t6.50\tDining Out\tFlat white\tNo
20/10/2026\tNetflix Subscription\t22.99\tSubscriptions\tStandard plan\tYes`;

interface SpreadsheetMapperPanelProps {
  accounts: { id: string; name: string }[];
  householdMembers: Array<{ id: string; name: string; isSelf: boolean }>;
  onImportComplete: (result: ImportCsvResult) => void;
}

const DEFAULT_MAPPING: SpreadsheetColumnMapping = {
  dateColumn: -1,
  descriptionColumn: -1,
  merchantColumn: -1,
  amountMode: "single",
  amountColumn: -1,
  signMode: "as_is",
  typeColumn: -1,
  expenseColumn: -1,
  incomeColumn: -1,
  categoryColumn: -1,
  notesColumn: -1,
  householdColumn: -1,
};

export function SpreadsheetMapperPanel({
  accounts,
  householdMembers,
  onImportComplete,
}: SpreadsheetMapperPanelProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [sourceMode, setSourceMode] = useState<"file" | "paste">("file");
  const [file, setFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  const [accountId, setAccountId] = useState(accounts[0]?.id || "");
  const [sheetName, setSheetName] = useState("");
  const [headerRowIndex, setHeaderRowIndex] = useState<number>(0);
  const [dateFormat, setDateFormat] = useState<SpreadsheetDateFormat>("auto_au");
  const [autoCreateCategories, setAutoCreateCategories] = useState(true);
  const [shareAllInHousehold, setShareAllInHousehold] = useState(false);
  const [householdMemberId, setHouseholdMemberId] = useState(
    householdMembers.find((m) => m.isSelf)?.id || householdMembers[0]?.id || ""
  );
  const [preserveAccountBalance, setPreserveAccountBalance] = useState(false);

  const [inspection, setInspection] = useState<InspectSpreadsheetResult | null>(null);
  const [mapping, setMapping] = useState<SpreadsheetColumnMapping>(DEFAULT_MAPPING);
  const [preview, setPreview] = useState<PreviewMappedSpreadsheetResult | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);

  const hasSource =
    (sourceMode === "file" && Boolean(file)) ||
    (sourceMode === "paste" && pastedText.trim().length > 0);

  const buildBaseFormData = () => {
    const fd = new FormData();
    if (sourceMode === "file" && file) {
      fd.append("file", file);
    } else if (sourceMode === "paste" && pastedText.trim()) {
      fd.append("pastedText", pastedText);
    }
    return fd;
  };

  // Inspect file / pasted rows whenever source, worksheet, or header row changes
  useEffect(() => {
    if (!hasSource) {
      setInspection(null);
      setPreview(null);
      return;
    }

    let cancelled = false;
    setIsInspecting(true);
    const fd = buildBaseFormData();
    if (sheetName) fd.append("sheetName", sheetName);
    fd.append("headerRowIndex", String(headerRowIndex));

    const timer = setTimeout(() => {
      void inspectSpreadsheetAction(fd)
        .then((res) => {
          if (cancelled) return;
          setInspection(res);
          if (res.success && res.suggestedMapping) {
            setMapping(res.suggestedMapping);
            if (res.activeSheetName && !sheetName) {
              setSheetName(res.activeSheetName);
            }
          }
        })
        .finally(() => {
          if (!cancelled) setIsInspecting(false);
        });
    }, sourceMode === "paste" ? 250 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode, file, pastedText, sheetName, headerRowIndex]);

  // Run dry-run mapped preview whenever mapping or options change
  useEffect(() => {
    if (!hasSource || !inspection?.success || !accountId) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    setIsPreviewing(true);
    const fd = buildBaseFormData();
    fd.append("accountId", accountId);
    if (sheetName || inspection.activeSheetName) {
      fd.append("sheetName", sheetName || inspection.activeSheetName || "");
    }
    fd.append("headerRowIndex", String(headerRowIndex));
    fd.append("dateFormat", dateFormat);
    fd.append("autoCreateCategories", String(autoCreateCategories));
    fd.append("shareAllInHousehold", String(shareAllInHousehold));
    fd.append("mapping", JSON.stringify(mapping));

    const timer = setTimeout(() => {
      void previewMappedSpreadsheetAction(fd)
        .then((res) => {
          if (!cancelled) setPreview(res);
        })
        .finally(() => {
          if (!cancelled) setIsPreviewing(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasSource,
    inspection?.success,
    accountId,
    sheetName,
    headerRowIndex,
    dateFormat,
    autoCreateCategories,
    shareAllInHousehold,
    mapping,
  ]);

  const handleDropFile = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      setSourceMode("file");
      setSheetName("");
      setHeaderRowIndex(0);
      setFile(dropped);
    }
  };

  const handleLoadSampleBudget = () => {
    setSourceMode("paste");
    setFile(null);
    setSheetName("");
    setHeaderRowIndex(0);
    setPastedText(SAMPLE_BUDGET_TSV);
  };

  const handleCommitImport = () => {
    if (!hasSource || !accountId) return;
    const fd = buildBaseFormData();
    fd.append("accountId", accountId);
    if (sheetName || inspection?.activeSheetName) {
      fd.append("sheetName", sheetName || inspection?.activeSheetName || "");
    }
    fd.append("headerRowIndex", String(headerRowIndex));
    fd.append("dateFormat", dateFormat);
    fd.append("autoCreateCategories", String(autoCreateCategories));
    fd.append("shareAllInHousehold", String(shareAllInHousehold));
    if (householdMemberId) fd.append("householdMemberId", householdMemberId);
    fd.append("preserveAccountBalance", String(preserveAccountBalance));
    fd.append("mapping", JSON.stringify(mapping));

    startTransition(async () => {
      const res = await importMappedSpreadsheetAction(fd);
      onImportComplete(res);
      if (res.success) {
        setFile(null);
        setPastedText("");
        setInspection(null);
        setPreview(null);
        router.refresh();
      }
    });
  };

  const headers = inspection?.headers || [];
  const renderColOptions = (allowUnmapped = true) => (
    <>
      {allowUnmapped && <option value={-1}>— Not mapped —</option>}
      {headers.map((h) => (
        <option key={h.index} value={h.index}>
          {h.label}
          {h.sample ? ` (e.g. ${h.sample.slice(0, 22)})` : ""}
        </option>
      ))}
    </>
  );

  const canImport = Boolean(
    preview?.success &&
      (preview.newRowsCount ?? 0) > 0 &&
      !isPending &&
      mapping.dateColumn >= 0
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Step 1: Upload / Paste Source */}
        <Card className="lg:col-span-2 border-border/60">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-500" />
              Custom Spreadsheet Importer (.xlsx, .csv, .tsv)
            </CardTitle>
            <CardDescription>
              Import personal Excel or Google Sheets exports with custom headers, sign conventions, categories, and Household flags.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="mapper-account">Destination Account</Label>
                <select
                  id="mapper-account"
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className={SELECT_CLS}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label>Input Method</Label>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "file" ? "default" : "outline"}
                    onClick={() => setSourceMode("file")}
                    className="flex-1 h-9 text-xs gap-1.5"
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload File
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={sourceMode === "paste" ? "default" : "outline"}
                    onClick={() => setSourceMode("paste")}
                    className="flex-1 h-9 text-xs gap-1.5"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    Paste Rows
                  </Button>
                </div>
              </div>
            </div>

            {sourceMode === "file" ? (
              <div
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragging(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragging(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragging(false);
                }}
                onDrop={handleDropFile}
                className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors ${
                  isDragging
                    ? "border-primary bg-primary/10"
                    : "border-border hover:bg-muted/20"
                }`}
              >
                <input
                  type="file"
                  id="spreadsheet-file-input"
                  accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/tab-separated-values"
                  onChange={(e) => {
                    setSheetName("");
                    setHeaderRowIndex(0);
                    setFile(e.target.files?.[0] || null);
                  }}
                  className="hidden"
                />
                <label
                  htmlFor="spreadsheet-file-input"
                  className="cursor-pointer flex flex-col items-center justify-center space-y-2"
                >
                  <div className="h-12 w-12 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
                    <Table2 className="h-6 w-6" />
                  </div>
                  <div>
                    <span className="text-sm font-semibold text-primary underline underline-offset-4">
                      Click to browse
                    </span>{" "}
                    <span className="text-sm text-muted-foreground">
                      or drag .xlsx, .csv, or .tsv here
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Supports multi-sheet Excel &amp; Google Sheets downloads up to 10MB
                  </p>
                </label>

                {file && (
                  <div className="mt-4 p-3 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-between gap-3 text-xs max-w-sm mx-auto">
                    <span className="font-mono truncate">{file.name}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {(file.size / 1024).toFixed(1)} KB
                    </Badge>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="spreadsheet-paste-input">
                  Paste rows straight from Google Sheets or Excel (tab or comma separated)
                </Label>
                <Textarea
                  id="spreadsheet-paste-input"
                  placeholder={
                    "Purchase Date\tItem\tCost\tCategory\tNotes\n12/10/2026\tWoolworths\t142.50\tGroceries\tWeekly shop"
                  }
                  value={pastedText}
                  onChange={(e) => {
                    setSheetName("");
                    setPastedText(e.target.value);
                  }}
                  className="font-mono text-[11px] min-h-[140px]"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleLoadSampleBudget}
                className="text-xs gap-1.5"
              >
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                Load Sample Budget Sheet
              </Button>

              {inspection?.success && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {inspection.sheetNames && inspection.sheetNames.length > 1 && (
                    <select
                      aria-label="Worksheet tab"
                      value={sheetName || inspection.activeSheetName || ""}
                      onChange={(e) => {
                        setSheetName(e.target.value);
                        setHeaderRowIndex(0);
                      }}
                      className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      {inspection.sheetNames.map((sn) => (
                        <option key={sn} value={sn}>
                          Tab: {sn}
                        </option>
                      ))}
                    </select>
                  )}

                  <select
                    aria-label="Header row"
                    value={headerRowIndex}
                    onChange={(e) => setHeaderRowIndex(parseInt(e.target.value, 10))}
                    className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                  >
                    <option value={0}>Row 1 = Headers</option>
                    <option value={1}>Row 2 = Headers</option>
                    <option value={2}>Row 3 = Headers</option>
                    <option value={-1}>No Header Row</option>
                  </select>
                </div>
              )}
            </div>

            {inspection && !inspection.success && (
              <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-xs flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{inspection.error}</span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Live Summary Panel */}
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle className="text-base">Dry-Run Summary</CardTitle>
            <CardDescription>
              Check mapped totals before writing to the ledger
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {!hasSource ? (
              <p className="text-muted-foreground leading-relaxed">
                Upload an <code>.xlsx</code> / <code>.csv</code> file or paste rows from Google Sheets to auto-detect columns and preview your mapped data.
              </p>
            ) : isInspecting || isPreviewing ? (
              <p className="text-muted-foreground">Analyzing spreadsheet mapping...</p>
            ) : preview && !preview.success ? (
              <p className="text-destructive">{preview.error}</p>
            ) : preview ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border bg-muted/30 p-2.5">
                    <span className="text-[10px] text-muted-foreground block">New Rows</span>
                    <span className="text-sm font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                      {preview.newRowsCount} / {preview.totalMappedRows}
                    </span>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-2.5">
                    <span className="text-[10px] text-muted-foreground block">Duplicates</span>
                    <span className="text-sm font-bold tabular-nums text-amber-600 dark:text-amber-400">
                      {preview.duplicateCount}
                    </span>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-2.5">
                    <span className="text-[10px] text-muted-foreground block">Inflow (+)</span>
                    <span className="text-sm font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                      +${(preview.totalInflow ?? 0).toFixed(2)}
                    </span>
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-2.5">
                    <span className="text-[10px] text-muted-foreground block">Outflow (-)</span>
                    <span className="text-sm font-bold tabular-nums text-rose-600 dark:text-rose-400">
                      -${(preview.totalOutflow ?? 0).toFixed(2)}
                    </span>
                  </div>
                </div>

                {(preview.skippedRowsCount ?? 0) > 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    Skipped {preview.skippedRowsCount} non-transaction/blank/total row(s).
                  </p>
                )}

                {(preview.newCategoriesToCreate?.length ?? 0) > 0 && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-semibold uppercase text-muted-foreground block">
                      New Categories to Create
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {preview.newCategoriesToCreate!.map((cat) => (
                        <Badge
                          key={cat}
                          variant="outline"
                          className="text-[10px] border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
                        >
                          + {cat}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {(preview.householdShareCount ?? 0) > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] text-indigo-600 dark:text-indigo-400">
                    <Users className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {preview.householdShareCount} row(s) will auto-link to Household
                    </span>
                  </div>
                )}

                <Button
                  type="button"
                  disabled={!canImport}
                  onClick={handleCommitImport}
                  className="w-full gap-2 mt-2"
                >
                  {isPending
                    ? "Importing..."
                    : `Import Mapped Spreadsheet (${preview.newRowsCount ?? 0})`}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* Step 2: Interactive Column Mapping Grid */}
      {inspection?.success && headers.length > 0 && (
        <Card className="border-border/60">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Map Spreadsheet Columns</CardTitle>
            <CardDescription>
              Detected {headers.length} columns across {inspection.totalRawRows} row(s). Adjust any dropdown below to match your sheet.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1">
                <Label htmlFor="map-date">Date Column *</Label>
                <select
                  id="map-date"
                  value={mapping.dateColumn}
                  onChange={(e) =>
                    setMapping((m) => ({ ...m, dateColumn: parseInt(e.target.value, 10) }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-date-format">Date Format</Label>
                <select
                  id="map-date-format"
                  value={dateFormat}
                  onChange={(e) => setDateFormat(e.target.value as SpreadsheetDateFormat)}
                  className={SELECT_CLS}
                >
                  <option value="auto_au">DD/MM/YYYY or ISO (AU)</option>
                  <option value="us_mdy">MM/DD/YYYY (US Google Sheet)</option>
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-desc">Description / Item Column *</Label>
                <select
                  id="map-desc"
                  value={mapping.descriptionColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      descriptionColumn: parseInt(e.target.value, 10),
                    }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-merchant">Merchant Column (opt)</Label>
                <select
                  id="map-merchant"
                  value={mapping.merchantColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      merchantColumn: parseInt(e.target.value, 10),
                    }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-amount-mode">Amount Layout</Label>
                <select
                  id="map-amount-mode"
                  value={mapping.amountMode}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      amountMode: e.target.value as "single" | "split_columns",
                    }))
                  }
                  className={SELECT_CLS}
                >
                  <option value="single">Single Amount Column</option>
                  <option value="split_columns">Separate Expense &amp; Income Columns</option>
                </select>
              </div>

              {mapping.amountMode === "single" ? (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="map-amount">Amount Column *</Label>
                    <select
                      id="map-amount"
                      value={mapping.amountColumn}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          amountColumn: parseInt(e.target.value, 10),
                        }))
                      }
                      className={SELECT_CLS}
                    >
                      {renderColOptions()}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="map-sign-mode">Sign Handling</Label>
                    <select
                      id="map-sign-mode"
                      value={mapping.signMode}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          signMode: e.target.value as SpreadsheetColumnMapping["signMode"],
                        }))
                      }
                      className={SELECT_CLS}
                    >
                      <option value="as_is">Standard (- Expense, + Income)</option>
                      <option value="invert_positive_to_expense">
                        Positive expenses (flip 50 → -$50)
                      </option>
                      <option value="type_column">Use a Type / Direction column</option>
                    </select>
                  </div>

                  {mapping.signMode === "type_column" && (
                    <div className="space-y-1">
                      <Label htmlFor="map-type">Type / Direction Column</Label>
                      <select
                        id="map-type"
                        value={mapping.typeColumn}
                        onChange={(e) =>
                          setMapping((m) => ({
                            ...m,
                            typeColumn: parseInt(e.target.value, 10),
                          }))
                        }
                        className={SELECT_CLS}
                      >
                        {renderColOptions()}
                      </select>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="map-expense-col">Expense / Outflow Column</Label>
                    <select
                      id="map-expense-col"
                      value={mapping.expenseColumn}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          expenseColumn: parseInt(e.target.value, 10),
                        }))
                      }
                      className={SELECT_CLS}
                    >
                      {renderColOptions()}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="map-income-col">Income / Inflow Column</Label>
                    <select
                      id="map-income-col"
                      value={mapping.incomeColumn}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          incomeColumn: parseInt(e.target.value, 10),
                        }))
                      }
                      className={SELECT_CLS}
                    >
                      {renderColOptions()}
                    </select>
                  </div>
                </>
              )}

              <div className="space-y-1">
                <Label htmlFor="map-category">Category Column (opt)</Label>
                <select
                  id="map-category"
                  value={mapping.categoryColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      categoryColumn: parseInt(e.target.value, 10),
                    }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-notes">Notes / Memo Column (opt)</Label>
                <select
                  id="map-notes"
                  value={mapping.notesColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      notesColumn: parseInt(e.target.value, 10),
                    }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="map-household">Household Flag Column (opt)</Label>
                <select
                  id="map-household"
                  value={mapping.householdColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      householdColumn: parseInt(e.target.value, 10),
                    }))
                  }
                  className={SELECT_CLS}
                >
                  {renderColOptions()}
                </select>
              </div>
            </div>

            <div className="pt-3 border-t flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCreateCategories}
                  onChange={(e) => setAutoCreateCategories(e.target.checked)}
                />
                Auto-create missing categories from sheet
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareAllInHousehold}
                  onChange={(e) => setShareAllInHousehold(e.target.checked)}
                />
                Share all imported rows in Household
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveAccountBalance}
                  onChange={(e) => setPreserveAccountBalance(e.target.checked)}
                />
                Historical import — keep current account balance unchanged
              </label>

              {householdMembers.length > 0 &&
                (mapping.householdColumn >= 0 || shareAllInHousehold) && (
                  <div className="inline-flex items-center gap-2">
                    <span className="text-muted-foreground">Household member:</span>
                    <select
                      aria-label="Household member for imported shared rows"
                      value={householdMemberId}
                      onChange={(e) => setHouseholdMemberId(e.target.value)}
                      className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                    >
                      {householdMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                          {m.isSelf ? " (You)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 3: Live Sample Table */}
      {preview?.success && (preview.sampleRows?.length ?? 0) > 0 && (
        <Card className="border-border/60 overflow-hidden">
          <CardHeader className="p-4 pb-3 border-b bg-muted/20">
            <CardTitle className="text-sm font-semibold">
              Mapped Row Preview (First {preview.sampleRows!.length} Rows)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[105px]">Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.sampleRows!.map((row, idx) => (
                  <TableRow
                    key={`${row.date}-${idx}`}
                    className={row.isDuplicate ? "opacity-50 line-through" : ""}
                  >
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {formatDate(row.date)}
                    </TableCell>
                    <TableCell className="text-xs font-medium">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{row.cleanDescription}</span>
                        {row.shareInHousehold && (
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0 border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
                          >
                            Household
                          </Badge>
                        )}
                        {row.isDuplicate && (
                          <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                            Duplicate
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span>{row.categoryLabel}</span>
                        {row.categorySource === "new" && (
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0 border-indigo-500/40 text-indigo-600 dark:text-indigo-400"
                          >
                            + New
                          </Badge>
                        )}
                        {row.categorySource === "rule" && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                            Rule
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                      {row.notes || "—"}
                    </TableCell>
                    <TableCell
                      className={`text-right font-mono text-xs font-semibold whitespace-nowrap ${
                        row.amount >= 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {row.amount >= 0
                        ? `+$${row.amount.toFixed(2)}`
                        : `-$${Math.abs(row.amount).toFixed(2)}`}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
