/**
 * Suppliers, purchases and payments — the offline write path and the numbers
 * built from it: stock on the shelf, what each supplier is owed, the drawer at
 * Closing, and the purchases report.
 *
 * Runs the real Dexie layer against an in-memory IndexedDB with no network,
 * exactly the state a phone is in with aeroplane mode on.
 *
 * Run: npm run test:suppliers
 */
import "fake-indexeddb/auto";
import { db, META_KEYS, metaSet } from "../src/lib/db";
import { applyDeltas, dayTotals, pendingDeltas, saveProduct } from "../src/lib/store";
import {
  purchasesReport,
  recordPurchase,
  recordSupplierCredit,
  recordSupplierPayment,
  saveSupplier,
  supplierBalances,
  supplierLedger,
} from "../src/lib/suppliers";
import { buildPeriod } from "../src/lib/reports";
import { describeSyncError, isPermanent } from "../src/lib/sync";
import { businessDate } from "../src/lib/format";
import type { Product, Session } from "../src/lib/types";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}
async function throws(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

const OWNER: Session = {
  user_id: "00000000-0000-4000-8000-000000000001",
  shop_id: "00000000-0000-4000-8000-0000000000aa",
  shop_name: "Duka ya Mama Njeri",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
};

async function stockOf(id: string): Promise<number> {
  const rows = await db.products.toArray();
  return applyDeltas(rows, await pendingDeltas()).find((p) => p.id === id)!.quantity;
}

async function main() {
  await metaSet(META_KEYS.session, OWNER);
  const today = businessDate();

  const unga = await saveProduct({
    name: "Unga Jogoo 2kg", unit: "packet", buying_price: 175, selling_price: 200, low_stock_threshold: 5,
  });
  const panadol = await saveProduct({
    name: "Panadol 10s", unit: "pc", buying_price: 40, selling_price: 60, low_stock_threshold: 5,
    track_batches: true,
  });
  await db.products.update(unga.id, { quantity: 4 } as Partial<Product>);

  // --- suppliers -------------------------------------------------------------
  const bidco = await saveSupplier({ name: "  Bidco Distributor ", phone: "0711 000 000" });
  expect("a supplier is saved with its name trimmed", bidco.name === "Bidco Distributor");
  expect(
    "a supplier queues exactly one outbox entry",
    (await db.outbox.where("kind").equals("supplier").count()) === 1,
  );
  expect("a supplier needs a name", await throws(() => saveSupplier({ name: "   " })));

  // --- a delivery, part paid from the till -----------------------------------
  const purchase = await recordPurchase({
    supplier_id: bidco.id,
    invoice_ref: "INV-77",
    lines: [{ product_id: unga.id, quantity: 10, total_cost: 1800 }],
    paid_now: 500,
    paid_from: "till_cash",
  });
  expect("the delivery shows on the shelf at once, offline (4 + 10)", (await stockOf(unga.id)) === 14, `${await stockOf(unga.id)}`);
  const entry = await db.outbox.where("kind").equals("purchase").first();
  const payload = entry?.payload as { lines: Array<{ buying_price: number }>; payment: { amount: number } | null };
  expect("a delivery is ONE outbox entry carrying its lines and payment", !!entry && payload.lines.length === 1 && payload.payment?.amount === 500);
  expect("the unit cost is derived from the line total (1800 / 10)", payload.lines[0].buying_price === 180);
  expect(
    "each line is a restock that names its purchase and invoice",
    (await db.stock_movements.where("purchase_id").equals(purchase.id).toArray()).every(
      (m) => m.reason === "restock" && m.note_ref === "INV-77",
    ),
  );

  let balances = await supplierBalances();
  expect("bought 1,800, paid 500: owes 1,300", balances[0].balance === 1300, `${balances[0].balance}`);
  expect("the unpaid delivery is dated", balances[0].oldestUnpaid === today);

  // --- paying down the balance -------------------------------------------------
  await recordSupplierPayment({ supplier_id: bidco.id, amount: 300, paid_from: "mpesa" });
  balances = await supplierBalances();
  expect("a later M-Pesa payment of 300 leaves 1,000", balances[0].balance === 1000, `${balances[0].balance}`);

  const ledger = await supplierLedger(bidco.id);
  expect(
    "the ledger runs delivery, then the cash with it, then the later payment",
    ledger?.rows.map((r) => `${r.kind}:${r.balance}`).join(",") === "purchase:1800,payment:1300,payment:1000",
    ledger?.rows.map((r) => `${r.kind}:${r.balance}`).join(","),
  );

  // --- the drawer --------------------------------------------------------------
  const day = await dayTotals(today);
  expect("paying a supplier from the till lowers expected cash by exactly that", day.expectedCash === -500 && day.suppliersFromTill === 500, `${day.expectedCash}`);
  expect("paying a supplier by M-Pesa lowers expected M-Pesa", day.expectedMpesa === -300 && day.suppliersFromMpesa === 300, `${day.expectedMpesa}`);
  expect("supplier payments are not counted as sales", day.total === 0);

  // --- the rules -----------------------------------------------------------------
  expect(
    "a purchase with no supplier must be fully paid",
    await throws(() =>
      recordPurchase({ supplier_id: null, lines: [{ product_id: unga.id, quantity: 1, total_cost: 180 }], paid_now: 100, paid_from: "till_cash" }),
    ),
  );
  expect(
    "paying more than the invoice at delivery is refused",
    await throws(() =>
      recordPurchase({ supplier_id: bidco.id, lines: [{ product_id: unga.id, quantity: 1, total_cost: 180 }], paid_now: 500, paid_from: "till_cash" }),
    ),
  );
  expect(
    "a batch-tracked product needs its batch number and expiry",
    await throws(() =>
      recordPurchase({ supplier_id: bidco.id, lines: [{ product_id: panadol.id, quantity: 20, total_cost: 800 }], paid_now: 0, paid_from: "other" }),
    ),
  );

  const cash = await recordPurchase({
    supplier_id: null,
    lines: [{ product_id: panadol.id, quantity: 20, total_cost: 800, batch_no: "B12", expiry_date: "2027-06-30" }],
    paid_now: 800,
    paid_from: "other",
  });
  const queue = await db.outbox.orderBy("seq").toArray();
  const batchSeq = queue.find((e) => e.kind === "batch")?.seq ?? Infinity;
  const purchaseSeq = queue.find((e) => e.entity_id === cash.id)?.seq ?? -1;
  expect("a batch is queued before the delivery that names it", batchSeq < purchaseSeq);
  expect("a fully paid cash purchase owes nobody anything", (await supplierBalances()).every((b) => b.supplier.id !== null) && (await supplierBalances())[0].balance === 1000);
  expect("paid from 'own pocket or bank' leaves the drawer alone", (await dayTotals(today)).expectedCash === -500);

  // --- the purchases report --------------------------------------------------------
  const report = await purchasesReport(buildPeriod("week", today));
  expect("the report totals both deliveries (1,800 + 800)", report.total === 2600, `${report.total}`);
  expect("paid at delivery is 500 + 800", report.paidAtDelivery === 1300, `${report.paidAtDelivery}`);
  expect("added to supplier balances: 1,300", report.onAccount === 1300, `${report.onAccount}`);
  expect("all payments in the period, by source", report.paymentsTotal === 1600 && report.paymentsBySource.mpesa === 300, JSON.stringify(report.paymentsBySource));
  expect("by supplier names the cash purchase", report.bySupplier.some((s) => s.name === "Cash purchase" && s.total === 800));
  expect("by product, largest cost first", report.byProduct[0]?.name === "Unga Jogoo 2kg" && report.byProduct[0]?.quantity === 10);

  // --- owner only -----------------------------------------------------------------
  await metaSet(META_KEYS.session, { ...OWNER, role: "attendant" });
  expect("an attendant cannot add a supplier", await throws(() => saveSupplier({ name: "X" })));
  expect(
    "an attendant cannot record a purchase",
    await throws(() =>
      recordPurchase({ supplier_id: bidco.id, lines: [{ product_id: unga.id, quantity: 1, total_cost: 180 }], paid_now: 0, paid_from: "other" }),
    ),
  );
  expect(
    "an attendant cannot pay a supplier",
    await throws(() => recordSupplierPayment({ supplier_id: bidco.id, amount: 10, paid_from: "till_cash" })),
  );

  // --- credit notes and returns -----------------------------------------------------
  await metaSet(META_KEYS.session, OWNER);
  const shelfBefore = await stockOf(unga.id); // 14
  const owedBefore = (await supplierBalances()).find((b) => b.supplier.id === bidco.id)!.balance; // 1000

  const expired = await recordSupplierCredit({
    supplier_id: bidco.id,
    purchase_id: purchase.id,
    credit_ref: "CN-1",
    reason: "expired",
    amount: 360,
    settled_as: "account",
    lines: [{ product_id: unga.id, quantity: 2, value: 360 }],
  });
  expect("returned goods leave the shelf at once, offline (14 - 2)", (await stockOf(unga.id)) === shelfBefore - 2, `${await stockOf(unga.id)}`);
  const creditEntry = await db.outbox.where("entity_id").equals(expired.id).first();
  const creditPayload = creditEntry?.payload as { lines: Array<{ delta: number }> } | undefined;
  expect("a credit note is ONE outbox entry carrying its goods", creditEntry?.kind === "supplier_credit" && creditPayload?.lines[0].delta === -2);
  const owedAfter = (await supplierBalances()).find((b) => b.supplier.id === bidco.id)!;
  expect("a credit on account takes 360 off what is owed (1,000 - 360)", owedAfter.balance === owedBefore - 360, `${owedAfter.balance}`);
  expect("and is reported as credited, not as paid", owedAfter.credited === 360 && owedAfter.paid === 800);

  expect(
    "you cannot send back more than that delivery brought in (10, 2 already gone)",
    await throws(() =>
      recordSupplierCredit({
        supplier_id: bidco.id, purchase_id: purchase.id, reason: "damaged", amount: 1, settled_as: "account",
        lines: [{ product_id: unga.id, quantity: 9, value: 1 }],
      }),
    ),
  );
  expect(
    "you cannot send back more than is on the shelf",
    await throws(() =>
      recordSupplierCredit({
        supplier_id: bidco.id, reason: "damaged", amount: 1, settled_as: "account",
        lines: [{ product_id: unga.id, quantity: 500, value: 1 }],
      }),
    ),
  );
  expect(
    "a return of damaged goods needs the goods",
    await throws(() =>
      recordSupplierCredit({ supplier_id: bidco.id, reason: "damaged", amount: 100, settled_as: "account", lines: [] }),
    ),
  );
  expect(
    "an overcharge credit does not send goods back",
    await throws(() =>
      recordSupplierCredit({
        supplier_id: bidco.id, reason: "overcharged", amount: 100, settled_as: "account",
        lines: [{ product_id: unga.id, quantity: 1, value: 100 }],
      }),
    ),
  );
  expect(
    "a batch-tracked product says which batch goes back",
    await throws(() =>
      recordSupplierCredit({
        supplier_id: bidco.id, reason: "expired", amount: 40, settled_as: "account",
        lines: [{ product_id: panadol.id, quantity: 1, value: 40 }],
      }),
    ),
  );
  const panadolBatch = (await db.product_batches.where("product_id").equals(panadol.id).first())!;
  await recordSupplierCredit({
    supplier_id: bidco.id, reason: "expired", amount: 80, settled_as: "account",
    lines: [{ product_id: panadol.id, quantity: 2, value: 80, batch_id: panadolBatch.id }],
  });
  expect("…and that batch's stock goes down", (await stockOf(panadol.id)) === 18, `${await stockOf(panadol.id)}`);

  // A supplier who refunds in CASH paid the shop: balance untouched, drawer heavier.
  const balanceBeforeRefund = (await supplierBalances()).find((b) => b.supplier.id === bidco.id)!.balance;
  const cashBefore = (await dayTotals(today)).expectedCash;
  await recordSupplierCredit({
    supplier_id: bidco.id, reason: "overcharged", amount: 150, settled_as: "till_cash", lines: [],
  });
  expect(
    "a cash refund from a supplier leaves the balance alone",
    (await supplierBalances()).find((b) => b.supplier.id === bidco.id)!.balance === balanceBeforeRefund,
  );
  const afterRefund = await dayTotals(today);
  expect("…and makes tonight's expected cash 150 higher", afterRefund.expectedCash === cashBefore + 150, `${cashBefore} -> ${afterRefund.expectedCash}`);
  expect("…and Closing lists it", afterRefund.supplierRefunds.length === 1 && afterRefund.refundedBySuppliersCash === 150);

  const ledgerAfter = await supplierLedger(bidco.id);
  const refundRow = ledgerAfter?.rows.find((r) => r.kind === "credit" && r.credit?.settled_as === "till_cash");
  expect("the account shows the refund without moving the balance", !!refundRow && refundRow.affectsBalance === false);

  const withCredits = await purchasesReport(buildPeriod("week", today));
  expect("the purchases report counts every credit (360 + 80 + 150)", withCredits.creditsTotal === 590, `${withCredits.creditsTotal}`);
  expect("…splits what went on account from money back", withCredits.creditsOnAccount === 440 && withCredits.refundsBySource.till_cash === 150);
  expect("…and shows net purchases (2,600 - 590)", withCredits.net === 2010, `${withCredits.net}`);

  // The stock ledger must still balance: a return is neither a sale nor a loss.
  const { productLines } = await import("../src/lib/report-detail");
  const lineUnga = (await productLines(buildPeriod("week", today))).find((l) => l.product_id === unga.id)!;
  expect("the stock ledger shows 2 returned to the supplier", lineUnga.returned === 2, `${lineUnga.returned}`);
  expect("…does not count them as lost", lineUnga.lost === 0);
  expect("…and still balances", Math.abs(lineUnga.discrepancy) < 0.001, `${lineUnga.discrepancy}`);

  await metaSet(META_KEYS.session, { ...OWNER, role: "attendant" });
  expect(
    "an attendant cannot record a supplier credit",
    await throws(() =>
      recordSupplierCredit({ supplier_id: bidco.id, reason: "overcharged", amount: 10, settled_as: "account", lines: [] }),
    ),
  );
  await metaSet(META_KEYS.session, OWNER);

  // --- deployed before the migration --------------------------------------------
  // A purchase sent to a database without 0016 must step aside (parked, still
  // retried every few minutes) rather than be treated as a network failure,
  // which would stall every sale queued behind it.
  const missingFn =
    "Could not find the function public.sync_purchase(p_lines, p_payment, p_purchase) in the schema cache";
  expect("a missing server function parks the entry instead of blocking the queue", isPermanent(missingFn));
  expect(
    "Settings explains it will send once the database is updated",
    /database needs an update/.test(describeSyncError(`rejected: ${missingFn}`)),
  );
  expect("an ordinary network failure still retries quickly", !isPermanent("TypeError: Failed to fetch"));

  console.log(failures ? `\n${failures} SUPPLIER CHECK(S) FAILED` : "\nALL SUPPLIER CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
