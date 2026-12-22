import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getSubscriptionsAction } from "@/actions/subscriptions";
import { SubscriptionsView } from "@/components/subscriptions/subscriptions-view";

export const dynamic = "force-dynamic";

export default async function SubscriptionsPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const subscriptions = await getSubscriptionsAction();

  return (
    <SubscriptionsView
      initialSubscriptions={subscriptions}
      baseCurrency={user.baseCurrency}
    />
  );
}
