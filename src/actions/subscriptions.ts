"use server";

import { revalidatePath } from "next/cache";
import { store, SubscriptionItem } from "@/lib/store";
import { createTransactionAction } from "@/actions/transactions";
import { getLocalIsoDate } from "@/lib/utils";

export type { SubscriptionItem };

function advanceDateByCycle(
  isoDate: string,
  cycle: SubscriptionItem["billingCycle"]
): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const base = match
    ? new Date(
        Number.parseInt(match[1], 10),
        Number.parseInt(match[2], 10) - 1,
        Number.parseInt(match[3], 10)
      )
    : new Date();

  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  switch (cycle) {
    case "weekly":
      d.setDate(d.getDate() + 7);
      break;
    case "fortnightly":
      d.setDate(d.getDate() + 14);
      break;
    case "monthly": {
      const targetMonth = d.getMonth() + 1;
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(targetMonth);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      break;
    }
    case "quarterly": {
      const targetMonth = d.getMonth() + 3;
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(targetMonth);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      break;
    }
    case "annually": {
      const day = d.getDate();
      d.setDate(1);
      d.setFullYear(d.getFullYear() + 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      break;
    }
  }
  return getLocalIsoDate(d);
}

export async function getSubscriptionsAction() {
  return store.getSubscriptions();
}

export async function createSubscriptionAction(input: {
  name: string;
  merchant?: string;
  amount: number;
  billingCycle: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually";
  startDate: string;
  nextBillingDate: string;
  categoryName?: string;
  categoryId?: string;
  notes?: string;
}): Promise<{ success: boolean; subscription?: SubscriptionItem; error?: string }> {
  try {
    const trimmedName = input.name?.trim();
    if (!trimmedName) {
      return { success: false, error: "Subscription name is required." };
    }
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      return { success: false, error: "Subscription amount must be greater than zero." };
    }
    const subscription = await store.addSubscription({
      ...input,
      name: trimmedName,
    });
    revalidatePath("/subscriptions");
    revalidatePath("/cash-flow");
    revalidatePath("/");

    return { success: true, subscription };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to create subscription.",
    };
  }
}

export async function updateSubscriptionAction(input: {
  id: string;
  name: string;
  merchant?: string;
  amount: number;
  billingCycle: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annually";
  startDate: string;
  nextBillingDate: string;
  categoryId?: string | null;
  notes?: string | null;
}): Promise<{ success: boolean; subscription?: SubscriptionItem; error?: string }> {
  try {
    if (!input.id) {
      return { success: false, error: "Subscription ID is required." };
    }
    const trimmedName = input.name?.trim();
    if (!trimmedName) {
      return { success: false, error: "Subscription name is required." };
    }
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      return { success: false, error: "Subscription amount must be greater than zero." };
    }
    const subscription = await store.updateSubscription(input.id, {
      ...input,
      name: trimmedName,
    });
    if (!subscription) {
      return { success: false, error: "Subscription not found." };
    }
    revalidatePath("/subscriptions");
    revalidatePath("/cash-flow");
    revalidatePath("/");
    return { success: true, subscription };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update subscription.",
    };
  }
}

export async function deleteSubscriptionAction(
  id: string
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!id) {
      return { success: false, error: "Subscription ID is required." };
    }
    await store.deleteSubscription(id);
    revalidatePath("/subscriptions");
    revalidatePath("/cash-flow");
    revalidatePath("/");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to delete subscription.",
    };
  }
}

export async function recordSubscriptionPaymentAction(
  id: string,
  accountId?: string
): Promise<{ success: boolean; subscription?: SubscriptionItem; error?: string }> {
  try {
    const subs = await store.getSubscriptions();
    const sub = subs.find((s) => s.id === id);
    if (!sub) {
      return { success: false, error: "Subscription not found." };
    }
    const accounts = await store.getAccounts();
    const targetAccount =
      (accountId ? accounts.find((a) => a.id === accountId) : undefined) || accounts[0];
    if (!targetAccount) {
      return { success: false, error: "No active account available to log payment." };
    }

    const txRes = await createTransactionAction({
      accountId: targetAccount.id,
      date: getLocalIsoDate(),
      amount: -Math.abs(sub.amount),
      cleanDescription: sub.name,
      merchant: sub.merchant || sub.name,
      categoryId: sub.categoryId,
      notes: `Logged recurring ${sub.billingCycle} subscription payment`,
    });
    if (!txRes.success) {
      return { success: false, error: txRes.error || "Failed to log subscription payment." };
    }

    const nextDate = advanceDateByCycle(sub.nextBillingDate, sub.billingCycle);
    const updated = await store.updateSubscription(sub.id, {
      name: sub.name,
      merchant: sub.merchant,
      amount: sub.amount,
      billingCycle: sub.billingCycle,
      startDate: sub.startDate,
      nextBillingDate: nextDate,
      categoryId: sub.categoryId,
      notes: sub.notes,
    });
    revalidatePath("/subscriptions");
    revalidatePath("/cash-flow");
    revalidatePath("/transactions");
    revalidatePath("/");
    return { success: true, subscription: updated || { ...sub, nextBillingDate: nextDate } };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to record subscription payment.",
    };
  }
}

export async function toggleSubscriptionAction(
  id: string,
  isActive: boolean
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!id) {
      return { success: false, error: "Subscription ID is required." };
    }
    const userId = await store.getVerifiedSessionUserId();
    if (!userId) {
      return { success: false, error: "Authentication required." };
    }
    await store.toggleSubscription(id, isActive);
    revalidatePath("/subscriptions");
    revalidatePath("/cash-flow");
    revalidatePath("/");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update subscription.",
    };
  }
}
