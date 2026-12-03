"use client";

import { db, META_KEYS, metaGet } from "./db";
import { businessDate } from "./format";
import type {
  DebtEntry,
  MovementReason,
  Product,
  Refund,
  RefundReason,
  Sale,
  SaleItem,
  Session,
} from "./types";

/**
 * Reporting, computed entirely from IndexedDB.
 *
 * Reports are the screen most tempting to push onto the server — one SQL query
 * beats scanning thousands of local rows. It is also the screen an owner opens
 * at closing time, standing in a shop with one bar of signal. So it stays
 * local like everything else, and the sync window is sized to cover the
 * longest period the screen offers.
 */

/**
 * How a period was chosen. `day`, `week` and `month` are the rolling presets
 * (one day, last 7, last 30 ending on a date); `calendar_month` is a named
 * month — "August 2026"; `range` is any from–to the owner picked; `all` is
 * everything from the shop's first sale to today (offered by the Sales
 * report only, which is why it is not capped at a year).
 */
export type PeriodKind = "day" | "week" | "month" | "calendar_month" | "range" | "all";

export interface Period {
  kind: PeriodKind;
  /** Inclusive business dates, oldest first. */
  dates: string[];
  from: string;
  to: string;
  label: string;
}

/** The longest range offered: a year and a day, so a leap-year "last year" fits. */
export const MAX_RANGE_DAYS = 366;

const DAY_MS = 86_400_000;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return businessDate(new Date(Date.UTC(y, m - 1, d, 12) + days * DAY_MS));
}

/** Whole days from `from` to `to`, inclusive. */
export function daysInclusive(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS) + 1;
}

function datesBetween(from: string, to: string): string[] {
  const n = Math.max(1, Math.min(daysInclusive(from, to), MAX_RANGE_DAYS));
  return Array.from({ length: n }, (_, i) => shiftDate(from, i));
}

function shortDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

function rangeOf(kind: "day" | "week" | "month", endDate: string): string[] {
  const span = kind === "day" ? 1 : kind === "week" ? 7 : 30;
  return Array.from({ length: span }, (_, i) => shiftDate(endDate, i - (span - 1)));
}

/** The rolling presets: one day, or the last 7 / 30 days ending on `endDate`. */
export function buildPeriod(kind: "day" | "week" | "month", endDate: string): Period {
  const dates = rangeOf(kind, endDate);
  return {
    kind,
    dates,
    from: dates[0],
    to: dates[dates.length - 1],
    label: kind === "day" ? shortDay(endDate) : kind === "week" ? "Last 7 days" : "Last 30 days",
  };
}

/**
 * A named month, "2026-08". The current month runs to today, not to its last
 * day: days that have not happened yet would only dilute every average.
 */
export function calendarMonth(ym: string, today = businessDate()): Period {
  const [y, m] = ym.split("-").map(Number);
  const first = `${ym}-01`;
  const last = businessDate(new Date(Date.UTC(y, m, 0, 12)));
  const to = last > today && first <= today ? today : last;
  const toDate = to < first ? first : to;
  return {
    kind: "calendar_month",
    dates: datesBetween(first, toDate),
    from: first,
    to: toDate,
    label: `${MONTHS[m - 1]} ${y}${toDate !== last ? " (to date)" : ""}`,
  };
}

/** Any from–to, inclusive, in either order, capped at MAX_RANGE_DAYS. */
export function periodBetween(a: string, b: string): Period {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const dates = datesBetween(from, to);
  const end = dates[dates.length - 1];
  if (dates.length === 1) return { kind: "day", dates, from, to: from, label: shortDay(from) };
  return { kind: "range", dates, from, to: end, label: `${shortDay(from)} – ${shortDay(end)}` };
}

/**
 * All time: from the shop's first sale (`first`, found by the caller) to
 * today. Not capped — it is a list of the shop's whole history.
 */
export function allTime(first: string, today = businessDate()): Period {
  const from = first > today ? today : first;
  const n = daysInclusive(from, today);
  const dates = Array.from({ length: n }, (_, i) => shiftDate(from, i));
  return { kind: "all", dates, from, to: today, label: "All time" };
}

