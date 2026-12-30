"use client";

import * as React from "react";
import { useEffect } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ModalPortal } from "@/components/ui/modal-portal";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  ariaLabel?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
  children: React.ReactNode;
}

const SIZE_CLASSES: Record<NonNullable<DialogProps["size"]>, string> = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

/**
 * Accessible modal primitive with Escape key dismissal, backdrop click close,
 * body scroll lock, and GPU-composited transform/opacity entrance.
 * Renders at z-[60] above MobileNav (z-40) and sticky Header (z-30).
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  ariaLabel,
  size = "md",
  className,
  children,
}: DialogProps) {
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 cc-animate-overlay"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel || (typeof title === "string" ? title : "Dialog")}
          className={cn(
            "bg-card border border-border/80 rounded-xl w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto cc-animate-modal",
            SIZE_CLASSES[size],
            className
          )}
        >
          {(title || description) && (
            <div className="flex items-start justify-between gap-3 border-b pb-3">
              <div className="min-w-0">
                {title && <h3 className="text-base sm:text-lg font-bold tracking-tight">{title}</h3>}
                {description && (
                  <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {children}
        </div>
      </div>
    </ModalPortal>
  );
}
