/**
 * The provider's price list and billing arithmetic, for the admin screens
 * (migration 0027).
 *
 * One price list for everyone. A shop stands one of three ways:
 *   free (complimentary) · subscription (pays for 1, 3, 6 or 12 months) ·
 *   outright (paid once, then a yearly maintenance fee).
 * 6 and 12 months carry free months in the PRICE: 6 months for the price of
 * 5, 12 for the price of 10 (both numbers are the provider's settings).
 *
 * Plain functions on ISO dates ("2026-12-03"): billing days are Kenyan
 * calendar days. The caller passes today (todayInNairobi()), which keeps this
 * testable. The database (admin_take_payment) does the same sums and is the
 * one that counts; these are for showing the admin what will happen.
 */

export type Pricing = {
  billing_on: boolean;
  price_monthly: number | null;
  free_months_6: number;
  free_months_12: number;
  price_outright: number | null;
  maintenance_yearly: number | null;
  trial_days: number;
  grace_days: number;
};

export type PayKind = "months" | "outright" | "maintenance";
export type Term = 1 | 3 | 6 | 12;
export const TERMS: Term[] = [1, 3, 6, 12];

/** "2026-01-31" + 1 month = "2026-02-28": the day is kept where the month allows. */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export const kes = (n: number) => `KES ${new Intl.NumberFormat("en-KE").format(Math.round(n))}`;

/** Free months that come with a term: 0, or the provider's numbers for 6 and 12. */
export function freeMonths(p: Pick<Pricing, "free_months_6" | "free_months_12">, months: Term): number {
  return months === 6 ? p.free_months_6 : months === 12 ? p.free_months_12 : 0;
}

/** The list price of a term: (months − free months) × the monthly price. */
export function termPrice(p: Pricing, months: Term): number | null {
  if (!p.price_monthly) return null;
  return (months - freeMonths(p, months)) * Number(p.price_monthly);
}

/** "6 months (1 free)", "1 month". */
export function termLabel(p: Pick<Pricing, "free_months_6" | "free_months_12">, months: Term): string {
  const free = freeMonths(p, months);
  const base = `${months} ${months === 1 ? "month" : "months"}`;
  return free > 0 ? `${base} (${free} free)` : base;
}

/** What one kind of payment costs at list price, and what it is called. */
export function payOption(p: Pricing, kind: PayKind, months?: Term): { label: string; amount: number | null } {
  if (kind === "months") return { label: termLabel(p, months ?? 1), amount: termPrice(p, months ?? 1) };
  if (kind === "outright") return { label: "Outright (includes the first year)", amount: p.price_outright };
  return { label: "Yearly maintenance", amount: p.maintenance_yearly };
}

/**
 * What a payment buys: time runs on from the later of the paid-up date and
 * the day paid — paying early loses no days, paying late does not backdate.
 * Outright always runs a year from the day it is paid.
 */
export function paymentCovers(args: {
  kind: PayKind;
  months?: Term;
  paidOn: string;
  currentEnd: string | null | undefined;
}): string {
  const { kind, months, paidOn, currentEnd } = args;
  const base = currentEnd && currentEnd > paidOn ? currentEnd : paidOn;
  if (kind === "outright") return addMonths(paidOn, 12);
  if (kind === "maintenance") return addMonths(base, 12);
  return addMonths(base, months ?? 1);
}

/** How a shop stands, in a word: "Free (complimentary)", "Subscription", "Outright". */
export function standingName(planCode: string | null | undefined): string {
  return planCode === "subscription" ? "Subscription" : planCode === "outright" ? "Outright" : planCode === "free" ? "Free" : (planCode ?? "—");
}

export type BillingKind = "free" | "trial" | "paid" | "due" | "overdue" | "cancelled" | "unset";

/**
 * Where a shop stands, in one word and one short line, e.g.
 * { kind: "due", label: "Due in 3 days" }. `days` is days left (negative
 * when overdue), when there is a date. Free shops are never due.
 */
export function billingState(args: {
  planCode: string | null | undefined;
  status: string | null | undefined;
  periodEnd: string | null | undefined;
  today: string;
}): { kind: BillingKind; label: string; days: number | null } {
  const { planCode, status, periodEnd, today } = args;
  if (!planCode || planCode === "free") return { kind: "free", label: "Free", days: null };
  if (status === "cancelled") return { kind: "cancelled", label: "Cancelled", days: null };
  if (!periodEnd) return { kind: "unset", label: "No paid-up date", days: null };
  const days = daysBetween(today, periodEnd);
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;
  const what = planCode === "outright" ? "Maintenance" : "Payment";
  if (days < 0) {
    const late = -days;
    return {
      kind: "overdue",
      label:
        status === "trialing"
          ? `Trial ended ${n(late, "day")} ago`
          : planCode === "outright"
            ? `Maintenance overdue ${n(late, "day")}`
            : `Overdue ${n(late, "day")}`,
      days,
    };
  }
  if (status === "trialing") {
    return { kind: "trial", label: days === 0 ? "Trial ends today" : `Trial · ${n(days, "day")} left`, days };
  }
  if (days <= 7) return { kind: "due", label: days === 0 ? `${what} due today` : `${what} due in ${n(days, "day")}`, days };
  return { kind: "paid", label: `Paid until ${shortDay(periodEnd)}`, days };
}

/** "3 Jan 2027". */
export function shortDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-KE", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
