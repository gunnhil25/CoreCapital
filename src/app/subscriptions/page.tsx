import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getSubscriptionsAction } from "@/actions/subscriptions";
import { getAccountsAction, getCategoriesAction } from "@/actions/transactions";
import { SubscriptionsView } from "@/components/subscriptions/subscriptions-view";

export const dynamic = "force-dynamic";

export default async function SubscriptionsPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const [subscriptions, accounts, categories] = await Promise.all([
    getSubscriptionsAction(),
    getAccountsAction(),
    getCategoriesAction(),
  ]);

  return (
    <SubscriptionsView
      initialSubscriptions={subscriptions}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
      categories={categories.map((c) => ({ id: c.id, name: c.name, type: c.type, color: c.color }))}
      baseCurrency={user.baseCurrency}
    />
  );
}
