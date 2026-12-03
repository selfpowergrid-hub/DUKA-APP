"use client";

import { Suspense, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { periodDescription, periodQuery } from "@/lib/reports";
import { useHistory, usePeriod } from "@/hooks/use-period";
import { HistoryNotice, PeriodPicker } from "@/components/period-picker";
import { salesList, type DayRow, type SalesList } from "@/lib/sales-report";
import { useRequireOwner } from "@/components/require-owner";
import { ReportHeader } from "@/components/report-header";
import { ReportTabs } from "@/components/report-tabs";
import { Button } from "@/components/ui";
import { formatDay, money } from "@/lib/format";

/**
 * Whole shillings, as everywhere in the app — unless any amount in this
 * report has cents, then cents throughout, so every row visibly adds up.
 */
type Fmt = (n: number) => string;
function formatterFor(report: SalesList): Fmt {
  const odd = (n: number) => Math.round(n * 100) % 100 !== 0;
  const anyCents =
    report.days.some((d) => d.sales.some((r) => odd(r.sale.total))) || odd(report.refunds.amount);
  if (!anyCents) return money;
  const f = new Intl.NumberFormat("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n) => `${n < 0 ? "-" : ""}KES ${f.format(Math.abs(n))}`;
}

/**
 * Sales: every sale in the period, day by day, with the totals at the
 * bottom — on screen and on paper. Or one line per day ("Day by day").
 *
 * The sums are lib/sales-report.ts's, counted exactly as the Summary report
 * and Closing count them, so the three always agree.
 */
function SalesReportScreen() {
  const allowed = useRequireOwner();
  const [period, setPeriod] = usePeriod("day");
  // Reaching past the days this phone keeps fetches the rest; never a partial total.
  const history = useHistory(period);
  const report = useLiveQuery(() => salesList(period), [period.kind, period.from, period.to]);
  const [view, setView] = useState<"sales" | "days">("sales");

  if (!allowed) return null;

  const multiDay = period.dates.length > 1;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 lg:p-6">
      <ReportHeader
        title="Sales"
        period={periodDescription(period)}
        note={view === "days" ? "Totals per day" : undefined}
      />
      {/* "All time" stays on this report: the other reports are not built for years. */}
      <ReportTabs current="sales" q={period.kind === "all" ? undefined : periodQuery(period)} />

      <PeriodPicker period={period} onChange={setPeriod} allowAll />
      <HistoryNotice status={history.status} from={history.from} />

      {!report ? (
        <div className="p-4 text-muted">Loading…</div>
      ) : (
        <>
          {multiDay && (
            <div className="no-print flex gap-2" role="group" aria-label="How to list the sales">
              {(
                [
                  ["sales", "Each sale"],
                  ["days", "Day by day"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setView(key)}
                  className={`min-h-11 rounded-full border px-4 text-sm font-semibold transition-colors ${
                    view === key ? "border-brand bg-brand text-white" : "border-line bg-surface text-ink hover:border-brand"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {report.totals.count === 0 && report.refunds.count === 0 ? (
            <div className="rounded-2xl border border-dashed border-line p-8 text-center text-muted">
              No sales in this period.
            </div>
          ) : view === "days" && multiDay ? (
            <DaysTable days={report.days} fmt={formatterFor(report)} />
          ) : (
            <SalesTable days={report.days} multiDay={multiDay} fmt={formatterFor(report)} />
          )}

          <TotalsBox report={report} fmt={formatterFor(report)} />

          <div className="no-print flex flex-wrap gap-2">
            <Button variant="neutral" onClick={() => window.print()} className="sm:w-40">
              Print
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Every sale, grouped under its day, with each day's total. */
function SalesTable({ days, multiDay, fmt }: { days: DayRow[]; multiDay: boolean; fmt: Fmt }) {
  const withSales = days.filter((d) => d.count > 0);
  return (
    <div className="print-plain overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
      <table className="w-full text-left text-sm print:text-xs">
        <thead className="bg-panel text-xs tracking-wider text-muted uppercase print:bg-transparent print:text-black">
          <tr>
            <th className="w-16 px-3 py-2">Time</th>
            <th className="px-3 py-2">Sale</th>
            <th className="hidden px-3 py-2 sm:table-cell print:table-cell">Paid by</th>
            <th className="hidden px-3 py-2 md:table-cell print:table-cell">Served by</th>
            <th className="px-3 py-2 text-right">Amount</th>
          </tr>
        </thead>
        {withSales.map((d) => (
          <tbody key={d.date} className="border-t border-line">
            {multiDay && (
              <tr className="bg-panel/60 print:bg-transparent">
                <th colSpan={5} className="px-3 py-2 text-sm font-bold print:border-b print:border-black">
                  {formatDay(d.date)}
                  <span className="font-normal text-muted print:text-black">
                    {" "}
                    · {d.count} {d.count === 1 ? "sale" : "sales"}
                  </span>
                </th>
              </tr>
            )}
            {d.sales.map((r) => (
              <tr key={r.sale.id} className="border-t border-line align-top break-inside-avoid">
                <td className="tabular px-3 py-2 whitespace-nowrap text-muted print:text-black">{r.time}</td>
                <td className="px-3 py-2">
                  <span className="block">{r.items || "—"}</span>
                  <span className="block text-xs text-muted sm:hidden print:hidden">
                    {r.paidBy}
                    {r.cashier ? ` · ${r.cashier}` : ""}
                  </span>
                  {r.refundedOn && (
                    <span className="mt-0.5 inline-block rounded bg-danger-soft px-1.5 text-xs font-semibold text-danger print:bg-transparent print:text-black">
                      Refunded {formatDay(r.refundedOn)}
                    </span>
                  )}
                </td>
                <td className="hidden px-3 py-2 sm:table-cell print:table-cell">{r.paidBy}</td>
                <td className="hidden px-3 py-2 md:table-cell print:table-cell">{r.cashier ?? "—"}</td>
                <td className="tabular px-3 py-2 text-right font-semibold whitespace-nowrap">{fmt(r.sale.total)}</td>
              </tr>
            ))}
            {multiDay && (
              <tr className="border-t border-line font-bold break-inside-avoid">
                <td className="px-3 py-2" />
                <td className="px-3 py-2" colSpan={1}>
                  Total for {formatDay(d.date)}
                </td>
                <td className="hidden sm:table-cell print:table-cell" />
                <td className="hidden md:table-cell print:table-cell" />
                <td className="tabular px-3 py-2 text-right whitespace-nowrap">{fmt(d.total)}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** One line per day: how many sales and how they were paid. */
function DaysTable({ days, fmt }: { days: DayRow[]; fmt: Fmt }) {
  return (
    <div className="print-plain overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
      <table className="w-full text-left text-sm print:text-xs">
        <thead className="bg-panel text-xs tracking-wider text-muted uppercase print:bg-transparent print:text-black">
          <tr>
            <th className="px-3 py-2">Day</th>
            <th className="px-3 py-2 text-right">Sales</th>
            <th className="hidden px-3 py-2 text-right sm:table-cell print:table-cell">Cash</th>
            <th className="hidden px-3 py-2 text-right sm:table-cell print:table-cell">M-Pesa</th>
            <th className="hidden px-3 py-2 text-right sm:table-cell print:table-cell">Credit</th>
            <th className="px-3 py-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {days.map((d) => (
            <tr key={d.date} className={`break-inside-avoid ${d.count === 0 ? "text-muted" : ""}`}>
              <td className="px-3 py-2 whitespace-nowrap">{formatDay(d.date)}</td>
              <td className="tabular px-3 py-2 text-right">{d.count}</td>
              <td className="tabular hidden px-3 py-2 text-right sm:table-cell print:table-cell">{fmt(d.cash)}</td>
              <td className="tabular hidden px-3 py-2 text-right sm:table-cell print:table-cell">{fmt(d.mpesa)}</td>
              <td className="tabular hidden px-3 py-2 text-right sm:table-cell print:table-cell">{fmt(d.credit)}</td>
              <td className="tabular px-3 py-2 text-right font-semibold whitespace-nowrap">{fmt(d.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The totals, always at the bottom. */
function TotalsBox({ report, fmt }: { report: SalesList; fmt: Fmt }) {
  const t = report.totals;
  const r = report.refunds;
  return (
    <div className="print-plain rounded-2xl border-2 border-ink/20 bg-surface p-4 shadow-sm break-inside-avoid print:border-black">
      <h2 className="text-lg font-bold">Totals</h2>
      <dl className="mt-2 flex flex-col divide-y divide-line">
        <Line label="Number of sales" value={String(t.count)} />
        <Line label="Cash" value={fmt(t.cash)} />
        <Line label="M-Pesa" value={fmt(t.mpesa)} />
        <Line label="On credit" value={fmt(t.credit)} hint="Goods sold, not yet paid for." />
        <Line label="Total sales" value={fmt(t.total)} strong />
        {r.count > 0 && (
          <>
            <Line
              label={`Less refunds made in this period (${r.count})`}
              value={`−${fmt(r.amount)}`}
              hint={
                r.credit > 0
                  ? `${fmt(r.cash)} handed back in cash · ${fmt(r.credit)} taken off customers' debts`
                  : "Handed back in cash."
              }
            />
            <Line label="Net sales" value={fmt(report.net)} strong />
          </>
        )}
      </dl>
    </div>
  );
}

function Line({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-2 ${strong ? "text-lg font-bold" : ""}`}>
      <dt className="min-w-0">
        {label}
        {hint && <span className="block text-xs font-normal text-muted print:text-black">{hint}</span>}
      </dt>
      <dd className="tabular shrink-0">{value}</dd>
    </div>
  );
}

export default function SalesReportPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <SalesReportScreen />
    </Suspense>
  );
}
