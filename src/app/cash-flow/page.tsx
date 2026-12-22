import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getCashFlowPageDataAction } from "@/actions/cash-flow";
import { CashFlowView } from "@/components/cash-flow/cash-flow-view";

export const dynamic = "force-dynamic";

export default async function CashFlowPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const initialData = await getCashFlowPageDataAction();

  return <CashFlowView initialData={initialData} />;
}
