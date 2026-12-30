"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

let activePortalCount = 0;
let savedBodyOverflow: string | null = null;

/**
 * SSR-safe portal that mounts modal overlays directly onto `document.body`.
 * Prevents CSS `transform` / `backdrop-filter` ancestors (page transitions,
 * tabs, sticky header) from trapping `position: fixed` modals off-center.
 *
 * Uses `useSyncExternalStore` so SSR/initial hydration matches cleanly while
 * client interactions mount the portal synchronously on the first render.
 */
export function ModalPortal({ children }: { children: ReactNode }) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  useEffect(() => {
    if (!mounted) return;
    if (activePortalCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    activePortalCount += 1;

    return () => {
      activePortalCount = Math.max(0, activePortalCount - 1);
      if (activePortalCount === 0) {
        document.body.style.overflow = savedBodyOverflow ?? "";
        savedBodyOverflow = null;
      }
    };
  }, [mounted]);

  if (!mounted) return null;
  return createPortal(children, document.body);
}
