import { db } from "./db";
import { qty } from "./format";
import type { Period } from "./reports";
import type { Customer, Refund, Sale, SaleItem, Staff } from "./types";

/**
 * The Sales report: every sale in a period, day by day, and the totals.
 *
 * Counted exactly as the Summary report and Closing count them, so the three
 * always agree:
 *   - a sale belongs to its BUSINESS DATE (the shop's day, not UTC's);
 *   - its whole total counts, whether paid in cash, by M-Pesa or on credit —
 *     credit is goods sold, kept as its own column so it is never mistaken
 *     for money received;
 *   - a refund is dated the day it was made, not the day of the sale. Refunds
 *     made in the period are taken off at the bottom ("net sales"), and a
 *     refunded sale is still listed — it happened — marked as refunded.
 *
 * Money is added up in whole cents, so a long list cannot drift by a shilling
 * through floating-point error.
 *
 * FILTERS narrow it to one way of paying and/or one person who served. A
 * filtered refund follows its SALE: a refund of Kamau's M-Pesa sale comes off
 * Kamau's and M-Pesa's figures, whoever handed the money back. So the cash,
 * M-Pesa and credit reports add up to the overall one, and so do the cashiers.
 */

export type PayFilter = "all" | "cash" | "mpesa" | "credit";
/** `by` is a staff user id, or "all". */
export type SalesFilter = { pay: PayFilter; by: string };
export const NO_FILTER: SalesFilter = { pay: "all", by: "all" };
export const isFiltered = (f: SalesFilter) => f.pay !== "all" || f.by !== "all";

export type SaleRow = {
  sale: Sale;
  /** "14:05", Kenyan time. */
  time: string;
  /** "Unga 2kg ×2, Mafuta (½ litre) ×3". */
  items: string;
  /** "Cash", "M-Pesa · QAB12CD34E", "Credit · Mama Wanjiku". */
  paidBy: string;
  cashier: string | null;
  /** The day it was refunded, if it was (any day, not only in the period). */
  refundedOn: string | null;
};

export type Totals = { count: number; cash: number; mpesa: number; credit: number; total: number };

export type DayRow = Totals & { date: string; sales: SaleRow[] };

export type SalesList = {
  filter: SalesFilter;
  days: DayRow[];
  totals: Totals;
  /** Refunds MADE in the period (whichever day their sale was), of the sales the filter keeps. */
  refunds: { count: number; amount: number; cash: number; credit: number };
  /**
   * Filtered only: refunds made in the period whose sale is not on this phone,
   * so they cannot be put under a cashier or way of paying. They are in the
   * overall report; the page says so rather than drop them silently.
   */
  unmatched: { count: number; amount: number };
  /** Total sales less refunds made in the period. */
  net: number;
  /** Who served the listed sales, most first. */
  byCashier: { id: string; name: string; count: number; total: number }[];
  /** Everyone who can be picked in the "Served by" filter. */
  cashiers: { id: string; name: string }[];
};

const UNKNOWN = "Removed staff";

const cents = (n: number) => Math.round(Number(n) * 100);
const fromCents = (c: number) => c / 100;

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Africa/Nairobi",
  });
}

function itemsText(items: SaleItem[]): string {
  return items
    .map((i) => `${i.product_name}${i.portion_name ? ` (${i.portion_name})` : ""} ×${qty(Number(i.quantity))}`)
    .join(", ");
}

/**
 * Pure: the list from rows already loaded. `refunds` are the refunds of the
 * listed sales (to mark them) together with every refund made in the period
 * (for the totals) — either kind, one list.
 */
