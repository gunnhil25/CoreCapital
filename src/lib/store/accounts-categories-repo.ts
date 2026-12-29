import crypto from "crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  auditLogs,
  budgets,
  categories,
  classificationRules,
  ledgerEntries,
  subscriptions,
  transactions,
} from "@/db/schema";
import { formatCategoryDisplayLabel } from "../category-utils";
import { isDbReady } from "./db-lifecycle";
import {
  inMemoryAccounts,
  inMemoryAuditLogs,
  inMemoryBudgetConfigs,
  inMemoryCategories,
  inMemoryRules,
  inMemorySubscriptions,
  inMemoryTransactions,
  slugifyCategoryName,
} from "./memory";
import {
  toUuid,
  type AccountRecord,
  type CategoryRecord,
  type CategoryUsageCount,
} from "./types";
import { resolveActiveUserId } from "./users-repo";

export async function getAccounts(explicitUserId?: string): Promise<AccountRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.userId, toUuid(userId)), eq(accounts.isActive, true)))
      .orderBy(asc(accounts.name));
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      name: r.name,
      institution: r.institution,
      accountType: r.accountType,
      accountNumberLast4: r.accountNumberLast4 || "",
      currency: r.currency,
      currentBalance: r.currentBalance,
      isOffsetAccount: r.isOffsetAccount,
      interestRatePct: r.interestRatePct || "0.00",
      isActive: r.isActive,
    }));
  }
  return inMemoryAccounts
    .filter((a) => a.userId === userId && a.isActive)
    .map((a) => ({ ...a }));
}

export async function getAllAccounts(explicitUserId?: string): Promise<AccountRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, toUuid(userId)))
      .orderBy(desc(accounts.isActive), asc(accounts.name));
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      name: r.name,
      institution: r.institution,
      accountType: r.accountType,
      accountNumberLast4: r.accountNumberLast4 || "",
      currency: r.currency,
      currentBalance: r.currentBalance,
      isOffsetAccount: r.isOffsetAccount,
      interestRatePct: r.interestRatePct || "0.00",
      isActive: r.isActive,
    }));
  }
  return inMemoryAccounts
    .filter((a) => a.userId === userId)
    .sort((a, b) =>
      a.isActive !== b.isActive ? (a.isActive ? -1 : 1) : a.name.localeCompare(b.name)
    )
    .map((a) => ({ ...a }));
}

export async function getCategories(explicitUserId?: string): Promise<CategoryRecord[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(categories)
      .where(eq(categories.userId, toUuid(userId)))
      .orderBy(asc(categories.sortOrder), asc(categories.name));
    return rows.map((c) => ({
      id: c.id,
      userId: c.userId || userId,
      name: c.name,
      slug: c.slug,
      parentId: c.parentId ?? null,
      type: c.type,
      color: c.color,
      icon: c.icon,
      sortOrder: c.sortOrder ?? 0,
    }));
  }
  return inMemoryCategories
    .filter((c) => c.userId === userId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((c) => ({ ...c }));
}

