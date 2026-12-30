import crypto from "crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  categories,
  householdEntries,
  householdMembers,
  transactions,
} from "@/db/schema";
import { isDbReady } from "./db-lifecycle";
import {
  inMemoryAccounts,
  inMemoryCategories,
  inMemoryHouseholdEntries,
  inMemoryHouseholdMembers,
} from "./memory";
import {
  toUuid,
  type HouseholdEntryRecord,
  type HouseholdEntryType,
  type HouseholdMemberRecord,
  type HouseholdTransactionLinkSummary,
  type TransactionWithLedger,
} from "./types";
import { getUserById, resolveActiveUserId } from "./users-repo";

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function normalizeSignedAmount(entryType: HouseholdEntryType, rawAmount: number): number {
  const abs = Math.abs(rawAmount);
  if (entryType === "income") return abs;
  return -abs;
}

function mapDbMember(m: typeof householdMembers.$inferSelect): HouseholdMemberRecord {
  return {
    id: m.id,
    userId: m.userId,
    name: m.name,
    isSelf: m.isSelf,
    color: m.color,
    sortOrder: m.sortOrder,
    isActive: m.isActive,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

function resolveMemberDefaultsName(userName?: string | null): string {
  if (!userName || !userName.trim()) return "You";
  const first = userName.trim().split(/\s+/)[0];
  return first || "You";
}

export async function ensureHouseholdMembersInitialized(
  explicitUserId?: string
): Promise<HouseholdMemberRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];

  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const existing = await db
      .select()
      .from(householdMembers)
      .where(eq(householdMembers.userId, dbUserId))
      .orderBy(asc(householdMembers.sortOrder), asc(householdMembers.createdAt));

    if (existing.length > 0) {
      return existing.map(mapDbMember);
    }

    const user = await getUserById(userId);
    const selfName = resolveMemberDefaultsName(user?.name);
    const now = new Date();
    const defaults = [
      {
        id: crypto.randomUUID(),
        userId: dbUserId,
        name: selfName,
        isSelf: true,
        color: "#6366f1",
        sortOrder: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        userId: dbUserId,
        name: "Partner",
        isSelf: false,
        color: "#10b981",
        sortOrder: 10,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ];
    await db.insert(householdMembers).values(defaults);
    return defaults.map(mapDbMember);
  }

  const existing = inMemoryHouseholdMembers
    .filter((m) => m.userId === userId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
  if (existing.length > 0) return existing;

  const user = await getUserById(userId);
  const nowIso = new Date().toISOString();
  const defaults: HouseholdMemberRecord[] = [
    {
      id: crypto.randomUUID(),
      userId,
      name: resolveMemberDefaultsName(user?.name),
      isSelf: true,
      color: "#6366f1",
      sortOrder: 0,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: crypto.randomUUID(),
      userId,
      name: "Partner",
      isSelf: false,
      color: "#10b981",
      sortOrder: 10,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  inMemoryHouseholdMembers.push(...defaults);
  return defaults;
}

/**
 * Called inside `reverseTransactionImmutably` when a CoreCapital transaction is reversed.
 * Marks any linked household entry as `reversed` and clears `linkedTransactionId`.
 */
export async function syncHouseholdOnTransactionReversal(
  originalTransactionId: string,
  userId: string,
  trx?: DbTx
): Promise<void> {
  if (trx) {
    const dbUserId = toUuid(userId);
    const dbOrigId = toUuid(originalTransactionId);
    await trx
      .update(householdEntries)
      .set({
        status: "reversed",
        linkedTransactionId: null,
        notes: sql`COALESCE(${householdEntries.notes}, '') || ' [Bank tx reversed: ' || ${originalTransactionId.slice(0, 8)} || ']'`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(householdEntries.userId, dbUserId),
          eq(householdEntries.linkedTransactionId, dbOrigId),
          eq(householdEntries.status, "active")
        )
      );
    return;
  }

  for (const e of inMemoryHouseholdEntries) {
    if (
      e.userId === userId &&
      e.status === "active" &&
      e.linkedTransactionId &&
      (e.linkedTransactionId === originalTransactionId ||
        toUuid(e.linkedTransactionId) === toUuid(originalTransactionId))
    ) {
      e.status = "reversed";
      e.linkedTransactionId = null;
      e.linkedAccountName = null;
      e.notes = `${e.notes || ""} [Bank tx reversed: ${originalTransactionId.slice(0, 8)}]`.trim();
      e.updatedAt = new Date().toISOString();
    }
  }
}

/**
 * Called inside `replaceTransactionImmutably` when a CoreCapital transaction is edited.
 * Re-points any linked household entry to `replacementTx.id` and syncs its fields.
 */
export async function syncHouseholdOnTransactionEdit(
  originalTransactionId: string,
  replacementTx: TransactionWithLedger,
  trx?: DbTx
): Promise<void> {
  const newAmtNum = parseFloat(replacementTx.amount) || 0;
  const primaryCatId = replacementTx.isSplit
    ? null
    : replacementTx.ledgerEntries[0]?.categoryId || null;
  const primaryCatName = replacementTx.isSplit
    ? `Split (${replacementTx.ledgerEntries.length})`
    : replacementTx.ledgerEntries[0]?.categoryName || "Uncategorized";
  const primaryCatColor = replacementTx.isSplit
    ? "#0ea5e9"
    : replacementTx.ledgerEntries[0]?.categoryColor || "#64748b";

  if (trx) {
    const dbUserId = toUuid(replacementTx.userId);
    const dbOrigId = toUuid(originalTransactionId);
    const dbNewTxId = toUuid(replacementTx.id);

    const existing = await trx
      .select()
      .from(householdEntries)
      .where(
        and(
          eq(householdEntries.userId, dbUserId),
          eq(householdEntries.linkedTransactionId, dbOrigId),
          eq(householdEntries.status, "active")
        )
      )
      .limit(1);

    if (existing.length === 0) return;

    const current = existing[0];
    const nextType: HouseholdEntryType =
      current.entryType === "settlement"
        ? "settlement"
        : newAmtNum > 0
          ? "income"
          : "expense";
    const nextAmount = normalizeSignedAmount(nextType, newAmtNum).toFixed(2);

    await trx
      .update(householdEntries)
      .set({
        linkedTransactionId: dbNewTxId,
        date: replacementTx.date,
        description: replacementTx.cleanDescription,
        categoryId: primaryCatId ? toUuid(primaryCatId) : current.categoryId,
        categoryNameFallback: primaryCatName || current.categoryNameFallback,
        entryType: nextType,
        amount: nextAmount,
        updatedAt: new Date(),
      })
      .where(eq(householdEntries.id, current.id));
    return;
  }

  const entry = inMemoryHouseholdEntries.find(
    (e) =>
      e.userId === replacementTx.userId &&
      e.status === "active" &&
      e.linkedTransactionId &&
      (e.linkedTransactionId === originalTransactionId ||
        toUuid(e.linkedTransactionId) === toUuid(originalTransactionId))
  );
  if (!entry) return;

  const nextType: HouseholdEntryType =
    entry.entryType === "settlement" ? "settlement" : newAmtNum > 0 ? "income" : "expense";
  entry.linkedTransactionId = replacementTx.id;
  entry.linkedAccountName = replacementTx.accountName || entry.linkedAccountName;
  entry.date = replacementTx.date;
  entry.description = replacementTx.cleanDescription;
  entry.categoryId = primaryCatId ?? entry.categoryId;
  entry.categoryNameFallback = primaryCatName;
  entry.categoryName = primaryCatName;
  entry.categoryColor = primaryCatColor;
  entry.entryType = nextType;
  entry.amount = normalizeSignedAmount(nextType, newAmtNum).toFixed(2);
  entry.updatedAt = new Date().toISOString();
}

export const householdRepo = {
  ensureHouseholdMembersInitialized,

  getHouseholdMembers: async (
    explicitUserId?: string
  ): Promise<HouseholdMemberRecord[]> => {
    return ensureHouseholdMembersInitialized(explicitUserId);
  },

  addHouseholdMember: async (
    input: { name: string; color?: string; isSelf?: boolean },
    explicitUserId?: string
  ): Promise<HouseholdMemberRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");
    const trimmedName = input.name.trim();
    if (!trimmedName) throw new Error("Member name is required.");

    const existing = await ensureHouseholdMembersInitialized(userId);
    const nextOrder =
      existing.reduce((max, m) => Math.max(max, m.sortOrder), -10) + 10;
    const id = crypto.randomUUID();
    const color = input.color?.trim() || "#0ea5e9";
    const isSelf = Boolean(input.isSelf);

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const now = new Date();
      await db.transaction(async (trx) => {
        if (isSelf) {
          await trx
            .update(householdMembers)
            .set({ isSelf: false, updatedAt: now })
            .where(eq(householdMembers.userId, dbUserId));
        }
        await trx.insert(householdMembers).values({
          id,
          userId: dbUserId,
          name: trimmedName,
          isSelf,
          color,
          sortOrder: nextOrder,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });
      });
      return {
        id,
        userId: dbUserId,
        name: trimmedName,
        isSelf,
        color,
        sortOrder: nextOrder,
        isActive: true,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    }

    if (isSelf) {
      for (const m of inMemoryHouseholdMembers) {
        if (m.userId === userId) m.isSelf = false;
      }
    }
    const nowIso = new Date().toISOString();
    const record: HouseholdMemberRecord = {
      id,
      userId,
      name: trimmedName,
      isSelf,
      color,
      sortOrder: nextOrder,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    inMemoryHouseholdMembers.push(record);
    return record;
  },

  updateHouseholdMember: async (
    id: string,
    patch: { name?: string; color?: string; isSelf?: boolean; isActive?: boolean },
    explicitUserId?: string
  ): Promise<HouseholdMemberRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbId = toUuid(id);
      const rows = await db
        .select()
        .from(householdMembers)
        .where(
          and(eq(householdMembers.id, dbId), eq(householdMembers.userId, dbUserId))
        )
        .limit(1);
      if (rows.length === 0) throw new Error("Household member not found.");
      const existing = rows[0];
      const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
      if (!nextName) throw new Error("Member name cannot be empty.");
      const nextColor = patch.color !== undefined ? patch.color.trim() : existing.color;
      const nextIsSelf = patch.isSelf !== undefined ? patch.isSelf : existing.isSelf;
      const nextActive =
        patch.isActive !== undefined ? patch.isActive : existing.isActive;
      const now = new Date();

      await db.transaction(async (trx) => {
        if (nextIsSelf && !existing.isSelf) {
          await trx
            .update(householdMembers)
            .set({ isSelf: false, updatedAt: now })
            .where(eq(householdMembers.userId, dbUserId));
        }
        await trx
          .update(householdMembers)
          .set({
            name: nextName,
            color: nextColor,
            isSelf: nextIsSelf,
            isActive: nextActive,
            updatedAt: now,
          })
          .where(eq(householdMembers.id, dbId));
      });

      return mapDbMember({
        ...existing,
        name: nextName,
        color: nextColor,
        isSelf: nextIsSelf,
        isActive: nextActive,
        updatedAt: now,
      });
    }

    const member = inMemoryHouseholdMembers.find(
      (m) => m.id === id && m.userId === userId
    );
    if (!member) throw new Error("Household member not found.");
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error("Member name cannot be empty.");
      member.name = trimmed;
    }
    if (patch.color !== undefined) member.color = patch.color.trim();
    if (patch.isSelf === true) {
      for (const m of inMemoryHouseholdMembers) {
        if (m.userId === userId) m.isSelf = m.id === id;
      }
    }
    if (patch.isActive !== undefined) member.isActive = patch.isActive;
    member.updatedAt = new Date().toISOString();
    return member;
  },

  reorderHouseholdMembers: async (
    orderedIds: string[],
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const now = new Date();
      await db.transaction(async (trx) => {
        for (let idx = 0; idx < orderedIds.length; idx++) {
          await trx
            .update(householdMembers)
            .set({ sortOrder: idx * 10, updatedAt: now })
            .where(
              and(
                eq(householdMembers.id, toUuid(orderedIds[idx])),
                eq(householdMembers.userId, dbUserId)
              )
            );
        }
      });
      return;
    }

    orderedIds.forEach((id, idx) => {
      const m = inMemoryHouseholdMembers.find(
        (x) => x.id === id && x.userId === userId
      );
      if (m) m.sortOrder = idx * 10;
    });
  },

  deleteHouseholdMember: async (
    id: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbId = toUuid(id);
      const rows = await db
        .select()
        .from(householdMembers)
        .where(
          and(eq(householdMembers.id, dbId), eq(householdMembers.userId, dbUserId))
        )
        .limit(1);
      if (rows.length === 0) throw new Error("Household member not found.");
      if (rows[0].isSelf) {
        throw new Error(
          "Cannot delete the primary account owner member. Reassign primary owner first."
        );
      }

      const activeEntries = await db
        .select({ id: householdEntries.id })
        .from(householdEntries)
        .where(
          and(
            eq(householdEntries.userId, dbUserId),
            eq(householdEntries.memberId, dbId),
            eq(householdEntries.status, "active")
          )
        )
        .limit(1);
      if (activeEntries.length > 0) {
        throw new Error(
          "Cannot delete a member who has active household transactions. Reassign or delete their entries first."
        );
      }

      await db
        .delete(householdMembers)
        .where(
          and(eq(householdMembers.id, dbId), eq(householdMembers.userId, dbUserId))
        );
      return;
    }

    const idx = inMemoryHouseholdMembers.findIndex(
      (m) => m.id === id && m.userId === userId
    );
    if (idx === -1) throw new Error("Household member not found.");
    if (inMemoryHouseholdMembers[idx].isSelf) {
      throw new Error(
        "Cannot delete the primary account owner member. Reassign primary owner first."
      );
    }
    const hasActive = inMemoryHouseholdEntries.some(
      (e) => e.userId === userId && e.memberId === id && e.status === "active"
    );
    if (hasActive) {
      throw new Error(
        "Cannot delete a member who has active household transactions. Reassign or delete their entries first."
      );
    }
    inMemoryHouseholdMembers.splice(idx, 1);
  },

  getHouseholdEntries: async (
    explicitUserId?: string,
    options?: { includeReversed?: boolean }
  ): Promise<HouseholdEntryRecord[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];

    const includeReversed = Boolean(options?.includeReversed);

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const [memberRows, catRows, entryRows] = await Promise.all([
        db
          .select()
          .from(householdMembers)
          .where(eq(householdMembers.userId, dbUserId)),
        db.select().from(categories).where(eq(categories.userId, dbUserId)),
        db
          .select()
          .from(householdEntries)
          .where(
            includeReversed
              ? eq(householdEntries.userId, dbUserId)
              : and(
                  eq(householdEntries.userId, dbUserId),
                  eq(householdEntries.status, "active")
                )
          )
          .orderBy(desc(householdEntries.date), desc(householdEntries.createdAt)),
      ]);

      const memberMap = new Map(memberRows.map((m) => [m.id, m]));
      const catMap = new Map(catRows.map((c) => [c.id, c]));

      const linkedTxIds = entryRows
        .map((e) => e.linkedTransactionId)
        .filter((id): id is string => Boolean(id));
      const linkedAccountMap = new Map<string, string>();

      if (linkedTxIds.length > 0) {
        const txRows = await db
          .select({ id: transactions.id, accountId: transactions.accountId })
          .from(transactions)
          .where(inArray(transactions.id, linkedTxIds));
        const accIds = Array.from(new Set(txRows.map((t) => t.accountId)));
        const accRows =
          accIds.length > 0
            ? await db
                .select({ id: accounts.id, name: accounts.name })
                .from(accounts)
                .where(inArray(accounts.id, accIds))
            : [];
        const accNameMap = new Map(accRows.map((a) => [a.id, a.name]));
        for (const t of txRows) {
          linkedAccountMap.set(t.id, accNameMap.get(t.accountId) || "Account");
        }
      }

      return entryRows.map((e) => {
        const member = memberMap.get(e.memberId);
        const recipient = e.recipientMemberId
          ? memberMap.get(e.recipientMemberId)
          : undefined;
        const cat = e.categoryId ? catMap.get(e.categoryId) : undefined;
        const catName =
          cat?.name || e.categoryNameFallback || "Uncategorized";
        const catColor =
          cat?.color || (e.entryType === "income" ? "#10b981" : "#64748b");
        return {
          id: e.id,
          userId: e.userId,
          memberId: e.memberId,
          memberName: member?.name || "Member",
          memberColor: member?.color || "#6366f1",
          recipientMemberId: e.recipientMemberId,
          recipientMemberName: recipient?.name || null,
          categoryId: e.categoryId,
          categoryNameFallback: e.categoryNameFallback,
          categoryName: catName,
          categoryColor: catColor,
          linkedTransactionId: e.linkedTransactionId,
          linkedAccountName: e.linkedTransactionId
            ? linkedAccountMap.get(e.linkedTransactionId) || null
            : null,
          entryType: e.entryType as HouseholdEntryType,
          amount: e.amount,
          date: e.date,
          description: e.description,
          notes: e.notes,
          status: e.status as "active" | "reversed",
          createdAt: e.createdAt.toISOString(),
          updatedAt: e.updatedAt.toISOString(),
        };
      });
    }

    const memberMap = new Map(
      inMemoryHouseholdMembers
        .filter((m) => m.userId === userId)
        .map((m) => [m.id, m])
    );
    const catMap = new Map(
      inMemoryCategories
        .filter((c) => c.userId === userId)
        .map((c) => [c.id, c])
    );

    return inMemoryHouseholdEntries
      .filter((e) => e.userId === userId && (includeReversed || e.status === "active"))
      .sort((a, b) =>
        a.date !== b.date
          ? b.date.localeCompare(a.date)
          : b.createdAt.localeCompare(a.createdAt)
      )
      .map((e) => {
        const member = memberMap.get(e.memberId);
        const recipient = e.recipientMemberId
          ? memberMap.get(e.recipientMemberId)
          : undefined;
        const cat = e.categoryId ? catMap.get(e.categoryId) : undefined;
        return {
          ...e,
          memberName: member?.name || e.memberName || "Member",
          memberColor: member?.color || e.memberColor || "#6366f1",
          recipientMemberName: recipient?.name || e.recipientMemberName || null,
          categoryName:
            cat?.name || e.categoryNameFallback || e.categoryName || "Uncategorized",
          categoryColor:
            cat?.color ||
            e.categoryColor ||
            (e.entryType === "income" ? "#10b981" : "#64748b"),
        };
      });
  },

  getHouseholdLinksByTransactionIds: async (
    transactionIds: string[],
    explicitUserId?: string
  ): Promise<Record<string, HouseholdTransactionLinkSummary>> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId || transactionIds.length === 0) return {};

    const result: Record<string, HouseholdTransactionLinkSummary> = {};

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbTxIds = transactionIds.map((id) => toUuid(id));
      const [rows, members] = await Promise.all([
        db
          .select()
          .from(householdEntries)
          .where(
            and(
              eq(householdEntries.userId, dbUserId),
              eq(householdEntries.status, "active"),
              inArray(householdEntries.linkedTransactionId, dbTxIds)
            )
          ),
        db
          .select()
          .from(householdMembers)
          .where(eq(householdMembers.userId, dbUserId)),
      ]);
      const memberMap = new Map(members.map((m) => [m.id, m.name]));
      for (const r of rows) {
        if (!r.linkedTransactionId) continue;
        result[r.linkedTransactionId] = {
          entryId: r.id,
          transactionId: r.linkedTransactionId,
          memberId: r.memberId,
          memberName: memberMap.get(r.memberId) || "Member",
          entryType: r.entryType as HouseholdEntryType,
          recipientMemberId: r.recipientMemberId,
          amount: r.amount,
        };
      }
      return result;
    }

    const txIdSet = new Set(transactionIds);
    const memberMap = new Map(
      inMemoryHouseholdMembers
        .filter((m) => m.userId === userId)
        .map((m) => [m.id, m.name])
    );
    for (const e of inMemoryHouseholdEntries) {
      if (
        e.userId === userId &&
        e.status === "active" &&
        e.linkedTransactionId &&
        txIdSet.has(e.linkedTransactionId)
      ) {
        result[e.linkedTransactionId] = {
          entryId: e.id,
          transactionId: e.linkedTransactionId,
          memberId: e.memberId,
          memberName: memberMap.get(e.memberId) || e.memberName || "Member",
          entryType: e.entryType,
          recipientMemberId: e.recipientMemberId,
          amount: e.amount,
        };
      }
    }
    return result;
  },

  addHouseholdEntry: async (
    input: {
      memberId: string;
      recipientMemberId?: string | null;
      categoryId?: string | null;
      categoryNameFallback?: string | null;
      linkedTransactionId?: string | null;
      entryType: HouseholdEntryType;
      amount: number;
      date: string;
      description: string;
      notes?: string | null;
    },
    explicitUserId?: string
  ): Promise<HouseholdEntryRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");
    if (!Number.isFinite(input.amount) || input.amount === 0) {
      throw new Error("Amount must be a non-zero number.");
    }
    const trimmedDesc = input.description.trim();
    if (!trimmedDesc) throw new Error("Description is required.");

    const signedAmount = normalizeSignedAmount(input.entryType, input.amount).toFixed(2);
    const id = crypto.randomUUID();

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const now = new Date();
      await db.insert(householdEntries).values({
        id,
        userId: dbUserId,
        memberId: toUuid(input.memberId),
        recipientMemberId: input.recipientMemberId
          ? toUuid(input.recipientMemberId)
          : null,
        categoryId: input.categoryId ? toUuid(input.categoryId) : null,
        categoryNameFallback: input.categoryNameFallback?.trim() || null,
        linkedTransactionId: input.linkedTransactionId
          ? toUuid(input.linkedTransactionId)
          : null,
        entryType: input.entryType,
        amount: signedAmount,
        date: input.date,
        description: trimmedDesc,
        notes: input.notes?.trim() || null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const all = await householdRepo.getHouseholdEntries(userId);
      return all.find((e) => e.id === id)!;
    }

    const member = inMemoryHouseholdMembers.find(
      (m) => m.id === input.memberId && m.userId === userId
    );
    const recipient = input.recipientMemberId
      ? inMemoryHouseholdMembers.find(
          (m) => m.id === input.recipientMemberId && m.userId === userId
        )
      : undefined;
    const cat = input.categoryId
      ? inMemoryCategories.find(
          (c) => c.id === input.categoryId && c.userId === userId
        )
      : undefined;
    const accName = input.linkedTransactionId
      ? inMemoryAccounts.find((a) => a.userId === userId)?.name || null
      : null;

    const nowIso = new Date().toISOString();
    const record: HouseholdEntryRecord = {
      id,
      userId,
      memberId: input.memberId,
      memberName: member?.name || "Member",
      memberColor: member?.color || "#6366f1",
      recipientMemberId: input.recipientMemberId || null,
      recipientMemberName: recipient?.name || null,
      categoryId: input.categoryId || null,
      categoryNameFallback: input.categoryNameFallback?.trim() || cat?.name || null,
      categoryName: cat?.name || input.categoryNameFallback?.trim() || "Uncategorized",
      categoryColor:
        cat?.color || (input.entryType === "income" ? "#10b981" : "#64748b"),
      linkedTransactionId: input.linkedTransactionId || null,
      linkedAccountName: accName,
      entryType: input.entryType,
      amount: signedAmount,
      date: input.date,
      description: trimmedDesc,
      notes: input.notes?.trim() || null,
      status: "active",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    inMemoryHouseholdEntries.unshift(record);
    return record;
  },

  updateHouseholdEntry: async (
    id: string,
    patch: {
      memberId?: string;
      recipientMemberId?: string | null;
      categoryId?: string | null;
      categoryNameFallback?: string | null;
      linkedTransactionId?: string | null;
      entryType?: HouseholdEntryType;
      amount?: number;
      date?: string;
      description?: string;
      notes?: string | null;
    },
    explicitUserId?: string
  ): Promise<HouseholdEntryRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbId = toUuid(id);
      const rows = await db
        .select()
        .from(householdEntries)
        .where(
          and(eq(householdEntries.id, dbId), eq(householdEntries.userId, dbUserId))
        )
        .limit(1);
      if (rows.length === 0) throw new Error("Household entry not found.");
      const existing = rows[0];
      const nextType = (patch.entryType ?? existing.entryType) as HouseholdEntryType;
      const nextAmt =
        patch.amount !== undefined
          ? normalizeSignedAmount(nextType, patch.amount).toFixed(2)
          : normalizeSignedAmount(nextType, parseFloat(existing.amount) || 0).toFixed(2);
      const nextDesc =
        patch.description !== undefined
          ? patch.description.trim()
          : existing.description;
      if (!nextDesc) throw new Error("Description cannot be empty.");

      await db
        .update(householdEntries)
        .set({
          memberId: patch.memberId ? toUuid(patch.memberId) : existing.memberId,
          recipientMemberId:
            patch.recipientMemberId !== undefined
              ? patch.recipientMemberId
                ? toUuid(patch.recipientMemberId)
                : null
              : existing.recipientMemberId,
          categoryId:
            patch.categoryId !== undefined
              ? patch.categoryId
                ? toUuid(patch.categoryId)
                : null
              : existing.categoryId,
          categoryNameFallback:
            patch.categoryNameFallback !== undefined
              ? patch.categoryNameFallback
              : existing.categoryNameFallback,
          linkedTransactionId:
            patch.linkedTransactionId !== undefined
              ? patch.linkedTransactionId
                ? toUuid(patch.linkedTransactionId)
                : null
              : existing.linkedTransactionId,
          entryType: nextType,
          amount: nextAmt,
          date: patch.date ?? existing.date,
          description: nextDesc,
          notes: patch.notes !== undefined ? patch.notes?.trim() || null : existing.notes,
          updatedAt: new Date(),
        })
        .where(eq(householdEntries.id, dbId));

      const all = await householdRepo.getHouseholdEntries(userId);
      return all.find((e) => e.id === dbId)!;
    }

    const entry = inMemoryHouseholdEntries.find(
      (e) => e.id === id && e.userId === userId
    );
    if (!entry) throw new Error("Household entry not found.");
    const nextType = patch.entryType ?? entry.entryType;
    entry.entryType = nextType;
    if (patch.amount !== undefined) {
      entry.amount = normalizeSignedAmount(nextType, patch.amount).toFixed(2);
    } else {
      entry.amount = normalizeSignedAmount(
        nextType,
        parseFloat(entry.amount) || 0
      ).toFixed(2);
    }
    if (patch.memberId !== undefined) entry.memberId = patch.memberId;
    if (patch.recipientMemberId !== undefined) {
      entry.recipientMemberId = patch.recipientMemberId;
    }
    if (patch.categoryId !== undefined) entry.categoryId = patch.categoryId;
    if (patch.categoryNameFallback !== undefined) {
      entry.categoryNameFallback = patch.categoryNameFallback;
    }
    if (patch.linkedTransactionId !== undefined) {
      entry.linkedTransactionId = patch.linkedTransactionId;
    }
    if (patch.date !== undefined) entry.date = patch.date;
    if (patch.description !== undefined) entry.description = patch.description.trim();
    if (patch.notes !== undefined) entry.notes = patch.notes?.trim() || null;
    entry.updatedAt = new Date().toISOString();
    const all = await householdRepo.getHouseholdEntries(userId);
    return all.find((e) => e.id === id)!;
  },

  deleteHouseholdEntry: async (
    id: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) throw new Error("Authentication required.");

    if (await isDbReady()) {
      await db
        .delete(householdEntries)
        .where(
          and(
            eq(householdEntries.id, toUuid(id)),
            eq(householdEntries.userId, toUuid(userId))
          )
        );
      return;
    }

    const idx = inMemoryHouseholdEntries.findIndex(
      (e) => e.id === id && e.userId === userId
    );
    if (idx !== -1) inMemoryHouseholdEntries.splice(idx, 1);
  },

  /**
   * Links a CoreCapital bank transaction to Household without duplicating it.
   * - If already linked, updates the existing entry in place.
   * - If `adoptEntryId` is provided, attaches `linkedTransactionId` to that unlinked entry.
   * - Automatically assigns CoreCapital sign (expense/settlement < 0, income > 0).
   */
  upsertHouseholdLinkForTransaction: async (
    params: {
      transaction: TransactionWithLedger;
      memberId?: string;
      entryType?: "auto" | "settlement";
      recipientMemberId?: string | null;
      adoptEntryId?: string | null;
      notes?: string | null;
    },
    explicitUserId?: string
  ): Promise<HouseholdEntryRecord> => {
    const userId = await resolveActiveUserId(explicitUserId ?? params.transaction.userId);
    if (!userId) throw new Error("Authentication required.");

    const members = await ensureHouseholdMembersInitialized(userId);
    const selfMember = members.find((m) => m.isSelf) || members[0];
    const otherMember = members.find((m) => m.id !== selfMember.id) || selfMember;

    const tx = params.transaction;
    const txAmt = parseFloat(tx.amount) || 0;
    const isSettlement = params.entryType === "settlement";

    let resolvedEntryType: HouseholdEntryType;
    let resolvedMemberId: string;
    let resolvedRecipientId: string | null = null;
    let signedAmount: number;

    if (isSettlement) {
      resolvedEntryType = "settlement";
      signedAmount = -Math.abs(txAmt);
      if (txAmt < 0) {
        // Outflow from user's bank account to partner
        resolvedMemberId = params.memberId || selfMember.id;
        resolvedRecipientId = params.recipientMemberId || otherMember.id;
      } else {
        // Inflow into user's bank account from partner
        resolvedMemberId = params.memberId || otherMember.id;
        resolvedRecipientId = params.recipientMemberId || selfMember.id;
      }
    } else {
      resolvedEntryType = txAmt > 0 ? "income" : "expense";
      signedAmount = txAmt;
      resolvedMemberId = params.memberId || selfMember.id;
    }

    const primaryCatId = tx.isSplit
      ? null
      : tx.ledgerEntries[0]?.categoryId || null;
    const primaryCatName = tx.isSplit
      ? `Split (${tx.ledgerEntries.length})`
      : tx.ledgerEntries[0]?.categoryName || "Uncategorized";

    const existingLinks = await householdRepo.getHouseholdLinksByTransactionIds(
      [tx.id],
      userId
    );
    const existing = existingLinks[tx.id] || existingLinks[toUuid(tx.id)];

    if (existing) {
      return householdRepo.updateHouseholdEntry(
        existing.entryId,
        {
          memberId: resolvedMemberId,
          recipientMemberId: resolvedRecipientId,
          categoryId: primaryCatId,
          categoryNameFallback: primaryCatName,
          entryType: resolvedEntryType,
          amount: signedAmount,
          date: tx.date,
          description: tx.cleanDescription,
          notes: params.notes !== undefined ? params.notes : undefined,
        },
        userId
      );
    }

    if (params.adoptEntryId) {
      return householdRepo.updateHouseholdEntry(
        params.adoptEntryId,
        {
          linkedTransactionId: tx.id,
          memberId: resolvedMemberId,
          recipientMemberId: resolvedRecipientId,
          categoryId: primaryCatId,
          categoryNameFallback: primaryCatName,
          entryType: resolvedEntryType,
          amount: signedAmount,
          date: tx.date,
          description: tx.cleanDescription,
          notes:
            params.notes !== undefined
              ? params.notes
              : `Linked to ${tx.accountName || "Bank Account"}`,
        },
        userId
      );
    }

    return householdRepo.addHouseholdEntry(
      {
        memberId: resolvedMemberId,
        recipientMemberId: resolvedRecipientId,
        categoryId: primaryCatId,
        categoryNameFallback: primaryCatName,
        linkedTransactionId: tx.id,
        entryType: resolvedEntryType,
        amount: signedAmount,
        date: tx.date,
        description: tx.cleanDescription,
        notes:
          params.notes !== undefined
            ? params.notes
            : `Linked from ${tx.accountName || "Bank Account"}`,
      },
      userId
    );
  },

  unlinkHouseholdFromTransaction: async (
    transactionId: string,
    explicitUserId?: string
  ): Promise<boolean> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return false;

    if (await isDbReady()) {
      const deleted = await db
        .delete(householdEntries)
        .where(
          and(
            eq(householdEntries.userId, toUuid(userId)),
            eq(householdEntries.linkedTransactionId, toUuid(transactionId)),
            eq(householdEntries.status, "active")
          )
        )
        .returning({ id: householdEntries.id });
      return deleted.length > 0;
    }

    const idx = inMemoryHouseholdEntries.findIndex(
      (e) =>
        e.userId === userId &&
        e.status === "active" &&
        e.linkedTransactionId &&
        (e.linkedTransactionId === transactionId ||
          toUuid(e.linkedTransactionId) === toUuid(transactionId))
    );
    if (idx === -1) return false;
    inMemoryHouseholdEntries.splice(idx, 1);
    return true;
  },

  clearHouseholdEntriesForUser: async (explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      await db.delete(householdEntries).where(eq(householdEntries.userId, dbUserId));
      await db.delete(householdMembers).where(eq(householdMembers.userId, dbUserId));
      return;
    }

    for (let i = inMemoryHouseholdEntries.length - 1; i >= 0; i--) {
      if (inMemoryHouseholdEntries[i].userId === userId) {
        inMemoryHouseholdEntries.splice(i, 1);
      }
    }
    for (let i = inMemoryHouseholdMembers.length - 1; i >= 0; i--) {
      if (inMemoryHouseholdMembers[i].userId === userId) {
        inMemoryHouseholdMembers.splice(i, 1);
      }
    }
  },
};
