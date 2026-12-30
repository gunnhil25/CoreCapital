"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Home,
  RotateCcw,
  Settings2,
  Sparkles,
  Users,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  AIRCRAFTMAN_CONTRIBUTIONS_FN,
  calculateDhaRentAllowance,
  compareDhaArf2BrVs3Br,
  DEFAULT_DHA_CEILINGS_FN,
  deriveArfCeilingsFrom3BrBase,
  DHA_RA_RATE_METADATA,
  type DhaRaBedrooms,
  type DhaRaPresetKey,
} from "@/lib/australian-finance";
import { formatCurrency } from "@/lib/utils";

interface RaCalculatorViewProps {
  baseCurrency?: string;
}

type RentFrequency = "fortnightly" | "weekly";

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs font-medium shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

function buildDefaultCeilingStrings(): Record<DhaRaBedrooms, string> {
  return {
    1: DEFAULT_DHA_CEILINGS_FN[1].toFixed(2),
    2: DEFAULT_DHA_CEILINGS_FN[2].toFixed(2),
    3: DEFAULT_DHA_CEILINGS_FN[3].toFixed(2),
    4: DEFAULT_DHA_CEILINGS_FN[4].toFixed(2),
    5: DEFAULT_DHA_CEILINGS_FN[5].toFixed(2),
  };
}

