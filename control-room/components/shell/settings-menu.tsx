"use client";

import React, { useState, useRef, useEffect } from "react";
import { MoreHorizontal } from "lucide-react";
import { GhostButton } from "@/components/ui/ghost-button";
import { cn } from "@/lib/utils";

export interface SettingsAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  /** Keep the menu open after the click (toggles). */
  keepOpen?: boolean;
  /** Draw a line above this item. */
  divider?: boolean;
  /** Destructive (shown in red). */
  danger?: boolean;
}

export function SettingsMenu({ actions }: { actions: SettingsAction[] }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  return (
    <div className="relative" ref={containerRef}>
      <GhostButton onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="Run actions" title="Run actions" className={cn("h-8 w-8 px-0", open && "bg-zinc-100")}>
        <MoreHorizontal className="h-4 w-4" />
      </GhostButton>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-10 flex flex-col rounded-lg border border-zinc-200 bg-white p-1 shadow-md min-w-[210px]">
          {actions.map((action, i) => (
            <React.Fragment key={action.key}>
            {action.divider && i > 0 && <div className="my-1 h-px bg-zinc-100" />}
            <GhostButton
              onClick={() => {
                if (!action.keepOpen) setOpen(false);
                action.onClick();
              }}
              className={cn("w-full justify-start", action.danger && "text-red-600 hover:bg-red-50 hover:text-red-700")}
            >
              {action.icon}
              {action.label}
            </GhostButton>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
