"use client";

import { useCallback, useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { supabase } from "@/lib/supabase";
import { formatDay, money } from "@/lib/format";
import { isMissingMigration } from "@/lib/sync";
import { useRequireOwner } from "@/components/require-owner";
import { Button, Notice, Spinner } from "@/components/ui";

/**
 * The activity log (migration 0020): the decisions around the money that the
 * ledgers do not record themselves — prices, staff, and work a phone gave up
 * on sending. Written by the database, readable only by the owner, and
 * impossible to edit or delete.
 *
 * Online only: the server writes it, so the phone has nothing to show offline.
 */

type Entry = {
  id: string;
  actor_id: string | null;
  action: string;
  entity_id: string | null;
  detail: Record<string, unknown>;
  at: string;
};

const FILTERS: Array<{ key: string; label: string; actions: string[] | null }> = [
  { key: "all", label: "Everything", actions: null },
  {
    key: "prices",
    label: "Prices & products",
    actions: ["product_added", "product_changed", "portion_added", "portion_changed", "portion_removed"],
  },
  {
    key: "staff",
    label: "Staff",
    actions: ["staff_invited", "invite_revoked", "staff_joined", "staff_removed", "staff_reinstated", "staff_role_changed"],
  },
  { key: "unsent", label: "Unsent work", actions: ["unsent_discarded", "unsent_requeued"] },
];

const PAGE = 50;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" });
const nairobiDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });

const str = (v: unknown) => (v == null ? "" : String(v));
const price = (v: unknown) => money(Number(v ?? 0));
const pair = (v: unknown): [unknown, unknown] => (Array.isArray(v) ? [v[0], v[1]] : [null, null]);

/** One entry as a sentence, and whether it deserves a second look. */
function sentence(e: Entry, who: string): { text: string; serious?: boolean; note?: string } {
  const d = e.detail;
  const person = str(d.name) || str(d.email) || "someone";
  switch (e.action) {
    case "product_added":
      return { text: `${who} added ${str(d.name)} at ${price(d.selling_price)}` };
    case "product_changed": {
      const c = (d.changes ?? {}) as Record<string, unknown>;
      const name = str(d.name);
      const cut = Boolean(c.selling_price) && Number(pair(c.selling_price)[1]) < Number(pair(c.selling_price)[0]);
      // The everyday cases read as plain sentences…
      const keys = Object.keys(c);
      if (keys.length === 1 && c.selling_price) {
        const [a, b] = pair(c.selling_price);
        return { text: `${who} changed the price of ${name} from ${price(a)} to ${price(b)}`, serious: cut };
      }
      if (keys.length === 1 && c.is_active) {
        return { text: pair(c.is_active)[1] ? `${who} brought ${name} back` : `${who} removed ${name} from the shop` };
      }
      if (keys.length === 1 && c.name) {
        const [a, b] = pair(c.name);
        return { text: `${who} renamed ${str(a)} to ${str(b)}` };
      }
      // …and several changes at once name the product once, then list them.
      const parts: string[] = [];
      if (c.selling_price) {
        const [a, b] = pair(c.selling_price);
        parts.push(`price ${price(a)} → ${price(b)}`);
      }
      if (c.buying_price) {
        const [a, b] = pair(c.buying_price);
        parts.push(`buying price ${price(a)} → ${price(b)}`);
      }
      if (c.name) parts.push(`renamed from ${str(pair(c.name)[0])}`);
      if (c.is_active) parts.push(pair(c.is_active)[1] ? "brought back" : "removed from the shop");
      return { text: `${who} changed ${name}: ${parts.join(", ")}`, serious: cut };
    }
    case "portion_added":
      return { text: `${who} added "${str(d.portion)}" of ${str(d.product)} at ${price(d.price)}` };
    case "portion_removed":
      return { text: `${who} removed "${str(d.portion)}" of ${str(d.product)}` };
    case "portion_changed": {
      const [a, b] = pair(d.price);
      return {
        text:
          a === b || a == null
            ? `${who} changed "${str(d.old_portion)}" of ${str(d.product)} to "${str(d.portion)}"`
            : `${who} changed the price of "${str(d.portion)}" of ${str(d.product)} from ${price(a)} to ${price(b)}`,
        serious: b != null && a != null && Number(b) < Number(a),
      };
    }
    case "staff_invited":
      return { text: `${who} invited ${person}` };
    case "invite_revoked":
      return { text: `${who} cancelled the invitation for ${person}` };
    case "staff_joined":
      return {
        text: d.role === "owner" ? `${person} opened the shop` : `${person} joined as a cashier`,
      };
    case "staff_removed":
      return { text: `${who} removed ${person}'s access`, serious: true };
    case "staff_reinstated":
      return { text: `${who} brought back ${person}` };
    case "staff_role_changed":
      return { text: `${who} changed ${person} from ${str(d.from)} to ${str(d.role)}`, serious: true };
    case "unsent_discarded":
      return {
        text: `${who} gave up on sending: ${str(d.summary)}`,
        serious: d.amount != null,
        note: d.error ? `It had been refused with: ${str(d.error)}` : undefined,
      };
    case "unsent_requeued":
      return { text: `${who} tried again to send: ${str(d.summary)}` };
    default:
      return { text: `${who}: ${e.action}` };
  }
}

