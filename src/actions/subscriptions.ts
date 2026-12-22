"use server";

import { revalidatePath } from "next/cache";
import { store, SubscriptionItem } from "@/lib/store";

export type { SubscriptionItem };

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

export async function toggleSubscriptionAction(
  id: string,
  isActive: boolean
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!id) {
      return { success: false, error: "Subscription ID is required." };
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
