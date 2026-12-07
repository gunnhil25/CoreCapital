import { redirect } from "next/navigation";
import { getAuthStatusAction, listUsersAdminAction, SafeUser } from "@/actions/auth";
import { getBackupSettingsPageDataAction } from "@/actions/backups";
import { SettingsView } from "@/components/settings/settings-view";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { initialized, user } = await getAuthStatusAction();

  if (!initialized) {
    redirect("/setup");
  }

  if (!user) {
    redirect("/login");
  }

  const [usersRes, initialBackupData] = await Promise.all([
    user.role === "admin" ? listUsersAdminAction() : Promise.resolve(null),
    getBackupSettingsPageDataAction(),
  ]);

  const initialUsers: SafeUser[] =
    usersRes && usersRes.success ? usersRes.users : [];

  return (
    <SettingsView
      currentUser={user}
      initialUsers={initialUsers}
      initialBackupData={initialBackupData}
    />
  );
}