export default function ActivityPage() {
  const allowed = useRequireOwner();
  const staff = useLiveQuery(() => db.staff.toArray(), []);
  const [filter, setFilter] = useState("all");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "offline" | "missing" | "error">("loading");

  const fetchPage = useCallback(
    async (before: string | null) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setState("offline");
        return;
      }
      let q = supabase()
        .from("activity_log")
        .select("id, actor_id, action, entity_id, detail, at")
        .order("at", { ascending: false })
        .limit(PAGE + 1);
      const actions = FILTERS.find((f) => f.key === filter)?.actions;
      if (actions) q = q.in("action", actions);
      if (before) q = q.lt("at", before);
      const { data, error } = await q;
      if (error) {
        setState(isMissingMigration(error.message) ? "missing" : "error");
        return;
      }
      const rows = (data as Entry[]) ?? [];
      setMore(rows.length > PAGE);
      setEntries((prev) => [...(before ? prev : []), ...rows.slice(0, PAGE)]);
      setState("ready");
    },
    [filter],
  );

  useEffect(() => {
    // Deferred so the first fetch's state updates are not synchronous in the effect.
    const t = setTimeout(() => fetchPage(null), 0);
    return () => clearTimeout(t);
  }, [fetchPage]);

  if (!allowed) return null;

  const name = (id: string | null) =>
    id ? (staff?.find((s) => s.id === id)?.full_name ?? "Someone") : "Someone";

  const byDay = new Map<string, Entry[]>();
  for (const e of entries) {
    const day = nairobiDay(e.at);
    byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 lg:p-6">
      <div>
        <h1 className="text-2xl font-bold lg:text-3xl">Activity log</h1>
        <p className="text-muted">
          Price changes, staff changes, and work a phone gave up on sending. Nobody can edit or
          delete it — not even you.
        </p>
      </div>

      <div
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap"
        role="group"
        aria-label="Show"
      >
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={filter === f.key}
            onClick={() => {
              setState("loading");
              setFilter(f.key);
            }}
            className={`min-h-12 rounded-full border px-4 text-sm font-semibold shadow-sm transition-colors ${
              filter === f.key
                ? "border-brand bg-brand text-white"
                : "border-line bg-surface text-ink hover:border-brand"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {state === "offline" && <Notice tone="warn">The activity log needs the internet. Connect and open it again.</Notice>}
      {state === "missing" && (
        <Notice tone="warn">
          The shop&apos;s database needs an update before it keeps a log: run
          supabase/migrations/0020_activity_log.sql (see supabase/check_migrations.sql).
        </Notice>
      )}
      {state === "error" && <Notice>Could not load the log. Try again in a moment.</Notice>}
      {state === "loading" && (
        <div className="flex justify-center p-8 text-muted">
          <Spinner />
        </div>
      )}
      {state === "ready" && entries.length === 0 && (
        <p className="rounded-2xl border border-line bg-surface p-6 text-muted shadow-sm">Nothing here yet.</p>
      )}

      {state === "ready" &&
        [...byDay.entries()].map(([day, list]) => (
          <section key={day}>
            <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">{formatDay(day)}</h2>
            <ul className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
              {list.map((e) => {
                const s = sentence(e, name(e.actor_id));
                return (
                  <li key={e.id} className="flex gap-3 p-4">
                    <span className="tabular w-12 shrink-0 pt-0.5 text-sm text-muted">{time(e.at)}</span>
                    <span className="min-w-0">
                      <span className={`block break-words ${s.serious ? "font-semibold text-warn" : "text-ink"}`}>
                        {s.text}
                      </span>
                      {s.note && <span className="mt-0.5 block break-words text-sm text-muted">{s.note}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

      {state === "ready" && more && (
        <Button
          type="button"
          variant="neutral"
          className="self-center"
          onClick={() => fetchPage(entries[entries.length - 1]?.at ?? null)}
        >
          Show older
        </Button>
      )}
    </div>
  );
}
