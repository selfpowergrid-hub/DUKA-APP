"use client";

import { db } from "./db";
import { businessDate, todayInNairobi } from "./format";
import type { Period } from "./reports";
import { stockOfProduct } from "./batches";
import { pendingDeltas, requireSession, round2, saveBatch, uuid } from "./store";
import { kick, outboxEntry } from "./sync";
import {
  SUPPLIER_CREDIT_REASONS,
  type CreditSettlement,
  type ExpenseSource,
  type Product,
  type Purchase,
  type StockMovement,
  type Supplier,
  type SupplierCredit,
  type SupplierCreditReason,
  type SupplierPayment,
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
// Credit notes and returns
// ---------------------------------------------------------------------------

export interface CreditLineInput {
  product_id: string;
  /** How many go back, in the product's own unit. Positive. */
  quantity: number;
  /** What the supplier credits for this line, in total. */
  value: number;
  /** Required for a product that tracks batches: which batch goes back. */
  batch_id?: string | null;
}

/**
 * What each product on a delivery can still be sent back against it:
 * delivered, less everything already returned on credits naming it.
 */
export async function returnableOn(purchaseId: string): Promise<Map<string, number>> {
  const [delivered, credits] = await Promise.all([
    db.stock_movements.where("purchase_id").equals(purchaseId).toArray(),
    db.supplier_credits.where("purchase_id").equals(purchaseId).toArray(),
  ]);
  const left = new Map<string, number>();
  for (const m of delivered) left.set(m.product_id, (left.get(m.product_id) ?? 0) + m.delta);
  if (credits.length) {
    const back = await db.stock_movements
      .where("supplier_credit_id")
      .anyOf(credits.map((c) => c.id))
      .toArray();
    for (const m of back) left.set(m.product_id, (left.get(m.product_id) ?? 0) + m.delta);
  }
  return left;
}

export async function recordSupplierCredit(args: {
  supplier_id: string;
  purchase_id?: string | null;
  credit_ref?: string | null;
  reason: SupplierCreditReason;
  /** What the credit note says. Can differ from the goods' value — a handling fee. */
  amount: number;
  settled_as: CreditSettlement;
  note?: string | null;
  business_date?: string;
  lines: CreditLineInput[];
}): Promise<SupplierCredit> {
  const session = await requireOwner();
  if (!(await db.suppliers.get(args.supplier_id))) throw new Error("That supplier no longer exists");

  const reason = SUPPLIER_CREDIT_REASONS.find((r) => r.key === args.reason);
  if (!reason) throw new Error("Choose why the supplier is crediting you");
  if (reason.goods === "required" && args.lines.length === 0) {
    throw new Error("Add the items going back");
  }
  if (reason.goods === "none" && args.lines.length > 0) {
    throw new Error("An overcharge credit does not send goods back");
  }
  const amount = round2(args.amount);
  if (!(amount > 0)) throw new Error("Enter the amount on the credit note");

  if (args.purchase_id) {
    const purchase = await db.purchases.get(args.purchase_id);
    if (!purchase || purchase.supplier_id !== args.supplier_id) {
      throw new Error("That delivery is not from this supplier");
    }
  }

  // The same rule as the till: nothing leaves that the shop does not have.
  const deltas = await pendingDeltas();
  const returnable = args.purchase_id ? await returnableOn(args.purchase_id) : null;
  const seen = new Map<string, number>();
  for (const l of args.lines) {
    const p = await db.products.get(l.product_id);
    if (!p) throw new Error("One of those products no longer exists");
    if (p.track_stock === false) throw new Error(`${p.name} is not counted, so it cannot be sent back`);
    if (!(l.quantity > 0)) throw new Error(`Enter how many ${p.name} go back`);
    if (!(l.value >= 0)) throw new Error(`Enter what ${p.name} is credited at`);
    const total = (seen.get(p.id) ?? 0) + l.quantity;
    seen.set(p.id, total);

    const onShelf = p.quantity + (deltas.get(p.id) ?? 0);
    if (total > onShelf + 1e-6) {
      throw new Error(`Only ${onShelf} ${p.unit} of ${p.name} on the shelf to send back`);
    }
    if (returnable && total > (returnable.get(p.id) ?? 0) + 1e-6) {
      const left = Math.max(0, returnable.get(p.id) ?? 0);
      throw new Error(`That delivery brought ${left} ${p.unit} of ${p.name} still returnable`);
    }
    if (p.track_batches) {
      if (!l.batch_id) throw new Error(`Choose which batch of ${p.name} goes back`);
      const batch = (await stockOfProduct(p.id)).find((b) => b.batch.id === l.batch_id);
      if (!batch) throw new Error(`That batch is not one of ${p.name}'s`);
      if (l.quantity > batch.quantity + 1e-6) {
        throw new Error(`Batch ${batch.batch.batch_no} has only ${batch.quantity} left`);
      }
    }
  }

  const date = args.business_date || businessDate();
  const createdAt = timestampFor(date);
  const creditRef = args.credit_ref?.trim() || null;

  const credit: SupplierCredit = {
    id: uuid(),
    shop_id: session.shop_id,
    user_id: session.user_id,
    supplier_id: args.supplier_id,
    purchase_id: args.purchase_id ?? null,
    credit_ref: creditRef,
    reason: args.reason,
    amount,
    settled_as: args.settled_as,
    note: args.note?.trim() || null,
    business_date: date,
    created_at: createdAt,
    synced_at: null,
  };

  const movements: StockMovement[] = args.lines.map((l) => ({
    id: uuid(),
    shop_id: session.shop_id,
    product_id: l.product_id,
    user_id: session.user_id,
    delta: -l.quantity,
    reason: "supplier_return",
    buying_price: round2(l.value / l.quantity),
    total_cost: round2(l.value),
    sale_id: null,
    batch_id: l.batch_id ?? null,
    supplier_credit_id: credit.id,
    note: null,
    note_ref: creditRef,
    created_at: createdAt,
    synced_at: null,
  }));

  await db.transaction("rw", [db.supplier_credits, db.stock_movements, db.outbox], async () => {
    await db.supplier_credits.add(credit);
    if (movements.length) await db.stock_movements.bulkAdd(movements);
    await db.outbox.add(
      outboxEntry("supplier_credit", credit.id, {
        credit: {
          id: credit.id,
          supplier_id: credit.supplier_id,
          purchase_id: credit.purchase_id,
          credit_ref: credit.credit_ref,
          reason: credit.reason,
          amount: credit.amount,
          settled_as: credit.settled_as,
          note: credit.note,
          business_date: credit.business_date,
          created_at: credit.created_at,
        },
        lines: movements.map((m) => ({
          id: m.id,
          product_id: m.product_id,
          delta: m.delta,
          buying_price: m.buying_price,
          total_cost: m.total_cost,
          batch_id: m.batch_id,
        })),
      }),
    );
  });

  kick();
  return credit;
}

/** The goods that went back on a credit note, with product names. */
export async function creditLines(creditId: string): Promise<PurchaseLine[]> {
  const movements = await db.stock_movements.where("supplier_credit_id").equals(creditId).toArray();
  const products = await db.products.bulkGet(movements.map((m) => m.product_id));
  return movements.map((m, i) => ({
    movement: m,
    name: products[i]?.name ?? "A removed product",
    unit: products[i]?.unit ?? "",
  }));
}

// ---------------------------------------------------------------------------
// Balances and ledgers
// ---------------------------------------------------------------------------

export interface SupplierBalance {
  supplier: Supplier;
  bought: number;
  paid: number;
  /** Credit notes taken off the account. Money refunds are not counted here. */
  credited: number;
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
  credits: SupplierCredit[] = [],
): SupplierBalance {
  const bought = round2(purchases.reduce((t, p) => t + p.total, 0));
  const paid = round2(payments.reduce((t, p) => t + p.amount, 0));
  // Only credits taken OFF THE ACCOUNT reduce the balance. A supplier who
  // handed money back paid the shop; they did not reduce what it owes.
  const credited = round2(
    credits.filter((c) => c.settled_as === "account").reduce((t, c) => t + c.amount, 0),
  );

  // FIFO: payments and credits clear the oldest deliveries first.
  let credit = round2(paid + credited);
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
    credited,
    balance: round2(bought - paid - credited),
    purchaseCount: purchases.length,
    lastPurchase: lastOf(purchases),
    lastPayment: lastOf(payments),
    oldestUnpaid,
    unpaid,
  };
}

