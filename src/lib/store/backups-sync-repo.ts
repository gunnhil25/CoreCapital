import crypto from "crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  auditLogs,
  budgets,
  cashFlowScheduledItems,
  categories,
  classificationRules,
  fhssContributions,
  householdEntries,
  householdMembers,
  ledgerEntries,
  subscriptions,
  transactions,
  users,
} from "@/db/schema";
import { isAtoDeductionCategory } from "../australian-tax";
import {
  getDefaultCloudBackupConfig,
  type CloudBackupConfig,
  type CoreCapitalBackupPayload,
  type OfflineSyncMutation,
} from "../backup-engine";
import { formatCategoryDisplayLabel } from "../category-utils";
import { computeDeduplicationHash } from "../csv-engine";
import { getAllAccounts, getCategories } from "./accounts-categories-repo";
import {
  getCashFlowScheduledItems,
  getFhssContributions,
  getPropertyGoalConfig,
  getRawBudgetConfigs,
  getSubscriptions,
  savePropertyGoalConfig,
} from "./budgets-planning-repo";
import { isDbReady } from "./db-lifecycle";
import { addTransaction, getTransactions } from "./ledger-repo";
import {
  applyInMemoryAccountBalanceDelta,
  clampBudgetThreshold,
  inMemoryAccounts,
  inMemoryAuditLogs,
  inMemoryBudgetConfigs,
  inMemoryCashFlowItems,
  inMemoryCategories,
  inMemoryFhssContributions,
  inMemoryGoalConfigs,
  inMemoryHouseholdEntries,
  inMemoryHouseholdMembers,
  inMemoryRules,
  inMemorySubscriptions,
  inMemoryTaxAssets,
  inMemoryTaxProfiles,
  inMemoryTransactions,
  inMemoryUsers,
  wipeDbUserWorkspace,
  wipeInMemoryUserWorkspace,
} from "./memory";
import { rulesRepo } from "./rules-repo";
import { taxRepo } from "./tax-repo";
import { householdRepo } from "./household-repo";
import { toUuid, type TransactionWithLedger } from "./types";
import { getUserById, resolveActiveUserId } from "./users-repo";