/**
 * What to compare against.
 *
 * For a single day that is the SAME WEEKDAY last week, not yesterday — a duka's
 * Saturday looks nothing like its Tuesday, and comparing them manufactures
 * alarm. For a named month it is the same days of the month before, so the
 * 1st–15th of this month is held against the 1st–15th of last month, not a
 * whole month that had twice the time. Otherwise it is the window immediately
 * before, same length.
 */
export function previousPeriod(p: Period): Period {
  if (p.dates.length === 1) return buildPeriod("day", shiftDate(p.to, -7));
  if (p.kind === "week" || p.kind === "month") return buildPeriod(p.kind, shiftDate(p.from, -1));
  if (p.kind === "calendar_month") {
    const [y, m] = p.from.split("-").map(Number);
    const prev = calendarMonth(
      `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`,
    );
    const days = Math.min(p.dates.length, prev.dates.length);
    return { ...prev, dates: prev.dates.slice(0, days), to: prev.dates[days - 1] };
  }
  const n = p.dates.length;
  return periodBetween(shiftDate(p.from, -n), shiftDate(p.from, -1));
}

export function comparisonLabel(p: Period): string {
  if (p.dates.length === 1) return "same day last week";
  if (p.kind === "week") return "previous 7 days";
  if (p.kind === "month") return "previous 30 days";
  if (p.kind === "calendar_month") {
    return p.label.endsWith("(to date)") ? "same days last month" : "previous month";
  }
  return `previous ${p.dates.length} days`;
}

/** The dates in words, for a report's letterhead. */
export function periodDescription(p: Period): string {
  if (p.dates.length === 1) return p.label;
  if (p.kind === "range") return p.label;
  return `${p.label} · ${shortDay(p.from)} – ${shortDay(p.to)}`;
}

/** A period as URL parameters, so a drill-down reports exactly the same days. */
export function periodQuery(p: Period): string {
  if (p.kind === "all") return `period=all&from=${p.from}`;
  if (p.kind === "calendar_month") return `period=calendar_month&from=${p.from}`;
  if (p.kind === "range") return `period=range&from=${p.from}&to=${p.to}`;
  return `period=${p.kind}&end=${p.to}`;
}

/** Read a period back from URL parameters; anything malformed falls back. */
export function periodFromParams(
  params: { get(name: string): string | null },
  fallback: "day" | "week" | "month" = "week",
): Period {
  const kind = params.get("period");
  const from = params.get("from");
  const to = params.get("to");
  const end = params.get("end");
  const iso = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const today = businessDate();

  if (kind === "calendar_month" && iso(from)) return calendarMonth(from!.slice(0, 7));
  if (kind === "all" && iso(from)) return allTime(from!, today);
  if (kind === "range" && iso(from) && iso(to)) {
    return periodBetween(from! > today ? today : from!, to! > today ? today : to!);
  }
  if (kind === "day" || kind === "week" || kind === "month") {
    return buildPeriod(kind, iso(end) && end! <= today ? end! : today);
  }
  return buildPeriod(fallback, today);
}

// ---------------------------------------------------------------------------

export interface SalesTotals {
  cash: number;
  mpesa: number;
  /** Goods sold on credit. Counted in `total`, but it is not money received. */
  credit: number;
  total: number;
  count: number;
  average: number;
}

export interface AttendantRow {
  user_id: string;
  name: string;
  total: number;
  cash: number;
  mpesa: number;
  /** Who is handing out the most credit is an accountability question too. */
  credit: number;
  count: number;
}

export interface ProductRow {
  product_id: string;
  name: string;
  quantity: number;
  revenue: number;
  /** Null when any contributing line has no recorded cost. */
  profit: number | null;
}

export interface VarianceRow {
  date: string;
  expectedCash: number;
  counted: number | null;
  difference: number | null;
}

export interface MovementRow {
  reason: MovementReason;
  quantity: number;
  /** Valued at the product's current buying price. */
  value: number;
}

export interface MarginSummary {
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
  /** Lines whose cost was never recorded — reported, never counted as zero. */
  unknownLines: number;
  knownLines: number;
}

export interface StockValue {
  atCost: number;
  atRetail: number;
  items: number;
}

/**
 * Refunds in the period, by reason.
 *
 * Void and refund exception reports sit near the top of every independent-retail
 * loss-prevention guide, and this app could not produce one at all until sales
 * became reversible. The reason codes are the point: a rising "returned" count
 * is a pattern worth a conversation, and free text cannot be counted.
 */
