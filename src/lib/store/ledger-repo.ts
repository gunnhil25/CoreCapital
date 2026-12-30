import crypto from "crypto";
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  auditLogs,
  categories,
  importBatches,
  ledgerEntries,
  transactions,
} from "@/db/schema";
import { isAtoDeductionCategory } from "../australian-tax";
import { isDbReady } from "./db-lifecycle";
import {
  syncHouseholdOnTransactionEdit,
  syncHouseholdOnTransactionReversal,
} from "./household-repo";
import {
  applyInMemoryAccountBalanceDelta,
  inMemoryAuditLogs,
  inMemoryBatches,
  inMemoryCategories,
  inMemoryTransactions,
} from "./memory";
import {
  decodeTransactionCursor,
  encodeTransactionCursor,
  toUuid,
  type AuditLogItem,
  type ImportBatchItem,
  type PaginatedTransactionsQuery,
  type PaginatedTransactionsResult,
  type TransactionQueryFilters,
  type TransactionWithLedger,
} from "./types";
import { resolveActiveUserId } from "./users-repo";

export type DbTransactionExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

function compareTxDesc(a: TransactionWithLedger, b: TransactionWithLedger): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function resolveCategoryMatchSet(
  allCategories: Array<{ id: string; parentId: string | null }>,
  categoryId: string,
  includeSubcategories: boolean
): string[] {
  const targetUuid = toUuid(categoryId);
  const ids = new Set<string>([targetUuid]);
  if (includeSubcategories) {
    for (const c of allCategories) {
      if (c.parentId && toUuid(c.parentId) === targetUuid) {
        ids.add(toUuid(c.id));
      }
    }
  }
  return Array.from(ids);
}

function buildEntryDisplayMap(
  entryRows: Array<typeof ledgerEntries.$inferSelect>,
  catMap: Map<string, typeof categories.$inferSelect>
): Map<string, TransactionWithLedger["ledgerEntries"]> {
  const entryMap = new Map<string, TransactionWithLedger["ledgerEntries"]>();
  for (const le of entryRows) {
    const cat = le.categoryId ? catMap.get(le.categoryId) : undefined;
    const parent = cat?.parentId ? catMap.get(cat.parentId) : undefined;
    const categoryDisplayName = cat
      ? parent
        ? `${parent.name} › ${cat.name}`
        : cat.name
      : "Uncategorized";
    const list = entryMap.get(le.transactionId) || [];
    list.push({
      id: le.id,
      transactionId: le.transactionId,
      accountId: le.accountId,
      categoryId: le.categoryId,
      categoryName: categoryDisplayName,
      categoryColor: cat?.color || "#64748b",
      entryType: le.entryType as "debit" | "credit",
      amount: le.amount,
      description: le.description,
      isReversal: le.isReversal,
      reversedEntryId: le.reversedEntryId,
      sequenceIndex: le.sequenceIndex,
    });
    entryMap.set(le.transactionId, list);
  }
  return entryMap;
}

function mapDbTransactionRow(
  t: typeof transactions.$inferSelect,
  accMap: Map<string, string>,
  entryMap: Map<string, TransactionWithLedger["ledgerEntries"]>
): TransactionWithLedger {
  return {
    id: t.id,
    userId: t.userId,
    accountId: t.accountId,
    accountName: accMap.get(t.accountId) || "Account",
    importBatchId: t.importBatchId,
    date: t.date,
    postedDate: t.postedDate,
    amount: t.amount,
    currency: t.currency,
    merchant: t.merchant,
    cleanDescription: t.cleanDescription,
    rawDescription: t.rawDescription,
    status: t.status as "pending" | "posted" | "reversed",
    isSplit: t.isSplit,
    isReversal: t.isReversal,
    reversesTransactionId: t.reversesTransactionId,
    reversalReason: t.reversalReason,
    deduplicationHash: t.deduplicationHash,
    notes: t.notes,
    taxDeductionCategory: isAtoDeductionCategory(t.taxDeductionCategory)
      ? t.taxDeductionCategory
      : null,
    workUsePercent:
      t.workUsePercent !== null && t.workUsePercent !== undefined
        ? parseFloat(t.workUsePercent)
        : 100,
    createdAt: t.createdAt.toISOString(),
    ledgerEntries: entryMap.get(t.id) || [],
  };
}

