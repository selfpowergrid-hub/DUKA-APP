"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { saveSupplier, supplierBalances } from "@/lib/suppliers";
import { useRequireOwner } from "@/components/require-owner";
import { Button, Field, Input, Money, Notice, SearchInput } from "@/components/ui";
import { ActionBar } from "@/components/section-tabs";
import { formatDay, money, todayInNairobi } from "@/lib/format";

/** Whole days between two business dates. */
function daysSince(date: string): number {
  return Math.round((Date.parse(todayInNairobi()) - Date.parse(date)) / 86_400_000);
}

/**
 * Who the shop buys from, and what it owes each of them.
 *
 * Largest balance first: the question an owner brings here is almost always
 * "who do I need to pay", and the answer should be the first row.
 */
export default function SuppliersPage() {
  const allowed = useRequireOwner();
  const balances = useLiveQuery(() => supplierBalances(), []);
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (balances ?? [])
      .filter((b) => showInactive || b.supplier.is_active || b.balance > 0)
      .filter(
        (b) =>
          !q ||
          b.supplier.name.toLowerCase().includes(q) ||
          (b.supplier.phone ?? "").replace(/\s/g, "").includes(q.replace(/\s/g, "")),
      );
  }, [balances, search, showInactive]);

  if (!allowed) return null;
  if (!balances) return <div className="p-4 text-muted">Loading…</div>;

  const owed = balances.reduce((t, b) => t + Math.max(b.balance, 0), 0);
  const owingTo = balances.filter((b) => b.balance > 0.005).length;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveSupplier({ name, phone, note });
      setName("");
      setPhone("");
      setNote("");
      setAdding(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/manage" className="inline-flex min-h-11 items-center text-sm text-muted hover:text-ink">
            ← Manage
          </Link>
          <h1 className="text-2xl font-bold lg:text-3xl">Suppliers</h1>
        </div>
      </div>

      <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <p className="text-sm text-muted">The shop owes suppliers</p>
        <p className="tabular text-3xl font-bold">{money(owed)}</p>
        <p className="text-sm text-muted">
          {owingTo === 0 ? "Nothing outstanding." : `${owingTo} supplier${owingTo === 1 ? "" : "s"}`}
        </p>
      </div>

      <ActionBar>
        {balances.length > 0 && (
          <div className="md:min-w-56 md:flex-1">
            <SearchInput value={search} onChange={setSearch} placeholder="Search by name or phone" />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 md:flex md:shrink-0">
          <Button variant="neutral" onClick={() => setAdding((v) => !v)}>
            {adding ? "Cancel" : "+ Add supplier"}
          </Button>
          <Link href="/purchases/new">
            <Button className="w-full">Record a purchase</Button>
          </Link>
        </div>
      </ActionBar>

      {adding && (
        <form onSubmit={add} className="flex flex-col gap-3 rounded-2xl border-2 border-brand bg-surface p-4 shadow-sm">
          <h2 className="text-lg font-bold">New supplier</h2>
          <Field label="Name">
            <Input required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone" hint="Optional">
              <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label="Note" hint="Optional. What they bring, their rep's name.">
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {error && <Notice>{error}</Notice>}
          <Button type="submit" disabled={busy} className="sm:w-44">
            {busy ? "Saving…" : "Save supplier"}
          </Button>
        </form>
      )}

      {balances.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line p-8 text-center text-muted">
          No suppliers yet. Add the people you buy stock from, then record each delivery against
          them — the app keeps track of what you owe.
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((b) => (
            <li key={b.supplier.id}>
              <Link
                href={`/suppliers/view?id=${b.supplier.id}`}
                className={`flex min-h-16 items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 shadow-sm transition-colors lg:hover:border-brand ${
                  b.supplier.is_active ? "" : "opacity-60"
                }`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft font-bold text-brand-dark"
                  >
                    {b.supplier.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{b.supplier.name}</span>
                    <span className="block truncate text-sm text-muted">
                      {b.purchaseCount === 0
                        ? "No purchases yet"
                        : `${b.purchaseCount} purchase${b.purchaseCount === 1 ? "" : "s"} · last ${formatDay(b.lastPurchase!)}`}
                      {!b.supplier.is_active && " · inactive"}
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  {b.balance > 0.005 ? (
                    <>
                      <Money value={b.balance} className="block font-bold" />
                      <span className="block text-xs text-muted">
                        owed{b.oldestUnpaid ? ` · oldest ${daysSince(b.oldestUnpaid)} days` : ""}
                      </span>
                    </>
                  ) : b.balance < -0.005 ? (
                    <>
                      <Money value={-b.balance} className="block font-bold text-cash-dark" />
                      <span className="block text-xs text-muted">paid ahead</span>
                    </>
                  ) : (
                    <span className="text-sm font-semibold text-cash-dark">Settled</span>
                  )}
                </span>
              </Link>
            </li>
          ))}
          {rows.length === 0 && (
            <p className="py-6 text-center text-muted">Nothing matches &ldquo;{search}&rdquo;.</p>
          )}
        </ul>
      )}

      {balances.some((b) => !b.supplier.is_active) && (
        <button
          onClick={() => setShowInactive((v) => !v)}
          className="min-h-12 self-start text-sm text-muted underline"
        >
          {showInactive ? "Hide inactive suppliers" : "Show inactive suppliers"}
        </button>
      )}
    </div>
  );
}
