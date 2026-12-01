"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { buildPeriod, type PeriodKind } from "@/lib/reports";
import { purchaseLines, purchasesReport } from "@/lib/suppliers";
import { useRequireOwner } from "@/components/require-owner";
import { ReportHeader } from "@/components/report-header";
import { Button, Money } from "@/components/ui";
import { formatDay, money, qty, todayInNairobi } from "@/lib/format";
import { SUPPLIER_CREDIT_REASONS } from "@/lib/types";

const PERIODS: Array<{ key: PeriodKind; label: string }> = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

/**
 * Purchases: what came into the shop, from whom, and how it was paid for.
 *
 * Two money figures that are easy to confuse, kept apart on purpose:
 *   - paid AT delivery — part of these purchases, and
 *   - all payments to suppliers in the period — which also clears older
 *     balances. Netting them would make a week of paying down old debt look
 *     like a week of overpaying for new stock.
 *
 * Purchases are not profit-and-loss items. Stock reaches profit as cost of
 * goods when it sells; this report is about cash and stock, not margin.
 */
function PurchasesReportScreen() {
  const allowed = useRequireOwner();
  const params = useSearchParams();
  const kind = (params.get("period") as PeriodKind) ?? "week";
  const end = params.get("end") ?? todayInNairobi();
  const period = buildPeriod(kind, end);
  const report = useLiveQuery(() => purchasesReport(period), [kind, end]);
  const [open, setOpen] = useState<string | null>(null);

  if (!allowed) return null;
  if (!report) return <div className="p-4 text-muted">Loading…</div>;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 lg:p-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <Link href="/reports" className="inline-block">
          <Button variant="ghost" className="min-h-12 px-0">
            ← Back to reports
          </Button>
        </Link>
        <div className="flex gap-1 rounded-xl border border-line bg-surface p-1 shadow-sm">
          {PERIODS.map((p) => (
            <Link
              key={p.key}
              href={`/reports/purchases?period=${p.key}&end=${end}`}
              aria-current={kind === p.key ? "page" : undefined}
              className={`flex min-h-11 min-w-16 items-center justify-center rounded-lg px-3 text-sm font-semibold ${
                kind === p.key ? "bg-brand text-white" : "text-muted hover:text-ink"
              }`}
            >
              {p.label}
            </Link>
          ))}
        </div>
      </div>

      <ReportHeader title="Purchases" period={period.label} />

      <div className="print-plain grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Bought" value={money(report.total)} hint={`${report.purchases.length} deliver${report.purchases.length === 1 ? "y" : "ies"}`} />
        <Stat label="Paid at delivery" value={money(report.paidAtDelivery)} />
        <Stat label="Added to supplier balances" value={money(report.onAccount)} />
        <Stat
          label="All payments to suppliers"
          value={money(report.paymentsTotal)}
          hint="including old balances"
        />
      </div>

      {report.paymentsTotal > 0 && (
        <Section title="Where the payments came from" hint="Till and M-Pesa payments are already allowed for at Closing.">
          <Row label="Cash from the till" value={report.paymentsBySource.till_cash} />
          <Row label="Shop M-Pesa" value={report.paymentsBySource.mpesa} />
          <Row label="Own pocket or bank" value={report.paymentsBySource.other} />
        </Section>
      )}

      {report.purchases.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line p-8 text-center text-muted">
          No purchases recorded in this period.{" "}
          <Link href="/purchases/new" className="font-semibold text-brand-dark underline">
            Record one
          </Link>
          .
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="By supplier">
            {report.bySupplier.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  {s.key !== "cash" ? (
                    <Link href={`/suppliers/view?id=${s.key}`} className="flex min-h-11 items-center font-semibold hover:underline">
                      {s.name}
                    </Link>
                  ) : (
                    <span className="block truncate font-semibold">{s.name}</span>
                  )}
                  <span className="block text-sm text-muted">
                    {s.count} deliver{s.count === 1 ? "y" : "ies"} · {money(s.paid)} paid at delivery
                  </span>
                </span>
                <Money value={s.total} className="shrink-0 font-bold" />
              </li>
            ))}
          </Section>

          <Section title="By product" hint="Largest spend first.">
            {report.byProduct.map((p) => (
              <li key={p.product_id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{p.name}</span>
                  <span className="block text-sm text-muted">
                    {qty(p.quantity)} {p.unit}
                    {p.quantity > 0 && ` · ${money(Math.round((p.cost / p.quantity) * 100) / 100)} each`}
                  </span>
                </span>
                <Money value={p.cost} className="shrink-0 font-bold" />
              </li>
            ))}
          </Section>
        </div>
      )}

      {report.purchases.length > 0 && (
        <Section title="Deliveries" hint="Newest first. Tap one to see what came in.">
          {report.purchases.map((r) => (
            <li key={r.purchase.id}>
              <button
                onClick={() => setOpen(open === r.purchase.id ? null : r.purchase.id)}
                className="flex min-h-14 w-full items-center justify-between gap-3 py-2.5 text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    {r.supplierName}
                    {r.purchase.invoice_ref && <span className="text-muted"> · {r.purchase.invoice_ref}</span>}
                  </span>
                  <span className="block text-sm text-muted">
                    {formatDay(r.purchase.business_date)} · {r.lineCount} item{r.lineCount === 1 ? "" : "s"} ·{" "}
                    {r.paidAtDelivery >= r.purchase.total - 0.005
                      ? "paid in full"
                      : r.paidAtDelivery > 0
                        ? `${money(r.paidAtDelivery)} paid`
                        : "on account"}
                  </span>
                </span>
                <Money value={r.purchase.total} className="shrink-0 font-bold" />
              </button>
              {open === r.purchase.id && <DeliveryLines purchaseId={r.purchase.id} />}
            </li>
          ))}
        </Section>
      )}

      {/* Returns and credits. Shown as their own section, never netted silently
          into "Bought": a week with a big return should LOOK like one. */}
      {report.credits.length > 0 && (
        <Section
          title="Returns and credit notes"
          hint={`${money(report.creditsTotal)} credited · net purchases ${money(report.net)}`}
        >
          <li className="flex flex-wrap gap-x-6 gap-y-1 py-2.5 text-sm text-muted">
            <span>Off supplier balances: {money(report.creditsOnAccount)}</span>
            {report.refundsBySource.till_cash > 0 && (
              <span>Cash back into the till: {money(report.refundsBySource.till_cash)}</span>
            )}
            {report.refundsBySource.mpesa > 0 && (
              <span>To shop M-Pesa: {money(report.refundsBySource.mpesa)}</span>
            )}
            {report.refundsBySource.other > 0 && (
              <span>To own pocket / bank: {money(report.refundsBySource.other)}</span>
            )}
          </li>
          {report.credits.map((c) => (
            <li key={c.credit.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block truncate font-semibold">
                  {c.supplierName}
                  {c.credit.credit_ref && <span className="text-muted"> · {c.credit.credit_ref}</span>}
                </span>
                <span className="block text-sm text-muted">
                  {formatDay(c.credit.business_date)} ·{" "}
                  {SUPPLIER_CREDIT_REASONS.find((r) => r.key === c.credit.reason)?.label}
                  {c.lineCount > 0 && ` · ${c.lineCount} item${c.lineCount === 1 ? "" : "s"} back`}
                  {c.credit.settled_as === "account" ? " · on account" : " · refunded"}
                </span>
              </span>
              <span className="tabular shrink-0 font-bold text-cash-dark">−{money(c.credit.amount)}</span>
            </li>
          ))}
        </Section>
      )}

      <div className="no-print flex flex-wrap gap-2">
        <Button variant="neutral" onClick={() => window.print()} className="sm:w-40">
          Print
        </Button>
        <Link href="/reports/suppliers">
          <Button variant="neutral">Supplier balances →</Button>
        </Link>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <p className="text-sm text-muted">{label}</p>
      <p className="tabular text-2xl font-bold">{value}</p>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="print-plain rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <h2 className="text-lg font-bold">{title}</h2>
      {hint && <p className="mb-1 text-sm text-muted">{hint}</p>}
      <ul className="mt-1 flex flex-col divide-y divide-line border-t border-line">{children}</ul>
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  if (value <= 0) return null;
  return (
    <li className="flex items-center justify-between gap-3 py-2.5">
      <span>{label}</span>
      <Money value={value} className="font-semibold" />
    </li>
  );
}

function DeliveryLines({ purchaseId }: { purchaseId: string }) {
  const lines = useLiveQuery(() => purchaseLines(purchaseId), [purchaseId]);
  if (!lines) return <p className="pb-3 text-sm text-muted">Loading…</p>;
  return (
    <ul className="mb-3 flex flex-col divide-y divide-line rounded-xl bg-panel px-3">
      {lines.map((l) => (
        <li key={l.movement.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0 truncate">
            {l.name}
            <span className="text-muted">
              {" "}
              · {qty(l.movement.delta)} {l.unit}
              {l.movement.buying_price != null && ` @ ${money(l.movement.buying_price)}`}
            </span>
          </span>
          <Money value={l.movement.total_cost ?? 0} className="shrink-0 font-semibold" />
        </li>
      ))}
    </ul>
  );
}

export default function PurchasesReportPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <PurchasesReportScreen />
    </Suspense>
  );
}
