"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Repeat,
  AlertTriangle,
  Plus,
  Flame,
  Calendar,
  DollarSign,
  Pencil,
  Trash2,
  CheckCircle2,
  Receipt,
  AlertCircle,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ModalPortal } from "@/components/ui/modal-portal";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency, formatDate, getLocalIsoDate } from "@/lib/utils";
import {
  SubscriptionItem,
  createSubscriptionAction,
  deleteSubscriptionAction,
  recordSubscriptionPaymentAction,
  toggleSubscriptionAction,
  updateSubscriptionAction,
} from "@/actions/subscriptions";

interface SubscriptionsViewProps {
  initialSubscriptions: SubscriptionItem[];
  accounts?: { id: string; name: string }[];
  categories?: { id: string; name: string; type: string; color: string }[];
  baseCurrency?: string;
}

const SELECT_CLS =
  "w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function SubscriptionsView({
  initialSubscriptions,
  accounts = [],
  categories = [],
  baseCurrency = "AUD",
}: SubscriptionsViewProps) {
  const router = useRouter();
  const fmt = (val: number) => formatCurrency(val, baseCurrency);
  const [subscriptions, setSubscriptions] = useState(initialSubscriptions);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<SubscriptionItem | null>(null);
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const expenseCategories = categories.filter(
    (c) => c.type !== "income" && c.type !== "transfer"
  );

  // Form states
  const [name, setName] = useState("");
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [billingCycle, setBillingCycle] = useState<
    "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually"
  >("monthly");
  const [categoryId, setCategoryId] = useState("");
  const [startDate, setStartDate] = useState(getLocalIsoDate);
  const [nextBillingDate, setNextBillingDate] = useState(getLocalIsoDate);
  const [notes, setNotes] = useState("");

  const activeSubs = subscriptions.filter((s) => s.isActive);
  const totalAnnualCost = activeSubs.reduce((sum, s) => sum + s.annualizedAmount, 0);
  const monthlyEquivalentBurn = totalAnnualCost / 12;

  const creepAlerts = [...activeSubs]
    .filter((s) => s.annualizedAmount > 400 || s.billingCycle === "weekly")
    .sort((a, b) => b.annualizedAmount - a.annualizedAmount);
  const topCreepSub = creepAlerts[0];

  const openCreateModal = () => {
    setEditingSub(null);
    setName("");
    setMerchant("");
    setAmount("");
    setBillingCycle("monthly");
    setCategoryId(
      expenseCategories.find((c) => c.name.toLowerCase().includes("subscription"))?.id ||
        expenseCategories[0]?.id ||
        ""
    );
    const today = getLocalIsoDate();
    setStartDate(today);
    setNextBillingDate(today);
    setNotes("");
    setIsModalOpen(true);
  };

  const openEditModal = (sub: SubscriptionItem) => {
    setEditingSub(sub);
    setName(sub.name);
    setMerchant(sub.merchant || "");
    setAmount(sub.amount.toFixed(2));
    setBillingCycle(sub.billingCycle);
    setCategoryId(sub.categoryId || "");
    setStartDate(sub.startDate);
    setNextBillingDate(sub.nextBillingDate);
    setNotes(sub.notes || "");
    setIsModalOpen(true);
  };

  const handleToggle = (id: string, currentActive: boolean) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await toggleSubscriptionAction(id, !currentActive);
      if (!res.success) {
        setFeedback({ type: "error", text: res.error || "Failed to update status." });
        return;
      }
      setSubscriptions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, isActive: !currentActive } : s))
      );
      router.refresh();
    });
  };

  const handleDelete = (sub: SubscriptionItem) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await deleteSubscriptionAction(sub.id);
      if (!res.success) {
        setFeedback({ type: "error", text: res.error || "Failed to delete subscription." });
        return;
      }
      setSubscriptions((prev) => prev.filter((s) => s.id !== sub.id));
      setFeedback({ type: "success", text: `Removed subscription "${sub.name}".` });
      router.refresh();
    });
  };

  const handleLogPayment = (sub: SubscriptionItem) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await recordSubscriptionPaymentAction(sub.id, accounts[0]?.id);
      if (!res.success || !res.subscription) {
        setFeedback({ type: "error", text: res.error || "Failed to log payment." });
        return;
      }
      setSubscriptions((prev) =>
        prev.map((s) => (s.id === sub.id ? res.subscription! : s))
      );
      setFeedback({
        type: "success",
        text: `Logged ${fmt(sub.amount)} for "${sub.name}" and advanced next billing to ${formatDate(res.subscription.nextBillingDate)}.`,
      });
      router.refresh();
    });
  };

  const handleSubmitSub = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const numAmount = parseFloat(amount);
    if (!name.trim() || isNaN(numAmount) || numAmount <= 0) return;

    startTransition(async () => {
      if (editingSub) {
        const res = await updateSubscriptionAction({
          id: editingSub.id,
          name,
          merchant,
          amount: numAmount,
          billingCycle,
          startDate,
          nextBillingDate,
          categoryId: categoryId || null,
          notes: notes || null,
        });
        if (!res.success || !res.subscription) {
          setFeedback({ type: "error", text: res.error || "Failed to update subscription." });
          return;
        }
        setSubscriptions((prev) =>
          prev.map((s) => (s.id === editingSub.id ? res.subscription! : s))
        );
        setIsModalOpen(false);
        setEditingSub(null);
        setFeedback({ type: "success", text: `Updated "${res.subscription.name}".` });
        router.refresh();
      } else {
        const res = await createSubscriptionAction({
          name,
          merchant,
          amount: numAmount,
          billingCycle,
          startDate,
          nextBillingDate,
          categoryId: categoryId || undefined,
          notes: notes || undefined,
        });
        if (!res.success || !res.subscription) {
          setFeedback({ type: "error", text: res.error || "Failed to add subscription." });
          return;
        }
        setSubscriptions((prev) => [...prev, res.subscription!]);
        setIsModalOpen(false);
        setFeedback({ type: "success", text: `Added "${res.subscription.name}".` });
        router.refresh();
      }
    });
  };

  return (
    <div className="space-y-6">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Subscriptions &amp; Recurring
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Track recurring charges, true annual cost, and log payments directly to your ledger
          </p>
        </div>
        <Button onClick={openCreateModal} className="gap-1.5 shadow-sm">
          <Plus className="h-4 w-4" />
          Add Subscription
        </Button>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-xs sm:text-sm flex items-center justify-between ${
            feedback.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
              : "bg-destructive/10 border-destructive/30 text-destructive"
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 cc-stagger">
        <Card className="border-border/70">
          <CardHeader className="p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>Annualized Recurring Cost</span>
              <DollarSign className="h-4 w-4 text-rose-500" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400">
              {fmt(totalAnnualCost)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-5 pt-0">
            <p className="text-[11px] text-muted-foreground">
              Committed cash flow over 12 months
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/70">
          <CardHeader className="p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>Monthly Run Rate</span>
              <Calendar className="h-4 w-4 text-primary" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold tabular-nums">
              {fmt(monthlyEquivalentBurn)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-5 pt-0">
            <p className="text-[11px] text-muted-foreground">
              Across {activeSubs.length} active recurring services
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/70">
          <CardHeader className="p-5 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>High-Impact Items</span>
              <Flame className="h-4 w-4 text-amber-500" />
            </CardDescription>
            <CardTitle className="text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
              {creepAlerts.length} Services
            </CardTitle>
          </CardHeader>
          <CardContent className="p-5 pt-0">
            <p className="text-[11px] text-muted-foreground">
              Exceeding {fmt(400)}/yr or billed weekly
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Dynamic High-Impact Recurring Insight */}
      {topCreepSub && (
        <Card className="border-amber-500/30 bg-amber-500/10">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h4 className="text-xs font-semibold text-foreground">
                Top Recurring Expense
              </h4>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Your largest recurring commitment is <strong>{topCreepSub.name}</strong> ({fmt(topCreepSub.amount)} /{" "}
                {topCreepSub.billingCycle.replace("ly", "")}), totaling{" "}
                <strong className="text-foreground tabular-nums">
                  {fmt(topCreepSub.annualizedAmount)} every year
                </strong>
                . Review periodically to keep fixed costs lean.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Subscriptions Table */}
      <Card className="border-border/70 overflow-hidden">
        <CardHeader className="p-4 pb-3 border-b bg-muted/20 flex flex-row items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Repeat className="h-4 w-4 text-primary" />
              Recurring Expenses
            </CardTitle>
            <CardDescription className="text-xs">
              Normalized to annualized {baseCurrency} cost
            </CardDescription>
          </div>
          <Badge variant="outline" className="text-[10px] tabular-nums">
            {subscriptions.length} Tracked
          </Badge>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Service / Merchant</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                <TableHead>Frequency</TableHead>
                <TableHead className="text-right">Billed</TableHead>
                <TableHead className="text-right">Annualized</TableHead>
                <TableHead className="hidden sm:table-cell">Next Billing</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subscriptions.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="h-28 text-center text-xs text-muted-foreground"
                  >
                    No subscriptions tracked yet. Click <strong>Add Subscription</strong> to monitor recurring expenses.
                  </TableCell>
                </TableRow>
              ) : (
                subscriptions.map((sub) => {
                  const isCreepCandidate =
                    sub.annualizedAmount > 400 || sub.billingCycle === "weekly";
                  return (
                    <TableRow
                      key={sub.id}
                      className={!sub.isActive ? "opacity-55 bg-muted/10" : ""}
                    >
                      <TableCell>
                        <div className="font-semibold text-xs sm:text-sm flex items-center gap-1.5 flex-wrap">
                          <span>{sub.name}</span>
                          {isCreepCandidate && sub.isActive && (
                            <Badge variant="warning" className="text-[10px] px-2 py-0.5">
                              High Cost
                            </Badge>
                          )}
                          {!sub.isActive && (
                            <Badge variant="secondary" className="text-[10px] px-2 py-0.5">
                              Paused
                            </Badge>
                          )}
                        </div>
                        {sub.merchant && (
                          <div className="text-[11px] text-muted-foreground">
                            {sub.merchant}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-xs">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-2 w-2 rounded-full inline-block"
                            style={{ backgroundColor: sub.categoryColor || "#ec4899" }}
                          />
                          <span>{sub.categoryName || "Subscription"}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px] uppercase font-mono">
                          {sub.billingCycle}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs sm:text-sm whitespace-nowrap">
                        {fmt(sub.amount)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs sm:text-sm font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                        {fmt(sub.annualizedAmount)}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                        {formatDate(sub.nextBillingDate)}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {sub.isActive && accounts.length > 0 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-emerald-600"
                              title="Log payment to ledger & advance billing date"
                              aria-label={`Log payment for ${sub.name}`}
                              disabled={isPending}
                              onClick={() => handleLogPayment(sub)}
                            >
                              <Receipt className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-foreground"
                            title="Edit subscription"
                            aria-label={`Edit ${sub.name}`}
                            disabled={isPending}
                            onClick={() => openEditModal(sub)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant={sub.isActive ? "ghost" : "outline"}
                            size="sm"
                            disabled={isPending}
                            onClick={() => handleToggle(sub.id, sub.isActive)}
                            className="h-7 text-xs px-2"
                          >
                            {sub.isActive ? "Pause" : "Resume"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            title="Delete subscription"
                            aria-label={`Delete ${sub.name}`}
                            disabled={isPending}
                            onClick={() => handleDelete(sub)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Add / Edit Subscription Modal */}
      {isModalOpen && (
        <ModalPortal>
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 cc-animate-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingSub ? "Edit Subscription" : "Add Subscription"}
            className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto cc-animate-modal"
          >
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-base font-bold">
                  {editingSub ? "Edit Subscription" : "Add Subscription"}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Track recurring service details and annual cost
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setIsModalOpen(false)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitSub} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="sub-name">Service Name</Label>
                  <Input
                    id="sub-name"
                    placeholder="e.g. YouTube Premium"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-9 text-xs"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="sub-merchant">Merchant (optional)</Label>
                  <Input
                    id="sub-merchant"
                    placeholder="e.g. Google Australia"
                    value={merchant}
                    onChange={(e) => setMerchant(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="sub-amount">Amount ({baseCurrency})</Label>
                  <Input
                    id="sub-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="18.99"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="h-9 text-xs tabular-nums"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="sub-cycle">Billing Cycle</Label>
                  <select
                    id="sub-cycle"
                    value={billingCycle}
                    onChange={(e) =>
                      setBillingCycle(e.target.value as SubscriptionItem["billingCycle"])
                    }
                    className={SELECT_CLS}
                  >
                    <option value="weekly">Weekly</option>
                    <option value="fortnightly">Fortnightly</option>
                    <option value="monthly">Monthly</option>
                    <option value="quarterly">Quarterly</option>
                    <option value="annually">Annually</option>
                  </select>
                </div>
              </div>

              {expenseCategories.length > 0 && (
                <div className="space-y-1">
                  <Label htmlFor="sub-category">Category</Label>
                  <select
                    id="sub-category"
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className={SELECT_CLS}
                  >
                    <option value="">Default (Subscriptions)</option>
                    {expenseCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="sub-start-date">Start Date</Label>
                  <Input
                    id="sub-start-date"
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="h-9 text-xs tabular-nums"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="sub-next-date">Next Billing Date</Label>
                  <Input
                    id="sub-next-date"
                    type="date"
                    value={nextBillingDate}
                    onChange={(e) => setNextBillingDate(e.target.value)}
                    className="h-9 text-xs tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="sub-notes">Notes (optional)</Label>
                <Input
                  id="sub-notes"
                  placeholder="Optional renewal or cancellation notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isPending}>
                  {isPending
                    ? "Saving..."
                    : editingSub
                    ? "Save Changes"
                    : "Add Subscription"}
                </Button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}
    </div>
  );
}
