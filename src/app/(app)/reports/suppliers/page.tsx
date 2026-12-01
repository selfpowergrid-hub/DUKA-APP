"use client";

import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { supplierBalances } from "@/lib/suppliers";
import { useRequireOwner } from "@/components/require-owner";
import { ReportHeader } from "@/components/report-header";
import { Button, Money } from "@/components/ui";
import { formatDay, money, todayInNairobi } from "@/lib/format";

/** Ageing buckets, by how long a delivery has gone unpaid. */
const BUCKETS = [
  { key: "current", label: "0–30 days", max: 30 },
  { key: "d60", label: "31–60", max: 60 },
  { key: "d90", label: "61–90", max: 90 },
  { key: "over", label: "Over 90", max: Infinity },
] as const;
type BucketKey = (typeof BUCKETS)[number]["key"];

function ageOf(date: string): number {
  return Math.max(0, Math.round((Date.parse(todayInNairobi()) - Date.parse(date)) / 86_400_000));
}

/**
 * Supplier balances: what the shop owes, to whom, and how old it is.
 *
 * Balances are all-time — every purchase less every payment — so this report
 * has no period. Ageing uses first-in-first-out: payments clear the oldest
 * deliveries first, which is how a supplier's own statement reads too, so the
 * two can be compared line for line.
 */
export default function SupplierBalancesReport() {
  const allowed = useRequireOwner();
  const balances = useLiveQuery(() => supplierBalances(), []);

  if (!allowed) return null;
  if (!balances) return <div className="p-4 text-muted">Loading…</div>;

  const rows = balances
    .filter((b) => Math.abs(b.balance) > 0.005 || b.purchaseCount > 0)
    .map((b) => {
      const aged = { current: 0, d60: 0, d90: 0, over: 0 } as Record<BucketKey, number>;
      for (const u of b.unpaid) {
        const age = ageOf(u.date);
        const bucket = BUCKETS.find((x) => age <= x.max)!;
        aged[bucket.key] += u.remaining;
      }
      return { ...b, aged };
    });

  const owed = rows.reduce((t, r) => t + Math.max(r.balance, 0), 0);
  const ahead = rows.reduce((t, r) => t + Math.max(-r.balance, 0), 0);
  const totals = BUCKETS.map((bk) => rows.reduce((t, r) => t + r.aged[bk.key], 0));

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 lg:p-6">
      <div className="no-print">
        <Link href="/reports" className="inline-block">
          <Button variant="ghost" className="min-h-12 px-0">
            ← Back to reports
          </Button>
        </Link>
      </div>

      <ReportHeader title="Supplier balances" period={`As at ${formatDay(todayInNairobi())}`} />

      <div className="print-plain grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="col-span-2 rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <p className="text-sm text-muted">The shop owes suppliers</p>
          <p className="tabular text-3xl font-bold">{money(owed)}</p>
          <p className="text-sm text-muted">
            {rows.filter((r) => r.balance > 0.005).length} supplier
            {rows.filter((r) => r.balance > 0.005).length === 1 ? "" : "s"}
            {ahead > 0.005 && ` · ${money(ahead)} paid ahead`}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <p className="text-sm text-muted">Due within 30 days</p>
          <p className="tabular text-2xl font-bold">{money(totals[0])}</p>
        </div>
        <div className={`rounded-2xl border p-4 shadow-sm ${totals[3] > 0 ? "border-danger/30 bg-danger-soft" : "border-line bg-surface"}`}>
          <p className={`text-sm ${totals[3] > 0 ? "text-danger" : "text-muted"}`}>Over 90 days</p>
          <p className={`tabular text-2xl font-bold ${totals[3] > 0 ? "text-danger" : ""}`}>{money(totals[3])}</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line p-8 text-center text-muted">
          No supplier purchases recorded yet.{" "}
          <Link href="/purchases/new" className="font-semibold text-brand-dark underline">
            Record a purchase
          </Link>
          .
        </div>
      ) : (
        <div className="print-plain overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
          <table className="w-full min-w-[46rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="p-3 font-semibold">Supplier</th>
                <th className="p-3 text-right font-semibold">Bought</th>
                <th className="p-3 text-right font-semibold">Paid</th>
                <th className="p-3 text-right font-semibold">Credited</th>
                {BUCKETS.map((b) => (
                  <th key={b.key} className="p-3 text-right font-semibold">
                    {b.label}
                  </th>
                ))}
                <th className="p-3 text-right font-semibold">Owed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.supplier.id}>
                  <td className="p-3">
                    <Link href={`/suppliers/view?id=${r.supplier.id}`} className="inline-flex min-h-11 items-center font-semibold hover:underline">
                      {r.supplier.name}
                    </Link>
                    <span className="block text-xs text-muted">
                      {r.lastPayment ? `last paid ${formatDay(r.lastPayment)}` : "never paid"}
                    </span>
                  </td>
                  <td className="tabular p-3 text-right">{money(r.bought)}</td>
                  <td className="tabular p-3 text-right">{money(r.paid)}</td>
                  <td className={`tabular p-3 text-right ${r.credited > 0 ? "" : "text-muted"}`}>
                    {r.credited > 0 ? money(r.credited) : "—"}
                  </td>
                  {BUCKETS.map((b) => (
                    <td
                      key={b.key}
                      className={`tabular p-3 text-right ${
                        b.key === "over" && r.aged.over > 0 ? "font-semibold text-danger" : r.aged[b.key] > 0 ? "" : "text-muted"
                      }`}
                    >
                      {r.aged[b.key] > 0 ? money(r.aged[b.key]) : "—"}
                    </td>
                  ))}
                  <td className="p-3 text-right">
                    {r.balance < -0.005 ? (
                      <span className="tabular font-bold text-cash-dark">{money(-r.balance)} ahead</span>
                    ) : (
                      <Money value={Math.max(r.balance, 0)} className="font-bold" />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-bold">
                <td className="p-3">Total</td>
                <td className="tabular p-3 text-right">{money(rows.reduce((t, r) => t + r.bought, 0))}</td>
                <td className="tabular p-3 text-right">{money(rows.reduce((t, r) => t + r.paid, 0))}</td>
                <td className="tabular p-3 text-right">{money(rows.reduce((t, r) => t + r.credited, 0))}</td>
                {totals.map((t, i) => (
                  <td key={BUCKETS[i].key} className="tabular p-3 text-right">
                    {money(t)}
                  </td>
                ))}
                <td className="tabular p-3 text-right">{money(owed)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <div className="no-print flex flex-wrap gap-2">
        <Button variant="neutral" onClick={() => window.print()} className="sm:w-40">
          Print
        </Button>
        <Link href="/reports/purchases">
          <Button variant="neutral">Purchases report →</Button>
        </Link>
      </div>
    </div>
  );
}
