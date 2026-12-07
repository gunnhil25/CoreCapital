import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { RaCalculatorView } from "@/components/ra-calculator/ra-calculator-view";

export const dynamic = "force-dynamic";

export default async function RaCalculatorPage() {
  const { initialized, user } = await getAuthStatusAction();

  if (!initialized) {
    redirect("/setup");
  }

  if (!user) {
    redirect("/login");
  }

  return <RaCalculatorView baseCurrency={user.baseCurrency} />;
}
