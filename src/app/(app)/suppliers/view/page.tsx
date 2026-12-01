"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import {
  creditLines,
  purchaseLines,
  recordSupplierPayment,
  saveSupplier,
  supplierLedger,
} from "@/lib/suppliers";
import { useRequireOwner } from "@/components/require-owner";
import { PaidFromPicker } from "@/components/paid-from-picker";
import { Button, Field, Input, Money, Notice } from "@/components/ui";
import { formatDay, money, qty, todayInNairobi } from "@/lib/format";
import { EXPENSE_SOURCES, SUPPLIER_CREDIT_REASONS, type ExpenseSource } from "@/lib/types";

/**
 * One supplier's account: what the shop owes, every delivery and payment that
 * made it so, and the two things an owner comes here to do — pay, or record
 * the next delivery.
 *
 * The running balance on every row is what makes the account believable: an
 * owner can point at the delivery where a balance started rather than being
 * handed one total to trust.
 */
function SupplierScreen() {
  const id = useSearchParams().get("id") ?? "";
  const allowed = useRequireOwner();
  const data = useLiveQuery(() => supplierLedger(id), [id]);

  const [paying, setPaying] = useState(false);
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState<ExpenseSource>("till_cash");
  const [date, setDate] = useState(todayInNairobi());
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!allowed) return null;
  if (data === undefined) return <div className="p-4 text-muted">Loading…</div>;
  if (data === null) {
    return (
      <div className="mx-auto w-full max-w-2xl p-4 lg:p-6">
        <Notice tone="warn">That supplier could not be found on this phone.</Notice>
        <Link href="/suppliers" className="mt-3 inline-block text-brand-dark underline">
          Back to suppliers
        </Link>
      </div>
    );
  }

  const { summary, rows } = data;
  const s = summary.supplier;
  const amountNum = Number(amount) || 0;

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await recordSupplierPayment({
        supplier_id: s.id,
        amount: amountNum,
        paid_from: source,
        note,
        business_date: date,
      });
      setDone(`Recorded ${money(amountNum)} paid to ${s.name}.`);
      setAmount("");
      setNote("");
      setPaying(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the payment");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveSupplier({ id: s.id, name: nameDraft, phone: phoneDraft, note: noteDraft });
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive() {
    setBusy(true);
    try {
      await saveSupplier({ id: s.id, name: s.name, phone: s.phone, note: s.note, is_active: !s.is_active });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <Link href="/suppliers" className="inline-flex min-h-11 items-center self-start text-sm text-muted hover:text-ink">
        ← Suppliers
      </Link>

      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-brand-soft text-2xl font-bold text-brand-dark"
        >
          {s.name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold lg:text-3xl">{s.name}</h1>
          <p className="text-sm text-muted">
            {s.phone ?? "No phone"}
            {s.note && ` · ${s.note}`}
            {!s.is_active && " · inactive"}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="col-span-2 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:col-span-1">
          <p className="text-sm text-muted">{summary.balance < -0.005 ? "Paid ahead" : "Shop owes"}</p>
          <p className={`tabular text-3xl font-bold ${summary.balance > 0.005 ? "text-ink" : "text-cash-dark"}`}>
            {money(Math.abs(summary.balance))}
          </p>
          {summary.oldestUnpaid && (
            <p className="text-xs text-muted">oldest unpaid from {formatDay(summary.oldestUnpaid)}</p>
          )}
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <p className="text-sm text-muted">Bought, all time</p>
          <p className="tabular text-xl font-bold">{money(summary.bought)}</p>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <p className="text-sm text-muted">Paid, all time</p>
          <p className="tabular text-xl font-bold">{money(summary.paid)}</p>
          {summary.credited > 0 && (
            <p className="text-xs text-muted">+ {money(summary.credited)} in credit notes</p>
          )}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <Button onClick={() => { setPaying((v) => !v); setEditing(false); setDone(null); }}>
          {paying ? "Cancel payment" : "Record a payment"}
        </Button>
        <Link href={`/purchases/new?supplier=${s.id}`} className="block">
          <Button variant="neutral" className="w-full">
            Record a purchase
          </Button>
        </Link>
        <Link href={`/suppliers/credit?supplier=${s.id}`} className="block">
          <Button variant="neutral" className="w-full">
            Return goods / credit note
          </Button>
        </Link>
      </div>

      {done && <Notice tone="cash">{done}</Notice>}

      {paying && (
        <form onSubmit={pay} className="flex flex-col gap-3 rounded-2xl border-2 border-brand bg-surface p-4 shadow-sm">
          <h2 className="text-lg font-bold">Pay {s.name}</h2>
          <Field label="Amount paid">
            <Input
              type="number"
              inputMode="numeric"
              min="0"
              step="any"
              required
              autoFocus
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular h-16 text-3xl font-bold"
            />
          </Field>
          {summary.balance > 0.005 && (
            <button
              type="button"
              onClick={() => setAmount(String(summary.balance))}
              className="min-h-11 self-start rounded-lg px-2 text-sm font-semibold text-brand-dark hover:bg-brand-soft"
            >
              Pay the full {money(summary.balance)}
            </button>
          )}
          <PaidFromPicker value={source} onChange={setSource} amount={amountNum} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date">
              <Input
                type="date"
                value={date}
                max={todayInNairobi()}
                onChange={(e) => setDate(e.target.value || todayInNairobi())}
              />
            </Field>
            <Field label="Note" hint="Optional. Cheque number, M-Pesa code.">
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {amountNum > summary.balance + 0.005 && summary.balance >= 0 && (
            <Notice tone="warn">
              That is more than the {money(summary.balance)} owed. The extra will show as paid ahead.
            </Notice>
          )}
          {error && <Notice>{error}</Notice>}
          <Button type="submit" disabled={busy || amountNum <= 0}>
            {busy ? "Saving…" : `Record ${amountNum > 0 ? money(amountNum) : "payment"}`}
          </Button>
        </form>
      )}

      <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <h2 className="text-lg font-bold">Account</h2>
        <p className="mb-2 text-sm text-muted">
          Every delivery, payment and credit note, newest first, with the balance after each.
        </p>
        {rows.length === 0 ? (
          <p className="py-4 text-muted">Nothing recorded with this supplier yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line border-t border-line">
            {[...rows].reverse().map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  disabled={r.kind === "payment"}
                  onClick={() => setOpen(open === r.id ? null : r.id)}
                  className="flex min-h-14 w-full items-center justify-between gap-3 py-3 text-left disabled:cursor-default"
                >
                  <span className="min-w-0">
                    <span className="block font-semibold">
                      {r.kind === "purchase"
                        ? `Delivery${r.purchase?.invoice_ref ? ` · ${r.purchase.invoice_ref}` : ""}`
                        : r.kind === "payment"
                          ? `Payment · ${EXPENSE_SOURCES.find((x) => x.key === r.payment?.paid_from)?.label ?? ""}`
                          : `Credit · ${SUPPLIER_CREDIT_REASONS.find((x) => x.key === r.credit?.reason)?.label ?? ""}${
                              r.credit?.credit_ref ? ` · ${r.credit.credit_ref}` : ""
                            }`}
                    </span>
                    <span className="block text-sm text-muted">
                      {formatDay(r.date)}
                      {r.payment?.purchase_id && " · with the delivery"}
                      {r.payment?.note && ` · ${r.payment.note}`}
                      {r.credit && r.credit.settled_as !== "account" &&
                        ` · refunded ${r.credit.settled_as === "till_cash" ? "into the till" : r.credit.settled_as === "mpesa" ? "to M-Pesa" : "to own pocket / bank"}`}
                      {r.kind !== "payment" && (open === r.id ? " · hide items" : " · show items")}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span
                      className={`tabular block font-bold ${
                        r.kind === "purchase" ? "" : r.affectsBalance ? "text-cash-dark" : "text-muted"
                      }`}
                    >
                      {r.kind === "purchase" ? "+" : r.affectsBalance ? "−" : ""}
                      {money(r.amount)}
                    </span>
                    <span className="tabular block text-xs text-muted">
                      {r.affectsBalance ? `owes ${money(r.balance)}` : "balance unchanged"}
                    </span>
                  </span>
                </button>
                {open === r.id && r.kind === "purchase" && <Lines purchaseId={r.id} />}
                {open === r.id && r.kind === "credit" && <CreditItems creditId={r.id} />}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            setEditing((v) => !v);
            setPaying(false);
            setNameDraft(s.name);
            setPhoneDraft(s.phone ?? "");
            setNoteDraft(s.note ?? "");
          }}
        >
          {editing ? "Cancel edit" : "Edit details"}
        </Button>
        <Button variant="ghost" onClick={toggleActive} disabled={busy}>
          {s.is_active ? "Mark inactive" : "Make active again"}
        </Button>
      </div>

      {editing && (
        <form onSubmit={saveEdit} className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <Field label="Name">
            <Input required value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone">
              <Input inputMode="tel" value={phoneDraft} onChange={(e) => setPhoneDraft(e.target.value)} />
            </Field>
            <Field label="Note">
              <Input value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
            </Field>
          </div>
          {error && <Notice>{error}</Notice>}
          <Button type="submit" disabled={busy} className="sm:w-44">
            Save changes
          </Button>
        </form>
      )}
    </div>
  );
}

/** The goods that went back on a credit note — or a plain note when none did. */
function CreditItems({ creditId }: { creditId: string }) {
  const lines = useLiveQuery(() => creditLines(creditId), [creditId]);
  if (!lines) return <p className="pb-3 text-sm text-muted">Loading…</p>;
  if (lines.length === 0) {
    return <p className="mb-3 rounded-xl bg-panel px-3 py-2 text-sm text-muted">No goods went back on this credit.</p>;
  }
  return (
    <ul className="mb-3 flex flex-col divide-y divide-line rounded-xl bg-panel px-3">
      {lines.map((l) => (
        <li key={l.movement.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0 truncate">
            {l.name}
            <span className="text-muted">
              {" "}
              · {qty(-l.movement.delta)} {l.unit} back
              {l.movement.buying_price != null && ` @ ${money(l.movement.buying_price)}`}
            </span>
          </span>
          <Money value={l.movement.total_cost ?? 0} className="shrink-0 font-semibold" />
        </li>
      ))}
    </ul>
  );
}

function Lines({ purchaseId }: { purchaseId: string }) {
  const lines = useLiveQuery(() => purchaseLines(purchaseId), [purchaseId]);
  if (!lines) return <p className="pb-3 text-sm text-muted">Loading…</p>;
  return (
    <ul className="mb-3 flex flex-col divide-y divide-line rounded-xl bg-panel px-3">
      {lines.map((l) => (
        <li key={l.movement.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0 truncate">
            {l.name}
            <span className="text-muted">
              {" "}
              · {qty(l.movement.delta)} {l.unit}
              {l.movement.buying_price != null && ` @ ${money(l.movement.buying_price)}`}
            </span>
          </span>
          <Money value={l.movement.total_cost ?? 0} className="shrink-0 font-semibold" />
        </li>
      ))}
    </ul>
  );
}

export default function SupplierPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <SupplierScreen />
    </Suspense>
  );
}
