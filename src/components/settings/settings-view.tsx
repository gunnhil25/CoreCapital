"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  User,
  KeyRound,
  RotateCcw,
  Users,
  Plus,
  Edit3,
  Trash2,
  ShieldAlert,
  CheckCircle2,
  AlertCircle,
  Database,
  Layers,
  Cloud,
  Download,
  Upload,
  HardDrive,
  RefreshCw,
  Share2,
  Smartphone,
  FileText,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ModalPortal } from "@/components/ui/modal-portal";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useOfflineSync } from "@/components/pwa/offline-sync-provider";
import { formatDate } from "@/lib/utils";
import {
  createServerSnapshotAction,
  deleteServerSnapshotAction,
  importFullBackupAction,
  pushCloudBackupAction,
  restoreServerSnapshotAction,
  saveCloudBackupSettingsAction,
  type BackupSettingsPageData,
} from "@/actions/backups";
import type { ServerSnapshotMeta } from "@/lib/backup-engine";
import {
  SafeUser,
  updateMyProfileAction,
  changeMyPasswordAction,
  resetMyWorkspaceAction,
  listUsersAdminAction,
  createUserAdminAction,
  updateUserAdminAction,
  resetUserPasswordAdminAction,
  resetUserWorkspaceAdminAction,
  deleteUserAdminAction,
} from "@/actions/auth";

interface SettingsViewProps {
  currentUser: SafeUser;
  initialUsers: SafeUser[];
  initialBackupData?: BackupSettingsPageData | null;
}