function filterTransactionsInMemory(
  source: TransactionWithLedger[],
  filters?: TransactionQueryFilters,
  categoryMatchUuids?: Set<string>
): TransactionWithLedger[] {
  let list = [...source];

  if (filters?.accountId && filters.accountId !== "all") {
    list = list.filter(
      (t) => t.accountId === filters.accountId || toUuid(t.accountId) === toUuid(filters.accountId!)
    );
  }

  if (filters?.categoryId && filters.categoryId !== "all") {
    const matchSet = categoryMatchUuids || new Set([toUuid(filters.categoryId)]);
    list = list.filter((t) =>
      t.ledgerEntries.some((le) => le.categoryId && matchSet.has(toUuid(le.categoryId)))
    );
  }

  if (filters?.status && filters.status !== "all") {
    list = list.filter((t) => t.status === filters.status);
  }

  if (filters?.excludeReversals) {
    list = list.filter((t) => !t.isReversal);
  }

  const transferCatIds = new Set(
    inMemoryCategories
      .filter((c) => c.type === "transfer")
      .map((c) => toUuid(c.id))
  );
  const isTransferTx = (t: TransactionWithLedger) =>
    t.ledgerEntries.length > 0 &&
    t.ledgerEntries.every(
      (le) => le.categoryId && transferCatIds.has(toUuid(le.categoryId))
    );

  if (filters?.type === "expense") {
    list = list.filter((t) => (parseFloat(t.amount) || 0) < 0 && !isTransferTx(t));
  } else if (filters?.type === "income") {
    list = list.filter((t) => (parseFloat(t.amount) || 0) > 0 && !isTransferTx(t));
  } else if (filters?.type === "transfer") {
    list = list.filter((t) => isTransferTx(t));
  } else if (filters?.type === "split") {
    list = list.filter((t) => t.isSplit);
  }

  if (filters?.dateFrom) {
    list = list.filter((t) => t.date >= filters.dateFrom!);
  }

  if (filters?.dateTo) {
    list = list.filter((t) => t.date <= filters.dateTo!);
  }

  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    list = list.filter(
      (t) =>
        t.cleanDescription.toLowerCase().includes(q) ||
        (t.merchant && t.merchant.toLowerCase().includes(q)) ||
        t.rawDescription.toLowerCase().includes(q) ||
        (t.notes && t.notes.toLowerCase().includes(q)) ||
        t.amount.toLowerCase().includes(q) ||
        t.ledgerEntries.some((le) => (le.categoryName || "").toLowerCase().includes(q))
    );
  }

  return list.sort(compareTxDesc);
}

export async function insertDbTransactionWithLedger(
  trx: DbTransactionExecutor,
  tx: TransactionWithLedger,
  options?: { updateAccountBalance?: boolean }
): Promise<{ dbTxId: string; dbUserId: string; dbAccountId: string }> {
  const dbTxId = toUuid(tx.id);
  const dbUserId = toUuid(tx.userId);
  const dbAccountId = toUuid(tx.accountId);
  const shouldUpdateBalance = options?.updateAccountBalance !== false;

  await trx.insert(transactions).values({
    id: dbTxId,
    userId: dbUserId,
    accountId: dbAccountId,
    importBatchId: tx.importBatchId ? toUuid(tx.importBatchId) : null,
    date: tx.date,
    postedDate: tx.postedDate || tx.date,
    amount: tx.amount,
    currency: tx.currency,
    merchant: tx.merchant || null,
    cleanDescription: tx.cleanDescription,
    rawDescription: tx.rawDescription,
    status: tx.status,
    isSplit: tx.isSplit,
    isReversal: tx.isReversal,
    reversesTransactionId: tx.reversesTransactionId
      ? toUuid(tx.reversesTransactionId)
      : null,
    reversalReason: tx.reversalReason || null,
    deduplicationHash: tx.deduplicationHash || null,
    notes: tx.notes || null,
    taxDeductionCategory: tx.taxDeductionCategory || null,
    workUsePercent: (tx.workUsePercent ?? 100).toFixed(2),
    createdAt: new Date(tx.createdAt),
  });

  if (tx.ledgerEntries.length > 0) {
    await trx.insert(ledgerEntries).values(
      tx.ledgerEntries.map((le) => ({
        id: toUuid(le.id),
        transactionId: dbTxId,
        accountId: dbAccountId,
        categoryId: le.categoryId ? toUuid(le.categoryId) : null,
        entryType: le.entryType,
        amount: le.amount,
        description: le.description || null,
        isReversal: le.isReversal,
        reversedEntryId: le.reversedEntryId ? toUuid(le.reversedEntryId) : null,
        sequenceIndex: le.sequenceIndex,
      }))
    );
  }

  if (shouldUpdateBalance) {
    await trx
      .update(accounts)
      .set({
        currentBalance: sql`${accounts.currentBalance} + ${tx.amount}::numeric`,
        updatedAt: new Date(),
      })
      .where(eq(accounts.id, dbAccountId));
  }

  return { dbTxId, dbUserId, dbAccountId };
}

export async function getTransactions(
  filters?: TransactionQueryFilters,
  explicitUserId?: string
): Promise<TransactionWithLedger[]> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return [];
  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const [txRows, rawEntryRows, accountRows, categoryRows] = await Promise.all([
      db
        .select()
        .from(transactions)
        .where(eq(transactions.userId, dbUserId))
        .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id)),
      db
        .select({ le: ledgerEntries })
        .from(ledgerEntries)
        .innerJoin(transactions, eq(ledgerEntries.transactionId, transactions.id))
        .where(eq(transactions.userId, dbUserId))
        .orderBy(asc(ledgerEntries.sequenceIndex)),
      db.select().from(accounts).where(eq(accounts.userId, dbUserId)),
      db.select().from(categories).where(eq(categories.userId, dbUserId)),
    ]);
    const entryRows = rawEntryRows.map((r) => r.le);
    const accMap = new Map(accountRows.map((a) => [a.id, a.name]));
    const catMap = new Map(categoryRows.map((c) => [c.id, c]));
    const entryMap = buildEntryDisplayMap(entryRows, catMap);
    const mapped = txRows.map((t) => mapDbTransactionRow(t, accMap, entryMap));

    return filterTransactionsInMemory(mapped, filters);
  }

  const memCatMap = new Map(
    inMemoryCategories.filter((c) => c.userId === userId).map((c) => [c.id, c])
  );
  const userTx = inMemoryTransactions
    .filter((t) => t.userId === userId)
    .map((t) => ({
      ...t,
      ledgerEntries: t.ledgerEntries.map((le) => {
        const cat = le.categoryId ? memCatMap.get(le.categoryId) : undefined;
        if (!cat) return le;
        const parent = cat.parentId ? memCatMap.get(cat.parentId) : undefined;
        return {
          ...le,
          categoryName: parent ? `${parent.name} › ${cat.name}` : cat.name,
          categoryColor: cat.color,
        };
      }),
    }));
  return filterTransactionsInMemory(userTx, filters);
}

