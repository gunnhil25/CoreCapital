import crypto from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, taxAssets, taxProfiles, transactions } from "@/db/schema";
import type { AtoDeductionCategory } from "../australian-tax";
import { isDbReady } from "./db-lifecycle";
import { getTransactionById } from "./ledger-repo";
import {
  inMemoryAuditLogs,
  inMemoryTaxAssets,
  inMemoryTaxProfiles,
  inMemoryTransactions,
} from "./memory";
import {
  toUuid,
  type TaxAssetRecord,
  type TaxProfileRecord,
  type TransactionWithLedger,
} from "./types";
import { resolveActiveUserId } from "./users-repo";

export const taxRepo = {
  updateTransactionTaxTag: async (
    transactionId: string,
    taxDeductionCategory: AtoDeductionCategory | null,
    workUsePercent: number,
    explicitUserId?: string
  ): Promise<TransactionWithLedger | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }
    const clampedPct = Math.max(
      0,
      Math.min(100, Number.isFinite(workUsePercent) ? workUsePercent : 100)
    );

    if (await isDbReady()) {
      const dbTxId = toUuid(transactionId);
      const dbUserId = toUuid(userId);
      const updated = await db
        .update(transactions)
        .set({
          taxDeductionCategory,
          workUsePercent: clampedPct.toFixed(2),
          updatedAt: new Date(),
        })
        .where(and(eq(transactions.id, dbTxId), eq(transactions.userId, dbUserId)))
        .returning({ id: transactions.id });

      if (updated.length === 0) return null;

      await db.insert(auditLogs).values({
        id: crypto.randomUUID(),
        userId: dbUserId,
        entityType: "transaction",
        entityId: dbTxId,
        action: "UPDATE_METADATA",
        newState: { taxDeductionCategory, workUsePercent: clampedPct },
        reason: taxDeductionCategory
          ? `Tagged transaction as ATO ${taxDeductionCategory} (${clampedPct}% work use)`
          : "Cleared ATO tax deduction tag",
      });

      return (await getTransactionById(transactionId, userId)) || null;
    }

    const tx = inMemoryTransactions.find(
      (t) => t.id === transactionId && t.userId === userId
    );
    if (!tx) return null;

    tx.taxDeductionCategory = taxDeductionCategory;
    tx.workUsePercent = clampedPct;

    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId,
      entityType: "transaction",
      entityId: tx.id,
      action: "UPDATE_METADATA",
      reason: taxDeductionCategory
        ? `Tagged transaction as ATO ${taxDeductionCategory} (${clampedPct}% work use)`
        : "Cleared ATO tax deduction tag",
      timestamp: new Date().toISOString(),
    });

    return tx;
  },

  getTaxProfile: async (
    financialYear: string,
    explicitUserId?: string
  ): Promise<TaxProfileRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return null;

    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(taxProfiles)
        .where(
          and(
            eq(taxProfiles.userId, toUuid(userId)),
            eq(taxProfiles.financialYear, financialYear)
          )
        )
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        userId: r.userId,
        financialYear: r.financialYear,
        grossIncomeOverride:
          r.grossIncomeOverride !== null ? parseFloat(r.grossIncomeOverride) : null,
        taxWithheld: parseFloat(r.taxWithheld),
        frankingCredits: parseFloat(r.frankingCredits),
        fitoOffset: parseFloat(r.fitoOffset),
        medicareExempt: r.medicareExempt,
        medicareDaysNotExempt: r.medicareDaysNotExempt,
        homeOfficeMethod:
          r.homeOfficeMethod === "actualCost" ? "actualCost" : "fixedRate",
        wfhHours: parseFloat(r.wfhHours),
        homeOfficeActualCost: parseFloat(r.homeOfficeActualCost),
        homeOfficeWorkPercent: parseFloat(r.homeOfficeWorkPercent),
        laundryLoads: r.laundryLoads,
        laundryMixed: r.laundryMixed,
        superNoticeSubmitted: r.superNoticeSubmitted,
        includeFhssConcessional: r.includeFhssConcessional,
        notes: r.notes,
      };
    }

    return (
      inMemoryTaxProfiles.find(
        (p) => p.userId === userId && p.financialYear === financialYear
      ) || null
    );
  },

  getAllTaxProfiles: async (explicitUserId?: string): Promise<TaxProfileRecord[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];

    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(taxProfiles)
        .where(eq(taxProfiles.userId, toUuid(userId)))
        .orderBy(desc(taxProfiles.financialYear));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        financialYear: r.financialYear,
        grossIncomeOverride:
          r.grossIncomeOverride !== null ? parseFloat(r.grossIncomeOverride) : null,
        taxWithheld: parseFloat(r.taxWithheld),
        frankingCredits: parseFloat(r.frankingCredits),
        fitoOffset: parseFloat(r.fitoOffset),
        medicareExempt: r.medicareExempt,
        medicareDaysNotExempt: r.medicareDaysNotExempt,
        homeOfficeMethod:
          r.homeOfficeMethod === "actualCost" ? "actualCost" : "fixedRate",
        wfhHours: parseFloat(r.wfhHours),
        homeOfficeActualCost: parseFloat(r.homeOfficeActualCost),
        homeOfficeWorkPercent: parseFloat(r.homeOfficeWorkPercent),
        laundryLoads: r.laundryLoads,
        laundryMixed: r.laundryMixed,
        superNoticeSubmitted: r.superNoticeSubmitted,
        includeFhssConcessional: r.includeFhssConcessional,
        notes: r.notes,
      }));
    }

    return inMemoryTaxProfiles
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.financialYear.localeCompare(a.financialYear));
  },

  saveTaxProfile: async (
    input: Omit<TaxProfileRecord, "id" | "userId"> & { id?: string },
    explicitUserId?: string
  ): Promise<TaxProfileRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const existing = await db
        .select({ id: taxProfiles.id })
        .from(taxProfiles)
        .where(
          and(
            eq(taxProfiles.userId, dbUserId),
            eq(taxProfiles.financialYear, input.financialYear)
          )
        )
        .limit(1);

      const values = {
        grossIncomeOverride:
          input.grossIncomeOverride !== null && Number.isFinite(input.grossIncomeOverride)
            ? input.grossIncomeOverride.toFixed(2)
            : null,
        taxWithheld: input.taxWithheld.toFixed(2),
        frankingCredits: input.frankingCredits.toFixed(2),
        fitoOffset: input.fitoOffset.toFixed(2),
        medicareExempt: input.medicareExempt,
        medicareDaysNotExempt: Math.max(
          0,
          Math.min(365, Math.round(input.medicareDaysNotExempt))
        ),
        homeOfficeMethod: input.homeOfficeMethod,
        wfhHours: input.wfhHours.toFixed(2),
        homeOfficeActualCost: input.homeOfficeActualCost.toFixed(2),
        homeOfficeWorkPercent: input.homeOfficeWorkPercent.toFixed(2),
        laundryLoads: Math.max(0, Math.floor(input.laundryLoads)),
        laundryMixed: input.laundryMixed,
        superNoticeSubmitted: input.superNoticeSubmitted,
        includeFhssConcessional: input.includeFhssConcessional,
        notes: input.notes || null,
        updatedAt: new Date(),
      };

      let recordId: string;
      if (existing.length > 0) {
        recordId = existing[0].id;
        await db
          .update(taxProfiles)
          .set(values)
          .where(eq(taxProfiles.id, recordId));
      } else {
        recordId = input.id ? toUuid(input.id) : crypto.randomUUID();
        await db.insert(taxProfiles).values({
          id: recordId,
          userId: dbUserId,
          financialYear: input.financialYear,
          ...values,
        });
      }

      return {
        ...input,
        id: recordId,
        userId: dbUserId,
      };
    }

    const existingIdx = inMemoryTaxProfiles.findIndex(
      (p) => p.userId === userId && p.financialYear === input.financialYear
    );
    const saved: TaxProfileRecord = {
      ...input,
      id:
        existingIdx !== -1
          ? inMemoryTaxProfiles[existingIdx].id
          : input.id || crypto.randomUUID(),
      userId,
    };
    if (existingIdx !== -1) {
      inMemoryTaxProfiles[existingIdx] = saved;
    } else {
      inMemoryTaxProfiles.push(saved);
    }
    return saved;
  },

  getTaxAssets: async (explicitUserId?: string): Promise<TaxAssetRecord[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];

    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(taxAssets)
        .where(eq(taxAssets.userId, toUuid(userId)))
        .orderBy(desc(taxAssets.purchaseDate));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        purchaseDate: r.purchaseDate,
        financialYear: r.financialYear,
        cost: parseFloat(r.cost),
        effectiveLifeYears: parseFloat(r.effectiveLifeYears),
        method: r.method === "primeCost" ? "primeCost" : "diminishing",
        workUsePercent: parseFloat(r.workUsePercent),
        description: r.description,
        notes: r.notes,
      }));
    }

    return inMemoryTaxAssets
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
  },

  addTaxAsset: async (
    asset: Omit<TaxAssetRecord, "id" | "userId"> & { id?: string },
    explicitUserId?: string
  ): Promise<TaxAssetRecord> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const id = asset.id ? toUuid(asset.id) : crypto.randomUUID();
    const record: TaxAssetRecord = {
      ...asset,
      id,
      userId,
      notes: asset.notes || null,
    };

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      await db.insert(taxAssets).values({
        id,
        userId: dbUserId,
        purchaseDate: record.purchaseDate,
        financialYear: record.financialYear,
        cost: record.cost.toFixed(2),
        effectiveLifeYears: record.effectiveLifeYears.toFixed(2),
        method: record.method,
        workUsePercent: record.workUsePercent.toFixed(2),
        description: record.description,
        notes: record.notes,
      });
      return { ...record, userId: dbUserId };
    }

    inMemoryTaxAssets.push(record);
    return record;
  },

  updateTaxAsset: async (
    id: string,
    updates: Omit<TaxAssetRecord, "id" | "userId">,
    explicitUserId?: string
  ): Promise<TaxAssetRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      const [updated] = await db
        .update(taxAssets)
        .set({
          purchaseDate: updates.purchaseDate,
          financialYear: updates.financialYear,
          cost: updates.cost.toFixed(2),
          effectiveLifeYears: updates.effectiveLifeYears.toFixed(2),
          method: updates.method,
          workUsePercent: updates.workUsePercent.toFixed(2),
          description: updates.description,
          notes: updates.notes || null,
          updatedAt: new Date(),
        })
        .where(and(eq(taxAssets.id, toUuid(id)), eq(taxAssets.userId, toUuid(userId))))
        .returning();
      if (!updated) return null;
      return {
        id: updated.id,
        userId: updated.userId,
        purchaseDate: updated.purchaseDate,
        financialYear: updated.financialYear,
        cost: parseFloat(updated.cost),
        effectiveLifeYears: parseFloat(updated.effectiveLifeYears),
        method: updated.method === "primeCost" ? "primeCost" : "diminishing",
        workUsePercent: parseFloat(updated.workUsePercent),
        description: updated.description,
        notes: updated.notes,
      };
    }

    const asset = inMemoryTaxAssets.find((a) => a.id === id && a.userId === userId);
    if (!asset) return null;
    asset.purchaseDate = updates.purchaseDate;
    asset.financialYear = updates.financialYear;
    asset.cost = updates.cost;
    asset.effectiveLifeYears = updates.effectiveLifeYears;
    asset.method = updates.method;
    asset.workUsePercent = updates.workUsePercent;
    asset.description = updates.description;
    asset.notes = updates.notes || null;
    return { ...asset };
  },

  deleteTaxAsset: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      await db
        .delete(taxAssets)
        .where(
          and(eq(taxAssets.id, toUuid(id)), eq(taxAssets.userId, toUuid(userId)))
        );
      return;
    }

    const idx = inMemoryTaxAssets.findIndex((a) => a.id === id && a.userId === userId);
    if (idx !== -1) {
      inMemoryTaxAssets.splice(idx, 1);
    }
  },
};
