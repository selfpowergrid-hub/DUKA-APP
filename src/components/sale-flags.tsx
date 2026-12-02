"use client";

import { useCallback, useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { supabase } from "@/lib/supabase";
import { db } from "@/lib/db";
import { formatDay, money, qty } from "@/lib/format";
import { Button, Spinner } from "@/components/ui";

/**
 * Sales the database noted when they were saved (migration 0018): a line
 * charged below the product's price, a line that is not price × quantity, or
 * a total that is not the sum of its lines; or (0020) an M-Pesa code already
 * used on another sale.
 *
 * Every one of these sales was KEPT — the money moved, and refusing the
 * record would only have hidden it. This is where the owner looks at them.
 *
 * Online only, on purpose: the notes are written by the server, never on the
 * phone, so there is nothing to show offline and nothing to sync. If the
 * database has not had 0018 yet the query fails and this shows nothing.
 */

type Flag = {
  id: string;
  sale_id: string;
  kind: "below_list_price" | "line_total_mismatch" | "total_mismatch" | "duplicate_mpesa_code";
  expected: number | null;
  actual: number | null;
  created_at: string;
  sales: { total: number; created_at: string; user_id: string; mpesa_code: string | null } | null;
  /** The earlier sale that used the same M-Pesa code. */
  related: { total: number; created_at: string; user_id: string } | null;
  sale_items: { product_name: string; quantity: number; portion_name: string | null } | null;
};

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-KE", {
    timeZone: "Africa/Nairobi",
    hour: "2-digit",
    minute: "2-digit",
  });

function describe(f: Flag, who: (id?: string) => string): string {
  const item = f.sale_items
    ? `${f.sale_items.product_name}${f.sale_items.portion_name ? ` (${f.sale_items.portion_name})` : ""}`
    : "";
  const exp = money(Number(f.expected ?? 0));
  const act = money(Number(f.actual ?? 0));
  switch (f.kind) {
    case "below_list_price":
      return `${item} sold at ${act} each — its price is ${exp}.`;
    case "line_total_mismatch":
      return `${item} × ${qty(Number(f.sale_items?.quantity ?? 0))} came to ${act} — it should be ${exp}.`;
    case "total_mismatch":
      return `The sale total was ${act}, but its items add up to ${exp}.`;
    case "duplicate_mpesa_code":
      return f.related
        ? `M-Pesa code ${f.sales?.mpesa_code ?? ""} was already used on ${who(f.related.user_id)}'s sale of ${money(Number(f.related.total))} on ${formatDay(f.related.created_at.slice(0, 10))} at ${time(f.related.created_at)}. One payment cannot pay for two sales.`
        : `M-Pesa code ${f.sales?.mpesa_code ?? ""} was already used on another sale.`;
  }
}

export function SaleFlags() {
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const staff = useLiveQuery(() => db.staff.toArray(), []);

  const load = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const query = (withRelated: boolean) =>
      supabase()
        .from("sale_flags")
        .select(
          // Named foreign keys: 0020 gives sale_flags a second link to sales
          // (the earlier sale with the same M-Pesa code), and an unnamed embed
          // would then be ambiguous. The first name exists from 0018 on.
          "id, sale_id, kind, expected, actual, created_at, " +
            "sales!sale_flags_sale_id_fkey(total, created_at, user_id, mpesa_code), " +
            "sale_items(product_name, quantity, portion_name)" +
            (withRelated
              ? ", related:sales!sale_flags_related_sale_id_fkey(total, created_at, user_id)"
              : ""),
        )
        .is("reviewed_at", null)
        .order("created_at", { ascending: false })
        .limit(100);
    // Without 0020 the second link does not exist yet; ask without it.
    let res = await query(true);
    if (res.error) res = await query(false);
    if (!res.error) setFlags((res.data as unknown as Flag[]) ?? []);
  }, []);

  useEffect(() => {
    // Defer past the effect so the fetch's state update is not synchronous.
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function markChecked(saleId: string) {
    setBusy(saleId);
    setError(null);
    const { error } = await supabase().rpc("review_sale_flags", { p_sale_id: saleId });
    setBusy(null);
    if (error) {
      setError("Could not save that. Check the internet and try again.");
      return;
    }
    setFlags((f) => (f ?? []).filter((x) => x.sale_id !== saleId));
  }

  if (!flags || flags.length === 0) return null;

  const bySale = new Map<string, Flag[]>();
  for (const f of flags) bySale.set(f.sale_id, [...(bySale.get(f.sale_id) ?? []), f]);
  const who = (id?: string) => staff?.find((s) => s.id === id)?.full_name ?? "A cashier";

  return (
    <section className="no-print mb-6 rounded-2xl border border-warn/40 bg-warn-soft p-4 shadow-sm sm:p-5">
      <h2 className="text-lg font-bold text-ink">
        Sales to check ({bySale.size})
      </h2>
      <p className="mt-1 text-sm text-ink">
        These sales were saved, but something in them does not add up. The till never lets a price
        be typed, so a price below list usually means the price changed while that phone was
        offline — or the sale did not come from the till at all. An M-Pesa code used twice means
        one payment was counted for two sales.
      </p>
      {error && <p className="mt-2 text-sm font-semibold text-danger">{error}</p>}
      <ul className="mt-3 flex flex-col gap-2">
        {[...bySale.entries()].map(([saleId, list]) => {
          const sale = list[0].sales;
          return (
            <li
              key={saleId}
              className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">
                  {sale
                    ? `${formatDay(sale.created_at.slice(0, 10))} ${time(sale.created_at)} · ${who(sale.user_id)} · ${money(Number(sale.total))}`
                    : "Sale"}
                </p>
                <ul className="mt-1 text-sm text-ink">
                  {list.map((f) => (
                    <li key={f.id}>{describe(f, who)}</li>
                  ))}
                </ul>
              </div>
              <Button
                type="button"
                variant="neutral"
                size="md"
                className="shrink-0"
                disabled={busy === saleId}
                onClick={() => markChecked(saleId)}
              >
                {busy === saleId ? <Spinner /> : "Mark as checked"}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
