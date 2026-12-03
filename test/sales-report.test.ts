/**
 * The Sales report (src/lib/sales-report.ts) — accuracy.
 *
 * Seeds the real local database with awkward sales (cents that do not add
 * up in floating point, credit sales, refunds on other days, sales on the
 * period's edges) and checks the list and its totals: that every sale in the
 * period is there and nothing else, that days add up to the total, and that
 * the totals agree to the cent with the Summary report's for the same days.
 *
 * Run: npm run test:sales
 */
import "fake-indexeddb/auto";

import { db, META_KEYS, metaSet } from "../src/lib/db";
import { allTime, buildReport, periodBetween } from "../src/lib/reports";
import { salesList, type SalesList } from "../src/lib/sales-report";
import type { Refund, Sale, SaleItem, Session } from "../src/lib/types";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const SHOP = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-000000000001";
const CASHIER = "00000000-0000-4000-8000-000000000002";
const SESSION: Session = {
  user_id: OWNER,
  shop_id: SHOP,
  shop_name: "Duka ya Hesabu",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
};

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const sales: Sale[] = [];
const items: SaleItem[] = [];
function sale(date: string, hhmm: string, total: number, method: Sale["payment_method"], extra: Partial<Sale> = {}): Sale {
  // A Kenyan wall-clock time on that business date, stored as UTC.
  const s: Sale = {
    id: id(), shop_id: SHOP, user_id: CASHIER, total, payment_method: method,
    amount_tendered: null, mpesa_code: null, business_date: date,
    created_at: new Date(`${date}T${hhmm}:00+03:00`).toISOString(), synced_at: "x", customer_id: null, ...extra,
  };
  sales.push(s);
  items.push({
    id: id(), sale_id: s.id, shop_id: SHOP, product_id: "p", product_name: "Unga", unit_price: total, quantity: 1,
    line_total: total, portion_name: null, portion_factor: null, base_quantity: 1, unit_cost: null,
  });
  return s;
}

// The period: 1–3 Dec 2026. The 2nd has no sales at all.
const before = sale("2026-11-30", "09:00", 999, "cash"); // outside, before
sale("2026-12-01", "00:05", 33.33, "cash"); // first minutes of the first day
sale("2026-12-01", "08:30", 33.33, "cash");
sale("2026-12-01", "12:00", 33.34, "mpesa", { mpesa_code: "QAB12CD34E", user_id: OWNER }); // the owner served this one
for (let i = 0; i < 10; i++) sale("2026-12-03", `10:${String(i).padStart(2, "0")}`, 0.1, "cash"); // 10 × 0.1
const credit = sale("2026-12-03", "15:00", 1250.5, "credit", { customer_id: "c1" });
const refundedLater = sale("2026-12-03", "18:00", 400, "mpesa", { mpesa_code: "QZZ" });
const lastMinute = sale("2026-12-03", "23:59", 77.77, "cash"); // last minute of the last day
sale("2026-12-04", "08:00", 555, "cash"); // outside, after
items.push({
  id: id(), sale_id: credit.id, shop_id: SHOP, product_id: "q", product_name: "Mafuta", unit_price: 70, quantity: 3,
  line_total: 210, portion_name: "½ litre", portion_factor: 0.5, base_quantity: 1.5, unit_cost: null,
});

const refunds: Refund[] = [
  // Made in the period, for a sale BEFORE it: comes off this period's total.
  { id: id(), shop_id: SHOP, sale_id: before.id, user_id: OWNER, amount: 999, settled_as: "cash", reason: "returned",
    note: null, business_date: "2026-12-02", created_at: "2026-12-02T08:00:00Z", synced_at: "x" },
  // Made in the period, for the credit sale: off the customer's debt.
  { id: id(), shop_id: SHOP, sale_id: credit.id, user_id: OWNER, amount: 1250.5, settled_as: "credit", reason: "rung_up_wrong",
    note: null, business_date: "2026-12-03", created_at: "2026-12-03T13:00:00Z", synced_at: "x" },
  // Made AFTER the period, for a sale in it: marked, but not taken off here.
  { id: id(), shop_id: SHOP, sale_id: refundedLater.id, user_id: OWNER, amount: 400, settled_as: "cash", reason: "returned",
    note: null, business_date: "2026-12-05", created_at: "2026-12-05T08:00:00Z", synced_at: "x" },
  // Made in the period for a sale that is NOT on this phone: in the overall
  // figures, but it cannot be put under a cashier or a way of paying.
  { id: id(), shop_id: SHOP, sale_id: "00000000-0000-4000-8000-00000000dead", user_id: OWNER, amount: 50, settled_as: "cash",
    reason: "returned", note: null, business_date: "2026-12-01", created_at: "2026-12-01T09:00:00Z", synced_at: "x" },
] as Refund[];

