import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { classificationRules } from "@/db/schema";
import { isDbReady } from "./db-lifecycle";
import { inMemoryRules } from "./memory";
import { toUuid, type RuleRecord } from "./types";
import { resolveActiveUserId } from "./users-repo";

export const rulesRepo = {
  getRules: async (explicitUserId?: string): Promise<RuleRecord[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];
    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(classificationRules)
        .where(eq(classificationRules.userId, toUuid(userId)))
        .orderBy(asc(classificationRules.priority));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        name: r.name,
        priority: r.priority,
        field: r.field,
        matchType: r.matchType,
        matchValue: r.matchValue,
        targetCategoryId: r.targetCategoryId,
        autoApply: r.autoApply,
        isActive: r.isActive,
        matchCount: r.matchCount,
      }));
    }
    return inMemoryRules
      .filter((r) => r.userId === userId)
      .map((r) => ({ ...r }));
  },

  addRule: async (rule: RuleRecord): Promise<void> => {
    if (await isDbReady()) {
      await db.insert(classificationRules).values({
        id: toUuid(rule.id),
        userId: toUuid(rule.userId),
        name: rule.name,
        priority: rule.priority,
        field: rule.field,
        matchType: rule.matchType,
        matchValue: rule.matchValue,
        targetCategoryId: toUuid(rule.targetCategoryId),
        autoApply: rule.autoApply,
        isActive: rule.isActive,
        matchCount: rule.matchCount,
      });
      return;
    }
    inMemoryRules.push(rule);
  },

  incrementRuleMatchCount: async (
    ruleId: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      await db
        .update(classificationRules)
        .set({
          matchCount: sql`${classificationRules.matchCount} + 1`,
          lastMatchedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(classificationRules.id, toUuid(ruleId)),
            eq(classificationRules.userId, toUuid(userId))
          )
        );
      return;
    }

    const r = inMemoryRules.find((x) => x.id === ruleId && x.userId === userId);
    if (r) {
      r.matchCount = (r.matchCount || 0) + 1;
    }
  },

  updateRule: async (
    id: string,
    input: {
      name: string;
      priority: number;
      field: string;
      matchType: string;
      matchValue: string;
      targetCategoryId: string;
      isActive?: boolean;
    },
    explicitUserId?: string
  ): Promise<RuleRecord | null> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    const trimmedName = input.name.trim();
    const trimmedVal = input.matchValue.trim();

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const [updated] = await db
        .update(classificationRules)
        .set({
          name: trimmedName,
          priority: input.priority || 100,
          field: input.field,
          matchType: input.matchType,
          matchValue: trimmedVal,
          targetCategoryId: toUuid(input.targetCategoryId),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(classificationRules.id, toUuid(id)),
            eq(classificationRules.userId, dbUserId)
          )
        )
        .returning();

      if (!updated) return null;
      return {
        id: updated.id,
        userId: updated.userId,
        name: updated.name,
        priority: updated.priority,
        field: updated.field,
        matchType: updated.matchType,
        matchValue: updated.matchValue,
        targetCategoryId: updated.targetCategoryId,
        autoApply: updated.autoApply,
        isActive: updated.isActive,
        matchCount: updated.matchCount,
      };
    }

    const rule = inMemoryRules.find((r) => r.id === id && r.userId === userId);
    if (!rule) return null;

    rule.name = trimmedName;
    rule.priority = input.priority || 100;
    rule.field = input.field;
    rule.matchType = input.matchType;
    rule.matchValue = trimmedVal;
    rule.targetCategoryId = input.targetCategoryId;
    if (input.isActive !== undefined) {
      rule.isActive = input.isActive;
    }

    return { ...rule };
  },

  toggleRuleActive: async (
    id: string,
    isActive: boolean,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      await db
        .update(classificationRules)
        .set({ isActive, updatedAt: new Date() })
        .where(
          and(
            eq(classificationRules.id, toUuid(id)),
            eq(classificationRules.userId, toUuid(userId))
          )
        );
      return;
    }

    const rule = inMemoryRules.find((r) => r.id === id && r.userId === userId);
    if (rule) {
      rule.isActive = isActive;
    }
  },

  deleteRule: async (id: string, explicitUserId?: string): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) {
      throw new Error("Authentication required.");
    }

    if (await isDbReady()) {
      await db
        .delete(classificationRules)
        .where(
          and(
            eq(classificationRules.id, toUuid(id)),
            eq(classificationRules.userId, toUuid(userId))
          )
        );
      return;
    }

    const idx = inMemoryRules.findIndex((r) => r.id === id && r.userId === userId);
    if (idx !== -1) {
      inMemoryRules.splice(idx, 1);
    }
  },
};