export function SettingsView({
  currentUser,
  initialUsers,
  initialBackupData,
}: SettingsViewProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState("account");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );
  const {
    isOnline,
    outbox,
    isSyncing,
    lastSyncedAt,
    triggerInstallPwa,
    syncNow,
  } = useOfflineSync();

  // My Account state
  const [myName, setMyName] = useState(currentUser.name);
  const [myEmail, setMyEmail] = useState(currentUser.email);
  const [myCurrency, setMyCurrency] = useState(currentUser.baseCurrency);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");

  // Self workspace reset confirmation
  const [selfResetMode, setSelfResetMode] = useState<"clean" | "demo" | null>(null);

  // Admin Users list & modals
  const [usersList, setUsersList] = useState<SafeUser[]>(initialUsers);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState<"user" | "admin">("user");
  const [newUserSeedMode, setNewUserSeedMode] = useState<"clean" | "demo">("clean");

  const [editTarget, setEditTarget] = useState<SafeUser | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState<"user" | "admin">("user");
  const [editIsActive, setEditIsActive] = useState(true);

  const [passwordTarget, setPasswordTarget] = useState<SafeUser | null>(null);
  const [adminNewPassword, setAdminNewPassword] = useState("");

  const [resetTarget, setResetTarget] = useState<SafeUser | null>(null);
  const [adminResetMode, setAdminResetMode] = useState<"clean" | "demo">("clean");

  const [deleteTarget, setDeleteTarget] = useState<SafeUser | null>(null);

  // Cloud Backup, Snapshots & JSON Restore state
  const initCloud = initialBackupData?.cloudConfig;
  const [dropboxToken, setDropboxToken] = useState(initCloud?.dropboxHasToken ? "••••••••" : "");
  const [dropboxFolder, setDropboxFolder] = useState(initCloud?.dropboxFolder || "/CoreCapital");
  const [gdriveToken, setGdriveToken] = useState(initCloud?.gdriveHasToken ? "••••••••" : "");
  const [gdriveFolderId, setGdriveFolderId] = useState(initCloud?.gdriveFolderId || "");
  const [webdavUrl, setWebdavUrl] = useState(initCloud?.webdavUrl || "");
  const [webdavUser, setWebdavUser] = useState(initCloud?.webdavUsername || "");
  const [webdavPass, setWebdavPass] = useState(initCloud?.webdavHasPassword ? "••••••••" : "");
  const [cloudHasDropbox, setCloudHasDropbox] = useState(Boolean(initCloud?.dropboxHasToken));
  const [cloudHasGdrive, setCloudHasGdrive] = useState(Boolean(initCloud?.gdriveHasToken));
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<string | undefined>(initCloud?.lastCloudSyncAt);
  const [lastCloudProvider, setLastCloudProvider] = useState<string | undefined>(
    initCloud?.lastCloudProvider
  );
  const [snapshots, setSnapshots] = useState<ServerSnapshotMeta[]>(
    initialBackupData?.snapshots || []
  );
  const [jsonBackupText, setJsonBackupText] = useState("");
  const [jsonImportMode, setJsonImportMode] = useState<"replace" | "merge">("replace");

  const refreshUsersList = async () => {
    const res = await listUsersAdminAction();
    if (res.success) {
      setUsersList(res.users);
    }
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    startTransition(async () => {
      const res = await updateMyProfileAction({
        name: myName,
        email: myEmail,
        baseCurrency: myCurrency,
      });

      if (res.success) {
        setFeedback({ type: "success", text: "Profile details updated." });
        if (currentUser.role === "admin") {
          await refreshUsersList();
        }
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to update profile." });
      }
    });
  };

  const handleChangeMyPassword = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (newPassword.length < 8) {
      setFeedback({ type: "error", text: "New password must be at least 8 characters long." });
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setFeedback({ type: "error", text: "New passwords do not match." });
      return;
    }

    startTransition(async () => {
      const res = await changeMyPasswordAction({
        currentPassword,
        newPassword,
      });

      if (res.success) {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmNewPassword("");
        setFeedback({
          type: "success",
          text: "Password updated and other active sessions revoked.",
        });
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to change password." });
      }
    });
  };

  const handleConfirmSelfReset = () => {
    if (!selfResetMode) return;
    setFeedback(null);

    startTransition(async () => {
      const res = await resetMyWorkspaceAction(selfResetMode);
      const modeLabel = selfResetMode === "clean" ? "Clean Slate ($0.00)" : "Demo Dataset";
      setSelfResetMode(null);

      if (res.success) {
        setFeedback({
          type: "success",
          text: `Your financial ledger has been reset to: ${modeLabel}.`,
        });
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to reset workspace." });
      }
    });
  };

  const handleCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    startTransition(async () => {
      const res = await createUserAdminAction({
        name: newUserName,
        email: newUserEmail,
        password: newUserPassword,
        role: newUserRole,
        seedMode: newUserSeedMode,
      });

      if (res.success && res.user) {
        setUsersList((prev) => [...prev, res.user!]);
        setIsCreateOpen(false);
        setNewUserName("");
        setNewUserEmail("");
        setNewUserPassword("");
        setNewUserRole("user");
        setNewUserSeedMode("clean");
        setFeedback({ type: "success", text: `User ${res.user.email} created.` });
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to create user." });
      }
    });
  };

  const openEditModal = (u: SafeUser) => {
    setEditTarget(u);
    setEditName(u.name);
    setEditEmail(u.email);
    setEditRole(u.role);
    setEditIsActive(u.isActive);
  };

  const handleSaveEditUser = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setFeedback(null);

    startTransition(async () => {
      const res = await updateUserAdminAction({
        targetUserId: editTarget.id,
        name: editName,
        email: editEmail,
        role: editRole,
        isActive: editIsActive,
      });

      if (res.success && res.user) {
        setUsersList((prev) => prev.map((u) => (u.id === res.user!.id ? res.user! : u)));
        setEditTarget(null);
        setFeedback({ type: "success", text: `Updated user ${res.user.name}.` });
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to update user." });
      }
    });
  };

  const handleAdminResetPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordTarget) return;
    setFeedback(null);

    startTransition(async () => {
      const res = await resetUserPasswordAdminAction({
        targetUserId: passwordTarget.id,
        newPassword: adminNewPassword,
      });

      if (res.success) {
        setFeedback({
          type: "success",
          text: `Password reset for ${passwordTarget.email}. All previous sessions invalidated.`,
        });
        setPasswordTarget(null);
        setAdminNewPassword("");
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to reset user password." });
      }
    });
  };

  const handleAdminResetWorkspace = () => {
    if (!resetTarget) return;
    setFeedback(null);

    startTransition(async () => {
      const res = await resetUserWorkspaceAdminAction({
        targetUserId: resetTarget.id,
        seedMode: adminResetMode,
      });

      if (res.success) {
        setFeedback({
          type: "success",
          text: `Reset ledger workspace (${adminResetMode}) for ${resetTarget.email}.`,
        });
        setResetTarget(null);
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to reset user workspace." });
      }
    });
  };

  const handleConfirmDeleteUser = () => {
    if (!deleteTarget) return;
    setFeedback(null);

    startTransition(async () => {
      const res = await deleteUserAdminAction(deleteTarget.id);
      if (res.success) {
        setUsersList((prev) => prev.filter((u) => u.id !== deleteTarget.id));
        setFeedback({
          type: "success",
          text: `User ${deleteTarget.email} and all associated ledger records deleted.`,
        });
        setDeleteTarget(null);
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to delete user." });
      }
    });
  };

  const handleShareToCloudApp = async () => {
    setFeedback(null);
    try {
      const res = await fetch("/api/export/json");
      const blob = await res.blob();
      const fileName = `corecapital-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const file = new File([blob], fileName, { type: "application/json" });

      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: "CoreCapital Financial Backup",
          text: "Save CoreCapital JSON backup to iCloud Drive, Google Drive, or Dropbox",
          files: [file],
        });
        setFeedback({ type: "success", text: "Shared backup file to device cloud sheet." });
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setFeedback({
        type: "success",
        text: "Downloaded JSON backup file (upload to iCloud Drive, Google Drive, or Dropbox).",
      });
    } catch {
      setFeedback({ type: "error", text: "Could not share backup file." });
    }
  };

  const handleSaveCloudSettings = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await saveCloudBackupSettingsAction({
        dropboxAccessToken: dropboxToken,
        dropboxFolder,
        gdriveAccessToken: gdriveToken,
        gdriveFolderId,
        webdavUrl,
        webdavUsername: webdavUser,
        webdavPassword: webdavPass,
      });
      if (res.ok && res.cloudConfig) {
        setCloudHasDropbox(res.cloudConfig.dropboxHasToken);
        setCloudHasGdrive(res.cloudConfig.gdriveHasToken);
        setDropboxToken(res.cloudConfig.dropboxHasToken ? "••••••••" : "");
        setGdriveToken(res.cloudConfig.gdriveHasToken ? "••••••••" : "");
        setWebdavPass(res.cloudConfig.webdavHasPassword ? "••••••••" : "");
        setFeedback({ type: "success", text: "Cloud backup credentials saved." });
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to save cloud credentials." });
      }
    });
  };

  const handlePushCloudBackup = (provider: "dropbox" | "gdrive" | "webdav") => {
    setFeedback(null);
    startTransition(async () => {
      const res = await pushCloudBackupAction(provider);
      if (res.ok) {
        if (res.cloudConfig) {
          setLastCloudSyncAt(res.cloudConfig.lastCloudSyncAt);
          setLastCloudProvider(res.cloudConfig.lastCloudProvider);
        }
        setFeedback({ type: "success", text: res.detail || "Pushed backup to cloud." });
      } else {
        setFeedback({ type: "error", text: res.error || "Cloud backup push failed." });
      }
    });
  };

  const handleJsonImport = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await importFullBackupAction({
        jsonText: jsonBackupText,
        mode: jsonImportMode,
      });
      if (res.ok) {
        setJsonBackupText("");
        setFeedback({
          type: "success",
          text: `Backup ${jsonImportMode === "merge" ? "merged" : "restored"}: ${res.importedAccounts ?? 0} accounts, ${res.importedCategories ?? 0} categories, ${res.importedTransactions ?? 0} transactions.`,
        });
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "Failed to restore JSON backup." });
      }
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Settings &amp; User Management
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Account security, cloud backups (Dropbox, Google Drive, iCloud, WebDAV), exports, offline PWA sync, and user directory
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs sm:text-sm flex items-center justify-between ${
            feedback.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
              : "bg-destructive/10 border-destructive/30 text-destructive"
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            onClick={() => setFeedback(null)}
            className="text-xs opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="bg-muted/60 p-1 flex-wrap h-auto gap-1 w-fit">
          <TabsTrigger value="account" className="text-xs gap-1.5">
            <User className="h-3.5 w-3.5" />
            My Account &amp; Workspace
          </TabsTrigger>
          <TabsTrigger value="backups" className="text-xs gap-1.5">
            <Cloud className="h-3.5 w-3.5" />
            Backups, Cloud &amp; PWA
          </TabsTrigger>
          {currentUser.role === "admin" && (
            <TabsTrigger value="users" className="text-xs gap-1.5">
              <Users className="h-3.5 w-3.5" />
              User Management ({usersList.length})
            </TabsTrigger>
          )}
        </TabsList>

        {/* TAB 1: MY ACCOUNT & WORKSPACE */}
        <TabsContent value="account" className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Profile Settings */}
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <User className="h-4 w-4 text-sky-500" />
                  Profile Details
                </CardTitle>
                <CardDescription className="text-xs">
                  Update your display name, login email, and base display currency.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Full Name</Label>
                    <Input
                      value={myName}
                      onChange={(e) => setMyName(e.target.value)}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label>Email Address</Label>
                    <Input
                      type="email"
                      value={myEmail}
                      onChange={(e) => setMyEmail(e.target.value)}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label>Base Currency</Label>
                    <select
                      value={myCurrency}
                      onChange={(e) => setMyCurrency(e.target.value)}
                      className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs font-mono"
                    >
                      <option value="AUD">AUD ($)</option>
                      <option value="USD">USD ($)</option>
                      <option value="NZD">NZD ($)</option>
                      <option value="GBP">GBP (£)</option>
                      <option value="EUR">EUR (€)</option>
                    </select>
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button type="submit" size="sm" disabled={isPending}>
                      {isPending ? "Saving..." : "Save Profile"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Change Password */}
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-indigo-500" />
                  Security & Password
                </CardTitle>
                <CardDescription className="text-xs">
                  Changing your password automatically invalidates sessions on all other devices.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleChangeMyPassword} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Current Password</Label>
                    <Input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label>New Password (min 8 chars)</Label>
                    <Input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      minLength={8}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label>Confirm New Password</Label>
                    <Input
                      type="password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      minLength={8}
                      required
                    />
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button type="submit" size="sm" disabled={isPending}>
                      {isPending ? "Updating..." : "Update Password"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>

          {/* Account Financial Reset */}
          <Card className="border-destructive/30 bg-destructive/5">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <RotateCcw className="h-4 w-4 text-destructive" />
                Account Financial Ledger Reset
              </CardTitle>
              <CardDescription className="text-xs">
                Wipes your transactions, accounts, budgets, subscriptions, and import batches while keeping your login credentials intact.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col sm:flex-row gap-3">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setSelfResetMode("clean")}
                className="gap-1.5"
              >
                <Layers className="h-3.5 w-3.5" />
                Reset to Clean Slate ($0.00)
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSelfResetMode("demo")}
                className="gap-1.5"
              >
                <Database className="h-3.5 w-3.5" />
                Reset & Reload Demo Data
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: BACKUPS, CLOUD SYNC & OFFLINE PWA */}
        <TabsContent value="backups" className="space-y-6">
          {/* Offline PWA & Local Sync */}
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-primary" />
                Offline PWA &amp; Local Client Sync
              </CardTitle>
              <CardDescription className="text-xs">
                Install CoreCapital on macOS, Windows, Android, or iPhone to log transactions offline; IndexedDB auto-syncs to your server on reconnect.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge variant={isOnline ? "success" : "warning"}>
                    {isOnline ? "Connected to Server" : "Offline Mode"}
                  </Badge>
                  <span className="font-mono">Queued offline mutations: {outbox.length}</span>
                </div>
                <div className="text-muted-foreground">
                  Last synced: {lastSyncedAt ? formatDate(lastSyncedAt) : "Not yet synced"}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => void triggerInstallPwa()}>
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  Install PWA App
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!isOnline || isSyncing}
                  onClick={() => void syncNow()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isSyncing ? "animate-spin" : ""}`} />
                  Sync Now
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Portable Exports & iCloud/Drive Share + Server Snapshots */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Share2 className="h-4 w-4 text-sky-500" />
                  Portable Exports &amp; iCloud / Cloud Share
                </CardTitle>
                <CardDescription className="text-xs">
                  Save directly to iCloud Drive, Google Drive, or Dropbox via your device Share sheet, or export individual CSV datasets and printable reports.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => void handleShareToCloudApp()}>
                    <Share2 className="h-3.5 w-3.5 mr-1.5" />
                    Save / Share to iCloud / Drive / Dropbox
                  </Button>
                  <Button size="sm" variant="outline" asChild>
                    <a href="/api/export/json">
                      <Download className="h-3.5 w-3.5 mr-1.5" />
                      Full JSON Backup
                    </a>
                  </Button>
                </div>

                <div className="pt-2 border-t space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    CSV Dataset Exports
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=transactions">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Transactions CSV
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=ledger">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Immutable Ledger CSV
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=accounts">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Accounts CSV
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=budgets">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Budgets CSV
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=subscriptions">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Subscriptions CSV
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/csv?type=cashflow">
                        <Download className="h-3.5 w-3.5 mr-1.5" />
                        Cash Flow CSV
                      </a>
                    </Button>
                  </div>
                </div>

                <div className="pt-2 border-t space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Summary Reports
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/report?format=html">
                        <FileText className="h-3.5 w-3.5 mr-1.5" />
                        Printable HTML / PDF Report
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href="/api/export/report?format=md">
                        <FileText className="h-3.5 w-3.5 mr-1.5" />
                        Markdown Report (.md)
                      </a>
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Server Backup Snapshots */}
            <Card className="border-border/60">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <HardDrive className="h-4 w-4 text-emerald-500" />
                    Server Backup Snapshots
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Persistent server-side workspace backup snapshots
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={isPending}
                  onClick={() => {
                    setFeedback(null);
                    startTransition(async () => {
                      const res = await createServerSnapshotAction();
                      if (res.ok && res.snapshots && res.meta) {
                        setSnapshots(res.snapshots);
                        setFeedback({
                          type: "success",
                          text: `Created server snapshot ${res.meta.filename}`,
                        });
                      } else {
                        setFeedback({
                          type: "error",
                          text: res.error || "Failed to create snapshot.",
                        });
                      }
                    });
                  }}
                >
                  Create Snapshot
                </Button>
              </CardHeader>
              <CardContent className="space-y-2 max-h-72 overflow-y-auto">
                {snapshots.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No server snapshots created yet.</p>
                ) : (
                  snapshots.map((snap) => (
                    <div
                      key={snap.filename}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold truncate">{snap.filename}</div>
                        <div className="text-muted-foreground">
                          {snap.accountCount} accounts • {snap.transactionCount} tx • {(snap.sizeBytes / 1024).toFixed(1)} KB
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button size="sm" variant="outline" asChild className="h-7 px-2 text-xs">
                          <a href={`/api/backups/snapshots/${encodeURIComponent(snap.filename)}`}>
                            <Download className="h-3 w-3 mr-1" />
                            Save
                          </a>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={isPending}
                          onClick={() => {
                            if (!window.confirm(`Restore snapshot ${snap.filename} (replaces current workspace)?`)) return;
                            startTransition(async () => {
                              const res = await restoreServerSnapshotAction(snap.filename, "replace");
                              setFeedback(
                                res.ok
                                  ? {
                                      type: "success",
                                      text: `Restored ${res.importedAccounts ?? 0} accounts and ${res.importedTransactions ?? 0} transactions.`,
                                    }
                                  : { type: "error", text: res.error || "Failed to restore snapshot." }
                              );
                              router.refresh();
                            });
                          }}
                        >
                          Restore
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete snapshot ${snap.filename}`}
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                          disabled={isPending}
                          onClick={() => {
                            startTransition(async () => {
                              const res = await deleteServerSnapshotAction(snap.filename);
                              if (res.ok && res.snapshots) {
                                setSnapshots(res.snapshots);
                                setFeedback({ type: "success", text: `Deleted ${snap.filename}` });
                              } else {
                                setFeedback({ type: "error", text: res.error || "Failed to delete snapshot." });
                              }
                            });
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Direct Cloud Sync Connectors */}
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Cloud className="h-4 w-4 text-sky-500" />
                Dropbox, Google Drive &amp; WebDAV / Other Cloud Sync
              </CardTitle>
              <CardDescription className="text-xs">
                Push full JSON backups directly from your server to Dropbox, Google Drive, or any WebDAV cloud (Nextcloud, OwnCloud, Synology, pCloud, Box). For iCloud Drive, use &ldquo;Save / Share to iCloud / Drive / Dropbox&rdquo; above.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleSaveCloudSettings} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="cc-dbx-token">Dropbox Access Token</Label>
                    <Input
                      id="cc-dbx-token"
                      type="password"
                      value={dropboxToken}
                      onChange={(e) => setDropboxToken(e.target.value)}
                      placeholder="sl.... (optional)"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cc-dbx-folder">Dropbox Folder</Label>
                    <Input
                      id="cc-dbx-folder"
                      value={dropboxFolder}
                      onChange={(e) => setDropboxFolder(e.target.value)}
                      placeholder="/CoreCapital"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cc-gd-token">Google Drive OAuth Token</Label>
                    <Input
                      id="cc-gd-token"
                      type="password"
                      value={gdriveToken}
                      onChange={(e) => setGdriveToken(e.target.value)}
                      placeholder="ya29.... (optional)"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cc-gd-folder">Google Drive Folder ID (optional)</Label>
                    <Input
                      id="cc-gd-folder"
                      value={gdriveFolderId}
                      onChange={(e) => setGdriveFolderId(e.target.value)}
                      placeholder="Root if empty"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cc-wd-url">WebDAV / Nextcloud / Cloud URL</Label>
                    <Input
                      id="cc-wd-url"
                      value={webdavUrl}
                      onChange={(e) => setWebdavUrl(e.target.value)}
                      placeholder="https://cloud.example/remote.php/dav/files/user/CoreCapital"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cc-wd-user">WebDAV Username (optional)</Label>
                    <Input
                      id="cc-wd-user"
                      value={webdavUser}
                      onChange={(e) => setWebdavUser(e.target.value)}
                    />
                  </div>
                  {webdavUrl.trim() && (
                    <div className="space-y-1">
                      <Label htmlFor="cc-wd-pass">WebDAV Password</Label>
                      <Input
                        id="cc-wd-pass"
                        type="password"
                        value={webdavPass}
                        onChange={(e) => setWebdavPass(e.target.value)}
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t">
                  <Button type="submit" size="sm" disabled={isPending}>
                    Save Cloud Credentials
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending || (!cloudHasDropbox && !dropboxToken.trim())}
                    onClick={() => handlePushCloudBackup("dropbox")}
                  >
                    Push to Dropbox
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending || (!cloudHasGdrive && !gdriveToken.trim())}
                    onClick={() => handlePushCloudBackup("gdrive")}
                  >
                    Push to Google Drive
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending || !webdavUrl.trim()}
                    onClick={() => handlePushCloudBackup("webdav")}
                  >
                    Push to WebDAV / Cloud
                  </Button>
                </div>

                {lastCloudSyncAt && (
                  <p className="text-[11px] text-muted-foreground">
                    Last cloud push: {lastCloudProvider} ({formatDate(lastCloudSyncAt)})
                  </p>
                )}
              </form>
            </CardContent>
          </Card>

          {/* Restore / Merge JSON Backup */}
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle className="text-base">Restore or Merge CoreCapital JSON Backup</CardTitle>
              <CardDescription className="text-xs">
                Load a previously exported corecapital-v1 JSON backup file to replace or merge into your workspace.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleJsonImport} className="space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-muted">
                    <Upload className="h-3.5 w-3.5" />
                    <span>Load .json file</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setJsonBackupText(await f.text());
                      }}
                    />
                  </label>
                  <select
                    aria-label="JSON restore mode"
                    value={jsonImportMode}
                    onChange={(e) => setJsonImportMode(e.target.value as "replace" | "merge")}
                    className="h-8 rounded-lg border border-input bg-background text-foreground px-2.5 text-xs"
                  >
                    <option value="replace">Replace Workspace</option>
                    <option value="merge">Merge Into Workspace</option>
                  </select>
                </div>
                <Textarea
                  rows={4}
                  placeholder='Paste CoreCapital JSON backup ("schemaVersion": "corecapital-v1")...'
                  value={jsonBackupText}
                  onChange={(e) => setJsonBackupText(e.target.value)}
                  required
                />
                <Button type="submit" disabled={isPending} size="sm" variant="outline">
                  {jsonImportMode === "merge" ? "Merge JSON Backup" : "Restore Full JSON Backup"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 3: USER MANAGEMENT (ADMIN ONLY) */}
        {currentUser.role === "admin" && (
          <TabsContent value="users" className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">
                Each user has an isolated financial ledger, accounts, budgets, and goals.
              </p>
              <Button size="sm" onClick={() => setIsCreateOpen(true)} className="gap-1.5">
                <Plus className="h-4 w-4" />
                Create User
              </Button>
            </div>

            <Card className="border-border/60 overflow-hidden">
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>User</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden md:table-cell">Created</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usersList.map((u) => {
                      const isSelf = u.id === currentUser.id;
                      return (
                        <TableRow key={u.id}>
                          <TableCell>
                            <div className="font-semibold text-xs sm:text-sm flex items-center gap-1.5">
                              <span>{u.name}</span>
                              {isSelf && (
                                <Badge variant="outline" className="text-[10px] px-2 py-0.5">
                                  You
                                </Badge>
                              )}
                            </div>
                            <div className="text-[11px] text-muted-foreground font-mono">
                              {u.email}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={u.role === "admin" ? "info" : "outline"}
                              className="text-[10px] uppercase font-mono px-2 py-0.5"
                            >
                              {u.role}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={u.isActive ? "success" : "destructive"}
                              className="text-[10px] uppercase font-mono px-2 py-0.5"
                            >
                              {u.isActive ? "Active" : "Disabled"}
                            </Badge>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-xs font-mono text-muted-foreground">
                            {formatDate(u.createdAt)}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => openEditModal(u)}
                                title="Edit user details"
                              >
                                <Edit3 className="h-3.5 w-3.5 mr-1" />
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => {
                                  setPasswordTarget(u);
                                  setAdminNewPassword("");
                                }}
                                title="Reset password"
                              >
                                <KeyRound className="h-3.5 w-3.5 mr-1" />
                                Password
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => {
                                  setResetTarget(u);
                                  setAdminResetMode("clean");
                                }}
                                title="Reset user ledger"
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" />
                                Reset
                              </Button>
                              {!isSelf && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                                  onClick={() => setDeleteTarget(u)}
                                  title="Delete user"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {/* Self Reset Confirmation Modal */}
      {selfResetMode && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center gap-2 text-destructive">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold text-foreground">
                Confirm Workspace Reset
              </h3>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              This will permanently erase all of your transactions, accounts, budgets, subscriptions, and import history, and initialize a{" "}
              <strong>
                {selfResetMode === "clean" ? "Clean Slate ($0.00)" : "Demo Dataset"}
              </strong>{" "}
              workspace. Your login credentials will remain unchanged.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelfResetMode(null)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={isPending}
                onClick={handleConfirmSelfReset}
              >
                {isPending ? "Resetting..." : "Confirm Reset"}
              </Button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin: Create User Modal */}
      {isCreateOpen && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold">Create User Account</h3>
              <button
                onClick={() => setIsCreateOpen(false)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4">
              <div className="space-y-1">
                <Label>Full Name</Label>
                <Input
                  placeholder="Jordan Lee"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1">
                <Label>Email</Label>
                <Input
                  type="email"
                  placeholder="jordan@domain.local"
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1">
                <Label>Initial Password (min 8 chars)</Label>
                <Input
                  type="password"
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Role</Label>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as "user" | "admin")}
                    className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs"
                  >
                    <option value="user">Standard User</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <Label>Initial Data</Label>
                  <select
                    value={newUserSeedMode}
                    onChange={(e) => setNewUserSeedMode(e.target.value as "clean" | "demo")}
                    className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs"
                  >
                    <option value="clean">Clean Slate</option>
                    <option value="demo">Demo Data</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsCreateOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isPending}>
                  {isPending ? "Creating..." : "Create User"}
                </Button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin: Edit User Modal */}
      {editTarget && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold">Edit User Details</h3>
              <button
                onClick={() => setEditTarget(null)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEditUser} className="space-y-4">
              <div className="space-y-1">
                <Label>Full Name</Label>
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1">
                <Label>Email</Label>
                <Input
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Role</Label>
                  <select
                    value={editRole}
                    onChange={(e) => setEditRole(e.target.value as "user" | "admin")}
                    className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs"
                  >
                    <option value="user">Standard User</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <Label>Account Status</Label>
                  <select
                    value={editIsActive ? "active" : "disabled"}
                    onChange={(e) => setEditIsActive(e.target.value === "active")}
                    className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs"
                  >
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditTarget(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isPending}>
                  {isPending ? "Saving..." : "Save Changes"}
                </Button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin: Reset User Password Modal */}
      {passwordTarget && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold">Reset User Password</h3>
              <button
                onClick={() => setPasswordTarget(null)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              Set a new password for <strong>{passwordTarget.email}</strong>. Existing sessions for this user will be immediately invalidated.
            </p>
            <form onSubmit={handleAdminResetPassword} className="space-y-4">
              <div className="space-y-1">
                <Label>New Password (min 8 chars)</Label>
                <Input
                  type="password"
                  value={adminNewPassword}
                  onChange={(e) => setAdminNewPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPasswordTarget(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isPending}>
                  {isPending ? "Resetting..." : "Set Password"}
                </Button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin: Reset User Ledger Modal */}
      {resetTarget && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center gap-2 text-amber-500">
              <RotateCcw className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold text-foreground">
                Reset User Ledger Workspace
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">
              Choose how to re-initialize financial data for <strong>{resetTarget.email}</strong>:
            </p>
            <div className="space-y-1.5">
              <Label>Reset Target</Label>
              <select
                value={adminResetMode}
                onChange={(e) => setAdminResetMode(e.target.value as "clean" | "demo")}
                className="w-full h-9 rounded-lg border border-input bg-background text-foreground px-3 text-xs"
              >
                <option value="clean">Clean Slate ($0.00 Checking + Default Categories)</option>
                <option value="demo">Demo Dataset (Sample Accounts & Transactions)</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <Button variant="outline" size="sm" onClick={() => setResetTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={isPending}
                onClick={handleAdminResetWorkspace}
              >
                {isPending ? "Resetting..." : "Reset Workspace"}
              </Button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin: Delete User Modal */}
      {deleteTarget && (
        <ModalPortal>
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cc-animate-overlay">
          <div className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 cc-animate-modal">
            <div className="flex items-center gap-2 text-destructive">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold text-foreground">Delete User Account</h3>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Permanently delete <strong>{deleteTarget.name}</strong> ({deleteTarget.email}) and cascade-delete all of their accounts, transactions, budgets, and goals? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={isPending}
                onClick={handleConfirmDeleteUser}
              >
                {isPending ? "Deleting..." : "Delete User"}
              </Button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
    </div>
  );
}
