"use server";

import { revalidatePath } from "next/cache";
import {
  deleteServerSnapshot,
  listServerSnapshots,
  maskCloudBackupConfig,
  pushBackupToDropbox,
  pushBackupToGoogleDrive,
  pushBackupToWebdav,
  readServerSnapshot,
  saveServerSnapshot,
  validateBackupPayload,
  type MaskedCloudBackupConfig,
  type ServerSnapshotMeta,
} from "@/lib/backup-engine";
import { store } from "@/lib/store";

function revalidateWorkspacePaths() {
  revalidatePath("/");
  revalidatePath("/transactions");
  revalidatePath("/ingest");
  revalidatePath("/accounts");
  revalidatePath("/budgets");
  revalidatePath("/subscriptions");
  revalidatePath("/cash-flow");
  revalidatePath("/property-goals");
  revalidatePath("/ra-calculator");
  revalidatePath("/tax");
  revalidatePath("/rules");
  revalidatePath("/settings");
}

export interface BackupSettingsPageData {
  cloudConfig: MaskedCloudBackupConfig;
  snapshots: ServerSnapshotMeta[];
}

export async function getBackupSettingsPageDataAction(): Promise<BackupSettingsPageData | null> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return null;

  const [cloudConfig, snapshots] = await Promise.all([
    store.getCloudBackupConfig(userId),
    listServerSnapshots(userId),
  ]);

  return {
    cloudConfig: maskCloudBackupConfig(cloudConfig),
    snapshots,
  };
}

export async function saveCloudBackupSettingsAction(input: {
  dropboxAccessToken?: string;
  dropboxFolder: string;
  gdriveAccessToken?: string;
  gdriveFolderId?: string;
  webdavUrl?: string;
  webdavUsername?: string;
  webdavPassword?: string;
}): Promise<{ ok: boolean; cloudConfig?: MaskedCloudBackupConfig; error?: string }> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  const existing = await store.getCloudBackupConfig(userId);

  const nextDropboxToken =
    input.dropboxAccessToken === "••••••••"
      ? existing.dropboxAccessToken
      : input.dropboxAccessToken?.trim() || undefined;
  const nextGdriveToken =
    input.gdriveAccessToken === "••••••••"
      ? existing.gdriveAccessToken
      : input.gdriveAccessToken?.trim() || undefined;
  const nextWebdavPass =
    input.webdavPassword === "••••••••"
      ? existing.webdavPassword
      : input.webdavPassword || undefined;

  const nextWebdavUrl = input.webdavUrl?.trim() || undefined;
  const updated = await store.updateCloudBackupConfig(
    {
      dropboxEnabled: Boolean(nextDropboxToken),
      dropboxAccessToken: nextDropboxToken,
      dropboxFolder: input.dropboxFolder.trim() || "/CoreCapital",
      gdriveEnabled: Boolean(nextGdriveToken),
      gdriveAccessToken: nextGdriveToken,
      gdriveFolderId: input.gdriveFolderId?.trim() || "",
      webdavEnabled: Boolean(nextWebdavUrl),
      webdavUrl: nextWebdavUrl,
      webdavUsername: input.webdavUsername?.trim() || "",
      webdavPassword: nextWebdavPass,
    },
    userId
  );

  revalidatePath("/settings");
  return { ok: true, cloudConfig: maskCloudBackupConfig(updated) };
}

