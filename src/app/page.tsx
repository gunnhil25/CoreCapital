import Link from "next/link";
import { redirect } from "next/navigation";
import {
  TrendingUp,
  Receipt,
  Wallet,
  ArrowUpRight,
  ArrowDownRight,
  Home,
  Shield,
  Layers,
  Upload,
  ChevronRight,
  CheckCircle2,
  RotateCcw,
  PieChart as PieIcon,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate, summarizeAccountNetWorth } from "@/lib/utils";
import {
  buildCategorySpendingHierarchy,
  CategoryDistributionPoint,
  summarizeBudgetsHierarchy,
} from "@/lib/category-utils";
import {
  DashboardCharts,
  MonthlyCashFlowChartPoint,
} from "@/components/analytics/dashboard-charts";
import { getAuthStatusAction } from "@/actions/auth";
import { getPropertyGoalModelAction } from "@/actions/property-goals";
import { getBudgetsAction } from "@/actions/budgets";
import { getAccountsAction, getCategoriesAction, getTransactionsAction } from "@/actions/transactions";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const [{ hasGoal, goal, baseCurrency, dhoas, fhss }, accounts, budgets, transactions, categories] =
    await Promise.all([
      getPropertyGoalModelAction(),
      getAccountsAction(),
      getBudgetsAction({ scope: "current_period" }),
      getTransactionsAction(),
      getCategoriesAction(),
    ]);

  const netWorthSummary = summarizeAccountNetWorth(accounts);
  const liveLiquidAccountSavings = netWorthSummary.liquidAssets;

  const progressPct =
    goal && goal.totalRequiredCash > 0
      ? Math.min(100, Math.round((goal.totalCapitalReady / goal.totalRequiredCash) * 100))
      : 0;

  const budgetSummary = summarizeBudgetsHierarchy(budgets);
  const totalBudgetLimit = budgetSummary.totalCap;
  const totalBudgetSpent = budgetSummary.totalSpent;
  const budgetUtilizationPct =
    totalBudgetLimit > 0 ? budgetSummary.overallPct : 0;

  // Live inflow, outflow, and savings rate from posted non-reversal, non-transfer ledger records
  const transferCatIds = new Set(
    categories.filter((c) => c.type === "transfer").map((c) => c.id)
  );
  const isTransferTx = (tx: (typeof transactions)[number]) =>
    tx.ledgerEntries.length > 0 &&
    tx.ledgerEntries.every((le) => le.categoryId && transferCatIds.has(le.categoryId));

  const activeTransactions = transactions.filter(
    (t) => t.status === "posted" && !t.isReversal
  );
  const cashFlowTransactions = activeTransactions.filter((t) => !isTransferTx(t));

  const totalInflow = cashFlowTransactions
    .filter((t) => parseFloat(t.amount) > 0)
    .reduce((sum, t) => sum + parseFloat(t.amount), 0);
  const totalOutflow = cashFlowTransactions
    .filter((t) => parseFloat(t.amount) < 0)
    .reduce((sum, t) => sum + Math.abs(parseFloat(t.amount)), 0);
  const savingsRatePct =
    totalInflow > 0
      ? Math.max(0, Math.round(((totalInflow - totalOutflow) / totalInflow) * 1000) / 10)
      : 0;

  // Build monthly bar chart points dynamically from active non-transfer ledger transactions
  const monthBuckets = new Map<string, { label: string; income: number; expenses: number }>();
  for (const tx of cashFlowTransactions) {
    const ym = tx.date.slice(0, 7); // YYYY-MM
    const d = new Date(`${tx.date}T00:00:00`);
    const label = isNaN(d.getTime())
      ? ym
      : new Intl.DateTimeFormat("en-AU", { month: "short", year: "2-digit" }).format(d);
    const bucket = monthBuckets.get(ym) || { label, income: 0, expenses: 0 };
    const amt = parseFloat(tx.amount) || 0;
    if (amt > 0) {
      bucket.income += amt;
    } else {
      bucket.expenses += Math.abs(amt);
    }
    monthBuckets.set(ym, bucket);
  }

  const liveMonthlyPoints: MonthlyCashFlowChartPoint[] = Array.from(monthBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => ({
      month: v.label,
      income: Math.round(v.income * 100) / 100,
      expenses: Math.round(v.expenses * 100) / 100,
    }));

  const monthlyData: MonthlyCashFlowChartPoint[] = liveMonthlyPoints.slice(-6);

  // Build hierarchical spending distribution (top-level slices with drillable sub-categories)
  const categoryData: CategoryDistributionPoint[] = buildCategorySpendingHierarchy(
    categories,
    budgets,
    activeTransactions
  );
  const recentTransactions = transactions.slice(0, 5);

  return (
    <div className="space-y-6">
      {/* Page Title & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Financial Overview
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Net worth, cash flow, budgets, and goals at a glance
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link href="/ingest">
              <Upload className="h-4 w-4 mr-1.5" />
              Import CSV
            </Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/transactions?action=new">
              <Receipt className="h-4 w-4 mr-1.5" />
              Log Transaction
            </Link>
          </Button>
        </div>
      </div>

      {/* Primary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 cc-stagger">
        <Card className="border-border/70 cc-card-hover">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between gap-2">
              <span>Net Worth</span>
              <TrendingUp className="h-4 w-4 text-primary shrink-0" />
            </CardDescription>
            <CardTitle
              className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                netWorthSummary.netWorth < 0
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-foreground"
              }`}
            >
              {formatCurrency(netWorthSummary.netWorth, baseCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-0">
            <p className="text-[11px] text-muted-foreground tabular-nums mt-1 truncate">
              Assets {formatCurrency(netWorthSummary.totalAssets, baseCurrency)}
              {netWorthSummary.totalLiabilities > 0
                ? ` • Debt ${formatCurrency(netWorthSummary.totalLiabilities, baseCurrency)}`
                : ""}
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/70 cc-card-hover">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between gap-2">
              <span>Liquid Cash</span>
              <Wallet className="h-4 w-4 text-sky-500 shrink-0" />
            </CardDescription>
            <CardTitle className="text-xl sm:text-2xl font-bold tabular-nums tracking-tight text-foreground">
              {formatCurrency(liveLiquidAccountSavings, baseCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-0">
            <div className="flex items-center text-[11px] text-emerald-600 dark:text-emerald-400 font-medium mt-1">
              <ArrowUpRight className="h-3.5 w-3.5 mr-0.5 shrink-0" />
              <span>Checking, Savings &amp; Offset</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/70 cc-card-hover">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between gap-2">
              <span>Net Cash Flow</span>
              {totalInflow >= totalOutflow ? (
                <ArrowUpRight className="h-4 w-4 text-emerald-500 shrink-0" />
              ) : (
                <ArrowDownRight className="h-4 w-4 text-rose-500 shrink-0" />
              )}
            </CardDescription>
            <CardTitle
              className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                totalInflow >= totalOutflow
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-rose-600 dark:text-rose-400"
              }`}
            >
              {totalInflow >= totalOutflow ? "+" : ""}
              {formatCurrency(totalInflow - totalOutflow, baseCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-0">
            <p className="text-[11px] text-muted-foreground tabular-nums mt-1 truncate">
              In {formatCurrency(totalInflow, baseCurrency)} • Out {formatCurrency(totalOutflow, baseCurrency)}
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/70 cc-card-hover">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between gap-2">
              <span>Savings Rate</span>
              <PieIcon className="h-4 w-4 text-indigo-500 shrink-0" />
            </CardDescription>
            <CardTitle className="text-xl sm:text-2xl font-bold tabular-nums tracking-tight text-foreground">
              {savingsRatePct.toFixed(1)}%
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-0">
            <Badge
              variant={savingsRatePct >= 20 ? "success" : "warning"}
              className="text-[10px] px-2 py-0.5 mt-1"
            >
              {savingsRatePct >= 20 ? "On Track" : "Watch"}
            </Badge>
          </CardContent>
        </Card>
      </div>

      {/* Interactive Recharts Analytics Visuals */}
      <DashboardCharts
        monthlyData={monthlyData}
        categoryData={categoryData}
        baseCurrency={baseCurrency}
      />

      {/* 2-Column Section: Australian Property Deposit & Budget Tracking */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Mortgage Deposit Goal Card */}
        <Card className="lg:col-span-2 border-border/60 overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-sky-500/10 via-indigo-500/10 to-transparent pb-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-sky-500/20 text-sky-500 flex items-center justify-center">
                  <Home className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base sm:text-lg">
                    {hasGoal && goal
                      ? `${goal.goalName} (${goal.locationLabel})`
                      : "Mortgage Deposit Goal"}
                  </CardTitle>
                  <CardDescription>
                    {hasGoal && goal
                      ? `${goal.depositPct}% deposit on ${formatCurrency(goal.targetPrice, baseCurrency)}${
                          goal.useFhss || goal.useDhoas
                            ? ` • ${[
                                goal.useFhss ? "FHSS" : null,
                                goal.useDhoas ? "DHOAS" : null,
                              ]
                                .filter(Boolean)
                                .join(" + ")} Enabled`
                            : ""
                        }`
                      : "Configure your target purchase date, location, deposit size, and optional schemes"}
                  </CardDescription>
                </div>
              </div>
              {hasGoal && goal ? (
                <Badge variant="info" className="font-mono shrink-0">
                  {goal.targetYear} Target
                </Badge>
              ) : (
                <Badge variant="outline" className="font-mono shrink-0">
                  Not Configured
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-5 space-y-4">
            {!hasGoal || !goal ? (
              <div className="rounded-lg border border-dashed bg-muted/20 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-foreground">
                    No mortgage deposit target configured yet
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Set a custom property goal for any Australian state or international location, choose your target date, and toggle FHSS or DHOAS support.
                  </p>
                </div>
                <Button size="sm" asChild className="shrink-0 gap-1">
                  <Link href="/property-goals">
                    Set Up Deposit Goal
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            ) : (
              <>
                {/* Progress Bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span className="text-muted-foreground">Deposit & Purchase Cash Ready</span>
                    <span className="font-mono">
                      {formatCurrency(goal.totalCapitalReady, baseCurrency)} /{" "}
                      {formatCurrency(goal.totalRequiredCash, baseCurrency)} ({progressPct}%)
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full w-full bg-gradient-to-r from-indigo-500 to-emerald-500 rounded-full cc-progress-fill"
                      style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100))})` }}
                    />
                  </div>
                </div>

                {/* Scheme / Key Metric Tiles */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  {goal.useFhss ? (
                    <div className="rounded-lg border bg-muted/30 p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <Shield className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                          FHSS Super Withdrawable
                        </span>
                        <span className="font-mono text-xs font-bold text-sky-500 shrink-0">
                          {formatCurrency(fhss.estimatedTotalReleaseAmount, baseCurrency)}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Saved {formatCurrency(fhss.estimatedTaxSaved, baseCurrency)} tax • Marginal{" "}
                        {goal.fhssMarginalTaxRatePct}%
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-lg border bg-muted/30 p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <Home className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                          Target Deposit ({goal.depositPct}%)
                        </span>
                        <span className="font-mono text-xs font-bold text-sky-500 shrink-0">
                          {formatCurrency(goal.targetDepositAmount, baseCurrency)}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Duty/Tax: {formatCurrency(goal.stampDuty, baseCurrency)} • Fees:{" "}
                        {formatCurrency(goal.conveyancingFees, baseCurrency)}
                      </p>
                    </div>
                  )}

                  {goal.useDhoas && dhoas ? (
                    <div className="rounded-lg border bg-muted/30 p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <Layers className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          DHOAS Defence Subsidy
                        </span>
                        <Badge variant="outline" className="text-[10px] px-2 py-0.5 font-mono shrink-0">
                          {dhoas.mode === "custom"
                            ? "Custom"
                            : dhoas.projectedTier.name.split(" (")[0]}{" "}
                          ({goal.targetYear})
                        </Badge>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Loan cap {formatCurrency(dhoas.effectiveLoanCap, baseCurrency)} • ~
                        {formatCurrency(dhoas.effectiveMonthlySubsidy, baseCurrency)}/mo relief
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-lg border bg-muted/30 p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <TrendingUp className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          Required Monthly Pace
                        </span>
                        <span className="font-mono text-xs font-bold text-indigo-500 shrink-0">
                          {formatCurrency(goal.requiredMonthlySavingsRate, baseCurrency)}/mo
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Remaining Gap: {formatCurrency(goal.netGap, baseCurrency)} •{" "}
                        {goal.monthsUntilTarget} months
                      </p>
                    </div>
                  )}
                </div>

                <div className="pt-2 flex justify-end">
                  <Button variant="ghost" size="sm" asChild className="text-xs gap-1">
                    <Link href="/property-goals">
                      Configure Deposit Goal & Scenarios
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Budget Caps Summary Gauge */}
        <Card className="border-border/60">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center justify-between">
              <span>Budget Caps</span>
              <span className="text-xs text-muted-foreground font-normal">
                {budgetUtilizationPct}% Used
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-5 pt-0 space-y-3.5">
            {budgetSummary.groups.slice(0, 4).map(({ budget: b, subCaps, hasSubCapAlert }) => (
              <div key={b.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-medium truncate max-w-[160px] flex items-center gap-1">
                    <span className="truncate">{b.categoryName}</span>
                    {subCaps.length > 0 && (
                      <Badge
                        variant={hasSubCapAlert ? "warning" : "outline"}
                        className="text-[10px] px-2 py-0.5 font-mono shrink-0"
                      >
                        +{subCaps.length}
                      </Badge>
                    )}
                  </span>
                  <span className="font-mono text-muted-foreground shrink-0">
                    {formatCurrency(b.spentAmount, baseCurrency)} / {formatCurrency(b.allocatedAmount, baseCurrency)}
                  </span>
                </div>
                <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
                  <div
                    className={`h-full w-full rounded-full cc-progress-fill ${
                      b.status === "overrun"
                        ? "bg-rose-500"
                        : b.status === "warning"
                        ? "bg-amber-500"
                        : "bg-primary"
                    }`}
                    style={{ transform: `scaleX(${Math.max(0, Math.min(1, b.percentageSpent / 100))})` }}
                  />
                </div>
              </div>
            ))}

            <Button variant="outline" size="sm" className="w-full text-xs mt-2" asChild>
              <Link href="/budgets">
                <PieIcon className="h-3.5 w-3.5 mr-1.5" />
                Manage Budgets & Investigation
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Immutable Ledger Recent Activity */}
      <Card className="border-border/60">
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div>
            <CardTitle className="text-base sm:text-lg">Recent Ledger Records</CardTitle>
            <CardDescription>
              Double-entry audit entries with reversal verification
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" asChild className="text-xs gap-1">
            <Link href="/transactions">
              All Transactions
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y text-xs sm:text-sm">
            {recentTransactions.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                No ledger transactions yet. Click <strong>Log Transaction</strong> or{" "}
                <strong>Upload CSV</strong> to add your first entry.
              </div>
            ) : (
              recentTransactions.map((tx) => {
              const amountNum = parseFloat(tx.amount) || 0;
              const isCredit = amountNum > 0;
              const categoryLabel = tx.isSplit
                ? `Split (${tx.ledgerEntries.length} items)`
                : tx.ledgerEntries[0]?.categoryName || "Uncategorized";

              return (
                <div
                  key={tx.id}
                  className={`p-4 flex items-center justify-between gap-3 hover:bg-muted/30 transition-colors ${
                    tx.status === "reversed" ? "opacity-60" : ""
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`h-8 w-8 rounded-full flex items-center justify-center shrink-0 ${
                        tx.isReversal
                          ? "bg-sky-500/10 text-sky-500"
                          : isCredit
                          ? "bg-emerald-500/10 text-emerald-500"
                          : "bg-rose-500/10 text-rose-500"
                      }`}
                    >
                      {tx.isReversal ? (
                        <RotateCcw className="h-4 w-4" />
                      ) : isCredit ? (
                        <CheckCircle2 className="h-4 w-4" />
                      ) : (
                        <ArrowDownRight className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold truncate">{tx.cleanDescription}</p>
                        {tx.isSplit && (
                          <Badge variant="outline" className="text-[10px] px-2 py-0.5">
                            Split ({tx.ledgerEntries.length})
                          </Badge>
                        )}
                        {tx.isReversal && (
                          <Badge variant="info" className="text-[10px] px-2 py-0.5">
                            Reversal
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {formatDate(tx.date)} • {categoryLabel} • {tx.accountName || "Account"}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`font-mono font-bold ${
                        tx.isReversal
                          ? "text-sky-500"
                          : isCredit
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {isCredit ? `+${formatCurrency(amountNum, tx.currency || baseCurrency)}` : formatCurrency(amountNum, tx.currency || baseCurrency)}
                    </p>
                    <span className="text-[10px] text-muted-foreground font-mono uppercase">
                      {tx.status}
                    </span>
                  </div>
                </div>
              );
            })
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
