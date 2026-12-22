"use client";

import { useMemo, useState } from "react";
import {
  Calculator,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Home,
  Users,
  Settings2,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  AIRCRAFTMAN_CONTRIBUTIONS_FN,
  calculateDhaRentAllowance,
  DEFAULT_DHA_CEILINGS_FN,
  type DhaRaBedrooms,
  type DhaRaPresetKey,
} from "@/lib/australian-finance";
import { formatCurrency } from "@/lib/utils";

interface RaCalculatorViewProps {
  baseCurrency?: string;
}

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs font-medium shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

export function RaCalculatorView({ baseCurrency = "AUD" }: RaCalculatorViewProps) {
  const [weeklyRent, setWeeklyRent] = useState("550");
  const [bedrooms, setBedrooms] = useState<DhaRaBedrooms>(3);
  const [ceilings, setCeilings] = useState<Record<DhaRaBedrooms, string>>({
    1: DEFAULT_DHA_CEILINGS_FN[1].toFixed(2),
    2: DEFAULT_DHA_CEILINGS_FN[2].toFixed(2),
    3: DEFAULT_DHA_CEILINGS_FN[3].toFixed(2),
    4: DEFAULT_DHA_CEILINGS_FN[4].toFixed(2),
  });
  const [contributionMode, setContributionMode] = useState<DhaRaPresetKey>("aircraftman");
  const [customContributionFn, setCustomContributionFn] = useState(
    AIRCRAFTMAN_CONTRIBUTIONS_FN[3].toFixed(2)
  );
  const [splitPeople, setSplitPeople] = useState("2");

  const fmt = (val: number) => formatCurrency(val, baseCurrency);

  const result = useMemo(() => {
    const parsedCeiling = parseFloat(ceilings[bedrooms]);
    const parsedCustomContribution = parseFloat(customContributionFn);
    const parsedSplit = parseInt(splitPeople, 10);

    return calculateDhaRentAllowance({
      weeklyRent: parseFloat(weeklyRent) || 0,
      bedrooms,
      ceilingFn: Number.isFinite(parsedCeiling) ? parsedCeiling : DEFAULT_DHA_CEILINGS_FN[bedrooms],
      contributionMode,
      customContributionFn: Number.isFinite(parsedCustomContribution)
        ? parsedCustomContribution
        : AIRCRAFTMAN_CONTRIBUTIONS_FN[bedrooms],
      splitPeople: Number.isFinite(parsedSplit) && parsedSplit >= 1 ? parsedSplit : 2,
    });
  }, [weeklyRent, bedrooms, ceilings, contributionMode, customContributionFn, splitPeople]);

  const handleReset = () => {
    setWeeklyRent("550");
    setBedrooms(3);
    setCeilings({
      1: DEFAULT_DHA_CEILINGS_FN[1].toFixed(2),
      2: DEFAULT_DHA_CEILINGS_FN[2].toFixed(2),
      3: DEFAULT_DHA_CEILINGS_FN[3].toFixed(2),
      4: DEFAULT_DHA_CEILINGS_FN[4].toFixed(2),
    });
    setContributionMode("aircraftman");
    setCustomContributionFn(AIRCRAFTMAN_CONTRIBUTIONS_FN[3].toFixed(2));
    setSplitPeople("2");
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            ADF / DHA Rent Allowance Calculator
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Instant stateless calculator for Defence Housing Australia Rent Allowance (RA), ceilings, member contributions &amp; split rent
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={handleReset} className="gap-1.5 self-start sm:self-auto">
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Defaults
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Inputs Column */}
        <div className="lg:col-span-6 space-y-4">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Home className="h-4 w-4 text-primary" />
                Property &amp; Tenancy Inputs
              </CardTitle>
              <CardDescription className="text-xs">
                Calculations update live on every input without modifying your ledger.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ra-weekly-rent">Weekly Property Rent ($)</Label>
                  <Input
                    id="ra-weekly-rent"
                    type="number"
                    min="0"
                    step="10"
                    placeholder="e.g. 550"
                    value={weeklyRent}
                    onChange={(e) => setWeeklyRent(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="ra-bedrooms">Bedrooms</Label>
                  <select
                    id="ra-bedrooms"
                    value={String(bedrooms)}
                    onChange={(e) => {
                      const next = parseInt(e.target.value, 10) as DhaRaBedrooms;
                      setBedrooms(next);
                      if (contributionMode === "aircraftman") {
                        setCustomContributionFn(AIRCRAFTMAN_CONTRIBUTIONS_FN[next].toFixed(2));
                      }
                    }}
                    className={SELECT_CLS}
                  >
                    <option value="1">1 Bedroom</option>
                    <option value="2">2 Bedrooms</option>
                    <option value="3">3 Bedrooms</option>
                    <option value="4">4 Bedrooms</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ra-contribution-mode">Contribution Rate Preset</Label>
                  <select
                    id="ra-contribution-mode"
                    value={contributionMode}
                    onChange={(e) => {
                      const mode = e.target.value as DhaRaPresetKey;
                      setContributionMode(mode);
                      if (mode === "aircraftman") {
                        setCustomContributionFn(AIRCRAFTMAN_CONTRIBUTIONS_FN[bedrooms].toFixed(2));
                      }
                    }}
                    className={SELECT_CLS}
                  >
                    <option value="aircraftman">Aircraftman (Default Rates)</option>
                    <option value="custom">Custom Member Contribution</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="ra-split-people" className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-muted-foreground" />
                    Split Between (People)
                  </Label>
                  <Input
                    id="ra-split-people"
                    type="number"
                    min="1"
                    max="10"
                    step="1"
                    value={splitPeople}
                    onChange={(e) => setSplitPeople(e.target.value)}
                  />
                </div>
              </div>

              {contributionMode === "custom" && (
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="ra-custom-contribution">
                    Custom Member Contribution (Fortnightly $)
                  </Label>
                  <Input
                    id="ra-custom-contribution"
                    type="number"
                    min="0"
                    step="1"
                    value={customContributionFn}
                    onChange={(e) => setCustomContributionFn(e.target.value)}
                  />
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Settings2 className="h-4 w-4 text-sky-500" />
                Fortnightly Rent Ceilings ($)
              </CardTitle>
              <CardDescription className="text-xs">
                Customisable DHA fortnightly ceilings per bedroom tier (default Adelaide rates).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ra-ceiling-2br">2 Bedroom Ceiling (FN)</Label>
                  <Input
                    id="ra-ceiling-2br"
                    type="number"
                    min="0"
                    step="1"
                    value={ceilings[2]}
                    onChange={(e) =>
                      setCeilings((prev) => ({ ...prev, 2: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ra-ceiling-3br">3 Bedroom Ceiling (FN)</Label>
                  <Input
                    id="ra-ceiling-3br"
                    type="number"
                    min="0"
                    step="1"
                    value={ceilings[3]}
                    onChange={(e) =>
                      setCeilings((prev) => ({ ...prev, 3: e.target.value }))
                    }
                  />
                </div>
              </div>

              {(bedrooms === 1 || bedrooms === 4) && (
                <div className="space-y-1.5 pt-1 border-t">
                  <Label htmlFor={`ra-ceiling-${bedrooms}br`}>
                    {bedrooms} Bedroom Ceiling (FN)
                  </Label>
                  <Input
                    id={`ra-ceiling-${bedrooms}br`}
                    type="number"
                    min="0"
                    step="1"
                    value={ceilings[bedrooms]}
                    onChange={(e) =>
                      setCeilings((prev) => ({ ...prev, [bedrooms]: e.target.value }))
                    }
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Live Calculation Breakdown Column */}
        <div className="lg:col-span-6 space-y-4">
          <Card className="border-border/60">
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-emerald-500" />
                  Rent Allowance Breakdown
                </CardTitle>
                <CardDescription className="text-xs">
                  {bedrooms} Bedroom • {contributionMode === "aircraftman" ? "Aircraftman" : "Custom"} contribution
                </CardDescription>
              </div>
              {result.isAboveCeiling ? (
                <Badge variant="warning" className="gap-1 shrink-0" data-testid="ra-ceiling-badge">
                  <AlertTriangle className="h-3 w-3" />
                  Above Ceiling (+{fmt(result.aboveCeilingExcessFn)}/fn)
                </Badge>
              ) : (
                <Badge variant="success" className="gap-1 shrink-0" data-testid="ra-ceiling-badge">
                  <CheckCircle2 className="h-3 w-3" />
                  Within Ceiling
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="divide-y divide-border/60 text-sm">
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Fortnightly Rent</span>
                  <span className="font-mono font-semibold" data-testid="ra-val-fortnightly-rent">
                    {fmt(result.fortnightlyRent)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Active DHA Ceiling (FN)</span>
                  <span className="font-mono font-semibold" data-testid="ra-val-ceiling">
                    {fmt(result.activeCeilingFn)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Applicable Rent (Capped FN)</span>
                  <span className="font-mono font-medium">
                    {fmt(result.applicableRentFn)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Member Contribution (FN)</span>
                  <span className="font-mono font-semibold" data-testid="ra-val-contribution">
                    {fmt(result.memberContributionFn)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Allowance Payable by DHA (FN)</span>
                  <span
                    className="font-mono font-bold text-emerald-600 dark:text-emerald-400"
                    data-testid="ra-val-allowance"
                  >
                    {fmt(result.allowanceFn)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Effective DHA Subsidy</span>
                  <span className="font-mono font-medium">
                    {result.effectiveSubsidyPct.toFixed(1)}% of rent ({fmt(result.allowanceWeekly)} / wk)
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-primary/30 bg-primary/10 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Total Out-of-Pocket Cost
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      {fmt(result.outOfPocketFn)} / fn • {fmt(result.outOfPocketMonthly)} / mo
                    </div>
                  </div>
                  <div
                    className="text-xl sm:text-2xl font-bold font-mono text-primary"
                    data-testid="ra-val-out-weekly"
                  >
                    {fmt(result.outOfPocketWeekly)} / wk
                  </div>
                </div>

                <div className="border-t border-primary/20 pt-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Split Cost ({result.splitCount} {result.splitCount === 1 ? "Person" : "People"})
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      {fmt(result.perPersonFortnightly)} / fn per person
                    </div>
                  </div>
                  <div
                    className="text-xl sm:text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400"
                    data-testid="ra-val-split-weekly"
                  >
                    {fmt(result.perPersonWeekly)} / wk
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="rounded-lg border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">Annual DHA Allowance</div>
                  <div className="text-sm font-bold font-mono mt-0.5 text-emerald-600 dark:text-emerald-400">
                    {fmt(result.allowanceAnnual)} / yr
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">Annual Out-of-Pocket</div>
                  <div className="text-sm font-bold font-mono mt-0.5">
                    {fmt(result.outOfPocketAnnual)} / yr
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
