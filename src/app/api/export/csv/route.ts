import { NextResponse } from "next/server";
import { buildCsvExport, type CsvExportType } from "@/lib/backup-engine";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

const ALLOWED_TYPES: CsvExportType[] = [
  "transactions",
  "ledger",
  "accounts",
  "budgets",
  "subscriptions",
  "cashflow",
  "household",
];

export async function GET(request: Request) {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const rawType = (url.searchParams.get("type") || "transactions") as CsvExportType;
  const type: CsvExportType = ALLOWED_TYPES.includes(rawType) ? rawType : "transactions";

  const [accounts, transactions, budgets, subscriptions, cashFlowItems, householdEntries] =
    await Promise.all([
      store.getAllAccounts(userId),
      store.getTransactions(undefined, userId),
      store.getBudgets(userId),
      store.getSubscriptions(userId),
      store.getCashFlowScheduledItems(userId),
      type === "household" ? store.getHouseholdEntries(userId) : Promise.resolve([]),
    ]);

  const csv = buildCsvExport({
    type,
    accounts,
    transactions,
    budgets,
    subscriptions,
    cashFlowItems,
    householdEntries,
  });

  const dateTag = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="corecapital-${type}-${dateTag}.csv"`,
    },
  });
}
