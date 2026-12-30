"use server";

import { revalidatePath } from "next/cache";
import {
  buildHouseholdAnalytics,
  calculateHouseholdSettlement,
  findMatchingUnlinkedHouseholdEntries,
  parseCoreNestBackupJson,
  type HouseholdAnalyticsResult,
  type HouseholdSettlementResult,
} from "@/lib/household-finance";
import {
  store,
  type CategoryRecord,
  type HouseholdEntryRecord,
  type HouseholdEntryType,
  type HouseholdMemberRecord,
  type TransactionWithLedger,
} from "@/lib/store";

export interface HouseholdWorkspaceData {
  members: HouseholdMemberRecord[];
  entries: HouseholdEntryRecord[];
  categories: CategoryRecord[];
  unlinkedTransactions: TransactionWithLedger[];
  settlement: HouseholdSettlementResult;
  analytics: HouseholdAnalyticsResult;
  baseCurrency: string;
}

function revalidateHouseholdPaths() {
  revalidatePath("/household");
  revalidatePath("/transactions");
  revalidatePath("/");
}

export async function getHouseholdWorkspaceDataAction(): Promise<HouseholdWorkspaceData> {
  const activeUserId = await store.getVerifiedSessionUserId();
  const [members, entries, categories, allTxs, activeUser] = await Promise.all([
    store.getHouseholdMembers(activeUserId ?? undefined),
    store.getHouseholdEntries(activeUserId ?? undefined),
    store.getCategories(activeUserId ?? undefined),
    store.getTransactions({ status: "posted", excludeReversals: true }, activeUserId ?? undefined),
    activeUserId ? store.getUserById(activeUserId) : Promise.resolve(undefined),
  ]);

  const linkedTxIds = new Set(
    entries
      .map((e) => e.linkedTransactionId)
      .filter((id): id is string => Boolean(id))
  );
  const transferCatIds = new Set(
    categories.filter((c) => c.type === "transfer").map((c) => c.id)
  );

  const unlinkedTransactions = allTxs.filter((tx) => {
    if (linkedTxIds.has(tx.id)) return false;
    const isInternalTransfer =
      tx.ledgerEntries.length > 0 &&
      tx.ledgerEntries.every((le) => le.categoryId && transferCatIds.has(le.categoryId));
    return !isInternalTransfer;
  });

  const settlement = calculateHouseholdSettlement(members, entries);
  const analytics = buildHouseholdAnalytics(entries);

  return {
    members,
    entries,
    categories,
    unlinkedTransactions,
    settlement,
    analytics,
    baseCurrency: activeUser?.baseCurrency || "AUD",
  };
}

export async function createHouseholdEntryAction(input: {
  memberId: string;
  recipientMemberId?: string | null;
  categoryId?: string | null;
  categoryNameFallback?: string | null;
  linkedTransactionId?: string | null;
  entryType: HouseholdEntryType;
  amount: number; // positive magnitude or signed; normalized by entryType
  date: string;
  description: string;
  notes?: string | null;
}) {
  try {
    if (!input.memberId || !input.date || !input.description.trim()) {
      return { success: false, error: "Member, date, and description are required." };
    }
    if (!Number.isFinite(input.amount) || input.amount === 0) {
      return { success: false, error: "Please enter a non-zero amount." };
    }

    const entry = await store.addHouseholdEntry({
      memberId: input.memberId,
      recipientMemberId: input.entryType === "settlement" ? input.recipientMemberId : null,
      categoryId: input.categoryId || null,
      categoryNameFallback: input.categoryNameFallback || null,
      linkedTransactionId: input.linkedTransactionId || null,
      entryType: input.entryType,
      amount: input.amount,
      date: input.date,
      description: input.description.trim(),
      notes: input.notes?.trim() || null,
    });

    revalidateHouseholdPaths();
    return { success: true, entry };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to add household entry.",
    };
  }
}

export async function updateHouseholdEntryAction(input: {
  id: string;
  memberId?: string;
  recipientMemberId?: string | null;
  categoryId?: string | null;
  categoryNameFallback?: string | null;
  entryType?: HouseholdEntryType;
  amount?: number;
  date?: string;
  description?: string;
  notes?: string | null;
}) {
  try {
    const entry = await store.updateHouseholdEntry(input.id, {
      memberId: input.memberId,
      recipientMemberId: input.recipientMemberId,
      categoryId: input.categoryId,
      categoryNameFallback: input.categoryNameFallback,
      entryType: input.entryType,
      amount: input.amount,
      date: input.date,
      description: input.description,
      notes: input.notes,
    });
    revalidateHouseholdPaths();
    return { success: true, entry };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to update household entry.",
    };
  }
}

export async function deleteHouseholdEntryAction(id: string) {
  try {
    await store.deleteHouseholdEntry(id);
    revalidateHouseholdPaths();
    return { success: true };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to delete household entry.",
    };
  }
}

