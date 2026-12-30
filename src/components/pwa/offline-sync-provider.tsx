"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalPortal } from "@/components/ui/modal-portal";
import {
  enqueueOfflineMutation,
  listOfflineMutations,
  loadOfflineSnapshot,
  removeOfflineMutations,
  saveOfflineSnapshot,
} from "@/lib/offline-sync";
import type { OfflineSyncMutation } from "@/lib/backup-engine";
import type { AccountRecord, CategoryRecord } from "@/lib/store";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface OfflineSyncContextValue {
  isOnline: boolean;
  outbox: OfflineSyncMutation[];
  isSyncing: boolean;
  lastSyncedAt: string | null;
  syncError: string | null;
  cachedAccounts: AccountRecord[];
  cachedCategories: CategoryRecord[];
  canInstallPwa: boolean;
  isStandalonePwa: boolean;
  showInstallGuideModal: boolean;
  setShowInstallGuideModal: (open: boolean) => void;
  triggerInstallPwa: () => Promise<void>;
  syncNow: () => Promise<{ syncedCount: number }>;
  queueMutation: (mutation: OfflineSyncMutation) => Promise<void>;
  submitWithOfflineSupport: <T extends { success?: boolean; error?: string }>(
    mutation: OfflineSyncMutation,
    onlineAction: () => Promise<T>
  ) => Promise<{ queuedOffline: boolean; result?: T; error?: string }>;
}

const OfflineSyncContext = createContext<OfflineSyncContextValue | null>(null);

