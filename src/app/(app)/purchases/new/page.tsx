"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { recordPurchase } from "@/lib/suppliers";
import { useProducts } from "@/hooks/use-products";
import { useRequireOwner } from "@/components/require-owner";
import { PaidFromPicker } from "@/components/paid-from-picker";
import { Button, Field, Input, Money, Notice, SearchInput, Select } from "@/components/ui";
import { money, qty, todayInNairobi } from "@/lib/format";
import type { ExpenseSource, Product } from "@/lib/types";

interface DraftLine {
  key: string;
  product: Product;
  quantity: string;
  cost: string;
  batchNo: string;
  expiry: string;
}

type CostMode = "unit" | "total";

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Record a delivery: who it came from, what came in, what it cost, and how much
 * was handed over on the spot. Whatever is not paid now goes on the supplier's
 * account.
 *
 * One screen, one save. The whole delivery — every line and any money — is one
 * record, because half a delivery saved is worse than none: stock with nobody
 * owed for it, or a balance with no goods behind it.
 */
function NewPurchase() {
  const allowed = useRequireOwner();
  const router = useRouter();
  const preset = useSearchParams().get("supplier") ?? "";
  const products = useProducts();
  const suppliers = useLiveQuery(
    async () => (await db.suppliers.toArray()).filter((s) => s.is_active).sort((a, b) => a.name.localeCompare(b.name)),
    [],
  );

  const [supplierId, setSupplierId] = useState<string>(preset);
  const [invoiceRef, setInvoiceRef] = useState("");
  const [date, setDate] = useState(todayInNairobi());
  const [costMode, setCostMode] = useState<CostMode>("total");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [search, setSearch] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const [source, setSource] = useState<ExpenseSource>("till_cash");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return (products ?? [])
      .filter((p) => p.track_stock !== false && p.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [products, search]);

  if (!allowed) return null;

  const lineTotal = (l: DraftLine) => {
    const q = Number(l.quantity) || 0;
    const c = Number(l.cost) || 0;
    return round2(costMode === "unit" ? q * c : c);
  };
  const total = round2(lines.reduce((t, l) => t + lineTotal(l), 0));
  const paidNum = supplierId ? round2(Number(paidNow) || 0) : total;
  const onAccount = round2(total - paidNum);

  function add(p: Product) {
    setSearch("");
    if (lines.some((l) => l.product.id === p.id)) return;
    setLines((prev) => [
      ...prev,
      { key: `${p.id}-${Date.now()}`, product: p, quantity: "", cost: "", batchNo: "", expiry: "" },
    ]);
  }

  function update(key: string, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await recordPurchase({
        supplier_id: supplierId || null,
        invoice_ref: invoiceRef,
        business_date: date,
        lines: lines.map((l) => ({
          product_id: l.product.id,
          quantity: Number(l.quantity) || 0,
          total_cost: lineTotal(l),
          batch_no: l.batchNo,
          expiry_date: l.expiry,
        })),
        paid_now: paidNum,
        paid_from: source,
      });
      router.push(supplierId ? `/suppliers/view?id=${supplierId}` : "/reports/purchases");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the purchase");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <Link href="/manage" className="inline-flex min-h-11 items-center self-start text-sm text-muted hover:text-ink">
        ← Manage
      </Link>
      <h1 className="text-2xl font-bold lg:text-3xl">Record a purchase</h1>

      {/* --------------------------------------------------- who and when --- */}
      <div className="grid gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:grid-cols-3">
        <div className="sm:col-span-3">
          <Field label="Supplier">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">No supplier — paid in full on the spot</option>
              {(suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Link href="/suppliers" className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-brand-dark">
            + Add a new supplier
          </Link>
        </div>
        <Field label="Invoice / delivery note no." hint="Optional, but it is what you will search for later.">
          <Input value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} />
        </Field>
        <Field label="Date received">
          <Input
            type="date"
            value={date}
            max={todayInNairobi()}
            onChange={(e) => setDate(e.target.value || todayInNairobi())}
          />
        </Field>
        <Field label="Costs on the invoice are">
          <Select value={costMode} onChange={(e) => setCostMode(e.target.value as CostMode)}>
            <option value="total">Line totals</option>
            <option value="unit">Price per item</option>
          </Select>
        </Field>
      </div>

      {/* --------------------------------------------------------- lines --- */}
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <h2 className="text-lg font-bold">What came in</h2>
        <SearchInput value={search} onChange={setSearch} placeholder="Search a product to add" />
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
                    {qty(p.quantity)} {p.unit} now · last cost {money(p.buying_price)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {search.trim() && matches.length === 0 && (
          <p className="text-sm text-muted">
            No counted product matches. New items are added under{" "}
            <Link href="/products/new" className="text-brand-dark underline">
              Products
            </Link>{" "}
            first.
          </p>
        )}

        {lines.length === 0 ? (
          <p className="py-6 text-center text-muted">Search above and tap each product on the invoice.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line border-t border-line">
            {lines.map((l) => {
              const t = lineTotal(l);
              const q = Number(l.quantity) || 0;
              return (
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
                    <Field label={costMode === "unit" ? "Price each" : "Line total"}>
                      <Input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={l.cost}
                        onChange={(e) => update(l.key, { cost: e.target.value })}
                        className="tabular"
                      />
                    </Field>
                  </div>
                  {l.product.track_batches && (
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Batch no.">
                        <Input value={l.batchNo} onChange={(e) => update(l.key, { batchNo: e.target.value })} />
                      </Field>
                      <Field label="Expiry">
                        <Input type="date" value={l.expiry} onChange={(e) => update(l.key, { expiry: e.target.value })} />
                      </Field>
                    </div>
                  )}
                  {q > 0 && t > 0 && (
                    <p className="text-sm text-muted">
                      {money(t)} for {qty(q)} {l.product.unit} · {money(round2(t / q))} each
                      {Math.abs(round2(t / q) - l.product.buying_price) > 0.005 &&
                        ` (was ${money(l.product.buying_price)})`}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ---------------------------------------------------------- money --- */}
      {lines.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <div className="flex items-end justify-between">
            <div>
              <div className="text-lg font-bold">Invoice total</div>
              <div className="text-sm text-muted">
                {lines.length} item{lines.length === 1 ? "" : "s"}
              </div>
            </div>
            <span className="tabular text-3xl font-bold">{money(total)}</span>
          </div>

          {supplierId ? (
            <>
              <Field label="Paid now">
                <Input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="any"
                  value={paidNow}
                  onChange={(e) => setPaidNow(e.target.value)}
                  placeholder="0"
                  className="tabular text-xl font-bold"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="neutral" className="text-sm" onClick={() => setPaidNow(String(total))}>
                  Paid in full
                </Button>
                <Button type="button" variant="neutral" className="text-sm" onClick={() => setPaidNow("")}>
                  Nothing now — all on account
                </Button>
              </div>
            </>
          ) : (
            <Notice tone="warn">
              With no supplier there is no account to owe on, so this is recorded as paid in full.
            </Notice>
          )}

          {paidNum > 0 && (
            <PaidFromPicker value={source} onChange={setSource} amount={paidNum} />
          )}

          {supplierId && (
            <div className="flex items-baseline justify-between rounded-xl bg-panel px-4 py-3">
              <span className="font-semibold">Added to what you owe</span>
              <Money value={Math.max(onAccount, 0)} className="text-xl font-bold" />
            </div>
          )}
          {onAccount < -0.005 && <Notice>Paid now cannot be more than the invoice total.</Notice>}
          {error && <Notice>{error}</Notice>}

          <Button size="lg" onClick={save} disabled={busy || total <= 0 || onAccount < -0.005}>
            {busy ? "Saving…" : `Save purchase of ${money(total)}`}
          </Button>
        </div>
      )}
    </div>
  );
}

export default function NewPurchasePage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <NewPurchase />
    </Suspense>
  );
}
