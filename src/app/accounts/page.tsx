import { redirect } from "next/navigation";
import { getAuthStatusAction } from "@/actions/auth";
import { getManageDataAction } from "@/actions/manage";
import { ManageView } from "@/components/manage/manage-view";

export const dynamic = "force-dynamic";

export default async function AccountsAndCategoriesPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  const { initialized, user } = await getAuthStatusAction();
  if (!initialized) redirect("/setup");
  if (!user) redirect("/login");

  const resolvedParams = searchParams ? await searchParams : undefined;
  const initialData = await getManageDataAction();

  return (
    <ManageView
      initialData={initialData}
      initialTab={resolvedParams?.tab === "categories" ? "categories" : "accounts"}
    />
  );
}
