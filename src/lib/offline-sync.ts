import type { OfflineSyncMutation } from "@/lib/backup-engine";
import type { AccountRecord, CategoryRecord } from "@/lib/store";

const DB_NAME = "corecapital-offline-v1";
const DB_VERSION = 1;
const STORE_OUTBOX = "outbox";
const STORE_SNAPSHOT = "snapshot";

export interface OfflineBootstrapSnapshot {
  syncedAt: string;
  baseCurrency: string;
  accounts: AccountRecord[];
  categories: CategoryRecord[];
}

let memoryOutbox: OfflineSyncMutation[] = [];
let memorySnapshot: OfflineBootstrapSnapshot | null = null;

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: "mutationId" });
      }
      if (!db.objectStoreNames.contains(STORE_SNAPSHOT)) {
        db.createObjectStore(STORE_SNAPSHOT);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineMutation(
  mutation: OfflineSyncMutation
): Promise<OfflineSyncMutation[]> {
  if (!hasIndexedDb()) {
    memoryOutbox = [...memoryOutbox.filter((m) => m.mutationId !== mutation.mutationId), mutation];
    return memoryOutbox;
  }

  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      tx.objectStore(STORE_OUTBOX).put(mutation);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
  return listOfflineMutations();
}

export async function listOfflineMutations(): Promise<OfflineSyncMutation[]> {
  if (!hasIndexedDb()) {
    return [...memoryOutbox];
  }

  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readonly");
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => {
        const items = (req.result as OfflineSyncMutation[]) || [];
        resolve(items.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      };
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function removeOfflineMutations(mutationIds: string[]): Promise<void> {
  if (mutationIds.length === 0) return;
  if (!hasIndexedDb()) {
    const set = new Set(mutationIds);
    memoryOutbox = memoryOutbox.filter((m) => !set.has(m.mutationId));
    return;
  }

  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      const store = tx.objectStore(STORE_OUTBOX);
      for (const id of mutationIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function saveOfflineSnapshot(snapshot: OfflineBootstrapSnapshot): Promise<void> {
  if (!hasIndexedDb()) {
    memorySnapshot = snapshot;
    return;
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOT, "readwrite");
      tx.objectStore(STORE_SNAPSHOT).put(snapshot, "latest");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadOfflineSnapshot(): Promise<OfflineBootstrapSnapshot | null> {
  if (!hasIndexedDb()) {
    return memorySnapshot;
  }
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOT, "readonly");
      const req = tx.objectStore(STORE_SNAPSHOT).get("latest");
      req.onsuccess = () => resolve((req.result as OfflineBootstrapSnapshot) || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Clears all locally cached offline mutations, snapshots, and PWA caches
 * on sign-out so shared browsers never leak financial data across accounts.
 */
export async function clearOfflineClientData(): Promise<void> {
  memoryOutbox = [];
  memorySnapshot = null;

  if (hasIndexedDb()) {
    let db: IDBDatabase | null = null;
    try {
      db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db!.transaction([STORE_OUTBOX, STORE_SNAPSHOT], "readwrite");
        tx.objectStore(STORE_OUTBOX).clear();
        tx.objectStore(STORE_SNAPSHOT).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Best-effort cleanup on logout
    } finally {
      db?.close();
    }
  }

  if (typeof window !== "undefined" && typeof window.caches !== "undefined") {
    try {
      const keys = await window.caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("corecapital-pwa-"))
          .map((k) => window.caches.delete(k))
      );
    } catch {
      // Best-effort cache clear
    }
  }
}
