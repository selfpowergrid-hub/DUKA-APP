"use client";

import { useCallback, useEffect, useState } from "react";
import { getPricing, savePricing } from "@/lib/admin";
import { kes, termLabel, termPrice, TERMS, type Pricing } from "@/lib/billing";
import { Button, Field, Input, Notice, Select, Spinner } from "./ui";

/**
 * The provider's price list (migration 0027), in the admin's Settings. Every
 * amount is the provider's: the monthly price, the free months that come
 * with 6 and 12 months, the outright price and its yearly maintenance, the
 * free trial and the grace period.
 *
 * Billing is OFF until the provider switches it on: until then every new
 * shop is free, exactly as before. Shops that exist already are not touched
 * either way.
 */
export function PricingEditor() {
  const [saved, setSaved] = useState<Pricing | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSaved(await getPricing());
      setError(null);
    } catch (err) {
      const m = err instanceof Error ? err.message : "";
      setError(
        /admin_get_pricing|does not exist|schema cache/i.test(m)
          ? "The database needs an update first: run supabase/migrations/0027_plans_billing.sql."
          : m || "Could not load the price list",
      );
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6">
      <div>
        <h2 className="text-lg font-bold">Price list</h2>
        <p className="text-sm text-muted">
          One price list for every client. A client pays for 1, 3, 6 or 12 months, or buys Duka Lite outright
          and pays a yearly maintenance fee. A new price applies from each shop&apos;s next payment.
        </p>
      </div>
      {error && <Notice tone="warn">{error}</Notice>}
      {!saved && !error && (
        <div className="flex justify-center p-6 text-muted">
          <Spinner />
        </div>
      )}
      {saved && <PricingForm key={JSON.stringify(saved)} saved={saved} onSaved={load} />}
    </section>
  );
}

/** "" for empty, else the number with commas removed. */
const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(/,/g, "")));
const show = (n: number | null | undefined) => (n == null ? "" : String(Number(n)));

function PricingForm({ saved, onSaved }: { saved: Pricing; onSaved: () => void }) {
  const [on, setOn] = useState(saved.billing_on);
  const [monthly, setMonthly] = useState(show(saved.price_monthly));
  const [free6, setFree6] = useState(String(saved.free_months_6));
  const [free12, setFree12] = useState(String(saved.free_months_12));
  const [outright, setOutright] = useState(show(saved.price_outright));
  const [maintenance, setMaintenance] = useState(show(saved.maintenance_yearly));
  const [trial, setTrial] = useState(String(saved.trial_days));
  const [grace, setGrace] = useState(String(saved.grace_days));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const draft: Pricing = {
    billing_on: on,
    price_monthly: num(monthly),
    free_months_6: Number(free6 || 0),
    free_months_12: Number(free12 || 0),
    price_outright: num(outright),
    maintenance_yearly: num(maintenance),
    trial_days: Number(trial || 0),
    grace_days: Number(grace || 0),
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      for (const [label, v] of [
        ["The monthly price", draft.price_monthly],
        ["The outright price", draft.price_outright],
        ["The maintenance fee", draft.maintenance_yearly],
      ] as const) {
        if (v !== null && !(v > 0)) throw new Error(`${label} must be a number above zero, or empty.`);
      }
      if ((draft.price_outright === null) !== (draft.maintenance_yearly === null)) {
        throw new Error("Outright needs both its price and the yearly maintenance fee — or leave both empty.");
      }
      if (draft.billing_on && !draft.price_monthly) throw new Error("Set the monthly price before switching billing on.");
      await savePricing(draft);
      setMsg(
        draft.billing_on
          ? `Saved. Shops that sign up from now on start a ${draft.trial_days}-day free trial.`
          : "Saved. Billing is off: new shops are free, as before.",
      );
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const digits = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(e.target.value.replace(/[^\d.,]/g, ""));

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div className={`rounded-xl p-3 sm:p-4 ${on ? "bg-cash-soft" : "bg-panel"}`}>
        <Field
          label="Billing for new shops"
          hint={
            on
              ? `On: a new shop gets a ${draft.trial_days}-day free trial, then pays. Your existing clients stay free.`
              : "Off: every new shop is free, as now. Switch on when your prices are ready."
          }
        >
          <Select value={on ? "on" : "off"} onChange={(e) => setOn(e.target.value === "on")}>
            <option value="off">Off — new shops are free</option>
            <option value="on">On — free trial, then they pay</option>
          </Select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Monthly price (KES)">
          <Input inputMode="decimal" value={monthly} onChange={digits(setMonthly)} placeholder="1000" />
        </Field>
        <Field label="Free months with 6 months" hint="1 = pay for 5.">
          <Select value={free6} onChange={(e) => setFree6(e.target.value)}>
            {[0, 1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Free months with 12 months" hint="2 = pay for 10.">
          <Select value={free12} onChange={(e) => setFree12(e.target.value)}>
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {draft.price_monthly ? (
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-panel text-xs tracking-wider text-muted uppercase">
              <tr>
                <th className="px-3 py-2">The client pays for</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="hidden px-3 py-2 text-right sm:table-cell">A month works out at</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {TERMS.map((m) => {
                const price = termPrice(draft, m) ?? 0;
                return (
                  <tr key={m}>
                    <td className="px-3 py-2">{termLabel(draft, m)}</td>
                    <td className="tabular px-3 py-2 text-right font-semibold">{kes(price)}</td>
                    <td className="tabular hidden px-3 py-2 text-right text-muted sm:table-cell">{kes(price / m)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">Enter the monthly price to see what 1, 3, 6 and 12 months cost.</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Outright price (KES)" hint="One payment; includes the first year. Empty = not offered.">
          <Input inputMode="decimal" value={outright} onChange={digits(setOutright)} placeholder="Not offered" />
        </Field>
        <Field label="Yearly maintenance (KES)" hint="Due every year after the first.">
          <Input inputMode="decimal" value={maintenance} onChange={digits(setMaintenance)} placeholder="Not offered" />
        </Field>
        <Field label="Free trial (days)" hint="For new shops, once billing is on.">
          <Input inputMode="numeric" value={trial} onChange={(e) => setTrial(e.target.value.replace(/\D/g, "").slice(0, 3))} />
        </Field>
        <Field label="Grace period (days)" hint="After a payment or maintenance runs out, before the shop pauses.">
          <Input inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value.replace(/\D/g, "").slice(0, 2))} />
        </Field>
      </div>
      <p className="text-sm text-muted">
        Clients are reminded in the app from 5 days before their paid-up date (or trial) ends. A shop still
        unpaid when the grace period is over pauses by itself, and opens again the moment you record its
        payment. Free (complimentary) shops never pause for payment.
      </p>

      {error && <Notice>{error}</Notice>}
      {msg && <Notice tone="cash">{msg}</Notice>}
      <Button type="submit" disabled={busy} className="sm:w-48">
        {busy ? <Spinner /> : "Save price list"}
      </Button>
    </form>
  );
}