async function main() {
await metaSet(META_KEYS.session, SESSION);
await db.sales.bulkPut(sales);
await db.sale_items.bulkPut(items);
await db.refunds.bulkPut(refunds);
await db.staff.bulkPut([
  { id: OWNER, shop_id: SHOP, role: "owner", full_name: "Njeri" },
  { id: CASHIER, shop_id: SHOP, role: "attendant", full_name: "Kamau" },
]);
await db.customers.bulkPut([
  { id: "c1", shop_id: SHOP, name: "Mama Wanjiku", phone: null, credit_limit: null } as never,
]);

const period = periodBetween("2026-12-01", "2026-12-03");
const r = await salesList(period);
const all = r.days.flatMap((d) => d.sales);

// --- what is listed ---------------------------------------------------------------
expect("every sale in the period is listed, and only those", all.length === 16 && r.totals.count === 16, String(all.length));
expect("…including the first and last minutes of the period", all.some((s) => s.sale.id === lastMinute.id) && all[0].time === "00:05", all[0]?.time);
expect("…and nothing from the day before or after", !all.some((s) => s.sale.business_date < "2026-12-01" || s.sale.business_date > "2026-12-03"));
expect("days are listed in order, each in time order", r.days.map((d) => d.date).join() === "2026-12-01,2026-12-02,2026-12-03" &&
  r.days.every((d) => d.sales.every((s, i, a) => i === 0 || a[i - 1].sale.created_at <= s.sale.created_at)));
expect("a day with no sales shows as nil, not missing", r.days[1].count === 0 && r.days[1].total === 0);
expect("times are Kenyan", all.find((s) => s.sale.id === lastMinute.id)?.time === "23:59");
const creditRow = all.find((s) => s.sale.id === credit.id)!;
expect("credit says who owes", creditRow.paidBy === "Credit · Mama Wanjiku", creditRow.paidBy);
expect("M-Pesa shows its code", all.some((s) => s.paidBy === "M-Pesa · QAB12CD34E"));
expect("items read naturally, with measures", creditRow.items === "Unga ×1, Mafuta (½ litre) ×3" || creditRow.items === "Mafuta (½ litre) ×3, Unga ×1", creditRow.items);
expect("who served it", creditRow.cashier === "Kamau");
expect("…and the owner's own sale says so", all.find((s) => s.paidBy === "M-Pesa · QAB12CD34E")?.cashier === "Njeri");
expect("a sale refunded later is marked with the day", all.find((s) => s.sale.id === refundedLater.id)?.refundedOn === "2026-12-05");

// --- the totals ----------------------------------------------------------------------
expect("cents add up exactly (33.33 + 33.33 + 33.34 = 100.00)", r.days[0].total === 100 && r.days[0].cash === 66.66 && r.days[0].mpesa === 33.34, JSON.stringify(r.days[0]));
expect("ten sales of 0.10 make exactly 1.00", r.days[2].cash === Number((1 + 77.77).toFixed(2)), String(r.days[2].cash));
const sumDays = r.days.reduce((t, d) => t + Math.round(d.total * 100), 0) / 100;
expect("the days add up to the total", sumDays === r.totals.total, `${sumDays} vs ${r.totals.total}`);
expect("cash + M-Pesa + credit = total", Math.round((r.totals.cash + r.totals.mpesa + r.totals.credit) * 100) === Math.round(r.totals.total * 100));
expect("the exact total", r.totals.total === 100 + 1 + 1250.5 + 400 + 77.77, String(r.totals.total));
expect("refunds made in the period come off; a later one does not", r.refunds.count === 3 && r.refunds.amount === 2299.5 && r.refunds.cash === 1049 && r.refunds.credit === 1250.5, JSON.stringify(r.refunds));
expect("net sales", r.net === Math.round((r.totals.total - 2299.5) * 100) / 100, String(r.net));
expect("unfiltered, nothing is left unmatched", r.unmatched.count === 0);

// --- agrees with the Summary report ------------------------------------------------
const summary = await buildReport(period);
expect(
  "the totals match the Summary report's to the cent",
  summary.sales.count === r.totals.count && summary.sales.cash === r.totals.cash && summary.sales.mpesa === r.totals.mpesa &&
    summary.sales.credit === r.totals.credit && summary.sales.total === r.totals.total,
  JSON.stringify({ summary: summary.sales, list: r.totals }),
);
expect("…and so do the refunds", summary.refunds.total === r.refunds.amount && summary.refunds.cash === r.refunds.cash);

// --- filters --------------------------------------------------------------------------
const c = (n: number) => Math.round(n * 100);
const sumOf = (lists: SalesList[], pick: (l: SalesList) => number) => lists.reduce((t, l) => t + c(pick(l)), 0);

const cash = await salesList(period, { pay: "cash", by: "all" });
const mpesa = await salesList(period, { pay: "mpesa", by: "all" });
const onCredit = await salesList(period, { pay: "credit", by: "all" });
const cashRows = cash.days.flatMap((d) => d.sales);
expect("Cash lists only cash sales", cashRows.length === 13 && cashRows.every((x) => x.sale.payment_method === "cash"), String(cashRows.length));
expect("…its total is the overall cash figure", cash.totals.total === r.totals.cash && cash.totals.mpesa === 0 && cash.totals.credit === 0, String(cash.totals.total));
expect("M-Pesa lists only M-Pesa sales, total = overall M-Pesa", mpesa.totals.count === 2 && mpesa.totals.total === r.totals.mpesa);
expect("Credit's total = overall credit", onCredit.totals.total === r.totals.credit && onCredit.totals.count === 1);
expect("cash + M-Pesa + credit reports add up to the overall report, sales and count",
  sumOf([cash, mpesa, onCredit], (l) => l.totals.total) === c(r.totals.total) &&
  cash.totals.count + mpesa.totals.count + onCredit.totals.count === r.totals.count);
expect("a refund follows its sale: the cash sale's refund is under Cash", cash.refunds.count === 1 && cash.refunds.amount === 999, JSON.stringify(cash.refunds));
expect("…the credit sale's refund under Credit", onCredit.refunds.count === 1 && onCredit.refunds.amount === 1250.5);
expect("…and none under M-Pesa (its refund was made after the period)", mpesa.refunds.count === 0);
expect("a refund whose sale is not on the phone is reported as unmatched, not dropped silently",
  cash.unmatched.count === 1 && cash.unmatched.amount === 50, JSON.stringify(cash.unmatched));
expect("…so matched + unmatched refunds = the overall refunds",
  sumOf([cash, mpesa, onCredit], (l) => l.refunds.amount) + c(cash.unmatched.amount) === c(r.refunds.amount));

const kamau = await salesList(period, { pay: "all", by: CASHIER });
const njeri = await salesList(period, { pay: "all", by: OWNER });
expect("one cashier lists only their sales", kamau.days.flatMap((d) => d.sales).every((x) => x.sale.user_id === CASHIER) && kamau.totals.count === 15);
expect("the owner's own sales", njeri.totals.count === 1 && njeri.totals.total === 33.34 && njeri.totals.mpesa === 33.34);
expect("the cashiers add up to the overall report",
  sumOf([kamau, njeri], (l) => l.totals.total) === c(r.totals.total) && kamau.totals.count + njeri.totals.count === r.totals.count);
expect("…and the breakdown by who served says the same",
  r.byCashier.length === 2 && r.byCashier[0].name === "Kamau" && r.byCashier[0].total === kamau.totals.total && r.byCashier[1].total === 33.34,
  JSON.stringify(r.byCashier));
expect("a cashier's refunds are those of their own sales", kamau.refunds.amount === 2249.5 && njeri.refunds.count === 0);
expect("everyone can be picked, sorted by name", r.cashiers.map((x) => x.name).join() === "Kamau,Njeri");
const both = await salesList(period, { pay: "mpesa", by: CASHIER });
expect("both filters at once: Kamau's M-Pesa sales", both.totals.count === 1 && both.totals.total === 400);
const nobody = await salesList(period, { pay: "credit", by: OWNER });
expect("a filter with no sales gives zeros, still every day listed", nobody.totals.count === 0 && nobody.totals.total === 0 && nobody.days.length === 3);

// --- one day, and all time ---------------------------------------------------------------
const one = await salesList(periodBetween("2026-12-03", "2026-12-03"));
expect("a single day lists that day only", one.days.length === 1 && one.totals.count === 13);
const ever = await salesList(allTime("2026-11-30", "2026-12-04"));
expect(
  "all time lists every sale, and only days that had sales",
  ever.totals.count === 18 && ever.days.map((d) => d.date).join() === "2026-11-30,2026-12-01,2026-12-03,2026-12-04",
  ever.days.map((d) => d.date).join(),
);
expect("all time's label", allTime("2026-11-30", "2026-12-04").label === "All time");

console.log(failures ? `\n${failures} SALES REPORT CHECK(S) FAILED` : "\nALL SALES REPORT CHECKS PASSED");
process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
