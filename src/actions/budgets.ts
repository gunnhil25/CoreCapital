"use server";

import { revalidatePath } from "next/cache";
import {
  store,
  BudgetItem,
  type BudgetPeriodScope,
  type BudgetQueryOptions,
} from "@/lib/store";
import { formatCategoryDisplayLabel } from "@/lib/category-utils";
import { getLocalIsoDate } from "@/lib/utils";

export type { BudgetItem, BudgetPeriodScope, BudgetQueryOptions };

export interface SpendingAnomalyItem {
  id: string;
  date: string;
  merchant: string;
  categoryName: string;
  amount: number;
  anomalyType: string;
  severity: "high" | "medium" | "low";
}

export async function getBudgetsAction(
  options?: BudgetQueryOptions
): Promise<BudgetItem[]> {
  return store.getBudgets(undefined, options);
}

export async function createBudgetAction(input: {
  categoryId: string;
  categoryName: string;
  allocatedAmount: number;
  period: "monthly" | "weekly" | "yearly";
  alertThresholdPct?: number;
  scope?: BudgetPeriodScope;
}) {
  try {
    if (!input.categoryId || !Number.isFinite(input.allocatedAmount) || input.allocatedAmount <= 0) {
      return { success: false, error: "Budget amount must be greater than zero." };
    }
    const budget = await store.addBudget(input);
    const budgets = await store.getBudgets(
      undefined,
      input.scope ? { scope: input.scope } : undefined
    );
    revalidatePath("/budgets");
    revalidatePath("/accounts");
    revalidatePath("/");

    return { success: true, budget, budgets };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to save budget cap.",
    };
  }
}

export async function updateBudgetAction(input: {
  id: string;
  allocatedAmount: number;
  period: "monthly" | "weekly" | "yearly";
  alertThresholdPct?: number;
  scope?: BudgetPeriodScope;
}) {
  try {
    if (!input.id || !Number.isFinite(input.allocatedAmount) || input.allocatedAmount <= 0) {
      return { success: false, error: "Budget limit must be a positive number." };
    }

    const budget = await store.updateBudget(input.id, {
      allocatedAmount: input.allocatedAmount,
      period: input.period,
      alertThresholdPct: input.alertThresholdPct,
    });
    if (!budget) {
      return { success: false, error: "Budget cap not found." };
    }

    const budgets = await store.getBudgets(
      undefined,
      input.scope ? { scope: input.scope } : undefined
    );
    revalidatePath("/budgets");
    revalidatePath("/accounts");
    revalidatePath("/");

    return { success: true, budget, budgets };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update budget cap.",
    };
  }
}

export async function deleteBudgetAction(id: string, scope?: BudgetPeriodScope) {
  try {
    await store.deleteBudget(id);
    const budgets = await store.getBudgets(
      undefined,
      scope ? { scope } : undefined
    );
    revalidatePath("/budgets");
    revalidatePath("/accounts");
    revalidatePath("/");

    return { success: true, budgets };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to delete budget cap.",
    };
  }
}

export async function getSpendingAnomaliesAction(
  options?: BudgetQueryOptions
): Promise<SpendingAnomalyItem[]> {
  const [budgets, recentPage, categories] = await Promise.all([
    store.getBudgets(undefined, options),
    store.getTransactionsPaginated({
      limit: 200,
      status: "posted",
      excludeReversals: true,
    }),
    store.getCategories(),
  ]);
  const transactions = recentPage.items;

  const childrenByParent = new Map<string, string[]>();
  for (const cat of categories) {
    if (cat.parentId) {
      const list = childrenByParent.get(cat.parentId) || [];
      list.push(cat.id);
      childrenByParent.set(cat.parentId, list);
    }
  }

  const anomalies: SpendingAnomalyItem[] = [];
  const todayIso = getLocalIsoDate();

  // 1. Flag budget overruns (high) and near-cap warnings (medium)
  for (const b of budgets) {
    if (b.status !== "overrun" && b.status !== "warning") continue;

    const matchIds = new Set<string>([
      b.categoryId,
      ...(childrenByParent.get(b.categoryId) || []),
    ]);

    // Find the most recent posted debit in this category or its direct sub-categories
    const matchingTx = transactions.find(
      (tx) =>
        tx.status === "posted" &&
        !tx.isReversal &&
        tx.ledgerEntries.some(
          (le) => le.categoryId && matchIds.has(le.categoryId) && le.entryType === "debit"
        )
    );

    const displayCatName = formatCategoryDisplayLabel(b.categoryId, categories);
    const labelPrefix = b.parentCategoryId ? "Sub-cap" : "Budget";

    if (b.status === "overrun") {
      const overPct = Math.round(b.percentageSpent - 100);
      anomalies.push({
        id: `anom-budget-${b.id}`,
        date: matchingTx?.date || todayIso,
        merchant: matchingTx?.merchant || `${displayCatName} Spend`,
        categoryName: displayCatName,
        amount: -b.spentAmount,
        anomalyType: `${labelPrefix} Overrun (+${overPct}% over ${b.period} cap)`,
        severity: "high",
      });
    } else if (b.status === "warning") {
      const usedPct = Math.round(b.percentageSpent);
      anomalies.push({
        id: `anom-budget-${b.id}`,
        date: matchingTx?.date || todayIso,
        merchant: matchingTx?.merchant || `${displayCatName} Spend`,
        categoryName: displayCatName,
        amount: -b.spentAmount,
        anomalyType: `Approaching ${b.parentCategoryId ? "sub-cap" : b.period} limit (${usedPct}% vs ${b.alertThresholdPct}% alert)`,
        severity: "medium",
      });
    }
  }

  // 2. Flag unclassified posted transactions (low)
  for (const tx of transactions) {
    if (tx.status !== "posted" || tx.isReversal) continue;
    const hasUnclassified = tx.ledgerEntries.some(
      (le) => !le.categoryId || le.categoryName === "Uncategorized"
    );
    if (hasUnclassified) {
      anomalies.push({
        id: `anom-unclassified-${tx.id}`,
        date: tx.date,
        merchant: tx.merchant || tx.cleanDescription,
        categoryName: "Uncategorized",
        amount: parseFloat(tx.amount),
        anomalyType: "Unclassified Transaction without Rule Match",
        severity: "low",
      });
    }
  }

  return anomalies;
}