export function RaCalculatorView({ baseCurrency = "AUD" }: RaCalculatorViewProps) {
  const [rentFrequency, setRentFrequency] = useState<RentFrequency>("fortnightly");
  const [rentInput, setRentInput] = useState("1200");
  const [bedrooms, setBedrooms] = useState<DhaRaBedrooms>(3);
  const [ceilings, setCeilings] = useState<Record<DhaRaBedrooms, string>>(
    buildDefaultCeilingStrings
  );
  const [contributionMode, setContributionMode] = useState<DhaRaPresetKey>("aircraftman");
  const [customContributionFn, setCustomContributionFn] = useState(
    AIRCRAFTMAN_CONTRIBUTIONS_FN[3].toFixed(2)
  );
  const [splitPeople, setSplitPeople] = useState("2");

  const fmt = (val: number) => formatCurrency(val, baseCurrency);

  const parsedRentValue = parseFloat(rentInput) || 0;
  const effectiveFortnightlyRent =
    rentFrequency === "fortnightly" ? parsedRentValue : parsedRentValue * 2;

  const result = useMemo(() => {
    const parsedCeiling = parseFloat(ceilings[bedrooms]);
    const parsedCustomContribution = parseFloat(customContributionFn);
    const parsedSplit = parseInt(splitPeople, 10);

    return calculateDhaRentAllowance({
      fortnightlyRent: effectiveFortnightlyRent,
      bedrooms,
      ceilingFn: Number.isFinite(parsedCeiling)
        ? parsedCeiling
        : DEFAULT_DHA_CEILINGS_FN[bedrooms],
      contributionMode,
      customContributionFn: Number.isFinite(parsedCustomContribution)
        ? parsedCustomContribution
        : AIRCRAFTMAN_CONTRIBUTIONS_FN[bedrooms],
      splitPeople: Number.isFinite(parsedSplit) && parsedSplit >= 1 ? parsedSplit : 2,
    });
  }, [
    effectiveFortnightlyRent,
    bedrooms,
    ceilings,
    contributionMode,
    customContributionFn,
    splitPeople,
  ]);

  const comparison = useMemo(() => {
    const c2 = parseFloat(ceilings[2]);
    const c3 = parseFloat(ceilings[3]);
    const parsedSplit = parseInt(splitPeople, 10);

    return compareDhaArf2BrVs3Br({
      fortnightlyRent: effectiveFortnightlyRent,
      ceiling2BrFn: Number.isFinite(c2) ? c2 : DEFAULT_DHA_CEILINGS_FN[2],
      ceiling3BrFn: Number.isFinite(c3) ? c3 : DEFAULT_DHA_CEILINGS_FN[3],
      splitPeople: Number.isFinite(parsedSplit) && parsedSplit >= 1 ? parsedSplit : 2,
    });
  }, [effectiveFortnightlyRent, ceilings, splitPeople]);

  const handleRecalculateFrom3Br = () => {
    const base3 = parseFloat(ceilings[3]);
    if (!Number.isFinite(base3) || base3 <= 0) return;
    const derived = deriveArfCeilingsFrom3BrBase(base3);
    setCeilings({
      1: derived[1].toFixed(2),
      2: derived[2].toFixed(2),
      3: derived[3].toFixed(2),
      4: derived[4].toFixed(2),
      5: derived[5].toFixed(2),
    });
  };

  const handleReset = () => {
    setRentFrequency("fortnightly");
    setRentInput("1200");
    setBedrooms(3);
    setCeilings(buildDefaultCeilingStrings());
    setContributionMode("aircraftman");
    setCustomContributionFn(AIRCRAFTMAN_CONTRIBUTIONS_FN[3].toFixed(2));
    setSplitPeople("2");
  };

  const handleSwitchFrequency = (next: RentFrequency) => {
    if (next === rentFrequency) return;
    const num = parseFloat(rentInput) || 0;
    const converted = next === "weekly" ? num / 2 : num * 2;
    setRentFrequency(next);
    setRentInput(converted > 0 ? String(Math.round(converted * 100) / 100) : "0");
  };

  const applyTier = (tier: 2 | 3) => {
    setBedrooms(tier);
    if (contributionMode === "aircraftman") {
      setCustomContributionFn(AIRCRAFTMAN_CONTRIBUTIONS_FN[tier].toFixed(2));
    }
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
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <Badge variant="outline" className="text-[10px] font-mono">
              {DHA_RA_RATE_METADATA.category}
            </Badge>
            <Badge variant="outline" className="text-[10px] font-mono">
              {DHA_RA_RATE_METADATA.rank}
            </Badge>
            <Badge variant="outline" className="text-[10px] font-mono">
              {DHA_RA_RATE_METADATA.postingArea}
            </Badge>
            <Badge variant="secondary" className="text-[10px] font-mono">
              Rates Effective {DHA_RA_RATE_METADATA.effectiveDate}
            </Badge>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleReset}
          className="gap-1.5 self-start sm:self-auto"
        >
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
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="ra-rent-input">
                      Leased Rent ({rentFrequency === "fortnightly" ? "FN" : "WK"}) ($)
                    </Label>
                    <div className="inline-flex rounded-md border border-border/70 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => handleSwitchFrequency("fortnightly")}
                        className={`px-1.5 py-0.5 rounded font-medium ${
                          rentFrequency === "fortnightly"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        FN
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchFrequency("weekly")}
                        className={`px-1.5 py-0.5 rounded font-medium ${
                          rentFrequency === "weekly"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        WK
                      </button>
                    </div>
                  </div>
                  <Input
                    id="ra-rent-input"
                    type="number"
                    min="0"
                    step="10"
                    placeholder={rentFrequency === "fortnightly" ? "e.g. 1200" : "e.g. 600"}
                    value={rentInput}
                    onChange={(e) => setRentInput(e.target.value)}
                  />
                  <p className="text-[11px] text-muted-foreground font-mono">
                    {fmt(result.fortnightlyRent)} / fn · {fmt(result.weeklyRent)} / wk
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="ra-bedrooms">
                    Ceiling Level (Bedroom Eligibility / Election)
                  </Label>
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
                    <option value="2">2 Bedroom Ceiling (-10% Reduced Election)</option>
                    <option value="3">3 Bedroom Ceiling (Standard ARF Baseline)</option>
                    <option value="4">4 Bedroom Ceiling (+10% Ceiling)</option>
                    <option value="5">5 Bedroom Ceiling (+20% Ceiling)</option>
                  </select>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    DHA bedroom levels set your ceiling &amp; contribution — not your physical house size. Any 3BR+ ARF tenancy may elect the 2BR ceiling when financially better.
                  </p>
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
                    <option value="aircraftman">Aircraftman ARF (30/07/2026)</option>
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
                    step="0.01"
                    value={customContributionFn}
                    onChange={(e) => setCustomContributionFn(e.target.value)}
                  />
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Settings2 className="h-4 w-4 text-sky-500" />
                  Fortnightly Rent Ceilings ($)
                </CardTitle>
                <CardDescription className="text-xs">
                  Adelaide ARF ceilings (PACMAN Annex 7.E, effective {DHA_RA_RATE_METADATA.effectiveDate}).
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRecalculateFrom3Br}
                className="text-[11px] h-7 px-2.5 shrink-0"
                title="Derive 2BR (-10%), 4BR (+10%), and 5BR (+20%) from the 3BR base ceiling"
              >
                Recalc ±10%
              </Button>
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

              {(bedrooms === 4 || bedrooms === 5) && (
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
          {/* 2BR vs 3BR Ceiling Optimizer */}
          <Card className="border-indigo-500/30 bg-gradient-to-br from-indigo-500/5 via-card to-card">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-500" />
                2BR vs 3BR Ceiling Election Optimizer
              </CardTitle>
              <CardDescription className="text-xs">
                At{" "}
                <strong className="font-mono text-foreground">
                  {fmt(effectiveFortnightlyRent)}/fn
                </strong>
                :{" "}
                {comparison.fortnightlyGain > 0.01 ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {comparison.recommendedBedrooms}BR Ceiling pays +{fmt(comparison.fortnightlyGain)}/fn (+{fmt(comparison.annualGain)}/yr) more
                  </span>
                ) : (
                  <span>Both tiers pay the same allowance.</span>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div
                  className={`rounded-lg border p-3 space-y-1.5 ${
                    comparison.recommendedBedrooms === 2 && comparison.fortnightlyGain > 0.01
                      ? "border-emerald-500/50 bg-emerald-500/10"
                      : "border-border/70 bg-muted/20"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold">2BR Election (-10%)</span>
                    {comparison.recommendedBedrooms === 2 && comparison.fortnightlyGain > 0.01 && (
                      <Badge variant="success" className="text-[9px] px-1.5 py-0">
                        Best
                      </Badge>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground font-mono">
                    Cap {fmt(comparison.tier2.activeCeilingFn)} · Contrib{" "}
                    {fmt(comparison.tier2.memberContributionFn)}
                  </div>
                  <div className="text-base font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    {fmt(comparison.tier2.allowanceFn)} / fn
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={bedrooms === 2 ? "default" : "outline"}
                    className="w-full h-7 text-[11px]"
                    onClick={() => applyTier(2)}
                  >
                    {bedrooms === 2 ? "Active (2BR)" : "Apply 2BR Ceiling"}
                  </Button>
                </div>

                <div
                  className={`rounded-lg border p-3 space-y-1.5 ${
                    comparison.recommendedBedrooms === 3 && comparison.fortnightlyGain > 0.01
                      ? "border-emerald-500/50 bg-emerald-500/10"
                      : "border-border/70 bg-muted/20"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold">3BR Standard</span>
                    {comparison.recommendedBedrooms === 3 && comparison.fortnightlyGain > 0.01 && (
                      <Badge variant="success" className="text-[9px] px-1.5 py-0">
                        Best
                      </Badge>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground font-mono">
                    Cap {fmt(comparison.tier3.activeCeilingFn)} · Contrib{" "}
                    {fmt(comparison.tier3.memberContributionFn)}
                  </div>
                  <div className="text-base font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    {fmt(comparison.tier3.allowanceFn)} / fn
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={bedrooms === 3 ? "default" : "outline"}
                    className="w-full h-7 text-[11px]"
                    onClick={() => applyTier(3)}
                  >
                    {bedrooms === 3 ? "Active (3BR)" : "Apply 3BR Ceiling"}
                  </Button>
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Break-even rent:{" "}
                <strong className="font-mono text-foreground">
                  {fmt(comparison.breakEvenRentFn)} / fn
                </strong>{" "}
                ({fmt(comparison.breakEvenRentFn / 2)} / wk). Below this, the 2BR election always pays more RA.
              </p>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-emerald-500" />
                  Rent Allowance Breakdown
                </CardTitle>
                <CardDescription className="text-xs">
                  {bedrooms} Bedroom Ceiling •{" "}
                  {contributionMode === "aircraftman" ? "Aircraftman ARF" : "Custom"} contribution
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
                  <span className="text-muted-foreground">Fortnightly Leased Rent</span>
                  <span className="font-mono font-semibold" data-testid="ra-val-fortnightly-rent">
                    {fmt(result.fortnightlyRent)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">DHA Rent Ceiling (FN)</span>
                  <span className="font-mono font-semibold" data-testid="ra-val-ceiling">
                    {fmt(result.activeCeilingFn)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-muted-foreground">Lesser of Ceiling or Rent (FN)</span>
                  <span className="font-mono font-medium" data-testid="ra-val-lesser">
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
                  <span className="text-muted-foreground">Estimated Allowance Payable (FN)</span>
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
