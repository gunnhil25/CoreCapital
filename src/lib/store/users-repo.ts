import crypto from "crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getSessionPayload } from "../auth";
import {
  getDefaultCloudBackupConfig,
  type CloudBackupConfig,
} from "../backup-engine";
import { resetLoginRateLimiterForTest } from "../rate-limit";
import { isDbReady } from "./db-lifecycle";
import {
  inMemoryAccounts,
  inMemoryAuditLogs,
  inMemoryBatches,
  inMemoryBudgetConfigs,
  inMemoryCashFlowItems,
  inMemoryCategories,
  inMemoryFhssContributions,
  inMemoryGoalConfigs,
  inMemoryRules,
  inMemorySubscriptions,
  inMemoryTaxAssets,
  inMemoryTaxProfiles,
  inMemoryTransactions,
  inMemoryUsers,
  seedDbWorkspace,
  seedInMemoryWorkspace,
  wipeDbUserWorkspace,
  wipeInMemoryUserWorkspace,
} from "./memory";
import { toUuid, type UserRecord } from "./types";

function mapDbUser(u: typeof users.$inferSelect): UserRecord {
  const rawCloud = (
    u.cloudConfig && typeof u.cloudConfig === "object"
      ? (u.cloudConfig as Partial<CloudBackupConfig>)
      : {}
  ) as Partial<CloudBackupConfig>;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    passwordHash: u.passwordHash,
    role: u.role === "admin" ? "admin" : "user",
    isActive: u.isActive,
    sessionVersion: u.sessionVersion,
    baseCurrency: u.baseCurrency,
    cloudConfig: { ...getDefaultCloudBackupConfig(), ...rawCloud },
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

export async function getUserById(id: string): Promise<UserRecord | undefined> {
  if (await isDbReady()) {
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.id, toUuid(id)))
      .limit(1);
    return rows[0] ? mapDbUser(rows[0]) : undefined;
  }
  return inMemoryUsers.find((u) => u.id === id);
}

export async function getVerifiedSessionUserId(): Promise<string | null> {
  const session = await getSessionPayload();
  if (session) {
    const user = await getUserById(session.userId);
    if (user && user.isActive && user.sessionVersion === session.sessionVersion) {
      return user.id;
    }
    return null;
  }

  if (process.env.NODE_ENV === "test") {
    return inMemoryUsers[0]?.id || null;
  }

  return null;
}

export async function resolveActiveUserId(explicitUserId?: string): Promise<string | null> {
  if (explicitUserId) return explicitUserId;
  return getVerifiedSessionUserId();
}