export async function getTransactionsPaginated(
  query?: PaginatedTransactionsQuery,
  explicitUserId?: string
): Promise<PaginatedTransactionsResult> {
  const emptyResult: PaginatedTransactionsResult = {
    items: [],
    nextCursor: null,
    hasMore: false,
    totalMatchingCount: 0,
    summary: { activeCount: 0, totalInflow: 0, totalOutflow: 0, netCashFlow: 0 },
    ledgerStats: { total: 0, posted: 0, reversed: 0, reversals: 0 },
  };

  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return emptyResult;

  const limit = Math.min(250, Math.max(1, Math.floor(query?.limit ?? 50)));
  const cursor = decodeTransactionCursor(query?.cursor);
  const includeSubcategories = query?.includeSubcategories !== false;

  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const [accountRows, categoryRows] = await Promise.all([
      db.select().from(accounts).where(eq(accounts.userId, dbUserId)),
      db.select().from(categories).where(eq(categories.userId, dbUserId)),
    ]);

    const accMap = new Map(accountRows.map((a) => [a.id, a.name]));
    const catMap = new Map(categoryRows.map((c) => [c.id, c]));

    const baseConditions: SQL[] = [eq(transactions.userId, dbUserId)];

    if (query?.accountId && query.accountId !== "all") {
      baseConditions.push(eq(transactions.accountId, toUuid(query.accountId)));
    }

    if (query?.status && query.status !== "all") {
      baseConditions.push(eq(transactions.status, query.status));
    }

    if (query?.excludeReversals) {
      baseConditions.push(eq(transactions.isReversal, false));
    }

    const transferCatUuids = categoryRows
      .filter((c) => c.type === "transfer")
      .map((c) => c.id);

    const txIdsForTransfers =
      transferCatUuids.length > 0
        ? db
            .select({ id: ledgerEntries.transactionId })
            .from(ledgerEntries)
            .where(inArray(ledgerEntries.categoryId, transferCatUuids))
        : null;

    if (query?.type === "expense") {
      baseConditions.push(sql`${transactions.amount}::numeric < 0`);
      if (txIdsForTransfers) {
        baseConditions.push(sql`${transactions.id} NOT IN (${txIdsForTransfers})`);
      }
    } else if (query?.type === "income") {
      baseConditions.push(sql`${transactions.amount}::numeric > 0`);
      if (txIdsForTransfers) {
        baseConditions.push(sql`${transactions.id} NOT IN (${txIdsForTransfers})`);
      }
    } else if (query?.type === "transfer") {
      if (txIdsForTransfers) {
        baseConditions.push(inArray(transactions.id, txIdsForTransfers));
      } else {
        baseConditions.push(sql`1 = 0`);
      }
    } else if (query?.type === "split") {
      baseConditions.push(eq(transactions.isSplit, true));
    }

    if (query?.dateFrom) {
      baseConditions.push(gte(transactions.date, query.dateFrom));
    }

    if (query?.dateTo) {
      baseConditions.push(lte(transactions.date, query.dateTo));
    }

    if (query?.categoryId && query.categoryId !== "all") {
      const catUuids = resolveCategoryMatchSet(
        categoryRows,
        query.categoryId,
        includeSubcategories
      );
      const txIdsForCat = db
        .select({ id: ledgerEntries.transactionId })
        .from(ledgerEntries)
        .where(inArray(ledgerEntries.categoryId, catUuids));
      baseConditions.push(inArray(transactions.id, txIdsForCat));
    }

    if (query?.search && query.search.trim()) {
      const qLower = query.search.trim().toLowerCase();
      const pattern = `%${escapeSqlLike(query.search.trim())}%`;
      const matchingCatIds = categoryRows
        .filter((c) => {
          const parent = c.parentId ? catMap.get(c.parentId) : undefined;
          const display = parent ? `${parent.name} › ${c.name}` : c.name;
          return display.toLowerCase().includes(qLower);
        })
        .map((c) => c.id);

      const searchParts: SQL[] = [
        sql`${transactions.cleanDescription} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${transactions.rawDescription} ILIKE ${pattern} ESCAPE '\\'`,
        sql`COALESCE(${transactions.merchant}, '') ILIKE ${pattern} ESCAPE '\\'`,
        sql`COALESCE(${transactions.notes}, '') ILIKE ${pattern} ESCAPE '\\'`,
        sql`${transactions.amount}::text ILIKE ${pattern} ESCAPE '\\'`,
      ];

      if (matchingCatIds.length > 0) {
        const txIdsByCatName = db
          .select({ id: ledgerEntries.transactionId })
          .from(ledgerEntries)
          .where(inArray(ledgerEntries.categoryId, matchingCatIds));
        searchParts.push(inArray(transactions.id, txIdsByCatName));
      }

      const searchClause = or(...searchParts);
      if (searchClause) {
        baseConditions.push(searchClause);
      }
    }

    const pageConditions: SQL[] = [...baseConditions];
    if (cursor) {
      const cursorTs = new Date(cursor.createdAt);
      const cursorId = toUuid(cursor.id);
      const cursorClause = or(
        lt(transactions.date, cursor.date),
        and(eq(transactions.date, cursor.date), lt(transactions.createdAt, cursorTs)),
        and(
          eq(transactions.date, cursor.date),
          eq(transactions.createdAt, cursorTs),
          sql`${transactions.id}::text < ${cursorId}`
        )
      );
      if (cursorClause) {
        pageConditions.push(cursorClause);
      }
    }

    const baseWhere = and(...baseConditions);
    const pageWhere = and(...pageConditions);

    const [txRows, aggregateRows, ledgerStatRows] = await Promise.all([
      db
        .select()
        .from(transactions)
        .where(pageWhere)
        .orderBy(
          desc(transactions.date),
          desc(transactions.createdAt),
          sql`${transactions.id}::text DESC`
        )
        .limit(limit + 1),
      db
        .select({
          totalMatchingCount: sql<number>`count(*)::int`,
          activeCount: sql<number>`count(*) filter (where ${transactions.status} = 'posted' and not ${transactions.isReversal})::int`,
          totalInflow: txIdsForTransfers
            ? sql<string>`coalesce(sum(case when ${transactions.status} = 'posted' and not ${transactions.isReversal} and ${transactions.amount}::numeric > 0 and ${transactions.id} NOT IN (${txIdsForTransfers}) then ${transactions.amount}::numeric else 0 end), 0)::text`
            : sql<string>`coalesce(sum(case when ${transactions.status} = 'posted' and not ${transactions.isReversal} and ${transactions.amount}::numeric > 0 then ${transactions.amount}::numeric else 0 end), 0)::text`,
          totalOutflow: txIdsForTransfers
            ? sql<string>`coalesce(sum(case when ${transactions.status} = 'posted' and not ${transactions.isReversal} and ${transactions.amount}::numeric < 0 and ${transactions.id} NOT IN (${txIdsForTransfers}) then abs(${transactions.amount}::numeric) else 0 end), 0)::text`
            : sql<string>`coalesce(sum(case when ${transactions.status} = 'posted' and not ${transactions.isReversal} and ${transactions.amount}::numeric < 0 then abs(${transactions.amount}::numeric) else 0 end), 0)::text`,
        })
        .from(transactions)
        .where(baseWhere),
      db
        .select({
          total: sql<number>`count(*)::int`,
          posted: sql<number>`count(*) filter (where ${transactions.status} = 'posted' and not ${transactions.isReversal})::int`,
          reversed: sql<number>`count(*) filter (where ${transactions.status} = 'reversed' and not ${transactions.isReversal})::int`,
          reversals: sql<number>`count(*) filter (where ${transactions.isReversal})::int`,
        })
        .from(transactions)
        .where(eq(transactions.userId, dbUserId)),
    ]);

    const hasMore = txRows.length > limit;
    const pageRows = hasMore ? txRows.slice(0, limit) : txRows;
    const pageTxIds = pageRows.map((r) => r.id);

    const entryRows =
      pageTxIds.length > 0
        ? await db
            .select()
            .from(ledgerEntries)
            .where(inArray(ledgerEntries.transactionId, pageTxIds))
            .orderBy(asc(ledgerEntries.sequenceIndex))
        : [];

    const entryMap = buildEntryDisplayMap(entryRows, catMap);
    const items = pageRows.map((t) => mapDbTransactionRow(t, accMap, entryMap));

    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeTransactionCursor({
            date: last.date,
            createdAt: last.createdAt,
            id: last.id,
          })
        : null;

    const agg = aggregateRows[0];
    const totalInflow = Math.round((parseFloat(agg?.totalInflow || "0") || 0) * 100) / 100;
    const totalOutflow = Math.round((parseFloat(agg?.totalOutflow || "0") || 0) * 100) / 100;
    const stats = ledgerStatRows[0];

    return {
      items,
      nextCursor,
      hasMore,
      totalMatchingCount: agg?.totalMatchingCount ?? items.length,
      summary: {
        activeCount: agg?.activeCount ?? 0,
        totalInflow,
        totalOutflow,
        netCashFlow: Math.round((totalInflow - totalOutflow) * 100) / 100,
      },
      ledgerStats: {
        total: stats?.total ?? 0,
        posted: stats?.posted ?? 0,
        reversed: stats?.reversed ?? 0,
        reversals: stats?.reversals ?? 0,
      },
    };
  }

  // In-memory parity path
  const userCats = inMemoryCategories.filter((c) => c.userId === userId);
  const memCatMap = new Map(userCats.map((c) => [c.id, c]));
  const allUserTx = inMemoryTransactions
    .filter((t) => t.userId === userId)
    .map((t) => ({
      ...t,
      ledgerEntries: t.ledgerEntries.map((le) => {
        const cat = le.categoryId ? memCatMap.get(le.categoryId) : undefined;
        if (!cat) return le;
        const parent = cat.parentId ? memCatMap.get(cat.parentId) : undefined;
        return {
          ...le,
          categoryName: parent ? `${parent.name} › ${cat.name}` : cat.name,
          categoryColor: cat.color,
        };
      }),
    }));

  const ledgerStats = {
    total: allUserTx.length,
    posted: 0,
    reversed: 0,
    reversals: 0,
  };
  for (const tx of allUserTx) {
    if (tx.isReversal) {
      ledgerStats.reversals += 1;
    } else if (tx.status === "reversed") {
      ledgerStats.reversed += 1;
    } else if (tx.status === "posted") {
      ledgerStats.posted += 1;
    }
  }

  const categoryMatchUuids =
    query?.categoryId && query.categoryId !== "all"
      ? new Set(resolveCategoryMatchSet(userCats, query.categoryId, includeSubcategories))
      : undefined;

  const filtered = filterTransactionsInMemory(allUserTx, query, categoryMatchUuids);

  let activeCount = 0;
  let totalInflow = 0;
  let totalOutflow = 0;
  const memTransferCatIds = new Set(
    userCats.filter((c) => c.type === "transfer").map((c) => toUuid(c.id))
  );
  for (const tx of filtered) {
    if (tx.status === "posted" && !tx.isReversal) {
      activeCount += 1;
      const isTransfer =
        tx.ledgerEntries.length > 0 &&
        tx.ledgerEntries.every(
          (le) => le.categoryId && memTransferCatIds.has(toUuid(le.categoryId))
        );
      if (isTransfer) continue;
      const amt = parseFloat(tx.amount) || 0;
      if (amt > 0) totalInflow += amt;
      else if (amt < 0) totalOutflow += Math.abs(amt);
    }
  }
  totalInflow = Math.round(totalInflow * 100) / 100;
  totalOutflow = Math.round(totalOutflow * 100) / 100;

  const afterCursor = cursor
    ? filtered.filter((tx) => {
        if (tx.date < cursor.date) return true;
        if (tx.date > cursor.date) return false;
        if (tx.createdAt < cursor.createdAt) return true;
        if (tx.createdAt > cursor.createdAt) return false;
        return tx.id < cursor.id;
      })
    : filtered;

  const hasMore = afterCursor.length > limit;
  const items = hasMore ? afterCursor.slice(0, limit) : afterCursor;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeTransactionCursor({
          date: last.date,
          createdAt: last.createdAt,
          id: last.id,
        })
      : null;

  return {
    items,
    nextCursor,
    hasMore,
    totalMatchingCount: filtered.length,
    summary: {
      activeCount,
      totalInflow,
      totalOutflow,
      netCashFlow: Math.round((totalInflow - totalOutflow) * 100) / 100,
    },
    ledgerStats,
  };
}

