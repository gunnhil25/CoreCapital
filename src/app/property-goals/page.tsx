import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getPropertyGoalModelAction } from "@/actions/property-goals";
import { PropertyGoalsView } from "@/components/property-goals/property-goals-view";

export const dynamic = "force-dynamic";

export default async function PropertyGoalsPage() {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const initialData = await getPropertyGoalModelAction();

  return <PropertyGoalsView initialData={initialData} />;
}
