"use client";

import { useEffect, useState } from "react";
import { getStatus, subscribe, kick, type SyncStatus } from "@/lib/sync";

/**
 * Persistent, unobtrusive: "Online" / "Offline · 3 pending".
 * It is never a blocker and never a spinner over the till.
 */
export function SyncIndicator({ tone = "light" }: { tone?: "light" | "frame" } = {}) {
  const [status, setStatus] = useState<SyncStatus>(getStatus);

  useEffect(() => subscribe(setStatus), []);

  const dot = status.authExpired
    ? "bg-warn"
    : status.online
      ? status.pending
        ? "bg-warn"
        : "bg-cash"
      : "bg-muted";
  // An expired sign-in looks like "Online" but sends nothing — say so.
  const label = status.authExpired ? "Sign in needed" : status.online ? "Online" : "Offline";

  return (
    <button
      onClick={() => kick()}
      title={status.lastError ?? "Tap to sync now"}
      className={`no-print inline-flex min-h-12 items-center gap-2 rounded-full px-3 text-sm font-medium transition-colors ${
        tone === "frame" ? "text-on-frame-muted hover:bg-frame-raised hover:text-on-frame" : "text-muted"
      }`}
    >
      <span className={`h-2.5 w-2.5 rounded-full ${dot} ${status.syncing ? "animate-pulse" : ""}`} />
      <span>{label}</span>
      {status.pending > 0 && (
        <span className="tabular">
          · {status.pending} pending
          {status.stuck > 0 ? ` (${status.stuck} stuck)` : ""}
        </span>
      )}
    </button>
  );
}