export async function toggleTransactionHouseholdShareAction(input: {
  transactionId: string;
  share: boolean;
  memberId?: string;
  entryType?: "auto" | "settlement";
  recipientMemberId?: string | null;
  adoptEntryId?: string | null;
  skipMatchCheck?: boolean;
}) {
  try {
    if (!input.share) {
      await store.unlinkHouseholdFromTransaction(input.transactionId);
      revalidateHouseholdPaths();
      return { success: true, shared: false };
    }

    const tx = await store.getTransactionById(input.transactionId);
    if (!tx) {
      return { success: false, error: "Transaction not found." };
    }
    if (tx.status !== "posted" || tx.isReversal) {
      return {
        success: false,
        error: "Only active posted transactions can be shared in Household.",
      };
    }

    const members = await store.getHouseholdMembers();
    const selfMember = members.find((m) => m.isSelf) || members[0];
    const resolvedMemberId = input.memberId || selfMember?.id;

    // Anti-duplicate guard: check for existing unlinked household entry matching same amount ±3 days
    if (
      !input.adoptEntryId &&
      !input.skipMatchCheck &&
      input.entryType !== "settlement"
    ) {
      const existingEntries = await store.getHouseholdEntries();
      const matches = findMatchingUnlinkedHouseholdEntries(tx, existingEntries, {
        memberId: resolvedMemberId,
        dayWindow: 3,
      });
      if (matches.length > 0) {
        return {
          success: true,
          shared: false,
          potentialDuplicateMatch: matches[0],
        };
      }
    }

    const linkedEntry = await store.upsertHouseholdLinkForTransaction({
      transaction: tx,
      memberId: resolvedMemberId,
      entryType: input.entryType || "auto",
      recipientMemberId: input.recipientMemberId || null,
      adoptEntryId: input.adoptEntryId || null,
    });

    revalidateHouseholdPaths();
    return { success: true, shared: true, entry: linkedEntry };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to update household sharing.",
    };
  }
}

export async function addHouseholdMemberAction(input: {
  name: string;
  color?: string;
  isSelf?: boolean;
}) {
  try {
    const member = await store.addHouseholdMember(input);
    revalidateHouseholdPaths();
    return { success: true, member };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to add household member.",
    };
  }
}

export async function updateHouseholdMemberAction(input: {
  id: string;
  name?: string;
  color?: string;
  isSelf?: boolean;
}) {
  try {
    const member = await store.updateHouseholdMember(input.id, {
      name: input.name,
      color: input.color,
      isSelf: input.isSelf,
    });
    revalidateHouseholdPaths();
    return { success: true, member };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to update household member.",
    };
  }
}

export async function reorderHouseholdMembersAction(orderedIds: string[]) {
  try {
    await store.reorderHouseholdMembers(orderedIds);
    revalidateHouseholdPaths();
    return { success: true };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to reorder household members.",
    };
  }
}

export async function deleteHouseholdMemberAction(id: string) {
  try {
    await store.deleteHouseholdMember(id);
    revalidateHouseholdPaths();
    return { success: true };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to delete household member.",
    };
  }
}

export async function importCoreNestJsonAction(
  rawJsonText: string,
  mode: "merge" | "replace" = "merge"
) {
  try {
    const parsed = parseCoreNestBackupJson(rawJsonText);
    const categories = await store.getCategories();

    if (mode === "replace") {
      await store.clearHouseholdEntriesForUser();
    }

    const existingMembers = await store.getHouseholdMembers();
    const memberByName = new Map(
      existingMembers.map((m) => [m.name.toLowerCase(), m])
    );
    const palette = ["#6366f1", "#10b981", "#f59e0b", "#0ea5e9", "#ec4899", "#8b5cf6"];
    let importedMembers = 0;

    for (const name of parsed.members) {
      const key = name.toLowerCase();
      if (!memberByName.has(key)) {
        const created = await store.addHouseholdMember({
          name,
          color: palette[memberByName.size % palette.length],
          isSelf: memberByName.size === 0,
        });
        memberByName.set(key, created);
        importedMembers += 1;
      }
    }

    const catByName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
    let importedEntries = 0;

    for (const e of parsed.entries) {
      const member =
        memberByName.get(e.payer.toLowerCase()) ||
        Array.from(memberByName.values())[0];
      if (!member) continue;

      const matchedCat = catByName.get(e.category.toLowerCase());
      await store.addHouseholdEntry({
        memberId: member.id,
        categoryId: matchedCat?.id || null,
        categoryNameFallback: matchedCat ? matchedCat.name : e.category,
        linkedTransactionId: null,
        entryType: e.entryType,
        amount: e.amount,
        date: e.date,
        description: e.description,
        notes: e.notes || "Imported from CoreNest",
      });
      importedEntries += 1;
    }

    revalidateHouseholdPaths();
    return {
      success: true,
      importedMembers,
      importedEntries,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Failed to import CoreNest JSON backup.",
    };
  }
}
