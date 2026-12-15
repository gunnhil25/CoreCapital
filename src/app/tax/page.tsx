import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getTaxWorkspaceDataAction } from "@/actions/tax";
import { TaxTrackerView } from "@/components/tax/tax-tracker-view";

export const dynamic = "force-dynamic";

export default async function TaxPage() {
  const { initialized, user } = await getAuthStatusAction();

  if (!initialized) {
    redirect("/setup");
  }

  if (!user) {
    redirect("/login");
  }

  const initialData = await getTaxWorkspaceDataAction();

  return <TaxTrackerView initialData={initialData} />;
}