export const backupsSyncRepo = {
  getCloudBackupConfig: async (explicitUserId?: string): Promise<CloudBackupConfig> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return getDefaultCloudBackupConfig();
    const user = await getUserById(userId);
    return { ...getDefaultCloudBackupConfig(), ...(user?.cloudConfig || {}) };
  },

  updateCloudBackupConfig: async (
    patch: Partial<CloudBackupConfig>,
    explicitUserId?: string
  ): Promise<CloudBackupConfig> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    const existing = await backupsSyncRepo.getCloudBackupConfig(userId);
    const merged: CloudBackupConfig = {
      ...existing,
      ...patch,
    };

    if (await isDbReady()) {
      await db
        .update(users)
        .set({
          cloudConfig: merged as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(eq(users.id, toUuid(userId)));
      return merged;
    }

    const memUser = inMemoryUsers.find((u) => u.id === userId);
    if (memUser) {
      memUser.cloudConfig = merged;
      memUser.updatedAt = new Date().toISOString();
    }
    return merged;
  },

  exportBackupPayload: async (explicitUserId?: string): Promise<CoreCapitalBackupPayload> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const [
      user,
      allAccounts,
      allCategories,
      allRules,
      allTransactions,
      rawBudgets,
      allSubscriptions,
      allCashFlowItems,
      propertyGoal,
      allFhss,
      allTaxProfiles,
      allTaxAssets,
      allHouseholdMembers,
      allHouseholdEntries,
    ] = await Promise.all([
      getUserById(userId),
      getAllAccounts(userId),
      getCategories(userId),
      rulesRepo.getRules(userId),
      getTransactions(undefined, userId),
      getRawBudgetConfigs(userId),
      getSubscriptions(userId),
      getCashFlowScheduledItems(userId),
      getPropertyGoalConfig(userId),
      getFhssContributions(userId),
      taxRepo.getAllTaxProfiles(userId),
      taxRepo.getTaxAssets(userId),
      householdRepo.getHouseholdMembers(userId),
      householdRepo.getHouseholdEntries(userId, { includeReversed: true }),
    ]);

    return {
      schemaVersion: "corecapital-v1",
      exportedAt: new Date().toISOString(),
      baseCurrency: user?.baseCurrency || "AUD",
      accounts: allAccounts,
      categories: allCategories,
      rules: allRules,
      transactions: allTransactions,
      budgets: rawBudgets,
      subscriptions: allSubscriptions,
      cashFlowItems: allCashFlowItems,
      propertyGoal,
      fhssContributions: allFhss,
      taxProfiles: allTaxProfiles,
      taxAssets: allTaxAssets,
      householdMembers: allHouseholdMembers,
      householdEntries: allHouseholdEntries,
    };
  },

  importBackupPayload: async (
    payload: CoreCapitalBackupPayload,
    mode: "replace" | "merge" = "replace",
    explicitUserId?: string
  ): Promise<{
    importedAccounts: number;
    importedCategories: number;
    importedTransactions: number;
  }> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const sortedCategories = [
      ...payload.categories.filter((c) => !c.parentId),
      ...payload.categories.filter((c) => Boolean(c.parentId)),
    ];

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      let importedAccounts = 0;
      let importedCategories = 0;
      let importedTransactions = 0;

      if (mode === "replace") {
        await wipeDbUserWorkspace(userId);
      }

      const existingAccounts = mode === "merge" ? await getAllAccounts(userId) : [];
      const existingAccountIds = new Set(existingAccounts.map((a) => toUuid(a.id)));

      const existingCategories = mode === "merge" ? await getCategories(userId) : [];
      const existingCategoryIds = new Set(existingCategories.map((c) => toUuid(c.id)));
      const existingCategorySlugMap = new Map(
        existingCategories.map((c) => [`${c.type}:${c.slug}`, toUuid(c.id)])
      );

      const categoryIdRemap = new Map<string, string>();

      for (const c of sortedCategories) {
        const dbCatId = toUuid(c.id);
        const slugKey = `${c.type}:${c.slug}`;
        if (mode === "merge") {
          if (existingCategoryIds.has(dbCatId)) {
            categoryIdRemap.set(dbCatId, dbCatId);
            continue;
          }
          const slugMatch = existingCategorySlugMap.get(slugKey);
          if (slugMatch) {
            categoryIdRemap.set(dbCatId, slugMatch);
            continue;
          }
        }
        await db
          .insert(categories)
          .values({
            id: dbCatId,
            userId: dbUserId,
            name: c.name,
            slug: c.slug,
            parentId: c.parentId
              ? categoryIdRemap.get(toUuid(c.parentId)) || toUuid(c.parentId)
              : null,
            type: c.type || "expense",
            color: c.color || "#0ea5e9",
            icon: c.icon || "Tag",
            isSystem: false,
            sortOrder: c.sortOrder ?? 0,
          })
          .onConflictDoNothing();
        categoryIdRemap.set(dbCatId, dbCatId);
        existingCategoryIds.add(dbCatId);
        existingCategorySlugMap.set(slugKey, dbCatId);
        importedCategories++;
      }

      const resolveDbCatId = (rawId?: string | null): string | null => {
        if (!rawId) return null;
        const uuid = toUuid(rawId);
        const mapped = categoryIdRemap.get(uuid) || uuid;
        return existingCategoryIds.has(mapped) ? mapped : null;
      };

      for (const a of payload.accounts) {
        const dbAccId = toUuid(a.id);
        if (mode === "merge" && existingAccountIds.has(dbAccId)) continue;
        await db
          .insert(accounts)
          .values({
            id: dbAccId,
            userId: dbUserId,
            name: a.name,
            institution: a.institution,
            accountType: a.accountType,
            accountNumberLast4: a.accountNumberLast4 || null,
            currency: a.currency || "AUD",
            currentBalance: a.currentBalance || "0.00",
            isOffsetAccount: Boolean(a.isOffsetAccount),
            interestRatePct: a.interestRatePct || "0.00",
            isActive: a.isActive ?? true,
          })
          .onConflictDoNothing();
        existingAccountIds.add(dbAccId);
        importedAccounts++;
      }

      const existingRules = mode === "merge" ? await rulesRepo.getRules(userId) : [];
      const existingRuleIds = new Set(existingRules.map((r) => toUuid(r.id)));
      for (const r of payload.rules) {
        const dbRuleId = toUuid(r.id);
        const targetCatId = resolveDbCatId(r.targetCategoryId);
        if (!targetCatId) continue;
        if (mode === "merge" && existingRuleIds.has(dbRuleId)) continue;
        await db
          .insert(classificationRules)
          .values({
            id: dbRuleId,
            userId: dbUserId,
            name: r.name,
            priority: r.priority,
            field: r.field,
            matchType: r.matchType,
            matchValue: r.matchValue,
            targetCategoryId: targetCatId,
            autoApply: r.autoApply,
            isActive: r.isActive,
            matchCount: r.matchCount ?? 0,
          })
          .onConflictDoNothing();
      }

      const existingTxs = mode === "merge" ? await getTransactions(undefined, userId) : [];
      const existingTxIds = new Set(existingTxs.map((t) => toUuid(t.id)));
      const existingDedupHashes = new Set(
        existingTxs.map((t) => t.deduplicationHash).filter((h): h is string => Boolean(h))
      );

      for (const tx of payload.transactions) {
        const dbTxId = toUuid(tx.id);
        const dbAccId = toUuid(tx.accountId);
        if (!existingAccountIds.has(dbAccId)) continue;
        if (mode === "merge") {
          if (existingTxIds.has(dbTxId)) continue;
          if (tx.deduplicationHash && existingDedupHashes.has(tx.deduplicationHash)) continue;
        }

        await db.transaction(async (trx) => {
          await trx
            .insert(transactions)
            .values({
              id: dbTxId,
              userId: dbUserId,
              accountId: dbAccId,
              importBatchId: null,
              date: tx.date,
              postedDate: tx.postedDate || tx.date,
              amount: tx.amount,
              currency: tx.currency || "AUD",
              merchant: tx.merchant || null,
              cleanDescription: tx.cleanDescription,
              rawDescription: tx.rawDescription || tx.cleanDescription,
              status: tx.status || "posted",
              isSplit: Boolean(tx.isSplit),
              isReversal: Boolean(tx.isReversal),
              reversesTransactionId: tx.reversesTransactionId
                ? toUuid(tx.reversesTransactionId)
                : null,
              reversalReason: tx.reversalReason || null,
              deduplicationHash: tx.deduplicationHash || null,
              notes: tx.notes || null,
              taxDeductionCategory: isAtoDeductionCategory(tx.taxDeductionCategory)
                ? tx.taxDeductionCategory
                : null,
              workUsePercent: (
                tx.workUsePercent !== undefined && Number.isFinite(tx.workUsePercent)
                  ? Math.max(0, Math.min(100, tx.workUsePercent))
                  : 100
              ).toFixed(2),
              createdAt: tx.createdAt ? new Date(tx.createdAt) : new Date(),
            })
            .onConflictDoNothing();

          if (tx.ledgerEntries && tx.ledgerEntries.length > 0) {
            await trx
              .insert(ledgerEntries)
              .values(
                tx.ledgerEntries.map((le) => ({
                  id: toUuid(le.id),
                  transactionId: dbTxId,
                  accountId: dbAccId,
                  categoryId: resolveDbCatId(le.categoryId),
                  entryType: le.entryType,
                  amount: le.amount,
                  description: le.description || null,
                  isReversal: Boolean(le.isReversal),
                  reversedEntryId: le.reversedEntryId ? toUuid(le.reversedEntryId) : null,
                  sequenceIndex: le.sequenceIndex ?? 0,
                }))
              )
              .onConflictDoNothing();
          }

          if (mode === "merge") {
            await trx
              .update(accounts)
              .set({
                currentBalance: sql`${accounts.currentBalance} + ${tx.amount}::numeric`,
                updatedAt: new Date(),
              })
              .where(eq(accounts.id, dbAccId));
          }
        });

        existingTxIds.add(dbTxId);
        if (tx.deduplicationHash) existingDedupHashes.add(tx.deduplicationHash);
        importedTransactions++;
      }

      const existingBudgets = mode === "merge" ? await getRawBudgetConfigs(userId) : [];
      const existingBudgetCats = new Set(existingBudgets.map((b) => toUuid(b.categoryId)));
      for (const b of payload.budgets) {
        const targetCatId = resolveDbCatId(b.categoryId);
        if (!targetCatId) continue;
        if (mode === "merge" && existingBudgetCats.has(targetCatId)) continue;
        await db
          .insert(budgets)
          .values({
            id: toUuid(b.id),
            userId: dbUserId,
            categoryId: targetCatId,
            period: b.period || "monthly",
            amount: (Number.isFinite(b.allocatedAmount) ? b.allocatedAmount : 0).toFixed(2),
            alertThresholdPct: clampBudgetThreshold(b.alertThresholdPct),
            startDate: b.startDate || new Date().toISOString().split("T")[0],
          })
          .onConflictDoNothing();
        existingBudgetCats.add(targetCatId);
      }

      const existingSubs = mode === "merge" ? await getSubscriptions(userId) : [];
      const existingSubIds = new Set(existingSubs.map((s) => toUuid(s.id)));
      for (const s of payload.subscriptions) {
        const dbSubId = toUuid(s.id);
        if (mode === "merge" && existingSubIds.has(dbSubId)) continue;
        await db
          .insert(subscriptions)
          .values({
            id: dbSubId,
            userId: dbUserId,
            categoryId: resolveDbCatId(s.categoryId),
            name: s.name,
            merchant: s.merchant || null,
            amount: (Number.isFinite(s.amount) ? s.amount : 0).toFixed(2),
            billingCycle: s.billingCycle,
            annualizedAmount: (
              Number.isFinite(s.annualizedAmount) ? s.annualizedAmount : 0
            ).toFixed(2),
            startDate: s.startDate,
            nextBillingDate: s.nextBillingDate,
            isActive: s.isActive ?? true,
            notes: s.notes || null,
          })
          .onConflictDoNothing();
      }

      const existingCf = mode === "merge" ? await getCashFlowScheduledItems(userId) : [];
      const existingCfIds = new Set(existingCf.map((c) => toUuid(c.id)));
      for (const cf of payload.cashFlowItems) {
        const dbCfId = toUuid(cf.id);
        const dbAccId = toUuid(cf.accountId);
        if (!existingAccountIds.has(dbAccId)) continue;
        if (mode === "merge" && existingCfIds.has(dbCfId)) continue;
        await db
          .insert(cashFlowScheduledItems)
          .values({
            id: dbCfId,
            userId: dbUserId,
            accountId: dbAccId,
            name: cf.name,
            type: cf.type,
            amount: (Number.isFinite(cf.amount) ? cf.amount : 0).toFixed(2),
            frequency: cf.frequency,
            startDate: cf.startDate,
            endDate: cf.endDate ?? null,
            nextOccurrenceDate: cf.nextOccurrenceDate,
            isActive: cf.isActive ?? true,
          })
          .onConflictDoNothing();
      }

      const existingFhss = mode === "merge" ? await getFhssContributions(userId) : [];
      const existingFhssIds = new Set(existingFhss.map((f) => toUuid(f.id)));
      for (const f of payload.fhssContributions) {
        const dbFhssId = toUuid(f.id);
        if (mode === "merge" && existingFhssIds.has(dbFhssId)) continue;
        await db
          .insert(fhssContributions)
          .values({
            id: dbFhssId,
            userId: dbUserId,
            financialYear: f.financialYear,
            contributionDate: f.date,
            amount: (Number.isFinite(f.amount) ? f.amount : 0).toFixed(2),
            contributionType: f.contributionType,
            superFundName: f.fundName || "ADF Super",
            bpayReference: f.bpayRef || null,
          })
          .onConflictDoNothing();
      }

      if (payload.propertyGoal) {
        const existingGoal = mode === "merge" ? await getPropertyGoalConfig(userId) : null;
        if (!existingGoal) {
          const { userId: _u, ...goalRest } = payload.propertyGoal;
          await savePropertyGoalConfig(goalRest, userId);
        }
      }

      if (Array.isArray(payload.taxProfiles)) {
        const existingProfiles = mode === "merge" ? await taxRepo.getAllTaxProfiles(userId) : [];
        const existingFys = new Set(existingProfiles.map((p) => p.financialYear));
        for (const tp of payload.taxProfiles) {
          if (mode === "merge" && existingFys.has(tp.financialYear)) continue;
          const { userId: _u, ...rest } = tp;
          await taxRepo.saveTaxProfile(rest, userId);
        }
      }

      if (Array.isArray(payload.taxAssets)) {
        const existingAssets = mode === "merge" ? await taxRepo.getTaxAssets(userId) : [];
        const existingAssetIds = new Set(existingAssets.map((a) => toUuid(a.id)));
        for (const ta of payload.taxAssets) {
          if (mode === "merge" && existingAssetIds.has(toUuid(ta.id))) continue;
          const { userId: _u, ...rest } = ta;
          await taxRepo.addTaxAsset(rest, userId);
        }
      }

      if (Array.isArray(payload.householdMembers)) {
        const existingMembers =
          mode === "merge" ? await householdRepo.getHouseholdMembers(userId) : [];
        const existingMemberIds = new Set(existingMembers.map((m) => toUuid(m.id)));
        for (const m of payload.householdMembers) {
          const dbMemId = toUuid(m.id);
          if (mode === "merge" && existingMemberIds.has(dbMemId)) continue;
          await db
            .insert(householdMembers)
            .values({
              id: dbMemId,
              userId: dbUserId,
              name: m.name,
              isSelf: Boolean(m.isSelf),
              color: m.color || "#6366f1",
              sortOrder: m.sortOrder ?? 0,
              isActive: m.isActive ?? true,
            })
            .onConflictDoNothing();
          existingMemberIds.add(dbMemId);
        }
      }

      if (Array.isArray(payload.householdEntries)) {
        const existingHh =
          mode === "merge"
            ? await householdRepo.getHouseholdEntries(userId, { includeReversed: true })
            : [];
        const existingHhIds = new Set(existingHh.map((e) => toUuid(e.id)));
        for (const e of payload.householdEntries) {
          const dbEntryId = toUuid(e.id);
          if (mode === "merge" && existingHhIds.has(dbEntryId)) continue;
          await db
            .insert(householdEntries)
            .values({
              id: dbEntryId,
              userId: dbUserId,
              memberId: toUuid(e.memberId),
              recipientMemberId: e.recipientMemberId ? toUuid(e.recipientMemberId) : null,
              categoryId: resolveDbCatId(e.categoryId),
              categoryNameFallback: e.categoryNameFallback || e.categoryName || null,
              linkedTransactionId:
                e.linkedTransactionId && existingTxIds.has(toUuid(e.linkedTransactionId))
                  ? toUuid(e.linkedTransactionId)
                  : null,
              entryType: e.entryType || "expense",
              amount: e.amount,
              date: e.date,
              description: e.description,
              notes: e.notes || null,
              status: e.status || "active",
            })
            .onConflictDoNothing();
        }
      }

      await db.insert(auditLogs).values({
        id: crypto.randomUUID(),
        userId: dbUserId,
        entityType: "account",
        entityId: dbUserId,
        action: "IMPORT",
        reason: `JSON backup ${mode} (${importedAccounts} accounts, ${importedTransactions} transactions)`,
      });

      return { importedAccounts, importedCategories, importedTransactions };
    }

    // In-memory store import
    if (mode === "replace") {
      wipeInMemoryUserWorkspace(userId);
    }

    let importedAccounts = 0;
    let importedCategories = 0;
    let importedTransactions = 0;

    const existingCats = inMemoryCategories.filter((c) => c.userId === userId);
    const existingCatIds = new Set(existingCats.map((c) => c.id));
    const existingSlugMap = new Map(existingCats.map((c) => [`${c.type}:${c.slug}`, c.id]));
    const catRemap = new Map<string, string>();

    for (const c of sortedCategories) {
      const slugKey = `${c.type}:${c.slug}`;
      if (mode === "merge") {
        if (existingCatIds.has(c.id)) {
          catRemap.set(c.id, c.id);
          continue;
        }
        const slugMatch = existingSlugMap.get(slugKey);
        if (slugMatch) {
          catRemap.set(c.id, slugMatch);
          continue;
        }
      }
      inMemoryCategories.push({
        ...c,
        userId,
        parentId: c.parentId ? catRemap.get(c.parentId) || c.parentId : null,
      });
      catRemap.set(c.id, c.id);
      existingCatIds.add(c.id);
      existingSlugMap.set(slugKey, c.id);
      importedCategories++;
    }

    const resolveMemCatId = (rawId?: string | null): string | null => {
      if (!rawId) return null;
      const mapped = catRemap.get(rawId) || rawId;
      return existingCatIds.has(mapped) ? mapped : null;
    };

    const existingAccIds = new Set(
      inMemoryAccounts.filter((a) => a.userId === userId).map((a) => a.id)
    );
    for (const a of payload.accounts) {
      if (mode === "merge" && existingAccIds.has(a.id)) continue;
      inMemoryAccounts.push({ ...a, userId });
      existingAccIds.add(a.id);
      importedAccounts++;
    }

    const existingRuleIds = new Set(
      inMemoryRules.filter((r) => r.userId === userId).map((r) => r.id)
    );
    for (const r of payload.rules) {
      const targetCatId = resolveMemCatId(r.targetCategoryId);
      if (!targetCatId) continue;
      if (mode === "merge" && existingRuleIds.has(r.id)) continue;
      inMemoryRules.push({ ...r, userId, targetCategoryId: targetCatId });
    }

    const existingMemTxs = inMemoryTransactions.filter((t) => t.userId === userId);
    const existingTxIds = new Set(existingMemTxs.map((t) => t.id));
    const existingHashes = new Set(
      existingMemTxs.map((t) => t.deduplicationHash).filter((h): h is string => Boolean(h))
    );

    for (const tx of payload.transactions) {
      if (!existingAccIds.has(tx.accountId)) continue;
      if (mode === "merge") {
        if (existingTxIds.has(tx.id)) continue;
        if (tx.deduplicationHash && existingHashes.has(tx.deduplicationHash)) continue;
      }
      inMemoryTransactions.push({
        ...tx,
        userId,
        ledgerEntries: (tx.ledgerEntries || []).map((le) => ({
          ...le,
          categoryId: resolveMemCatId(le.categoryId),
        })),
      });
      if (mode === "merge") {
        applyInMemoryAccountBalanceDelta(userId, tx.accountId, tx.amount);
      }
      existingTxIds.add(tx.id);
      if (tx.deduplicationHash) existingHashes.add(tx.deduplicationHash);
      importedTransactions++;
    }

    const existingBudgetCats = new Set(
      inMemoryBudgetConfigs.filter((b) => b.userId === userId).map((b) => b.categoryId)
    );
    for (const b of payload.budgets) {
      const targetCatId = resolveMemCatId(b.categoryId);
      if (!targetCatId) continue;
      if (mode === "merge" && existingBudgetCats.has(targetCatId)) continue;
      inMemoryBudgetConfigs.push({ ...b, userId, categoryId: targetCatId });
      existingBudgetCats.add(targetCatId);
    }

    const existingSubIds = new Set(
      inMemorySubscriptions.filter((s) => s.userId === userId).map((s) => s.id)
    );
    for (const s of payload.subscriptions) {
      if (mode === "merge" && existingSubIds.has(s.id)) continue;
      inMemorySubscriptions.push({
        ...s,
        userId,
        categoryId: resolveMemCatId(s.categoryId) || undefined,
      });
    }

    const existingCfIds = new Set(
      inMemoryCashFlowItems.filter((c) => c.userId === userId).map((c) => c.id)
    );
    for (const cf of payload.cashFlowItems) {
      if (!existingAccIds.has(cf.accountId)) continue;
      if (mode === "merge" && existingCfIds.has(cf.id)) continue;
      inMemoryCashFlowItems.push({ ...cf, userId });
    }

    const existingFhssIds = new Set(
      inMemoryFhssContributions.filter((f) => f.userId === userId).map((f) => f.id)
    );
    for (const f of payload.fhssContributions) {
      if (mode === "merge" && existingFhssIds.has(f.id)) continue;
      inMemoryFhssContributions.push({ ...f, userId });
    }

    if (payload.propertyGoal && (mode === "replace" || !inMemoryGoalConfigs.has(userId))) {
      inMemoryGoalConfigs.set(userId, { ...payload.propertyGoal, userId });
    }

    if (Array.isArray(payload.taxProfiles)) {
      const existingFys = new Set(
        inMemoryTaxProfiles.filter((p) => p.userId === userId).map((p) => p.financialYear)
      );
      for (const tp of payload.taxProfiles) {
        if (mode === "merge" && existingFys.has(tp.financialYear)) continue;
        inMemoryTaxProfiles.push({ ...tp, userId });
      }
    }

    if (Array.isArray(payload.taxAssets)) {
      const existingAssetIds = new Set(
        inMemoryTaxAssets.filter((a) => a.userId === userId).map((a) => a.id)
      );
      for (const ta of payload.taxAssets) {
        if (mode === "merge" && existingAssetIds.has(ta.id)) continue;
        inMemoryTaxAssets.push({ ...ta, userId });
      }
    }

    if (Array.isArray(payload.householdMembers)) {
      const existingMemIds = new Set(
        inMemoryHouseholdMembers.filter((m) => m.userId === userId).map((m) => m.id)
      );
      for (const m of payload.householdMembers) {
        if (mode === "merge" && existingMemIds.has(m.id)) continue;
        inMemoryHouseholdMembers.push({ ...m, userId });
        existingMemIds.add(m.id);
      }
    }

    if (Array.isArray(payload.householdEntries)) {
      const existingHhIds = new Set(
        inMemoryHouseholdEntries.filter((e) => e.userId === userId).map((e) => e.id)
      );
      for (const e of payload.householdEntries) {
        if (mode === "merge" && existingHhIds.has(e.id)) continue;
        inMemoryHouseholdEntries.push({
          ...e,
          userId,
          categoryId: resolveMemCatId(e.categoryId),
        });
      }
    }

    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId,
      entityType: "account",
      entityId: userId,
      action: "IMPORT",
      reason: `JSON backup ${mode} (${importedAccounts} accounts, ${importedTransactions} transactions)`,
      timestamp: new Date().toISOString(),
    });

    return { importedAccounts, importedCategories, importedTransactions };
  },

  applySyncMutations: async (
    mutations: OfflineSyncMutation[],
    explicitUserId?: string
  ): Promise<{ syncedIds: string[]; syncedAt: string }> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const candidateUuids = mutations
      .filter((m) => m && typeof m.mutationId === "string" && m.kind === "create_transaction")
      .map((m) => toUuid(m.mutationId));

    const [user, userAccounts, userCategories] = await Promise.all([
      getUserById(userId),
      getAllAccounts(userId),
      getCategories(userId),
    ]);

    const existingTxIds = new Set<string>();
    if (candidateUuids.length > 0) {
      if (await isDbReady()) {
        const rows = await db
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              eq(transactions.userId, toUuid(userId)),
              inArray(transactions.id, candidateUuids)
            )
          );
        for (const r of rows) existingTxIds.add(r.id);
      } else {
        for (const t of inMemoryTransactions) {
          if (t.userId === userId) {
            existingTxIds.add(toUuid(t.id));
          }
        }
      }
    }

    const syncedIds: string[] = [];

    for (const mut of mutations) {
      if (!mut || typeof mut.mutationId !== "string" || mut.kind !== "create_transaction") {
        continue;
      }

      const txId = toUuid(mut.mutationId);
      if (existingTxIds.has(txId)) {
        syncedIds.push(mut.mutationId);
        continue;
      }

      const p = mut.payload;
      if (
        !p ||
        !p.cleanDescription?.trim() ||
        !p.date ||
        !Number.isFinite(p.amount) ||
        p.amount === 0
      ) {
        syncedIds.push(mut.mutationId);
        continue;
      }

      const account =
        userAccounts.find(
          (a) => a.id === p.accountId || toUuid(a.id) === toUuid(p.accountId)
        ) || userAccounts[0];
      if (!account) {
        continue;
      }

      const amountFixed = p.amount.toFixed(2);
      const absAmount = Math.abs(p.amount);
      const hasRawSplits = Boolean(p.isSplit && Array.isArray(p.splits) && p.splits.length >= 2);
      const splitsAreValid =
        hasRawSplits &&
        (p.splits || []).every((s) => Number.isFinite(s.amount) && s.amount > 0) &&
        Math.abs((p.splits || []).reduce((sum, s) => sum + s.amount, 0) - absAmount) <= 0.01;
      const splitFallbackNote =
        p.isSplit && !splitsAreValid ? " [Split fallback: unbalanced offline split]" : "";
      const isSplit = splitsAreValid;
      const ledgerRows: TransactionWithLedger["ledgerEntries"] = isSplit
        ? (p.splits || []).map((s, idx) => {
            const cat = userCategories.find(
              (c) => c.id === s.categoryId || toUuid(c.id) === toUuid(s.categoryId)
            );
            return {
              id: toUuid(`${mut.mutationId}-split-${idx}`),
              transactionId: txId,
              accountId: account.id,
              categoryId: cat?.id || null,
              categoryName: cat
                ? formatCategoryDisplayLabel(cat.id, userCategories)
                : "Uncategorized",
              categoryColor: cat?.color || "#64748b",
              entryType: p.amount > 0 ? "credit" : "debit",
              amount: Math.abs(s.amount).toFixed(2),
              description: s.description || p.cleanDescription.trim(),
              isReversal: false,
              sequenceIndex: idx,
            };
          })
        : (() => {
            const cat = p.categoryId
              ? userCategories.find(
                  (c) => c.id === p.categoryId || toUuid(c.id) === toUuid(p.categoryId!)
                )
              : undefined;
            return [
              {
                id: toUuid(`${mut.mutationId}-entry-0`),
                transactionId: txId,
                accountId: account.id,
                categoryId: cat?.id || null,
                categoryName: cat
                  ? formatCategoryDisplayLabel(cat.id, userCategories)
                  : "Uncategorized",
                categoryColor: cat?.color || "#64748b",
                entryType: p.amount > 0 ? "credit" : "debit",
                amount: absAmount.toFixed(2),
                description: p.cleanDescription.trim(),
                isReversal: false,
                sequenceIndex: 0,
              },
            ];
          })();

      const newTx: TransactionWithLedger = {
        id: txId,
        userId,
        accountId: account.id,
        accountName: account.name,
        date: p.date,
        postedDate: p.date,
        amount: amountFixed,
        currency: account.currency || user?.baseCurrency || "AUD",
        merchant: p.merchant?.trim() || p.cleanDescription.trim(),
        cleanDescription: p.cleanDescription.trim(),
        rawDescription: p.cleanDescription.trim(),
        status: "posted",
        isSplit,
        isReversal: false,
        deduplicationHash: computeDeduplicationHash(
          account.id,
          p.date,
          p.amount,
          p.cleanDescription.trim()
        ),
        notes: `${p.notes?.trim() || "Synced from offline PWA outbox"}${splitFallbackNote}`,
        taxDeductionCategory: isAtoDeductionCategory(p.taxDeductionCategory)
          ? p.taxDeductionCategory
          : null,
        workUsePercent:
          p.workUsePercent !== undefined && Number.isFinite(p.workUsePercent)
            ? Math.max(0, Math.min(100, p.workUsePercent))
            : 100,
        createdAt: mut.createdAt || new Date().toISOString(),
        ledgerEntries: ledgerRows,
      };

      await addTransaction(newTx);
      if (p.shareInHousehold) {
        await householdRepo.upsertHouseholdLinkForTransaction(
          {
            transaction: newTx,
            memberId: p.householdMemberId,
          },
          userId
        );
      }
      existingTxIds.add(txId);
      syncedIds.push(mut.mutationId);
    }

    return {
      syncedIds,
      syncedAt: new Date().toISOString(),
    };
  },
};