export const accountsCategoriesRepo = {
  getWebhookAccounts: async (): Promise<AccountRecord[]> => {
    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(accounts)
        .where(eq(accounts.isActive, true))
        .orderBy(asc(accounts.name));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        name: r.name,
        institution: r.institution,
        accountType: r.accountType,
        accountNumberLast4: r.accountNumberLast4 || "",
        currency: r.currency,
        currentBalance: r.currentBalance,
        isOffsetAccount: r.isOffsetAccount,
        interestRatePct: r.interestRatePct || "0.00",
        isActive: r.isActive,
      }));
    }
    return inMemoryAccounts.filter((a) => a.isActive).map((a) => ({ ...a }));
  },

  getAccounts,
  getAllAccounts,
  getCategories,

  addCategory: async (
    input: {
      name: string;
      type: string;
      color: string;
      icon?: string;
      parentId?: string | null;
      sortOrder?: number;
    },
    explicitUserId?: string
  ): Promise<CategoryRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const existing = await getCategories(userId);
    const maxOrder = existing.reduce((max, c) => Math.max(max, c.sortOrder), -10);
    const newCat: CategoryRecord = {
      id: crypto.randomUUID(),
      userId,
      name: input.name.trim(),
      slug: slugifyCategoryName(input.name),
      parentId: input.parentId || null,
      type: input.type,
      color: input.color,
      icon: input.icon || "Tag",
      sortOrder: input.sortOrder ?? maxOrder + 10,
    };

    if (await isDbReady()) {
      await db.insert(categories).values({
        id: newCat.id,
        userId: toUuid(userId),
        name: newCat.name,
        slug: newCat.slug,
        parentId: newCat.parentId ? toUuid(newCat.parentId) : null,
        type: newCat.type,
        color: newCat.color,
        icon: newCat.icon,
        isSystem: false,
        sortOrder: newCat.sortOrder,
      });
    } else {
      inMemoryCategories.push(newCat);
    }

    return newCat;
  },

  updateCategory: async (
    id: string,
    input: {
      name: string;
      type: string;
      color: string;
      icon?: string;
      parentId?: string | null;
    },
    explicitUserId?: string
  ): Promise<CategoryRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const trimmedName = input.name.trim();
    const nextSlug = slugifyCategoryName(trimmedName);
    const nextParentId = input.parentId || null;

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbCatId = toUuid(id);
      const [updated] = await db
        .update(categories)
        .set({
          name: trimmedName,
          slug: nextSlug,
          type: input.type,
          color: input.color,
          icon: input.icon || "Tag",
          parentId: nextParentId ? toUuid(nextParentId) : null,
          updatedAt: new Date(),
        })
        .where(and(eq(categories.id, dbCatId), eq(categories.userId, dbUserId)))
        .returning();

      if (!updated) return null;

      if (!updated.parentId) {
        await db
          .update(categories)
          .set({ type: updated.type, updatedAt: new Date() })
          .where(and(eq(categories.parentId, dbCatId), eq(categories.userId, dbUserId)));
      }

      return {
        id: updated.id,
        userId: updated.userId || userId,
        name: updated.name,
        slug: updated.slug,
        parentId: updated.parentId ?? null,
        type: updated.type,
        color: updated.color,
        icon: updated.icon,
        sortOrder: updated.sortOrder ?? 0,
      };
    }

    const target = inMemoryCategories.find((c) => c.id === id && c.userId === userId);
    if (!target) return null;

    target.name = trimmedName;
    target.slug = nextSlug;
    target.type = input.type;
    target.color = input.color;
    target.icon = input.icon || target.icon || "Tag";
    target.parentId = nextParentId;

    if (!nextParentId) {
      for (const child of inMemoryCategories) {
        if (child.userId === userId && child.parentId === id) {
          child.type = input.type;
        }
      }
    }

    for (const b of inMemoryBudgetConfigs) {
      if (b.userId === userId && b.categoryId === id) {
        b.categoryName = trimmedName;
        b.categoryColor = input.color;
      }
    }

    return { ...target };
  },

  deleteCategory: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbCatId = toUuid(id);
      await db.transaction(async (trx) => {
        await trx
          .update(categories)
          .set({ parentId: null, updatedAt: new Date() })
          .where(and(eq(categories.parentId, dbCatId), eq(categories.userId, dbUserId)));

        await trx
          .delete(categories)
          .where(and(eq(categories.id, dbCatId), eq(categories.userId, dbUserId)));
      });
      return;
    }

    for (const c of inMemoryCategories) {
      if (c.userId === userId && c.parentId === id) {
        c.parentId = null;
      }
    }

    const catIdx = inMemoryCategories.findIndex((c) => c.id === id && c.userId === userId);
    if (catIdx !== -1) {
      inMemoryCategories.splice(catIdx, 1);
    }

    for (const tx of inMemoryTransactions) {
      if (tx.userId !== userId) continue;
      for (const le of tx.ledgerEntries) {
        if (le.categoryId === id) {
          le.categoryId = null;
          le.categoryName = "Uncategorized";
          le.categoryColor = "#64748b";
        }
      }
    }

    for (let i = inMemoryBudgetConfigs.length - 1; i >= 0; i--) {
      if (
        inMemoryBudgetConfigs[i].userId === userId &&
        inMemoryBudgetConfigs[i].categoryId === id
      ) {
        inMemoryBudgetConfigs.splice(i, 1);
      }
    }

    for (let i = inMemoryRules.length - 1; i >= 0; i--) {
      if (inMemoryRules[i].userId === userId && inMemoryRules[i].targetCategoryId === id) {
        inMemoryRules.splice(i, 1);
      }
    }
  },

  reorderCategories: async (
    orderedIds: string[],
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      await db.transaction(async (trx) => {
        for (let idx = 0; idx < orderedIds.length; idx++) {
          await trx
            .update(categories)
            .set({ sortOrder: idx * 10, updatedAt: new Date() })
            .where(
              and(eq(categories.id, toUuid(orderedIds[idx])), eq(categories.userId, dbUserId))
            );
        }
      });
      return;
    }

    const orderMap = new Map(orderedIds.map((catId, idx) => [catId, idx * 10]));
    for (const c of inMemoryCategories) {
      if (c.userId === userId && orderMap.has(c.id)) {
        c.sortOrder = orderMap.get(c.id)!;
      }
    }
  },

  getCategoryUsageCounts: async (
    explicitUserId?: string
  ): Promise<Record<string, CategoryUsageCount>> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return {};

    const counts: Record<string, CategoryUsageCount> = {};
    const ensure = (catId: string) => {
      if (!counts[catId]) {
        counts[catId] = { transactions: 0, rules: 0, budgets: 0 };
      }
      return counts[catId];
    };

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const [txEntryRows, ruleRows, budgetRows] = await Promise.all([
        db
          .select({
            categoryId: ledgerEntries.categoryId,
            transactionId: ledgerEntries.transactionId,
          })
          .from(ledgerEntries)
          .innerJoin(transactions, eq(ledgerEntries.transactionId, transactions.id))
          .where(
            and(
              eq(transactions.userId, dbUserId),
              eq(transactions.status, "posted"),
              eq(transactions.isReversal, false)
            )
          ),
        db
          .select({ targetCategoryId: classificationRules.targetCategoryId })
          .from(classificationRules)
          .where(eq(classificationRules.userId, dbUserId)),
        db
          .select({ categoryId: budgets.categoryId })
          .from(budgets)
          .where(eq(budgets.userId, dbUserId)),
      ]);

      const txSetByCat = new Map<string, Set<string>>();
      for (const row of txEntryRows) {
        if (!row.categoryId) continue;
        let set = txSetByCat.get(row.categoryId);
        if (!set) {
          set = new Set<string>();
          txSetByCat.set(row.categoryId, set);
        }
        set.add(row.transactionId);
      }
      for (const [catId, set] of txSetByCat.entries()) {
        ensure(catId).transactions = set.size;
      }
      for (const r of ruleRows) {
        ensure(r.targetCategoryId).rules += 1;
      }
      for (const b of budgetRows) {
        ensure(b.categoryId).budgets += 1;
      }
      return counts;
    }

    const txSetByCat = new Map<string, Set<string>>();
    for (const tx of inMemoryTransactions) {
      if (tx.userId !== userId || tx.status !== "posted" || tx.isReversal) continue;
      for (const le of tx.ledgerEntries) {
        if (!le.categoryId) continue;
        let set = txSetByCat.get(le.categoryId);
        if (!set) {
          set = new Set<string>();
          txSetByCat.set(le.categoryId, set);
        }
        set.add(tx.id);
      }
    }
    for (const [catId, set] of txSetByCat.entries()) {
      ensure(catId).transactions = set.size;
    }
    for (const r of inMemoryRules) {
      if (r.userId === userId) {
        ensure(r.targetCategoryId).rules += 1;
      }
    }
    for (const b of inMemoryBudgetConfigs) {
      if (b.userId === userId) {
        ensure(b.categoryId).budgets += 1;
      }
    }

    return counts;
  },

  mergeCategory: async (
    sourceId: string,
    targetId: string,
    explicitUserId?: string
  ): Promise<{
    reassignedEntries: number;
    reassignedRules: number;
    reassignedSubscriptions: number;
    movedSubcategories: number;
  }> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    if (!sourceId || !targetId || sourceId === targetId || toUuid(sourceId) === toUuid(targetId)) {
      throw new Error("Cannot merge a category into itself.");
    }

    const userCats = await getCategories(userId);
    const source = userCats.find(
      (c) => c.id === sourceId || toUuid(c.id) === toUuid(sourceId)
    );
    const target = userCats.find(
      (c) => c.id === targetId || toUuid(c.id) === toUuid(targetId)
    );
    if (!source || !target) {
      throw new Error("Both source and replacement categories must exist.");
    }
    if (source.type !== target.type) {
      throw new Error("Categories can only be merged with another category of the same type.");
    }

    const targetWasChildOfSource =
      Boolean(target.parentId) && toUuid(target.parentId!) === toUuid(source.id);
    const childrenOfSource = userCats.filter(
      (c) =>
        c.parentId &&
        toUuid(c.parentId) === toUuid(source.id) &&
        toUuid(c.id) !== toUuid(target.id)
    );
    const nextParentForChildren: string | null = targetWasChildOfSource
      ? target.id
      : target.parentId
      ? target.parentId
      : target.id;

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbSourceId = toUuid(source.id);
      const dbTargetId = toUuid(target.id);

      return db.transaction(async (trx) => {
        const userTxRows = await trx
          .select({ id: transactions.id })
          .from(transactions)
          .where(eq(transactions.userId, dbUserId));
        const userTxIds = userTxRows.map((t) => t.id);

        let reassignedEntries = 0;
        if (userTxIds.length > 0) {
          const updatedEntries = await trx
            .update(ledgerEntries)
            .set({ categoryId: dbTargetId })
            .where(
              and(
                eq(ledgerEntries.categoryId, dbSourceId),
                inArray(ledgerEntries.transactionId, userTxIds)
              )
            )
            .returning({ id: ledgerEntries.id });
          reassignedEntries = updatedEntries.length;
        }

        const updatedRules = await trx
          .update(classificationRules)
          .set({ targetCategoryId: dbTargetId, updatedAt: new Date() })
          .where(
            and(
              eq(classificationRules.userId, dbUserId),
              eq(classificationRules.targetCategoryId, dbSourceId)
            )
          )
          .returning({ id: classificationRules.id });

        const updatedSubs = await trx
          .update(subscriptions)
          .set({ categoryId: dbTargetId, updatedAt: new Date() })
          .where(
            and(
              eq(subscriptions.userId, dbUserId),
              eq(subscriptions.categoryId, dbSourceId)
            )
          )
          .returning({ id: subscriptions.id });

        const relatedBudgets = await trx
          .select()
          .from(budgets)
          .where(
            and(
              eq(budgets.userId, dbUserId),
              inArray(budgets.categoryId, [dbSourceId, dbTargetId])
            )
          );
        const targetBudget = relatedBudgets.find((b) => b.categoryId === dbTargetId);
        const sourceBudget = relatedBudgets.find((b) => b.categoryId === dbSourceId);
        if (sourceBudget) {
          if (targetBudget) {
            await trx.delete(budgets).where(eq(budgets.id, sourceBudget.id));
          } else {
            await trx
              .update(budgets)
              .set({ categoryId: dbTargetId, updatedAt: new Date() })
              .where(eq(budgets.id, sourceBudget.id));
          }
        }

        if (targetWasChildOfSource) {
          await trx
            .update(categories)
            .set({ parentId: null, updatedAt: new Date() })
            .where(and(eq(categories.id, dbTargetId), eq(categories.userId, dbUserId)));
        }

        let movedSubcategories = 0;
        if (childrenOfSource.length > 0 && nextParentForChildren) {
          const updatedChildren = await trx
            .update(categories)
            .set({
              parentId: toUuid(nextParentForChildren),
              type: target.type,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(categories.userId, dbUserId),
                eq(categories.parentId, dbSourceId),
                inArray(
                  categories.id,
                  childrenOfSource.map((c) => toUuid(c.id))
                )
              )
            )
            .returning({ id: categories.id });
          movedSubcategories = updatedChildren.length;
        }

        await trx
          .delete(categories)
          .where(and(eq(categories.id, dbSourceId), eq(categories.userId, dbUserId)));

        await trx.insert(auditLogs).values({
          id: crypto.randomUUID(),
          userId: dbUserId,
          entityType: "category",
          entityId: dbTargetId,
          action: "MERGE",
          previousState: { sourceCategoryId: source.id, sourceCategoryName: source.name },
          newState: { targetCategoryId: target.id, targetCategoryName: target.name },
          reason: `Merged category "${source.name}" into "${target.name}"`,
        });

        return {
          reassignedEntries,
          reassignedRules: updatedRules.length,
          reassignedSubscriptions: updatedSubs.length,
          movedSubcategories,
        };
      });
    }

    const targetObj = inMemoryCategories.find(
      (c) => c.userId === userId && c.id === target.id
    )!;
    if (targetWasChildOfSource) {
      targetObj.parentId = null;
    }

    let movedSubcategories = 0;
    for (const c of inMemoryCategories) {
      if (c.userId === userId && c.parentId === source.id && c.id !== target.id) {
        c.parentId = nextParentForChildren;
        c.type = target.type;
        movedSubcategories += 1;
      }
    }

    const userCatListAfterPromote = inMemoryCategories.filter((c) => c.userId === userId);
    const targetDisplayName = formatCategoryDisplayLabel(
      target.id,
      userCatListAfterPromote
    );

    let reassignedEntries = 0;
    for (const tx of inMemoryTransactions) {
      if (tx.userId !== userId) continue;
      for (const le of tx.ledgerEntries) {
        if (le.categoryId === source.id) {
          le.categoryId = target.id;
          le.categoryName = targetDisplayName;
          le.categoryColor = target.color;
          reassignedEntries += 1;
        }
      }
    }

    let reassignedRules = 0;
    for (const r of inMemoryRules) {
      if (r.userId === userId && r.targetCategoryId === source.id) {
        r.targetCategoryId = target.id;
        reassignedRules += 1;
      }
    }

    let reassignedSubscriptions = 0;
    for (const s of inMemorySubscriptions) {
      if (s.userId === userId && s.categoryId === source.id) {
        s.categoryId = target.id;
        s.categoryName = target.name;
        s.categoryColor = target.color;
        reassignedSubscriptions += 1;
      }
    }

    const targetBudgetIdx = inMemoryBudgetConfigs.findIndex(
      (b) => b.userId === userId && toUuid(b.categoryId) === toUuid(target.id)
    );
    const sourceBudgetIdx = inMemoryBudgetConfigs.findIndex(
      (b) => b.userId === userId && toUuid(b.categoryId) === toUuid(source.id)
    );
    if (sourceBudgetIdx !== -1) {
      if (targetBudgetIdx !== -1) {
        inMemoryBudgetConfigs.splice(sourceBudgetIdx, 1);
      } else {
        const sb = inMemoryBudgetConfigs[sourceBudgetIdx];
        sb.categoryId = target.id;
        sb.categoryName = target.name;
        sb.categorySlug = target.slug;
        sb.categoryColor = target.color;
      }
    }

    const srcIdx = inMemoryCategories.findIndex(
      (c) => c.userId === userId && c.id === source.id
    );
    if (srcIdx !== -1) {
      inMemoryCategories.splice(srcIdx, 1);
    }

    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId,
      entityType: "category",
      entityId: target.id,
      action: "MERGE",
      reason: `Merged category "${source.name}" into "${target.name}"`,
      timestamp: new Date().toISOString(),
    });

    return {
      reassignedEntries,
      reassignedRules,
      reassignedSubscriptions,
      movedSubcategories,
    };
  },

  moveCategoryAndReorder: async (
    params: {
      categoryId: string;
      targetParentId?: string | null;
      orderedIds: string[];
    },
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const userCats = await getCategories(userId);
    const cat = userCats.find(
      (c) => c.id === params.categoryId || toUuid(c.id) === toUuid(params.categoryId)
    );
    if (!cat) {
      throw new Error("Category not found.");
    }

    if (params.targetParentId !== undefined && params.targetParentId !== null) {
      if (
        params.targetParentId === cat.id ||
        toUuid(params.targetParentId) === toUuid(cat.id)
      ) {
        throw new Error("A category cannot be its own parent.");
      }
      const hasChildren = userCats.some(
        (c) => c.parentId && toUuid(c.parentId) === toUuid(cat.id)
      );
      if (hasChildren) {
        throw new Error(
          "Cannot nest a category that already contains sub-categories."
        );
      }
      const parent = userCats.find(
        (c) =>
          c.id === params.targetParentId ||
          toUuid(c.id) === toUuid(params.targetParentId!)
      );
      if (!parent) {
        throw new Error("Target parent category was not found.");
      }
      if (parent.parentId) {
        throw new Error(
          "Sub-categories can only be nested 2 levels deep under a top-level category."
        );
      }
      if (parent.type !== cat.type) {
        throw new Error(
          "Sub-category must belong to a parent category of the same type."
        );
      }
    }

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbCatId = toUuid(cat.id);
      await db.transaction(async (trx) => {
        if (params.targetParentId !== undefined) {
          await trx
            .update(categories)
            .set({
              parentId: params.targetParentId ? toUuid(params.targetParentId) : null,
              updatedAt: new Date(),
            })
            .where(and(eq(categories.id, dbCatId), eq(categories.userId, dbUserId)));
        }

        for (let idx = 0; idx < params.orderedIds.length; idx++) {
          await trx
            .update(categories)
            .set({ sortOrder: idx * 10, updatedAt: new Date() })
            .where(
              and(
                eq(categories.id, toUuid(params.orderedIds[idx])),
                eq(categories.userId, dbUserId)
              )
            );
        }
      });
      return;
    }

    if (params.targetParentId !== undefined) {
      const targetObj = inMemoryCategories.find(
        (c) => c.userId === userId && c.id === cat.id
      );
      if (targetObj) {
        const resolvedParent = params.targetParentId
          ? userCats.find(
              (c) =>
                c.id === params.targetParentId ||
                toUuid(c.id) === toUuid(params.targetParentId!)
            )
          : null;
        targetObj.parentId = resolvedParent ? resolvedParent.id : null;
      }
    }

    const orderMap = new Map(params.orderedIds.map((catId, idx) => [catId, idx * 10]));
    for (const c of inMemoryCategories) {
      if (c.userId === userId && orderMap.has(c.id)) {
        c.sortOrder = orderMap.get(c.id)!;
      }
    }
  },

  addAccount: async (
    input: {
      name: string;
      institution: string;
      accountType: string;
      accountNumberLast4?: string;
      currency: string;
      currentBalance: number;
      isOffsetAccount?: boolean;
      interestRatePct?: number;
    },
    explicitUserId?: string
  ): Promise<AccountRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const newAcc: AccountRecord = {
      id: crypto.randomUUID(),
      userId,
      name: input.name.trim(),
      institution: input.institution.trim(),
      accountType: input.accountType,
      accountNumberLast4: (input.accountNumberLast4 || "").trim().slice(0, 4),
      currency: (input.currency || "AUD").toUpperCase(),
      currentBalance: (Math.round(input.currentBalance * 100) / 100).toFixed(2),
      isOffsetAccount: Boolean(input.isOffsetAccount || input.accountType === "offset"),
      interestRatePct: (Math.round((input.interestRatePct ?? 0) * 100) / 100).toFixed(2),
      isActive: true,
    };

    if (await isDbReady()) {
      await db.insert(accounts).values({
        id: newAcc.id,
        userId: toUuid(userId),
        name: newAcc.name,
        institution: newAcc.institution,
        accountType: newAcc.accountType,
        accountNumberLast4: newAcc.accountNumberLast4 || null,
        currency: newAcc.currency,
        currentBalance: newAcc.currentBalance,
        isOffsetAccount: newAcc.isOffsetAccount,
        interestRatePct: newAcc.interestRatePct,
        isActive: true,
      });
    } else {
      inMemoryAccounts.push(newAcc);
    }

    return newAcc;
  },

  updateAccount: async (
    id: string,
    input: {
      name: string;
      institution: string;
      accountType: string;
      accountNumberLast4?: string;
      currency: string;
      currentBalance: number;
      isOffsetAccount?: boolean;
      interestRatePct?: number;
    },
    explicitUserId?: string
  ): Promise<AccountRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const trimmedName = input.name.trim();
    const trimmedInst = input.institution.trim();
    const last4 = (input.accountNumberLast4 || "").trim().slice(0, 4);
    const currency = (input.currency || "AUD").toUpperCase();
    const balanceStr = (Math.round(input.currentBalance * 100) / 100).toFixed(2);
    const isOffset = Boolean(input.isOffsetAccount || input.accountType === "offset");
    const rateStr = (Math.round((input.interestRatePct ?? 0) * 100) / 100).toFixed(2);

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const dbAccId = toUuid(id);
      const [existing] = await db
        .select({ currentBalance: accounts.currentBalance })
        .from(accounts)
        .where(and(eq(accounts.id, dbAccId), eq(accounts.userId, dbUserId)))
        .limit(1);
      if (!existing) return null;

      const [updated] = await db
        .update(accounts)
        .set({
          name: trimmedName,
          institution: trimmedInst,
          accountType: input.accountType,
          accountNumberLast4: last4 || null,
          currency,
          currentBalance: balanceStr,
          isOffsetAccount: isOffset,
          interestRatePct: rateStr,
          updatedAt: new Date(),
        })
        .where(and(eq(accounts.id, dbAccId), eq(accounts.userId, dbUserId)))
        .returning();

      if (!updated) return null;

      if (existing.currentBalance !== balanceStr) {
        await db.insert(auditLogs).values({
          id: crypto.randomUUID(),
          userId: dbUserId,
          entityType: "account",
          entityId: dbAccId,
          action: "UPDATE_METADATA",
          previousState: { currentBalance: existing.currentBalance },
          newState: { currentBalance: balanceStr },
          reason: `Manual balance adjustment on "${trimmedName}" (${existing.currentBalance} → ${balanceStr})`,
        });
      }

      return {
        id: updated.id,
        userId: updated.userId,
        name: updated.name,
        institution: updated.institution,
        accountType: updated.accountType,
        accountNumberLast4: updated.accountNumberLast4 || "",
        currency: updated.currency,
        currentBalance: updated.currentBalance,
        isOffsetAccount: updated.isOffsetAccount,
        interestRatePct: updated.interestRatePct || "0.00",
        isActive: updated.isActive,
      };
    }

    const acc = inMemoryAccounts.find((a) => a.id === id && a.userId === userId);
    if (!acc) return null;
    const prevBalance = acc.currentBalance;

    acc.name = trimmedName;
    acc.institution = trimmedInst;
    acc.accountType = input.accountType;
    acc.accountNumberLast4 = last4;
    acc.currency = currency;
    acc.currentBalance = balanceStr;
    acc.isOffsetAccount = isOffset;
    acc.interestRatePct = rateStr;

    if (prevBalance !== balanceStr) {
      inMemoryAuditLogs.unshift({
        id: crypto.randomUUID(),
        userId,
        entityType: "account",
        entityId: acc.id,
        action: "UPDATE_METADATA",
        reason: `Manual balance adjustment on "${trimmedName}" (${prevBalance} → ${balanceStr})`,
        timestamp: new Date().toISOString(),
      });
    }

    for (const tx of inMemoryTransactions) {
      if (tx.userId === userId && tx.accountId === id) {
        tx.accountName = trimmedName;
      }
    }

    return { ...acc };
  },

  toggleAccountActive: async (
    id: string,
    isActive: boolean,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      await db
        .update(accounts)
        .set({ isActive, updatedAt: new Date() })
        .where(and(eq(accounts.id, toUuid(id)), eq(accounts.userId, toUuid(userId))));
      return;
    }

    const acc = inMemoryAccounts.find((a) => a.id === id && a.userId === userId);
    if (acc) {
      acc.isActive = isActive;
    }
  },

  getAccountTransactionCounts: async (
    explicitUserId?: string
  ): Promise<Record<string, number>> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return {};

    const counts: Record<string, number> = {};
    if (await isDbReady()) {
      const rows = await db
        .select({
          accountId: transactions.accountId,
          count: sql<number>`count(*)::int`,
        })
        .from(transactions)
        .where(eq(transactions.userId, toUuid(userId)))
        .groupBy(transactions.accountId);
      for (const r of rows) {
        counts[r.accountId] = r.count;
      }
      return counts;
    }

    for (const tx of inMemoryTransactions) {
      if (tx.userId === userId) {
        counts[tx.accountId] = (counts[tx.accountId] || 0) + 1;
      }
    }
    return counts;
  },

  deleteAccount: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const counts = await accountsCategoriesRepo.getAccountTransactionCounts(userId);
    if ((counts[id] || counts[toUuid(id)] || 0) > 0) {
      throw new Error(
        "Cannot delete an account with ledger transactions. Archive the account instead to preserve ledger integrity."
      );
    }

    if (await isDbReady()) {
      await db
        .delete(accounts)
        .where(and(eq(accounts.id, toUuid(id)), eq(accounts.userId, toUuid(userId))));
      return;
    }

    const idx = inMemoryAccounts.findIndex((a) => a.id === id && a.userId === userId);
    if (idx !== -1) {
      inMemoryAccounts.splice(idx, 1);
    }
  },
};
