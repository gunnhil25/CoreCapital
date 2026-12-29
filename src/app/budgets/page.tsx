import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getBudgetsAction, getSpendingAnomaliesAction } from "@/actions/budgets";
import { getCategoriesAction } from "@/actions/transactions";
import { BudgetsView } from "@/components/budgets/budgets-view";

export const dynamic = "force-dynamic";

export default async function BudgetsPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const [budgets, anomalies, categories] = await Promise.all([
    getBudgetsAction({ scope: "current_period" }),
    getSpendingAnomaliesAction({ scope: "current_period" }),
    getCategoriesAction(),
  ]);

  return (
    <BudgetsView
      initialBudgets={budgets}
      anomalies={anomalies}
      categories={categories}
      baseCurrency={user.baseCurrency}
    />
  );
}