export function buildSalesList(input: {
  period: Period;
  sales: Sale[];
  items: SaleItem[];
  refunds: Refund[];
  staff: Staff[];
  customers: Customer[];
  filter?: SalesFilter;
}): SalesList {
  const { period, items, refunds, staff, customers } = input;
  const filter = input.filter ?? NO_FILTER;
  const keep = (s: Sale) =>
    (filter.pay === "all" || s.payment_method === filter.pay) && (filter.by === "all" || s.user_id === filter.by);
  const inPeriod = new Set(period.dates);
  // `input.sales` may also hold sales from before the period, refunded in it.
  const saleById = new Map(input.sales.map((s) => [s.id, s]));
  const periodSales = input.sales.filter((s) => inPeriod.has(s.business_date));
  const sales = periodSales.filter(keep);

  const itemsBySale = new Map<string, SaleItem[]>();
  for (const i of items) {
    const list = itemsBySale.get(i.sale_id) ?? [];
    list.push(i);
    itemsBySale.set(i.sale_id, list);
  }
  const refundOf = new Map(refunds.map((r) => [r.sale_id, r]));
  const nameOf = new Map(staff.map((s) => [s.id, s.full_name]));
  const cashierName = (id: string) => nameOf.get(id) ?? UNKNOWN;
  const customerOf = new Map(customers.map((c) => [c.id, c.name]));

  const byDay = new Map<string, Sale[]>();
  for (const s of sales) {
    const list = byDay.get(s.business_date) ?? [];
    list.push(s);
    byDay.set(s.business_date, list);
  }

  // Every day of the period, so a day with no sales shows as nil rather than
  // vanishing — except for "all time", where only days with sales are listed.
  const dates = period.kind === "all" ? [...byDay.keys()].sort() : period.dates;

  const grand = { count: 0, cash: 0, mpesa: 0, credit: 0 };
  const days: DayRow[] = dates.map((date) => {
    const list = (byDay.get(date) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const t = { cash: 0, mpesa: 0, credit: 0 };
    const rows: SaleRow[] = list.map((s) => {
      t[s.payment_method] += cents(s.total);
      const customer = s.customer_id ? customerOf.get(s.customer_id) : null;
      return {
        sale: s,
        time: time(s.created_at),
        items: itemsText(
          (itemsBySale.get(s.id) ?? []).sort((a, b) => a.id.localeCompare(b.id)),
        ),
        paidBy:
          s.payment_method === "cash"
            ? "Cash"
            : s.payment_method === "mpesa"
              ? `M-Pesa${s.mpesa_code ? ` · ${s.mpesa_code}` : ""}`
              : `Credit${customer ? ` · ${customer}` : ""}`,
        cashier: nameOf.get(s.user_id) ?? null,
        refundedOn: refundOf.get(s.id)?.business_date ?? null,
      };
    });
    grand.count += list.length;
    grand.cash += t.cash;
    grand.mpesa += t.mpesa;
    grand.credit += t.credit;
    return {
      date,
      sales: rows,
      count: list.length,
      cash: fromCents(t.cash),
      mpesa: fromCents(t.mpesa),
      credit: fromCents(t.credit),
      total: fromCents(t.cash + t.mpesa + t.credit),
    };
  });

  const madeAll = refunds.filter((r) => inPeriod.has(r.business_date));
  const filtered = isFiltered(filter);
  const lost = filtered ? madeAll.filter((r) => !saleById.has(r.sale_id)) : [];
  const made = filtered
    ? madeAll.filter((r) => {
        const s = saleById.get(r.sale_id);
        return s ? keep(s) : false;
      })
    : madeAll;
  const refundCents = made.reduce((t, r) => t + cents(r.amount), 0);
  const totalCents = grand.cash + grand.mpesa + grand.credit;

  const perCashier = new Map<string, { count: number; cents: number }>();
  for (const s of sales) {
    const c = perCashier.get(s.user_id) ?? { count: 0, cents: 0 };
    c.count++;
    c.cents += cents(s.total);
    perCashier.set(s.user_id, c);
  }
  const byCashier = [...perCashier.entries()]
    .map(([id, c]) => ({ id, name: cashierName(id), count: c.count, total: fromCents(c.cents) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  // Everyone on the staff list, plus anyone who sold in the period and has
  // since been removed — and the one picked, even if they sold nothing here.
  const ids = new Set([...staff.map((s) => s.id), ...periodSales.map((s) => s.user_id)]);
  if (filter.by !== "all") ids.add(filter.by);
  const cashiers = [...ids]
    .map((id) => ({ id, name: cashierName(id) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    filter,
    days,
    totals: {
      count: grand.count,
      cash: fromCents(grand.cash),
      mpesa: fromCents(grand.mpesa),
      credit: fromCents(grand.credit),
      total: fromCents(totalCents),
    },
    refunds: {
      count: made.length,
      amount: fromCents(refundCents),
      cash: fromCents(made.filter((r) => r.settled_as === "cash").reduce((t, r) => t + cents(r.amount), 0)),
      credit: fromCents(made.filter((r) => r.settled_as === "credit").reduce((t, r) => t + cents(r.amount), 0)),
    },
    unmatched: { count: lost.length, amount: fromCents(lost.reduce((t, r) => t + cents(r.amount), 0)) },
    net: fromCents(totalCents - refundCents),
    byCashier,
    cashiers,
  };
}

/** The list, from what is on this phone (useHistory fetches older days first). */
export async function salesList(period: Period, filter: SalesFilter = NO_FILTER): Promise<SalesList> {
  const sales = await db.sales.where("business_date").between(period.from, period.to, true, true).toArray();
  const ids = sales.map((s) => s.id);
  const [items, refundsOfSales, refundsMade, staff, customers] = await Promise.all([
    ids.length ? db.sale_items.where("sale_id").anyOf(ids).toArray() : Promise.resolve([] as SaleItem[]),
    ids.length ? db.refunds.where("sale_id").anyOf(ids).toArray() : Promise.resolve([] as Refund[]),
    db.refunds.where("business_date").between(period.from, period.to, true, true).toArray(),
    db.staff.toArray(),
    db.customers.toArray(),
  ]);
  const refunds = new Map<string, Refund>();
  for (const r of [...refundsOfSales, ...refundsMade]) refunds.set(r.id, r);
  // A refund made in the period for an EARLIER sale: fetch that sale too, so a
  // filtered report can tell whose and which kind of sale it was.
  const known = new Set(ids);
  const earlierIds = [...new Set(refundsMade.map((r) => r.sale_id).filter((sid) => !known.has(sid)))];
  const earlier = earlierIds.length
    ? (await db.sales.bulkGet(earlierIds)).filter((s): s is Sale => !!s)
    : [];
  return buildSalesList({
    period,
    sales: [...sales, ...earlier],
    items,
    refunds: [...refunds.values()],
    staff,
    customers,
    filter,
  });
}

/**
 * The shop's first sale, for "All time". Asks the server — this phone keeps
 * only recent months — and refuses offline rather than call a partial
 * history "all".
 */
export async function firstSaleDate(): Promise<string | null> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error("All time needs the internet once, to find your very first sale.");
  }
  const { supabase } = await import("./supabase");
  const { data, error } = await supabase()
    .from("sales")
    .select("business_date")
    .order("business_date", { ascending: true })
    .limit(1);
  if (error) throw new Error("Could not reach the server to find your first sale. Try again.");
  const server = (data?.[0]?.business_date as string | undefined) ?? null;
  const local = (await db.sales.orderBy("business_date").first())?.business_date ?? null;
  if (server && local) return server < local ? server : local;
  return server ?? local;
}