/** Every supplier with what is owed, largest balance first. */
export async function supplierBalances(): Promise<SupplierBalance[]> {
  const [suppliers, purchases, payments, credits] = await Promise.all([
    db.suppliers.toArray(),
    db.purchases.toArray(),
    db.supplier_payments.toArray(),
    db.supplier_credits.toArray(),
  ]);
  return suppliers
    .map((s) =>
      balanceFor(
        s,
        purchases.filter((p) => p.supplier_id === s.id),
        payments.filter((p) => p.supplier_id === s.id),
        credits.filter((c) => c.supplier_id === s.id),
      ),
    )
    .sort((a, b) => b.balance - a.balance || a.supplier.name.localeCompare(b.supplier.name));
}

export interface LedgerRow {
  kind: "purchase" | "payment" | "credit";
  id: string;
  date: string;
  created_at: string;
  amount: number;
  /** The running balance AFTER this row. */
  balance: number;
  /**
   * Whether this row moved the balance. A credit settled in MONEY did not —
   * the supplier paid the shop — but it belongs in the account all the same.
   */
  affectsBalance: boolean;
  purchase?: Purchase;
  payment?: SupplierPayment;
  credit?: SupplierCredit;
}

/** One supplier's account, oldest first, with a running balance on every row. */
export async function supplierLedger(
  supplierId: string,
): Promise<{ summary: SupplierBalance; rows: LedgerRow[] } | null> {
  const supplier = await db.suppliers.get(supplierId);
  if (!supplier) return null;
  const [purchases, payments, credits] = await Promise.all([
    db.purchases.where("supplier_id").equals(supplierId).toArray(),
    db.supplier_payments.where("supplier_id").equals(supplierId).toArray(),
    db.supplier_credits.where("supplier_id").equals(supplierId).toArray(),
  ]);

  const rows: LedgerRow[] = [
    ...purchases.map((p) => ({
      kind: "purchase" as const,
      id: p.id,
      date: p.business_date,
      created_at: p.created_at,
      amount: p.total,
      balance: 0,
      affectsBalance: true,
      purchase: p,
    })),
    ...payments.map((p) => ({
      kind: "payment" as const,
      id: p.id,
      date: p.business_date,
      created_at: p.created_at,
      amount: p.amount,
      balance: 0,
      affectsBalance: true,
      payment: p,
    })),
    ...credits.map((c) => ({
      kind: "credit" as const,
      id: c.id,
      date: c.business_date,
      created_at: c.created_at,
      amount: c.amount,
      balance: 0,
      affectsBalance: c.settled_as === "account",
      credit: c,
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
    if (r.affectsBalance) {
      running = round2(running + (r.kind === "purchase" ? r.amount : -r.amount));
    }
    r.balance = running;
  }

  return { summary: balanceFor(supplier, purchases, payments, credits), rows };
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
  /** Credit notes dated in the period, newest first. */
  credits: Array<{ credit: SupplierCredit; supplierName: string; lineCount: number }>;
  creditsTotal: number;
  /** The part of those credits taken off supplier balances. */
  creditsOnAccount: number;
  /** The part handed back as money, by where it went. */
  refundsBySource: Record<ExpenseSource, number>;
  /** Purchases less every credit note: what stock actually cost the shop. */
  net: number;
}

export async function purchasesReport(period: Period): Promise<PurchasesReport> {
  const [purchases, payments, suppliers, credits] = await Promise.all([
    db.purchases.where("business_date").anyOf(period.dates).toArray(),
    db.supplier_payments.where("business_date").anyOf(period.dates).toArray(),
    db.suppliers.toArray(),
    db.supplier_credits.where("business_date").anyOf(period.dates).toArray(),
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

  const creditMoves = credits.length
    ? await db.stock_movements.where("supplier_credit_id").anyOf(credits.map((c) => c.id)).toArray()
    : [];
  const refundsBySource: Record<ExpenseSource, number> = { till_cash: 0, mpesa: 0, other: 0 };
  for (const c of credits) {
    if (c.settled_as !== "account") {
      refundsBySource[c.settled_as] = round2(refundsBySource[c.settled_as] + c.amount);
    }
  }
  const creditsTotal = round2(credits.reduce((t, c) => t + c.amount, 0));

  return {
    credits: credits
      .map((c) => ({
        credit: c,
        supplierName: nameOf(c.supplier_id),
        lineCount: creditMoves.filter((m) => m.supplier_credit_id === c.id).length,
      }))
      .sort((a, b) => byDate(b.credit, a.credit)),
    creditsTotal,
    creditsOnAccount: round2(
      credits.filter((c) => c.settled_as === "account").reduce((t, c) => t + c.amount, 0),
    ),
    refundsBySource,
    net: round2(total - creditsTotal),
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
