"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { stockOfProduct } from "@/lib/batches";
import { purchaseLines, recordSupplierCredit, returnableOn } from "@/lib/suppliers";
import { useProducts } from "@/hooks/use-products";
import { useRequireOwner } from "@/components/require-owner";
import { Button, Field, Input, Notice, SearchInput, Select } from "@/components/ui";
import { formatDay, money, qty, todayInNairobi } from "@/lib/format";
import {
  CREDIT_SETTLEMENTS,
  SUPPLIER_CREDIT_REASONS,
  type CreditSettlement,
  type Product,
  type SupplierCreditReason,
} from "@/lib/types";

interface DraftLine {
  key: string;
  product: Product;
  quantity: string;
  /** Credited per item. Prefilled from the delivery, or the current average. */
  unitCredit: string;
  batchId: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Goods going back to a supplier, and the credit that comes for them.
 *
 * Two independent questions, asked in order: WHAT is going back (and from
 * which delivery, which batch), and HOW the supplier made good — taken off the
 * account, or money handed back. The second decides whether tonight's drawer
 * is heavier, so it is asked explicitly rather than assumed.
 */
function CreditScreen() {
  const allowed = useRequireOwner();
  const router = useRouter();
  const params = useSearchParams();
  const supplierId = params.get("supplier") ?? "";
  const presetPurchase = params.get("purchase") ?? "";

  const supplier = useLiveQuery(() => db.suppliers.get(supplierId), [supplierId]);
  const deliveries = useLiveQuery(
    async () =>
      (await db.purchases.where("supplier_id").equals(supplierId).toArray()).sort((a, b) =>
        b.business_date.localeCompare(a.business_date),
      ),
    [supplierId],
  );
  const products = useProducts();

  const [purchaseId, setPurchaseId] = useState(presetPurchase);
  const [reason, setReason] = useState<SupplierCreditReason>("expired");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [search, setSearch] = useState("");
  const [creditRef, setCreditRef] = useState("");
  const [date, setDate] = useState(todayInNairobi());
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [settled, setSettled] = useState<CreditSettlement>("account");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // When a delivery is chosen: what it brought (and at what cost), and what is
  // still returnable against it. The search is then limited to those items.
  const delivery = useLiveQuery(async () => {
    if (!purchaseId) return null;
    const [items, left] = await Promise.all([purchaseLines(purchaseId), returnableOn(purchaseId)]);
    return { items, left };
  }, [purchaseId]);

  // Batches with stock, for every batch-tracked product on the form.
  const batchIds = lines.filter((l) => l.product.track_batches).map((l) => l.product.id).join(",");
  const batches = useLiveQuery(async () => {
    const map = new Map<string, Awaited<ReturnType<typeof stockOfProduct>>>();
    for (const id of batchIds ? batchIds.split(",") : []) {
      map.set(id, (await stockOfProduct(id)).filter((b) => b.quantity > 0));
    }
    return map;
  }, [batchIds]);

  const reasonMeta = SUPPLIER_CREDIT_REASONS.find((r) => r.key === reason)!;
  const takesGoods = reasonMeta.goods !== "none";

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    const onDelivery = delivery ? new Set(delivery.items.map((i) => i.movement.product_id)) : null;
    return (products ?? [])
      .filter((p) => p.track_stock !== false)
      .filter((p) => !onDelivery || onDelivery.has(p.id))
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [products, search, delivery]);

  if (!allowed) return null;
  if (supplier === undefined) return <div className="p-4 text-muted">Loading…</div>;
  if (!supplier) {
    return (
      <div className="mx-auto w-full max-w-2xl p-4 lg:p-6">
        <Notice tone="warn">Choose a supplier first.</Notice>
        <Link href="/suppliers" className="mt-3 inline-block text-brand-dark underline">
          Go to suppliers
        </Link>
      </div>
    );
  }

