"use client";

import type { AdminUser } from "@/lib/admin";

/** Active, or why not. Never green: green in this app means cash. */
/** `lapsed`: paused by the database for not paying (0028), not by hand. */
export function StatusBadge({
  user,
  lapsed = false,
}: {
  user: Pick<AdminUser, "shop_status" | "user_active">;
  lapsed?: boolean;
}) {
  const [label, tone] =
    user.shop_status === null
      ? ["No shop yet", "bg-warn-soft text-warn"]
      : user.shop_status === "paused"
      ? ["Shop paused", "bg-danger-soft text-danger"]
      : lapsed
      ? ["Paused · unpaid", "bg-danger-soft text-danger"]
      : !user.user_active
        ? ["Switched off", "bg-warn-soft text-warn"]
        : ["Active", "bg-panel text-ink"];
  return (
    <span className={`inline-flex shrink-0 rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap ${tone}`}>
      {label}
    </span>
  );
}
