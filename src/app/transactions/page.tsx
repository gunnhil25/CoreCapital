import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getTransactionsPageDataAction } from "@/actions/transactions";
import { TransactionsView } from "@/components/transactions/transactions-view";

export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams?: Promise<{ action?: string; tab?: string }>;
}) {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const resolvedParams = searchParams ? await searchParams : undefined;
  const data = await getTransactionsPageDataAction();

  return (
    <TransactionsView
      initialTransactions={data.transactions}
      initialAuditLogs={data.auditLogs}
      initialPagination={data.pagination}
      accounts={data.accounts}
      categories={data.categories}
      initialHouseholdMembers={data.householdMembers}
      initialHouseholdLinks={data.householdLinks}
      baseCurrency={data.baseCurrency}
      initialOpenNewModal={resolvedParams?.action === "new"}
      initialTab={resolvedParams?.tab === "ledger" ? "ledger" : "transactions"}
    />
  );
}