export const usersRepo = {
  getVerifiedSessionUserId,
  resolveActiveUserId,

  getUserCount: async (): Promise<number> => {
    if (await isDbReady()) {
      const res = await db.select({ count: sql<number>`count(*)::int` }).from(users);
      return res[0]?.count ?? 0;
    }
    return inMemoryUsers.length;
  },

  getUsers: async (): Promise<Omit<UserRecord, "passwordHash" | "cloudConfig">[]> => {
    if (await isDbReady()) {
      const rows = await db.select().from(users).orderBy(asc(users.createdAt));
      return rows.map((u) => {
        const mapped = mapDbUser(u);
        const { passwordHash: _ph, cloudConfig: _cc, ...safe } = mapped;
        return safe;
      });
    }
    return inMemoryUsers.map(({ passwordHash: _ph, cloudConfig: _cc, ...safe }) => ({
      ...safe,
    }));
  },

  getUserById,

  getUserByEmail: async (email: string): Promise<UserRecord | undefined> => {
    const normalized = email.trim().toLowerCase();
    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(users)
        .where(eq(users.email, normalized))
        .limit(1);
      return rows[0] ? mapDbUser(rows[0]) : undefined;
    }
    return inMemoryUsers.find((u) => u.email.toLowerCase() === normalized);
  },

  createUserWithWorkspace: async (input: {
    name: string;
    email: string;
    passwordHash: string;
    role: "admin" | "user";
    baseCurrency?: string;
    seedMode: "clean" | "demo";
  }): Promise<UserRecord> => {
    const userId = crypto.randomUUID();
    const normalizedEmail = input.email.trim().toLowerCase();
    const baseCurrency = (input.baseCurrency || "AUD").toUpperCase();
    const now = new Date();

    const newUser: UserRecord = {
      id: userId,
      email: normalizedEmail,
      name: input.name.trim(),
      passwordHash: input.passwordHash,
      role: input.role,
      isActive: true,
      sessionVersion: 1,
      baseCurrency,
      lastLoginAt: now.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    if (await isDbReady()) {
      await db.insert(users).values({
        id: userId,
        email: newUser.email,
        name: newUser.name,
        passwordHash: newUser.passwordHash,
        role: newUser.role,
        isActive: true,
        sessionVersion: 1,
        baseCurrency: newUser.baseCurrency,
        lastLoginAt: now,
      });
      await seedDbWorkspace(userId, input.seedMode);
      return newUser;
    }

    inMemoryUsers.push(newUser);
    seedInMemoryWorkspace(userId, input.seedMode, false);
    return { ...newUser };
  },

  updateUser: async (
    userId: string,
    updates: {
      name?: string;
      email?: string;
      baseCurrency?: string;
      role?: "admin" | "user";
      isActive?: boolean;
      passwordHash?: string;
      bumpSession?: boolean;
    }
  ): Promise<UserRecord | null> => {
    if (await isDbReady()) {
      const existing = await getUserById(userId);
      if (!existing) return null;

      const nextSessionVersion = updates.bumpSession
        ? existing.sessionVersion + 1
        : existing.sessionVersion;

      const [updated] = await db
        .update(users)
        .set({
          name: updates.name !== undefined ? updates.name.trim() : existing.name,
          email:
            updates.email !== undefined
              ? updates.email.trim().toLowerCase()
              : existing.email,
          baseCurrency:
            updates.baseCurrency !== undefined
              ? updates.baseCurrency.toUpperCase()
              : existing.baseCurrency,
          role: updates.role !== undefined ? updates.role : existing.role,
          isActive: updates.isActive !== undefined ? updates.isActive : existing.isActive,
          passwordHash:
            updates.passwordHash !== undefined
              ? updates.passwordHash
              : existing.passwordHash,
          sessionVersion: nextSessionVersion,
          updatedAt: new Date(),
        })
        .where(eq(users.id, toUuid(userId)))
        .returning();

      return updated ? mapDbUser(updated) : null;
    }

    const user = inMemoryUsers.find((u) => u.id === userId);
    if (!user) return null;

    if (updates.name !== undefined) user.name = updates.name.trim();
    if (updates.email !== undefined) user.email = updates.email.trim().toLowerCase();
    if (updates.baseCurrency !== undefined)
      user.baseCurrency = updates.baseCurrency.toUpperCase();
    if (updates.role !== undefined) user.role = updates.role;
    if (updates.isActive !== undefined) user.isActive = updates.isActive;
    if (updates.passwordHash !== undefined) user.passwordHash = updates.passwordHash;
    if (updates.bumpSession) user.sessionVersion += 1;
    user.updatedAt = new Date().toISOString();

    return { ...user };
  },

  updateLastLogin: async (userId: string): Promise<void> => {
    const now = new Date();
    if (await isDbReady()) {
      await db
        .update(users)
        .set({ lastLoginAt: now })
        .where(eq(users.id, toUuid(userId)));
      return;
    }
    const user = inMemoryUsers.find((u) => u.id === userId);
    if (user) {
      user.lastLoginAt = now.toISOString();
    }
  },

  resetUserWorkspace: async (
    userId: string,
    seedMode: "clean" | "demo"
  ): Promise<void> => {
    if (await isDbReady()) {
      await wipeDbUserWorkspace(userId);
      await seedDbWorkspace(userId, seedMode);
      return;
    }

    wipeInMemoryUserWorkspace(userId);
    seedInMemoryWorkspace(userId, seedMode, false);
  },

  deleteUser: async (userId: string): Promise<void> => {
    if (await isDbReady()) {
      await wipeDbUserWorkspace(userId);
      await db.delete(users).where(eq(users.id, toUuid(userId)));
      return;
    }

    wipeInMemoryUserWorkspace(userId);
    const idx = inMemoryUsers.findIndex((u) => u.id === userId);
    if (idx !== -1) {
      inMemoryUsers.splice(idx, 1);
    }
  },

  clearAllUsersForTest: async (): Promise<void> => {
    inMemoryUsers.length = 0;
    inMemoryAccounts.length = 0;
    inMemoryCategories.length = 0;
    inMemoryRules.length = 0;
    inMemoryTransactions.length = 0;
    inMemoryBatches.length = 0;
    inMemoryAuditLogs.length = 0;
    inMemoryBudgetConfigs.length = 0;
    inMemorySubscriptions.length = 0;
    inMemoryCashFlowItems.length = 0;
    inMemoryGoalConfigs.clear();
    inMemoryFhssContributions.length = 0;
    inMemoryTaxProfiles.length = 0;
    inMemoryTaxAssets.length = 0;
    resetLoginRateLimiterForTest();
  },
};