export async function getTransactionById(
  id: string,
  explicitUserId?: string
): Promise<TransactionWithLedger | undefined> {
  const userId = await resolveActiveUserId(explicitUserId);
  if (!userId) return undefined;
  if (await isDbReady()) {
    const dbUserId = toUuid(userId);
    const dbTxId = toUuid(id);
    const txRows = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, dbTxId), eq(transactions.userId, dbUserId)))
      .limit(1);
    if (txRows.length === 0) return undefined;

    const [entryRows, accountRows, categoryRows] = await Promise.all([
      db
        .select()
        .from(ledgerEntries)
        .where(eq(ledgerEntries.transactionId, dbTxId))
        .orderBy(asc(ledgerEntries.sequenceIndex)),
      db.select().from(accounts).where(eq(accounts.userId, dbUserId)),
      db.select().from(categories).where(eq(categories.userId, dbUserId)),
    ]);

    const accMap = new Map(accountRows.map((a) => [a.id, a.name]));
    const catMap = new Map(categoryRows.map((c) => [c.id, c]));
    const entryMap = buildEntryDisplayMap(entryRows, catMap);
    return mapDbTransactionRow(txRows[0], accMap, entryMap);
  }
  return inMemoryTransactions.find((t) => t.id === id && t.userId === userId);
}