export interface RefundSummary {
  count: number;
  /** Everything reversed, including credit reversals where no cash moved. */
  total: number;
  /** Cash actually handed back. This is the figure that left the drawer. */
  cash: number;
  byReason: Array<{ reason: RefundReason; count: number; amount: number }>;
  /** Refunds as a share of gross sales. The number that should stay small. */
  pctOfSales: number;
}

/**
 * Money that actually arrived, as opposed to what was sold.
 *
 * These are two different questions and conflating them is the mistake this
 * whole app exists to avoid:
 *
 *   SALES answers "what left the shop, and how was it paid for". A credit sale
 *   belongs to `credit` in full, even when the customer handed over something
 *   at the counter — otherwise "cash sales" stops meaning "sales paid in cash"
 *   and the three columns stop adding up to the total.
 *
 *   RECEIVED answers "how much money came in". Here a part-payment IS cash,
 *   because it is physically in the drawer, and so is a debtor walking in to
 *   clear an old book — money that belongs to no sale in this period at all.
 *
 * Closing has always drawn this line for a single day. This is the same line
 * drawn across a period, so the owner never has to work out why cash sales
 * and money taken disagree.
 */
export interface MoneyReceived {
  /** From sales paid in cash at the time. */
  cashSales: number;
  mpesaSales: number;
  /** Part-payments at the till plus old debt repaid. Cash and M-Pesa. */
  fromDebtors: number;
  /** Of which was taken at the counter on a credit sale in this period. */
  atTill: number;
  /** Handed back on refunds. Always cash — there is no Daraja to send with. */
  refunded: number;
  /** What the shop actually took: sales + debtors − refunds. */
  total: number;
}

export interface PeriodReport {
  period: Period;
  sales: SalesTotals;
  previous: SalesTotals;
  attendants: AttendantRow[];
  variance: VarianceRow[];
  varianceTotal: { expected: number; counted: number; difference: number; countedDays: number };
  topByValue: ProductRow[];
  topByQuantity: ProductRow[];
  slowMovers: Product[];
  margin: MarginSummary;
  movements: MovementRow[];
  stock: StockValue;
  refunds: RefundSummary;
  received: MoneyReceived;
  unsynced: number;
}

/**
 * Sales paid at the time, plus everything collected from debtors, less what
 * was handed back. See `MoneyReceived` for why this is not the same as sales.
 */
function moneyReceived(
  sales: SalesTotals,
  debtEntries: DebtEntry[],
  refunds: Refund[],
): MoneyReceived {
  const payments = debtEntries.filter((e) => e.kind === "payment");
  const fromDebtors = round2(payments.reduce((t, e) => t + e.amount, 0));
  // A payment naming a sale was taken at the counter alongside it; one naming
  // nothing is a debtor coming back to clear an older book.
  const atTill = round2(
    payments.filter((e) => e.sale_id).reduce((t, e) => t + e.amount, 0),
  );
  // A credit refund reverses a debt and moves no money, so it is excluded.
  const refunded = round2(
    refunds.filter((r) => r.settled_as === "cash").reduce((t, r) => t + r.amount, 0),
  );

  return {
    cashSales: sales.cash,
    mpesaSales: sales.mpesa,
    fromDebtors,
    atTill,
    refunded,
    total: round2(sales.cash + sales.mpesa + fromDebtors - refunded),
  };
}