export function OfflineSyncProvider({
  isAuthenticated,
  children,
}: {
  isAuthenticated: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [isOnline, setIsOnline] = useState(true);
  const [outbox, setOutbox] = useState<OfflineSyncMutation[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [cachedAccounts, setCachedAccounts] = useState<AccountRecord[]>([]);
  const [cachedCategories, setCachedCategories] = useState<CategoryRecord[]>([]);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [showInstallGuideModal, setShowInstallGuideModal] = useState(false);

  const refreshBootstrapSnapshot = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await fetch("/api/sync/bootstrap", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          authenticated?: boolean;
          syncedAt?: string | null;
          baseCurrency?: string;
          accounts?: AccountRecord[];
          categories?: CategoryRecord[];
        };
        if (data.authenticated && Array.isArray(data.accounts)) {
          setCachedAccounts(data.accounts);
          setCachedCategories(Array.isArray(data.categories) ? data.categories : []);
          if (data.syncedAt) setLastSyncedAt(data.syncedAt);
          await saveOfflineSnapshot({
            syncedAt: data.syncedAt || new Date().toISOString(),
            baseCurrency: data.baseCurrency || "AUD",
            accounts: data.accounts,
            categories: Array.isArray(data.categories) ? data.categories : [],
          });
        }
      }
    } catch {
      const fallback = await loadOfflineSnapshot().catch(() => null);
      if (fallback) {
        setCachedAccounts(fallback.accounts);
        setCachedCategories(fallback.categories);
        setLastSyncedAt(fallback.syncedAt);
      }
    }
  }, [isAuthenticated]);

  const syncNow = useCallback(async (): Promise<{ syncedCount: number }> => {
    if (!isAuthenticated) {
      return { syncedCount: 0 };
    }
    const pending = await listOfflineMutations().catch(() => []);
    setOutbox(pending);
    if (pending.length === 0) {
      return { syncedCount: 0 };
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setIsOnline(false);
      return { syncedCount: 0 };
    }

    setIsSyncing(true);
    setSyncError(null);
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mutations: pending }),
      });
      if (!res.ok) {
        throw new Error(`Sync failed (${res.status})`);
      }
      const data = (await res.json()) as {
        ok: boolean;
        syncedIds: string[];
        syncedAt: string;
      };
      await removeOfflineMutations(data.syncedIds || []);
      const remaining = await listOfflineMutations().catch(() => []);
      setOutbox(remaining);
      setIsOnline(true);
      setLastSyncedAt(data.syncedAt || new Date().toISOString());
      await refreshBootstrapSnapshot();
      router.refresh();
      return { syncedCount: (data.syncedIds || []).length };
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Sync deferred until server is reachable");
      return { syncedCount: 0 };
    } finally {
      setIsSyncing(false);
    }
  }, [isAuthenticated, refreshBootstrapSnapshot, router]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);

    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      Boolean((window.navigator as unknown as { standalone?: boolean }).standalone);
    setIsStandalonePwa(standalone);

    listOfflineMutations()
      .then((items) => setOutbox(items))
      .catch(() => {});

    loadOfflineSnapshot()
      .then((snap) => {
        if (snap) {
          setCachedAccounts(snap.accounts);
          setCachedCategories(snap.categories);
          setLastSyncedAt(snap.syncedAt);
        }
      })
      .catch(() => {});

    if (isAuthenticated && navigator.onLine) {
      refreshBootstrapSnapshot();
    }

    const handleOnline = () => {
      setIsOnline(true);
      if (isAuthenticated) {
        void syncNow();
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setInstallPrompt(null);
      setIsStandalonePwa(true);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("beforeinstallprompt", handleInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("beforeinstallprompt", handleInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [isAuthenticated, refreshBootstrapSnapshot, syncNow]);

  const queueMutation = useCallback(async (mutation: OfflineSyncMutation) => {
    const next = await enqueueOfflineMutation(mutation);
    setOutbox(next);
  }, []);

  const submitWithOfflineSupport = useCallback(
    async <T extends { success?: boolean; error?: string }>(
      mutation: OfflineSyncMutation,
      onlineAction: () => Promise<T>
    ): Promise<{ queuedOffline: boolean; result?: T; error?: string }> => {
      const online = typeof navigator === "undefined" ? true : navigator.onLine;
      if (!online) {
        setIsOnline(false);
        await queueMutation(mutation);
        return { queuedOffline: true };
      }

      try {
        const res = await onlineAction();
        if (res && typeof res === "object" && "error" in res && res.error) {
          return { queuedOffline: false, result: res, error: res.error };
        }
        setLastSyncedAt(new Date().toISOString());
        return { queuedOffline: false, result: res };
      } catch {
        setIsOnline(false);
        await queueMutation(mutation);
        return { queuedOffline: true };
      }
    },
    [queueMutation]
  );

  const triggerInstallPwa = useCallback(async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      await installPrompt.userChoice;
      setInstallPrompt(null);
      return;
    }
    setShowInstallGuideModal(true);
  }, [installPrompt]);

  return (
    <OfflineSyncContext.Provider
      value={{
        isOnline,
        outbox,
        isSyncing,
        lastSyncedAt,
        syncError,
        cachedAccounts,
        cachedCategories,
        canInstallPwa: Boolean(installPrompt),
        isStandalonePwa,
        showInstallGuideModal,
        setShowInstallGuideModal,
        triggerInstallPwa,
        syncNow,
        queueMutation,
        submitWithOfflineSupport,
      }}
    >
      {children}

      {showInstallGuideModal && (
        <ModalPortal>
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowInstallGuideModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-guide-title"
            className="bg-card border rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between border-b pb-3">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-5 w-5 text-primary shrink-0" />
                <div>
                  <h3 id="pwa-install-guide-title" className="text-base font-bold">
                    Install CoreCapital App (PWA)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Run locally &amp; log transactions offline with automatic server sync
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close install guide"
                onClick={() => setShowInstallGuideModal(false)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs leading-relaxed">
              <div className="rounded-lg border p-3 bg-muted/30">
                <div className="font-semibold text-foreground mb-1">iPhone / iPad (Safari)</div>
                <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
                  <li>Tap the <strong>Share</strong> icon (square with upward arrow) in Safari.</li>
                  <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                  <li>Tap <strong>Add</strong> to launch CoreCapital standalone.</li>
                </ol>
              </div>

              <div className="rounded-lg border p-3 bg-muted/30">
                <div className="font-semibold text-foreground mb-1">macOS Safari</div>
                <p className="text-muted-foreground">
                  Open <strong>File → Add to Dock</strong> in the Safari menu bar.
                </p>
              </div>

              <div className="rounded-lg border p-3 bg-muted/30">
                <div className="font-semibold text-foreground mb-1">Android / Desktop Chrome &amp; Edge</div>
                <p className="text-muted-foreground">
                  Use the browser address bar <strong>Install CoreCapital</strong> icon or menu → <strong>Install app</strong> (requires HTTPS or localhost).
                </p>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t">
              <Button size="sm" onClick={() => setShowInstallGuideModal(false)}>
                Got it
              </Button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
    </OfflineSyncContext.Provider>
  );
}

export function useOfflineSync(): OfflineSyncContextValue {
  const ctx = useContext(OfflineSyncContext);
  if (!ctx) {
    throw new Error("useOfflineSync must be used inside OfflineSyncProvider");
  }
  return ctx;
}