export async function addTransaction(tx: TransactionWithLedger): Promise<void> {
  if (await isDbReady()) {
    await db.transaction(async (trx) => {
      const { dbTxId, dbUserId } = await insertDbTransactionWithLedger(trx, tx);
      await trx.insert(auditLogs).values({
        id: crypto.randomUUID(),
        userId: dbUserId,
        entityType: "transaction",
        entityId: dbTxId,
        action: tx.isReversal ? "REVERSAL" : tx.isSplit ? "SPLIT" : "INSERT",
        reason: tx.reversalReason || "Transaction entry",
      });
    });
    return;
  }

  inMemoryTransactions.unshift(tx);
  applyInMemoryAccountBalanceDelta(tx.userId, tx.accountId, tx.amount);

  inMemoryAuditLogs.unshift({
    id: crypto.randomUUID(),
    userId: tx.userId,
    entityType: "transaction",
    entityId: tx.id,
    action: tx.isReversal ? "REVERSAL" : tx.isSplit ? "SPLIT" : "INSERT",
    reason: tx.reversalReason || "Transaction entry",
    timestamp: new Date().toISOString(),
  });
}

export const ledgerRepo = {
  getBatches: async (explicitUserId?: string): Promise<ImportBatchItem[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];
    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(importBatches)
        .where(eq(importBatches.userId, toUuid(userId)))
        .orderBy(desc(importBatches.importedAt));
      return rows.map((b) => ({
        id: b.id,
        userId: b.userId,
        accountId: b.accountId,
        fileName: b.fileName,
        fileHash: b.fileHash,
        bankFormat: b.bankFormat,
        totalRows: b.totalRows,
        importedRows: b.importedRows,
        duplicateRows: b.duplicateRows,
        status: b.status,
        importedAt: b.importedAt.toISOString(),
      }));
    }
    return inMemoryBatches.filter((b) => b.userId === userId).map((b) => ({ ...b }));
  },

  getAuditLogs: async (explicitUserId?: string): Promise<AuditLogItem[]> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return [];
    if (await isDbReady()) {
      const rows = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.userId, toUuid(userId)))
        .orderBy(desc(auditLogs.timestamp))
        .limit(100);
      return rows.map((a) => ({
        id: a.id,
        userId: a.userId || undefined,
        entityType: a.entityType,
        entityId: a.entityId,
        action: a.action,
        reason: a.reason || "",
        timestamp: a.timestamp.toISOString(),
      }));
    }
    return inMemoryAuditLogs.filter((a) => !a.userId || a.userId === userId);
  },

  getTransactions,
  getTransactionsPaginated,
  getTransactionById,
  addTransaction,

  markTransactionReversed: async (
    transactionId: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;
    if (await isDbReady()) {
      await db
        .update(transactions)
        .set({ status: "reversed", updatedAt: new Date() })
        .where(
          and(
            eq(transactions.id, toUuid(transactionId)),
            eq(transactions.userId, toUuid(userId))
          )
        );
      return;
    }

    const tx = inMemoryTransactions.find(
      (t) => t.id === transactionId && t.userId === userId
    );
    if (tx) {
      tx.status = "reversed";
    }
  },

  reverseTransactionImmutably: async (params: {
    originalTransactionId: string;
    reversalTx: TransactionWithLedger;
    preserveAccountBalance?: boolean;
  }): Promise<void> => {
    const { originalTransactionId, reversalTx, preserveAccountBalance = false } = params;

    if (await isDbReady()) {
      const dbOrigId = toUuid(originalTransactionId);
      const dbUserId = toUuid(reversalTx.userId);

      await db.transaction(async (trx) => {
        const updatedOrig = await trx
          .update(transactions)
          .set({ status: "reversed", updatedAt: new Date() })
          .where(
            and(
              eq(transactions.id, dbOrigId),
              eq(transactions.userId, dbUserId),
              eq(transactions.status, "posted"),
              eq(transactions.isReversal, false)
            )
          )
          .returning({ id: transactions.id });

        if (updatedOrig.length === 0) {
          throw new Error("This transaction has already been reversed.");
        }

        const revInserted = await insertDbTransactionWithLedger(trx, reversalTx, {
          updateAccountBalance: !preserveAccountBalance,
        });
        await trx.insert(auditLogs).values({
          id: crypto.randomUUID(),
          userId: revInserted.dbUserId,
          entityType: "transaction",
          entityId: revInserted.dbTxId,
          action: "REVERSAL",
          previousState: { reversesTransactionId: originalTransactionId },
          reason: reversalTx.reversalReason || "Transaction reversal",
          timestamp: new Date(reversalTx.createdAt),
        });
        await syncHouseholdOnTransactionReversal(
          originalTransactionId,
          reversalTx.userId,
          trx
        );
      });
      return;
    }

    const orig = inMemoryTransactions.find(
      (t) => t.id === originalTransactionId && t.userId === reversalTx.userId
    );
    if (!orig || orig.status !== "posted" || orig.isReversal) {
      throw new Error("This transaction has already been reversed.");
    }

    orig.status = "reversed";
    inMemoryTransactions.unshift(reversalTx);
    if (!preserveAccountBalance) {
      applyInMemoryAccountBalanceDelta(
        reversalTx.userId,
        reversalTx.accountId,
        reversalTx.amount
      );
    }
    await syncHouseholdOnTransactionReversal(originalTransactionId, reversalTx.userId);
    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId: reversalTx.userId,
      entityType: "transaction",
      entityId: reversalTx.id,
      action: "REVERSAL",
      reason: reversalTx.reversalReason || "Transaction reversal",
      timestamp: reversalTx.createdAt,
    });
  },

  replaceTransactionImmutably: async (params: {
    originalTransactionId: string;
    reversalTx: TransactionWithLedger;
    replacementTx: TransactionWithLedger;
    editReason: string;
  }): Promise<void> => {
    const { originalTransactionId, reversalTx, replacementTx, editReason } = params;

    if (await isDbReady()) {
      const dbOrigId = toUuid(originalTransactionId);
      const dbUserId = toUuid(replacementTx.userId);

      await db.transaction(async (trx) => {
        const updatedOrig = await trx
          .update(transactions)
          .set({ status: "reversed", updatedAt: new Date() })
          .where(
            and(
              eq(transactions.id, dbOrigId),
              eq(transactions.userId, dbUserId),
              eq(transactions.status, "posted"),
              eq(transactions.isReversal, false)
            )
          )
          .returning({ id: transactions.id });

        if (updatedOrig.length === 0) {
          throw new Error("Original transaction is already reversed or unavailable for edit.");
        }

        const revInserted = await insertDbTransactionWithLedger(trx, reversalTx);
        await trx.insert(auditLogs).values({
          id: crypto.randomUUID(),
          userId: revInserted.dbUserId,
          entityType: "transaction",
          entityId: revInserted.dbTxId,
          action: "REVERSAL",
          previousState: { reversesTransactionId: originalTransactionId },
          reason: editReason,
          timestamp: new Date(reversalTx.createdAt),
        });

        const repInserted = await insertDbTransactionWithLedger(trx, replacementTx);
        await trx.insert(auditLogs).values({
          id: crypto.randomUUID(),
          userId: repInserted.dbUserId,
          entityType: "transaction",
          entityId: repInserted.dbTxId,
          action: "EDIT",
          previousState: { replacedTransactionId: originalTransactionId },
          reason: editReason,
          timestamp: new Date(replacementTx.createdAt),
        });
        await syncHouseholdOnTransactionEdit(originalTransactionId, replacementTx, trx);
      });
      return;
    }

    const orig = inMemoryTransactions.find(
      (t) => t.id === originalTransactionId && t.userId === replacementTx.userId
    );
    if (!orig || orig.status !== "posted" || orig.isReversal) {
      throw new Error("Original transaction is already reversed or unavailable for edit.");
    }

    orig.status = "reversed";

    inMemoryTransactions.unshift(reversalTx);
    applyInMemoryAccountBalanceDelta(reversalTx.userId, reversalTx.accountId, reversalTx.amount);
    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId: reversalTx.userId,
      entityType: "transaction",
      entityId: reversalTx.id,
      action: "REVERSAL",
      reason: editReason,
      timestamp: reversalTx.createdAt,
    });

    inMemoryTransactions.unshift(replacementTx);
    applyInMemoryAccountBalanceDelta(
      replacementTx.userId,
      replacementTx.accountId,
      replacementTx.amount
    );
    await syncHouseholdOnTransactionEdit(originalTransactionId, replacementTx);
    inMemoryAuditLogs.unshift({
      id: crypto.randomUUID(),
      userId: replacementTx.userId,
      entityType: "transaction",
      entityId: replacementTx.id,
      action: "EDIT",
      reason: editReason,
      timestamp: replacementTx.createdAt,
    });
  },

  hasDeduplicationHash: async (
    hash: string,
    explicitUserId?: string
  ): Promise<boolean> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return false;
    if (await isDbReady()) {
      const existing = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.deduplicationHash, hash),
            eq(transactions.userId, toUuid(userId)),
            eq(transactions.status, "posted"),
            eq(transactions.isReversal, false)
          )
        )
        .limit(1);
      return existing.length > 0;
    }
    return inMemoryTransactions.some(
      (t) =>
        t.deduplicationHash === hash &&
        t.userId === userId &&
        t.status === "posted" &&
        !t.isReversal
    );
  },

  updateLedgerEntryCategory: async (
    entryId: string,
    category: { id: string; name: string; color: string },
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;

    if (await isDbReady()) {
      const dbUserId = toUuid(userId);
      const userTxIds = db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.userId, dbUserId));
      await db
        .update(ledgerEntries)
        .set({ categoryId: toUuid(category.id) })
        .where(
          and(
            eq(ledgerEntries.id, toUuid(entryId)),
            inArray(ledgerEntries.transactionId, userTxIds)
          )
        );
      return;
    }

    for (const tx of inMemoryTransactions) {
      if (tx.userId !== userId) continue;
      const entry = tx.ledgerEntries.find((le) => le.id === entryId);
      if (entry) {
        entry.categoryId = category.id;
        entry.categoryName = category.name;
        entry.categoryColor = category.color;
        break;
      }
    }
  },

  addImportBatch: async (batch: ImportBatchItem): Promise<void> => {
    if (await isDbReady()) {
      await db.insert(importBatches).values({
        id: toUuid(batch.id),
        userId: toUuid(batch.userId),
        accountId: toUuid(batch.accountId),
        fileName: batch.fileName,
        fileHash: batch.fileHash,
        bankFormat: batch.bankFormat,
        totalRows: batch.totalRows,
        importedRows: batch.importedRows,
        duplicateRows: batch.duplicateRows,
        status: batch.status,
        importedAt: new Date(batch.importedAt),
      });
      return;
    }
    inMemoryBatches.unshift(batch);
  },

  commitCsvImportBatch: async (params: {
    batch: ImportBatchItem;
    transactionsToInsert: TransactionWithLedger[];
    preserveAccountBalance?: boolean;
  }): Promise<void> => {
    const { batch, transactionsToInsert, preserveAccountBalance = false } = params;
    if (await isDbReady()) {
      await db.transaction(async (trx) => {
        // Insert parent import_batches row FIRST to satisfy transactions.import_batch_id FK
        await trx.insert(importBatches).values({
          id: toUuid(batch.id),
          userId: toUuid(batch.userId),
          accountId: toUuid(batch.accountId),
          fileName: batch.fileName,
          fileHash: batch.fileHash,
          bankFormat: batch.bankFormat,
          totalRows: batch.totalRows,
          importedRows: batch.importedRows,
          duplicateRows: batch.duplicateRows,
          status: batch.status,
          importedAt: new Date(batch.importedAt),
        });

        for (const tx of transactionsToInsert) {
          await insertDbTransactionWithLedger(trx, tx, {
            updateAccountBalance: !preserveAccountBalance,
          });
        }

        if (transactionsToInsert.length > 0) {
          await trx.insert(auditLogs).values({
            id: crypto.randomUUID(),
            userId: toUuid(batch.userId),
            entityType: "import_batch",
            entityId: toUuid(batch.id),
            action: "IMPORT",
            reason: `Imported ${transactionsToInsert.length} transactions from ${batch.fileName}${
              preserveAccountBalance ? " (historical balance preserved)" : ""
            }`,
            timestamp: new Date(batch.importedAt),
          });
        }
      });
      return;
    }

    inMemoryBatches.unshift(batch);
    for (const tx of transactionsToInsert) {
      inMemoryTransactions.unshift(tx);
      if (!preserveAccountBalance) {
        applyInMemoryAccountBalanceDelta(tx.userId, tx.accountId, tx.amount);
      }
    }
    if (transactionsToInsert.length > 0) {
      inMemoryAuditLogs.unshift({
        id: crypto.randomUUID(),
        userId: batch.userId,
        entityType: "import_batch",
        entityId: batch.id,
        action: "IMPORT",
        reason: `Imported ${transactionsToInsert.length} transactions from ${batch.fileName}${
          preserveAccountBalance ? " (historical balance preserved)" : ""
        }`,
        timestamp: batch.importedAt,
      });
    }
  },

  addTransferTransactions: async (params: {
    outgoingTx: TransactionWithLedger;
    incomingTx: TransactionWithLedger;
  }): Promise<void> => {
    const { outgoingTx, incomingTx } = params;
    if (await isDbReady()) {
      await db.transaction(async (trx) => {
        const outRes = await insertDbTransactionWithLedger(trx, outgoingTx);
        const inRes = await insertDbTransactionWithLedger(trx, incomingTx);
        await trx.insert(auditLogs).values([
          {
            id: crypto.randomUUID(),
            userId: outRes.dbUserId,
            entityType: "transaction",
            entityId: outRes.dbTxId,
            action: "TRANSFER",
            newState: { pairedTransactionId: inRes.dbTxId, direction: "out" },
            reason: outgoingTx.cleanDescription,
            timestamp: new Date(outgoingTx.createdAt),
          },
          {
            id: crypto.randomUUID(),
            userId: inRes.dbUserId,
            entityType: "transaction",
            entityId: inRes.dbTxId,
            action: "TRANSFER",
            newState: { pairedTransactionId: outRes.dbTxId, direction: "in" },
            reason: incomingTx.cleanDescription,
            timestamp: new Date(incomingTx.createdAt),
          },
        ]);
      });
      return;
    }

    inMemoryTransactions.unshift(incomingTx);
    applyInMemoryAccountBalanceDelta(incomingTx.userId, incomingTx.accountId, incomingTx.amount);
    inMemoryTransactions.unshift(outgoingTx);
    applyInMemoryAccountBalanceDelta(outgoingTx.userId, outgoingTx.accountId, outgoingTx.amount);

    inMemoryAuditLogs.unshift(
      {
        id: crypto.randomUUID(),
        userId: incomingTx.userId,
        entityType: "transaction",
        entityId: incomingTx.id,
        action: "TRANSFER",
        reason: incomingTx.cleanDescription,
        timestamp: incomingTx.createdAt,
      },
      {
        id: crypto.randomUUID(),
        userId: outgoingTx.userId,
        entityType: "transaction",
        entityId: outgoingTx.id,
        action: "TRANSFER",
        reason: outgoingTx.cleanDescription,
        timestamp: outgoingTx.createdAt,
      }
    );
  },

  markImportBatchReversed: async (
    batchId: string,
    explicitUserId?: string
  ): Promise<void> => {
    const userId = await resolveActiveUserId(explicitUserId);
    if (!userId) return;
    if (await isDbReady()) {
      await db
        .update(importBatches)
        .set({ status: "reversed" })
        .where(
          and(
            eq(importBatches.id, toUuid(batchId)),
            eq(importBatches.userId, toUuid(userId))
          )
        );
      return;
    }
    const batch = inMemoryBatches.find((b) => b.id === batchId && b.userId === userId);
    if (batch) {
      batch.status = "reversed";
    }
  },
};