export async function pushCloudBackupAction(
  provider: "dropbox" | "gdrive" | "webdav"
): Promise<{ ok: boolean; detail?: string; cloudConfig?: MaskedCloudBackupConfig; error?: string }> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  const cfg = await store.getCloudBackupConfig(userId);
  const payload = await store.exportBackupPayload(userId);
  const jsonContent = JSON.stringify(payload, null, 2);
  const filename = `corecapital-backup-${new Date().toISOString().slice(0, 10)}.json`;

  try {
    let detail = "";
    let providerLabel = "";

    if (provider === "dropbox") {
      if (!cfg.dropboxAccessToken) {
        return { ok: false, error: "Dropbox Access Token is not configured." };
      }
      const res = await pushBackupToDropbox(
        cfg.dropboxAccessToken,
        cfg.dropboxFolder || "/CoreCapital",
        filename,
        jsonContent
      );
      detail = `Uploaded to Dropbox: ${res.pathDisplay}`;
      providerLabel = `Dropbox (${res.pathDisplay})`;
    } else if (provider === "gdrive") {
      if (!cfg.gdriveAccessToken) {
        return { ok: false, error: "Google Drive OAuth Access Token is not configured." };
      }
      const res = await pushBackupToGoogleDrive(
        cfg.gdriveAccessToken,
        cfg.gdriveFolderId,
        filename,
        jsonContent
      );
      detail = `Uploaded to Google Drive (file ID: ${res.fileId})`;
      providerLabel = `Google Drive (${res.fileId})`;
    } else {
      if (!cfg.webdavUrl) {
        return { ok: false, error: "WebDAV / Nextcloud URL is not configured." };
      }
      const res = await pushBackupToWebdav(
        cfg.webdavUrl,
        cfg.webdavUsername,
        cfg.webdavPassword,
        filename,
        jsonContent
      );
      detail = `Uploaded to WebDAV: ${res.targetUrl}`;
      providerLabel = `WebDAV (${res.targetUrl})`;
    }

    const updated = await store.updateCloudBackupConfig(
      {
        lastCloudSyncAt: new Date().toISOString(),
        lastCloudProvider: providerLabel,
      },
      userId
    );
    revalidatePath("/settings");
    return { ok: true, detail, cloudConfig: maskCloudBackupConfig(updated) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Cloud backup upload failed.",
    };
  }
}

export async function createServerSnapshotAction(): Promise<{
  ok: boolean;
  meta?: ServerSnapshotMeta;
  snapshots?: ServerSnapshotMeta[];
  error?: string;
}> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  const payload = await store.exportBackupPayload(userId);
  const meta = await saveServerSnapshot(userId, payload);
  const snapshots = await listServerSnapshots(userId);
  revalidatePath("/settings");
  return { ok: true, meta, snapshots };
}

export async function restoreServerSnapshotAction(
  filename: string,
  mode: "replace" | "merge" = "replace"
): Promise<{
  ok: boolean;
  importedAccounts?: number;
  importedTransactions?: number;
  error?: string;
}> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  const payload = await readServerSnapshot(userId, filename);
  if (!payload) {
    return { ok: false, error: "Snapshot file not found or invalid." };
  }

  const summary = await store.importBackupPayload(payload, mode, userId);
  revalidateWorkspacePaths();
  return {
    ok: true,
    importedAccounts: summary.importedAccounts,
    importedTransactions: summary.importedTransactions,
  };
}

export async function deleteServerSnapshotAction(
  filename: string
): Promise<{ ok: boolean; snapshots?: ServerSnapshotMeta[]; error?: string }> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  const deleted = await deleteServerSnapshot(userId, filename);
  if (!deleted) {
    return { ok: false, error: "Snapshot not found." };
  }
  const snapshots = await listServerSnapshots(userId);
  revalidatePath("/settings");
  return { ok: true, snapshots };
}

export async function importFullBackupAction(input: {
  jsonText: string;
  mode: "replace" | "merge";
}): Promise<{
  ok: boolean;
  importedAccounts?: number;
  importedCategories?: number;
  importedTransactions?: number;
  error?: string;
}> {
  const userId = await store.getVerifiedSessionUserId();
  if (!userId) return { ok: false, error: "Authentication required." };

  try {
    const parsed = JSON.parse(input.jsonText);
    const payload = validateBackupPayload(parsed);
    const summary = await store.importBackupPayload(payload, input.mode, userId);
    revalidateWorkspacePaths();
    return {
      ok: true,
      ...summary,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to import JSON backup.",
    };
  }
}