  const lineValue = (l: DraftLine) => round2((Number(l.quantity) || 0) * (Number(l.unitCredit) || 0));
  const goodsValue = round2(lines.reduce((t, l) => t + lineValue(l), 0));
  const amountNum = amountTouched ? Number(amount) || 0 : takesGoods ? goodsValue : Number(amount) || 0;

  function unitCostFor(p: Product): number {
    // The delivery's own price when there is one — that is what the supplier
    // charged, so it is what they will credit. Otherwise the current average.
    const fromDelivery = delivery?.items.find((i) => i.movement.product_id === p.id)?.movement.buying_price;
    return fromDelivery ?? p.buying_price;
  }

  function add(p: Product) {
    setSearch("");
    if (lines.some((l) => l.product.id === p.id)) return;
    setLines((prev) => [
      ...prev,
      { key: `${p.id}-${Date.now()}`, product: p, quantity: "", unitCredit: String(unitCostFor(p)), batchId: "" },
    ]);
  }

  function update(key: string, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await recordSupplierCredit({
        supplier_id: supplierId,
        purchase_id: purchaseId || null,
        credit_ref: creditRef,
        reason,
        amount: amountNum,
        settled_as: settled,
        note,
        business_date: date,
        lines: takesGoods
          ? lines.map((l) => ({
              product_id: l.product.id,
              quantity: Number(l.quantity) || 0,
              value: lineValue(l),
              batch_id: l.batchId || null,
            }))
          : [],
      });
      router.push(`/suppliers/view?id=${supplierId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the credit note");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <Link
        href={`/suppliers/view?id=${supplierId}`}
        className="inline-flex min-h-11 items-center self-start text-sm text-muted hover:text-ink"
      >
        ← {supplier.name}
      </Link>
      <h1 className="text-2xl font-bold lg:text-3xl">Return goods / credit note</h1>

      {/* --------------------------------------------------------- why --- */}
      <fieldset className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <legend className="sr-only">Why is the supplier crediting you?</legend>
        <p className="text-lg font-bold">Why is {supplier.name} crediting you?</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {SUPPLIER_CREDIT_REASONS.map((r) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={reason === r.key}
              onClick={() => setReason(r.key)}
              className={`min-h-14 rounded-xl border-2 px-4 py-2 text-left transition-colors ${
                reason === r.key ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-brand"
              }`}
            >
              <span className="block font-semibold">{r.label}</span>
              <span className="block text-sm text-muted">{r.hint}</span>
            </button>
          ))}
        </div>
      </fieldset>

      {/* ----------------------------------------------------- reference --- */}
      <div className="grid gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:grid-cols-3">
        <div className="sm:col-span-3">
          <Field label="Against which delivery?" hint="Optional. Limits the items to what came on it, at its price.">
            <Select
              value={purchaseId}
              onChange={(e) => {
                setPurchaseId(e.target.value);
                setLines([]);
              }}
            >
              <option value="">Not tied to one delivery</option>
              {(deliveries ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {formatDay(d.business_date)}
                  {d.invoice_ref ? ` · ${d.invoice_ref}` : ""} · {money(d.total)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Credit note no." hint="Optional. The supplier's own number.">
          <Input value={creditRef} onChange={(e) => setCreditRef(e.target.value)} />
        </Field>
        <Field label="Date">
          <Input
            type="date"
            value={date}
            max={todayInNairobi()}
            onChange={(e) => setDate(e.target.value || todayInNairobi())}
          />
        </Field>
        <Field label="Note" hint="Optional.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      {/* --------------------------------------------------------- goods --- */}
      {takesGoods && (
        <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <h2 className="text-lg font-bold">
            {reason === "short_delivery" ? "What never arrived" : "What is going back"}
            {reasonMeta.goods === "optional" && <span className="text-sm font-normal text-muted"> — optional</span>}
          </h2>
          {reason === "short_delivery" && (
            <p className="text-sm text-muted">
              These come off the shelf count, because the delivery recorded them but they never came.
            </p>
          )}
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={delivery ? "Search the items on that delivery" : "Search a product"}
          />
          {matches.length > 0 && (
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
              {matches.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => add(p)}
                    className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-panel"
                  >
                    <span className="min-w-0 truncate font-semibold">{p.name}</span>
                    <span className="shrink-0 text-sm text-muted">
                      {qty(p.quantity)} {p.unit} on the shelf
                      {delivery && ` · ${qty(Math.max(0, delivery.left.get(p.id) ?? 0))} returnable`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {lines.length === 0 ? (
            <p className="py-4 text-center text-muted">Search above and tap each item.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line border-t border-line">
              {lines.map((l) => (
                <li key={l.key} className="flex flex-col gap-2 py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-semibold">{l.product.name}</span>
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                      className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-muted hover:text-danger"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label={`Quantity (${l.product.unit})`}>
                      <Input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={l.quantity}
                        onChange={(e) => update(l.key, { quantity: e.target.value })}
                        className="tabular"
                      />
                    </Field>
                    <Field label="Credited each">
                      <Input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={l.unitCredit}
                        onChange={(e) => update(l.key, { unitCredit: e.target.value })}
                        className="tabular"
                      />
                    </Field>
                  </div>
                  {l.product.track_batches && (
                    <Field label="Which batch goes back?">
                      <Select value={l.batchId} onChange={(e) => update(l.key, { batchId: e.target.value })}>
                        <option value="">Choose a batch</option>
                        {(batches?.get(l.product.id) ?? []).map((b) => (
                          <option key={b.batch.id} value={b.batch.id}>
                            {b.batch.batch_no} · expires {formatDay(b.batch.expiry_date)} · {qty(b.quantity)} left
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                  {lineValue(l) > 0 && (
                    <p className="text-sm text-muted">
                      {money(lineValue(l))} for {qty(Number(l.quantity) || 0)} {l.product.unit}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* --------------------------------------------------------- money --- */}
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <Field
          label="Amount on the credit note"
          hint={
            takesGoods
              ? "Starts as the value of the goods. Change it if the supplier credits a different figure."
              : undefined
          }
        >
          <Input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amountTouched || !takesGoods ? amount : goodsValue ? String(goodsValue) : ""}
            onChange={(e) => {
              setAmount(e.target.value);
              setAmountTouched(true);
            }}
            className="tabular h-14 text-2xl font-bold"
          />
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-base font-medium text-ink">How did the supplier make good?</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {CREDIT_SETTLEMENTS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={settled === s.key}
                onClick={() => setSettled(s.key)}
                className={`min-h-14 rounded-xl border-2 px-4 py-2 text-left transition-colors ${
                  settled === s.key ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-brand"
                }`}
              >
                <span className="block font-semibold">{s.label}</span>
                <span className="block text-sm text-muted">{s.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>

        {amountNum > 0 && settled === "account" && (
          <Notice tone="cash">What you owe {supplier.name} comes down by {money(amountNum)}.</Notice>
        )}
        {amountNum > 0 && settled === "till_cash" && (
          <Notice tone="cash">
            Tonight&apos;s drawer should be {money(amountNum)} heavier. Closing already expects that. What you owe{" "}
            {supplier.name} does not change — they paid you back.
          </Notice>
        )}
        {amountNum > 0 && settled === "mpesa" && (
          <Notice tone="cash">Expected M-Pesa at Closing goes up by {money(amountNum)}.</Notice>
        )}
        {error && <Notice>{error}</Notice>}

        <Button size="lg" onClick={save} disabled={busy || amountNum <= 0}>
          {busy ? "Saving…" : `Save credit of ${money(amountNum)}`}
        </Button>
      </div>
    </div>
  );
}

export default function SupplierCreditPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <CreditScreen />
    </Suspense>
  );
}
