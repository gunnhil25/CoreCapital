import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getHouseholdWorkspaceDataAction } from "@/actions/household";
import { HouseholdView } from "@/components/household/household-view";

export const dynamic = "force-dynamic";

export default async function HouseholdPage() {
  const { initialized, user } = await getAuthStatusAction();

  if (!initialized) {
    redirect("/setup");
  }

  if (!user) {
    redirect("/login");
  }

  const initialData = await getHouseholdWorkspaceDataAction();

  return <HouseholdView initialData={initialData} />;
}