function summariseRefunds(rows: Refund[], grossSales: number): RefundSummary {
  const byReason = new Map<RefundReason, { reason: RefundReason; count: number; amount: number }>();
  for (const r of rows) {
    const row = byReason.get(r.reason) ?? { reason: r.reason, count: 0, amount: 0 };
    row.count += 1;
    row.amount = round2(row.amount + r.amount);
    byReason.set(r.reason, row);
  }
  const total = round2(rows.reduce((t, r) => t + r.amount, 0));
  return {
    count: rows.length,
    total,
    cash: round2(
      rows.filter((r) => r.settled_as === "cash").reduce((t, r) => t + r.amount, 0),
    ),
    byReason: [...byReason.values()].sort((a, b) => b.amount - a.amount),
    // Guarded: a period with refunds and no sales is possible (yesterday's sale
    // reversed this morning) and must not read as Infinity.
    pctOfSales: grossSales > 0 ? round2((total / grossSales) * 100) : 0,
  };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function totalsOf(sales: Sale[]): SalesTotals {
  const by = (m: string) =>
    sales.filter((s) => s.payment_method === m).reduce((t, s) => t + s.total, 0);
  const cash = by("cash");
  const mpesa = by("mpesa");
  // Credit belongs in total trade — goods really did leave the shop — but it
  // is deliberately kept as its own figure so it can never be mistaken for
  // money received.
  const credit = by("credit");
  const total = cash + mpesa + credit;
  return {
    cash: round2(cash),
    mpesa: round2(mpesa),
    credit: round2(credit),
    total: round2(total),
    count: sales.length,
    average: sales.length ? round2(total / sales.length) : 0,
  };
}

/**
 * Cost of one line. Portioned sales price per portion but cost per base unit,
 * so "3 x half litre" costs unit_cost x 1.5, not x 3. Getting this wrong would
 * overstate the cost of every measured sale by the portion factor.
 */
function lineCost(item: SaleItem): number | null {
  if (item.unit_cost == null) return null;
  const base = item.base_quantity ?? item.quantity;
  return round2(item.unit_cost * base);
}

export async function buildReport(period: Period): Promise<PeriodReport> {
  const prev = previousPeriod(period);

  // Read by indexed date range rather than scanning every row ever recorded.
  // These used to be `.toArray()` on the whole table and then filtered in JS,
  // which is fine at a few thousand rows and steadily worse after that — on a
  // cheap Android phone with a year of trade it means tens of thousands of
  // rows into memory every time the period changes.
  const [sales, prevSales, products, counts, staff, session, refunds, debtEntries] =
    await Promise.all([
    db.sales.where("business_date").anyOf(period.dates).toArray(),
    db.sales.where("business_date").anyOf(prev.dates).toArray(),
    db.products.toArray(),
    db.cash_counts.where("business_date").anyOf(period.dates).toArray(),
    db.staff.toArray(),
    metaGet<Session>(META_KEYS.session),
    db.refunds.where("business_date").anyOf(period.dates).toArray(),
    db.debt_entries.where("business_date").anyOf(period.dates).toArray(),
  ]);

  const saleIds = sales.map((s) => s.id);
  const items = saleIds.length
    ? await db.sale_items.where("sale_id").anyOf(saleIds).toArray()
    : [];

  const productById = new Map(products.map((p) => [p.id, p]));
  // `staff` only ever has rows RLS allows this device to see — an attendant
  // sees only themselves, correctly, so the roster alone can never name every
  // seller. The signed-in session already carries this device's own name;
  // falling back to it means at least the current user is never "Unknown".
  const staffName = (id: string) => {
    const known = staff.find((u) => u.id === id)?.full_name?.trim();
    if (known) return known;
    if (session && id === session.user_id) return session.full_name?.trim() || session.email;
    return "Unknown";
  };

  // --- by attendant ---------------------------------------------------------
  const byUser = new Map<string, AttendantRow>();
  for (const s of sales) {
    const row =
      byUser.get(s.user_id) ??
      ({
        user_id: s.user_id,
        name: staffName(s.user_id),
        total: 0,
        cash: 0,
        mpesa: 0,
        credit: 0,
        count: 0,
      } as AttendantRow);
    row.total = round2(row.total + s.total);
    if (s.payment_method === "cash") row.cash = round2(row.cash + s.total);
    else if (s.payment_method === "mpesa") row.mpesa = round2(row.mpesa + s.total);
    else row.credit = round2(row.credit + s.total);
    row.count += 1;
    byUser.set(s.user_id, row);
  }

  // --- cash variance, day by day -------------------------------------------
  const variance: VarianceRow[] = period.dates.map((date) => {
    const expected = round2(
      sales
        .filter((s) => s.business_date === date && s.payment_method === "cash")
        .reduce((t, s) => t + s.total, 0),
    );
    const count = counts.find((c) => c.business_date === date);
    return {
      date,
      expectedCash: expected,
      counted: count ? count.counted_amount : null,
      difference: count ? round2(count.counted_amount - expected) : null,
    };
  });
  const countedRows = variance.filter((v) => v.counted != null);
  const varianceTotal = {
    expected: round2(countedRows.reduce((t, v) => t + v.expectedCash, 0)),
    counted: round2(countedRows.reduce((t, v) => t + (v.counted ?? 0), 0)),
    difference: round2(countedRows.reduce((t, v) => t + (v.difference ?? 0), 0)),
    countedDays: countedRows.length,
  };

  // --- products -------------------------------------------------------------
  const byProduct = new Map<string, ProductRow & { unknownCost: boolean }>();
  for (const i of items) {
    const row =
      byProduct.get(i.product_id) ??
      ({
        product_id: i.product_id,
        name: i.product_name,
        quantity: 0,
        revenue: 0,
        profit: 0,
        unknownCost: false,
      } as ProductRow & { unknownCost: boolean });
    row.quantity = round2(row.quantity + (i.base_quantity ?? i.quantity));
    row.revenue = round2(row.revenue + i.line_total);
    const cost = lineCost(i);
    if (cost == null) row.unknownCost = true;
    else row.profit = round2((row.profit ?? 0) + (i.line_total - cost));
    byProduct.set(i.product_id, row);
  }
  const productRows: ProductRow[] = [...byProduct.values()].map((r) => ({
    product_id: r.product_id,
    name: r.name,
    quantity: r.quantity,
    revenue: r.revenue,
    // One unpriced line makes the whole product's profit unknowable. Say so.
    profit: r.unknownCost ? null : r.profit,
  }));

  const sold = new Set(items.map((i) => i.product_id));
  const slowMovers = products
    .filter((p) => p.is_active && p.track_stock !== false && !sold.has(p.id))
    .sort((a, b) => b.quantity * b.buying_price - a.quantity * a.buying_price);

  // --- margin ---------------------------------------------------------------
  let revenue = 0;
  let cost = 0;
  let knownLines = 0;
  let unknownLines = 0;
  for (const i of items) {
    const c = lineCost(i);
    if (c == null) {
      unknownLines += 1;
      continue;
    }
    revenue = round2(revenue + i.line_total);
    cost = round2(cost + c);
    knownLines += 1;
  }
  const margin: MarginSummary = {
    revenue,
    cost,
    profit: round2(revenue - cost),
    marginPct: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 100) : 0,
    unknownLines,
    knownLines,
  };

  // --- stock movements in the period (the shrink report) --------------------
  // Indexed range rather than a full scan. `created_at` is a UTC ISO string,
  // so lexicographic ordering is chronological ordering.
  const fromIso = new Date(`${period.from}T00:00:00+03:00`).toISOString();
  const toIso = new Date(`${period.to}T23:59:59+03:00`).toISOString();
  const moves = await db.stock_movements
    .where("created_at")
    .between(fromIso, toIso, true, true)
    .toArray();
  const byReason = new Map<MovementReason, MovementRow>();
  for (const m of moves) {
    const row = byReason.get(m.reason) ?? { reason: m.reason, quantity: 0, value: 0 };
    const buy = productById.get(m.product_id)?.buying_price ?? 0;
    row.quantity = round2(row.quantity + m.delta);
    row.value = round2(row.value + m.delta * buy);
    byReason.set(m.reason, row);
  }

  // --- stock value now (a snapshot, not a period figure) --------------------
  const tracked = products.filter((p) => p.is_active && p.track_stock !== false);
  const stock: StockValue = {
    atCost: round2(tracked.reduce((t, p) => t + p.quantity * p.buying_price, 0)),
    atRetail: round2(tracked.reduce((t, p) => t + p.quantity * p.selling_price, 0)),
    items: tracked.length,
  };

  return {
    period,
    sales: totalsOf(sales),
    previous: totalsOf(prevSales),
    attendants: [...byUser.values()].sort((a, b) => b.total - a.total),
    variance,
    varianceTotal,
    topByValue: [...productRows].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
    topByQuantity: [...productRows].sort((a, b) => b.quantity - a.quantity).slice(0, 10),
    slowMovers: slowMovers.slice(0, 10),
    margin,
    movements: [...byReason.values()].sort((a, b) => a.reason.localeCompare(b.reason)),
    stock,
    refunds: summariseRefunds(refunds, totalsOf(sales).total),
    received: moneyReceived(totalsOf(sales), debtEntries, refunds),
    unsynced: sales.filter((s) => !s.synced_at).length,
  };
}
