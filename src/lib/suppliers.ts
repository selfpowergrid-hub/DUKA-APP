"use client";

import { db } from "./db";
import { businessDate, todayInNairobi } from "./format";
import type { Period } from "./reports";
import { requireSession, round2, saveBatch, uuid } from "./store";
import { kick, outboxEntry } from "./sync";
import type {
  ExpenseSource,
  Product,
  Purchase,
  StockMovement,
  Supplier,
  SupplierPayment,
} from "./types";

/**
 * Suppliers, purchases and what the shop owes.
 *
 * Every write follows the app's one rule: IndexedDB first, outbox in the same
 * transaction, never wait for the network. A delivery is ONE outbox entry —
 * the purchase, its restock lines and any money handed over — because the
 * server must take all of it or none of it (see sync_purchase).
 *
 * What a supplier is owed is never stored. It is every purchase less every
 * payment, computed from the local ledger each time, the same way customer
 * debt is: a stored balance is a second source of truth that drifts.
 */

async function requireOwner() {
  const session = await requireSession();
  if (session.role !== "owner") {
    throw new Error("Only the owner can manage suppliers and purchases");
  }
  return session;
}

/** A timestamp for a business date: now for today, noon Nairobi for any other day. */
function timestampFor(date: string): string {
  // Noon Nairobi (09:00Z) so the business date can never slide either way —
  // the same rule the restock screen uses.
  return date === todayInNairobi()
    ? new Date().toISOString()
    : new Date(`${date}T09:00:00.000Z`).toISOString();
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export async function saveSupplier(input: {
  id?: string;
  name: string;
  phone?: string | null;
  note?: string | null;
  is_active?: boolean;
}): Promise<Supplier> {
  const session = await requireOwner();
  const name = input.name.trim();
  if (!name) throw new Error("Enter the supplier's name");
  if (name.length > 80) throw new Error("That name is too long");

  const existing = input.id ? await db.suppliers.get(input.id) : undefined;
  const nowIso = new Date().toISOString();
  const supplier: Supplier = {
    id: existing?.id ?? uuid(),
    shop_id: session.shop_id,
    name,
    phone: input.phone?.trim() || null,
    note: input.note?.trim() || null,
    is_active: input.is_active ?? existing?.is_active ?? true,
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
  };

  await db.transaction("rw", [db.suppliers, db.outbox], async () => {
    await db.suppliers.put(supplier);
    await db.outbox.add(
      outboxEntry("supplier", supplier.id, {
        id: supplier.id,
        name: supplier.name,
        phone: supplier.phone,
        note: supplier.note,
        is_active: supplier.is_active,
        created_at: supplier.created_at,
        updated_at: supplier.updated_at,
      }),
    );
  });

  kick();
  return supplier;
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export interface PurchaseLineInput {
  product_id: string;
  /** In the product's own unit. */
  quantity: number;
  /** What the invoice says this line cost in total. */
  total_cost: number;
  /** Required for a product that tracks batches. */
  batch_no?: string;
  expiry_date?: string;
}

export async function recordPurchase(args: {
  supplier_id: string | null;
  invoice_ref?: string | null;
  note?: string | null;
  business_date?: string;
  lines: PurchaseLineInput[];
  /** Money handed over with the delivery. 0 means all of it is on account. */
  paid_now: number;
  paid_from: ExpenseSource;
}): Promise<Purchase> {
  const session = await requireOwner();
  if (!args.lines.length) throw new Error("Add at least one product");

  const products = new Map<string, Product>();
  for (const l of args.lines) {
    const p = await db.products.get(l.product_id);
    if (!p) throw new Error("One of those products no longer exists");
    if (p.track_stock === false) throw new Error(`${p.name} is not counted, so it cannot be bought in`);
    if (!(l.quantity > 0)) throw new Error(`Enter how many ${p.name} came in`);
    if (!(l.total_cost >= 0)) throw new Error(`Enter what ${p.name} cost`);
    if (p.track_batches) {
      if (!l.batch_no?.trim()) throw new Error(`Enter the batch number for ${p.name}`);
      if (!l.expiry_date) throw new Error(`Enter the expiry date for ${p.name}`);
    }
    products.set(p.id, p);
  }

  const total = round2(args.lines.reduce((t, l) => t + round2(l.total_cost), 0));
  if (!(total > 0)) throw new Error("The purchase total must be more than zero");
  const paid = round2(args.paid_now || 0);
  if (paid < 0 || paid > total + 0.001) {
    throw new Error("Paid now cannot be more than the purchase total");
  }
  if (!args.supplier_id && Math.abs(paid - total) > 0.001) {
    throw new Error("Choose a supplier, or record it as fully paid");
  }

  const date = args.business_date || businessDate();
  const createdAt = timestampFor(date);
  const invoiceRef = args.invoice_ref?.trim() || null;

  // Batches are registered FIRST, as their own outbox entries, so the purchase
  // lines can name them. Safe in this direction: a batch that lands without its
  // delivery is an empty batch; a delivery naming a batch the server has never
  // seen would be refused.
  const batchIds = new Map<number, string>();
  for (const [i, l] of args.lines.entries()) {
    if (products.get(l.product_id)!.track_batches) {
      const batch = await saveBatch({
        product_id: l.product_id,
        batch_no: l.batch_no!.trim(),
        expiry_date: l.expiry_date!,
      });
      batchIds.set(i, batch.id);
    }
  }

  const purchase: Purchase = {
    id: uuid(),
    shop_id: session.shop_id,
    user_id: session.user_id,
    supplier_id: args.supplier_id,
    invoice_ref: invoiceRef,
    total,
    note: args.note?.trim() || null,
    business_date: date,
    created_at: createdAt,
    synced_at: null,
  };

  const movements: StockMovement[] = args.lines.map((l, i) => ({
    id: uuid(),
    shop_id: session.shop_id,
    product_id: l.product_id,
    user_id: session.user_id,
    delta: l.quantity,
    reason: "restock",
    // The rate the weighted average needs. The invoice gave a line total, so
    // the unit cost is derived from it rather than typed twice.
    buying_price: round2(l.total_cost / l.quantity),
    total_cost: round2(l.total_cost),
    sale_id: null,
    batch_id: batchIds.get(i) ?? null,
    purchase_id: purchase.id,
    note: null,
    note_ref: invoiceRef,
    created_at: createdAt,
    synced_at: null,
  }));

  const payment: SupplierPayment | null =
    paid > 0
      ? {
          id: uuid(),
          shop_id: session.shop_id,
          user_id: session.user_id,
          supplier_id: args.supplier_id,
          purchase_id: purchase.id,
          amount: paid,
          paid_from: args.paid_from,
          note: null,
          business_date: date,
          created_at: createdAt,
          synced_at: null,
        }
      : null;

  await db.transaction(
    "rw",
    [db.purchases, db.stock_movements, db.supplier_payments, db.outbox],
    async () => {
      await db.purchases.add(purchase);
      await db.stock_movements.bulkAdd(movements);
      if (payment) await db.supplier_payments.add(payment);
      await db.outbox.add(
        outboxEntry("purchase", purchase.id, {
          purchase: {
            id: purchase.id,
            supplier_id: purchase.supplier_id,
            invoice_ref: purchase.invoice_ref,
            total: purchase.total,
            note: purchase.note,
            business_date: purchase.business_date,
            created_at: purchase.created_at,
          },
          lines: movements.map((m) => ({
            id: m.id,
            product_id: m.product_id,
            delta: m.delta,
            buying_price: m.buying_price,
            total_cost: m.total_cost,
            batch_id: m.batch_id,
          })),
          payment: payment
            ? { id: payment.id, amount: payment.amount, paid_from: payment.paid_from, note: null }
            : null,
        }),
      );
    },
  );

  kick();
  return purchase;
}

export async function recordSupplierPayment(args: {
  supplier_id: string;
  amount: number;
  paid_from: ExpenseSource;
  note?: string | null;
  business_date?: string;
}): Promise<SupplierPayment> {
  const session = await requireOwner();
  const amount = round2(args.amount);
  if (!(amount > 0)) throw new Error("Enter how much was paid");
  if (!(await db.suppliers.get(args.supplier_id))) throw new Error("That supplier no longer exists");

  const date = args.business_date || businessDate();
  const payment: SupplierPayment = {
    id: uuid(),
    shop_id: session.shop_id,
    user_id: session.user_id,
    supplier_id: args.supplier_id,
    purchase_id: null,
    amount,
    paid_from: args.paid_from,
    note: args.note?.trim() || null,
    business_date: date,
    created_at: timestampFor(date),
    synced_at: null,
  };

  await db.transaction("rw", [db.supplier_payments, db.outbox], async () => {
    await db.supplier_payments.add(payment);
    await db.outbox.add(
      outboxEntry("supplier_payment", payment.id, {
        id: payment.id,
        supplier_id: payment.supplier_id,
        amount: payment.amount,
        paid_from: payment.paid_from,
        note: payment.note,
        business_date: payment.business_date,
        created_at: payment.created_at,
      }),
    );
  });

  kick();
  return payment;
}

// ---------------------------------------------------------------------------
// Balances and ledgers
// ---------------------------------------------------------------------------

export interface SupplierBalance {
  supplier: Supplier;
  bought: number;
  paid: number;
  /** What the shop still owes. Negative means the shop has paid ahead. */
  balance: number;
  purchaseCount: number;
  lastPurchase: string | null;
  lastPayment: string | null;
  /**
   * The date of the oldest delivery not yet fully paid, with payments applied
   * to the oldest deliveries first. "Owes 40,000" says less than "owes 40,000,
   * the oldest from 9 weeks ago".
   */
  oldestUnpaid: string | null;
  /** What is still unpaid on each delivery, oldest first, after FIFO. */
  unpaid: Array<{ date: string; remaining: number }>;
}

const byDate = <T extends { business_date: string; created_at: string }>(a: T, b: T) =>
  a.business_date.localeCompare(b.business_date) || a.created_at.localeCompare(b.created_at);

function balanceFor(
  supplier: Supplier,
  purchases: Purchase[],
  payments: SupplierPayment[],
): SupplierBalance {
  const bought = round2(purchases.reduce((t, p) => t + p.total, 0));
  const paid = round2(payments.reduce((t, p) => t + p.amount, 0));

  // FIFO: payments clear the oldest deliveries first.
  let credit = paid;
  const unpaid: SupplierBalance["unpaid"] = [];
  for (const p of [...purchases].sort(byDate)) {
    if (credit + 0.001 >= p.total) {
      credit -= p.total;
      continue;
    }
    unpaid.push({ date: p.business_date, remaining: round2(p.total - credit) });
    credit = 0;
  }
  const oldestUnpaid = unpaid[0]?.date ?? null;

  const lastOf = (rows: Array<{ business_date: string; created_at: string }>) =>
    rows.length ? [...rows].sort(byDate)[rows.length - 1].business_date : null;

  return {
    supplier,
    bought,
    paid,
    balance: round2(bought - paid),
    purchaseCount: purchases.length,
    lastPurchase: lastOf(purchases),
    lastPayment: lastOf(payments),
    oldestUnpaid,
    unpaid,
  };
}

/** Every supplier with what is owed, largest balance first. */
export async function supplierBalances(): Promise<SupplierBalance[]> {
  const [suppliers, purchases, payments] = await Promise.all([
    db.suppliers.toArray(),
    db.purchases.toArray(),
    db.supplier_payments.toArray(),
  ]);
  return suppliers
    .map((s) =>
      balanceFor(
        s,
        purchases.filter((p) => p.supplier_id === s.id),
        payments.filter((p) => p.supplier_id === s.id),
      ),
    )
    .sort((a, b) => b.balance - a.balance || a.supplier.name.localeCompare(b.supplier.name));
}

export interface LedgerRow {
  kind: "purchase" | "payment";
  id: string;
  date: string;
  created_at: string;
  amount: number;
  /** The running balance AFTER this row. */
  balance: number;
  purchase?: Purchase;
  payment?: SupplierPayment;
}

/** One supplier's account, oldest first, with a running balance on every row. */
export async function supplierLedger(
  supplierId: string,
): Promise<{ summary: SupplierBalance; rows: LedgerRow[] } | null> {
  const supplier = await db.suppliers.get(supplierId);
  if (!supplier) return null;
  const [purchases, payments] = await Promise.all([
    db.purchases.where("supplier_id").equals(supplierId).toArray(),
    db.supplier_payments.where("supplier_id").equals(supplierId).toArray(),
  ]);

  const rows: LedgerRow[] = [
    ...purchases.map((p) => ({
      kind: "purchase" as const,
      id: p.id,
      date: p.business_date,
      created_at: p.created_at,
      amount: p.total,
      balance: 0,
      purchase: p,
    })),
    ...payments.map((p) => ({
      kind: "payment" as const,
      id: p.id,
      date: p.business_date,
      created_at: p.created_at,
      amount: p.amount,
      balance: 0,
      payment: p,
    })),
  ].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.created_at.localeCompare(b.created_at) ||
      // A delivery and the cash handed over with it share a timestamp; the
      // delivery comes first so the running balance never dips below zero.
      (a.kind === "purchase" ? -1 : 1),
  );

  let running = 0;
  for (const r of rows) {
    running = round2(running + (r.kind === "purchase" ? r.amount : -r.amount));
    r.balance = running;
  }

  return { summary: balanceFor(supplier, purchases, payments), rows };
}

export interface PurchaseLine {
  movement: StockMovement;
  name: string;
  unit: string;
}

/** A delivery's lines, with product names. */
export async function purchaseLines(purchaseId: string): Promise<PurchaseLine[]> {
  const movements = await db.stock_movements.where("purchase_id").equals(purchaseId).toArray();
  const products = await db.products.bulkGet(movements.map((m) => m.product_id));
  return movements.map((m, i) => ({
    movement: m,
    name: products[i]?.name ?? "A removed product",
    unit: products[i]?.unit ?? "",
  }));
}

// ---------------------------------------------------------------------------
// The purchases report
// ---------------------------------------------------------------------------

export interface PurchasesReport {
  purchases: Array<{
    purchase: Purchase;
    supplierName: string;
    paidAtDelivery: number;
    lineCount: number;
  }>;
  total: number;
  /** Money handed over WITH those deliveries. */
  paidAtDelivery: number;
  /** What those deliveries added to supplier balances. */
  onAccount: number;
  /** Every payment to a supplier dated in the period, at delivery or later. */
  paymentsTotal: number;
  paymentsBySource: Record<ExpenseSource, number>;
  bySupplier: Array<{ key: string; name: string; count: number; total: number; paid: number }>;
  byProduct: Array<{ product_id: string; name: string; unit: string; quantity: number; cost: number }>;
}

export async function purchasesReport(period: Period): Promise<PurchasesReport> {
  const [purchases, payments, suppliers] = await Promise.all([
    db.purchases.where("business_date").anyOf(period.dates).toArray(),
    db.supplier_payments.where("business_date").anyOf(period.dates).toArray(),
    db.suppliers.toArray(),
  ]);
  const nameOf = (id: string | null) =>
    id ? (suppliers.find((s) => s.id === id)?.name ?? "Unknown supplier") : "Cash purchase";

  const ids = purchases.map((p) => p.id);
  const [lines, deliveryPayments] = await Promise.all([
    ids.length ? db.stock_movements.where("purchase_id").anyOf(ids).toArray() : [],
    ids.length ? db.supplier_payments.where("purchase_id").anyOf(ids).toArray() : [],
  ]);
  const products = new Map(
    (await db.products.bulkGet([...new Set(lines.map((l) => l.product_id))]))
      .filter((p): p is Product => !!p)
      .map((p) => [p.id, p]),
  );

  const paidFor = (purchaseId: string) =>
    round2(
      deliveryPayments.filter((p) => p.purchase_id === purchaseId).reduce((t, p) => t + p.amount, 0),
    );

  const rows = purchases
    .map((p) => ({
      purchase: p,
      supplierName: nameOf(p.supplier_id),
      paidAtDelivery: paidFor(p.id),
      lineCount: lines.filter((l) => l.purchase_id === p.id).length,
    }))
    .sort((a, b) => byDate(b.purchase, a.purchase));

  const total = round2(purchases.reduce((t, p) => t + p.total, 0));
  const paidAtDelivery = round2(rows.reduce((t, r) => t + r.paidAtDelivery, 0));

  const bySupplierMap = new Map<string, PurchasesReport["bySupplier"][number]>();
  for (const r of rows) {
    const key = r.purchase.supplier_id ?? "cash";
    const row = bySupplierMap.get(key) ?? { key, name: r.supplierName, count: 0, total: 0, paid: 0 };
    row.count += 1;
    row.total = round2(row.total + r.purchase.total);
    row.paid = round2(row.paid + r.paidAtDelivery);
    bySupplierMap.set(key, row);
  }

  const byProductMap = new Map<string, PurchasesReport["byProduct"][number]>();
  for (const l of lines) {
    const p = products.get(l.product_id);
    const row = byProductMap.get(l.product_id) ?? {
      product_id: l.product_id,
      name: p?.name ?? "A removed product",
      unit: p?.unit ?? "",
      quantity: 0,
      cost: 0,
    };
    row.quantity = round2(row.quantity + l.delta);
    row.cost = round2(row.cost + (l.total_cost ?? (l.buying_price ?? 0) * l.delta));
    byProductMap.set(l.product_id, row);
  }

  const paymentsBySource: Record<ExpenseSource, number> = { till_cash: 0, mpesa: 0, other: 0 };
  for (const p of payments) paymentsBySource[p.paid_from] = round2(paymentsBySource[p.paid_from] + p.amount);

  return {
    purchases: rows,
    total,
    paidAtDelivery,
    onAccount: round2(total - paidAtDelivery),
    paymentsTotal: round2(payments.reduce((t, p) => t + p.amount, 0)),
    paymentsBySource,
    bySupplier: [...bySupplierMap.values()].sort((a, b) => b.total - a.total),
    byProduct: [...byProductMap.values()].sort((a, b) => b.cost - a.cost),
  };
}
