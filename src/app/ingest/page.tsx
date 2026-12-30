import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getAccountsAction, getCategoriesAction } from "@/actions/transactions";
import { getImportBatchesAction } from "@/actions/csv-parser";
import { getRuleSuggestionsAction } from "@/actions/rules";
import { store } from "@/lib/store";
import { IngestView } from "@/components/ingest/ingest-view";

export const dynamic = "force-dynamic";

export default async function IngestPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const [accounts, batches, categories, initialSuggestions, householdMembers] =
    await Promise.all([
      getAccountsAction(),
      getImportBatchesAction(),
      getCategoriesAction(),
      getRuleSuggestionsAction(),
      store.getHouseholdMembers(),
    ]);

  return (
    <IngestView
      accounts={accounts}
      batches={batches}
      categories={categories}
      initialSuggestions={initialSuggestions}
      householdMembers={householdMembers}
    />
  );
}
