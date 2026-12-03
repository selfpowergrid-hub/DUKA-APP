"use client";

import { useCallback, useEffect, useState } from "react";
import {
  getSettings,
  mpesaApply,
  mpesaIgnore,
  mpesaList,
  payServerStatus,
  registerPaybill,
  setSetting,
  type MpesaTx,
  type PayServerStatus,
} from "@/lib/admin";
import { kes, payCode, TERMS, type PayKind, type Term } from "@/lib/billing";
import { Button, Field, Notice, Select, Spinner } from "./ui";

/**
 * The provider's side of automatic M-Pesa payments (migration 0029).
 *
 * MpesaSettings (Settings): is the payment server set up, sandbox or live;
 * the Pay button on or off; telling Safaricom where to send Paybill notices.
 *
 * MpesaInbox (Clients): payments that came in but could not be matched — a
 * wrong account number, an amount that is not a list price — to apply to a
 * shop or set aside.
 */

const ENV_VARS: Array<[string, string]> = [
  ["SUPABASE_SERVICE_ROLE_KEY", "Supabase → Project Settings → API → service_role key. Secret: Vercel only, never in the code."],
  ["MPESA_CONSUMER_KEY", "From your app on developer.safaricom.co.ke."],
  ["MPESA_CONSUMER_SECRET", "From the same app."],
  ["MPESA_ENV", "sandbox while testing; production once Safaricom approves you."],
  ["MPESA_SHORTCODE", "Live only: your Paybill number (for a Till, the store number)."],
  ["MPESA_PASSKEY", "Live only: the Lipa na M-Pesa Online passkey Safaricom sends you."],
  ["MPESA_TYPE", "paybill (the default) or till."],
  ["MPESA_TILL", "Live Till only: the till number."],
];

export function MpesaSettings() {
  const [status, setStatus] = useState<PayServerStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [buttonOn, setButtonOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await payServerStatus());
      setStatusError(null);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not reach the payment server");
    }
    try {
      const s = await getSettings();
      setButtonOn(s.pay_stk === "on");
    } catch {
      setButtonOn(false);
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function toggle(on: boolean) {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await setSetting("pay_stk", on ? "on" : "");
      setButtonOn(on);
      setMsg(on ? "The Pay button is on: owners see it in Plan & billing." : "The Pay button is off.");
    } catch (err) {
      const m = err instanceof Error ? err.message : "";
      setError(/check constraint|platform_settings_key/i.test(m) ? "First run supabase/migrations/0029_mpesa_payments.sql." : m || "Could not save");
    } finally {
      setBusy(false);
    }
  }

  async function register() {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const r = await registerPaybill();
      setMsg(`Safaricom says: ${r.response}. Paybill payments with a shop's pay code now record themselves.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6">
      <div>
        <h2 className="text-lg font-bold">M-Pesa payments</h2>
        <p className="text-sm text-muted">
          Payments that record themselves: the Pay button in each owner&apos;s Plan &amp; billing, and payments to
          your Paybill with the shop&apos;s pay code as the account number.
        </p>
      </div>

      {!status && !statusError && (
        <div className="flex justify-center p-4 text-muted">
          <Spinner />
        </div>
      )}
      {statusError && <Notice tone="warn">{statusError}</Notice>}
      {status && !status.ready && (
        <Notice tone="warn">
          Not set up yet. Add these in Vercel → your project → Settings → Environment Variables, then redeploy:{" "}
          <b>{status.missing.join(", ")}</b>.
        </Notice>
      )}
      {status?.ready && (
        <div className={`rounded-xl px-4 py-3 ${status.env === "production" ? "bg-cash-soft" : "bg-warn-soft"}`}>
          <p className="font-semibold">
            {status.env === "production" ? "Live — real money" : "Sandbox — Safaricom's test money, nothing real"}
          </p>
          <p className="text-sm">
            {status.type === "till" ? `Till ${status.partyB} (store ${status.shortcode})` : `Paybill ${status.shortcode}`}
            {" · "}notices go to <span className="break-all">{status.confirmUrl}</span>
          </p>
        </div>
      )}

      {buttonOn !== null && (
        <Field
          label="Pay button in the app"
          hint="Switch on once the payment server is set up. Owners then pay with their M-Pesa PIN, and the shop updates by itself."
        >
          <Select value={buttonOn ? "on" : "off"} onChange={(e) => toggle(e.target.value === "on")} disabled={busy}>
            <option value="off">Off — owners pay from the M-Pesa menu</option>
            <option value="on">On — owners can tap Pay</option>
          </Select>
        </Field>
      )}

      {status?.ready && (
        <div className="flex flex-col gap-2">
          <Button variant="neutral" onClick={register} disabled={busy} className="sm:self-start">
            {busy ? <Spinner /> : "Register Paybill notices with Safaricom"}
          </Button>
          <p className="text-sm text-muted">
            Once per Paybill or Till, and again if the site&apos;s address changes. Safaricom then tells Duka Lite
            about every payment made to it from the M-Pesa menu.
          </p>
        </div>
      )}

      {error && <Notice>{error}</Notice>}
      {msg && <Notice tone="cash">{msg}</Notice>}

      <details className="rounded-xl border border-line p-3 text-sm">
        <summary className="min-h-11 cursor-pointer py-2 font-semibold">What to put in Vercel</summary>
        <dl className="mt-2 grid gap-2">
          {ENV_VARS.map(([k, v]) => (
            <div key={k}>
              <dt className="font-mono text-xs font-bold break-all">{k}</dt>
              <dd className="text-muted">{v}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

type ShopOption = { id: string; name: string };

const CHOICES: Array<{ key: string; kind: PayKind; months: Term | null; label: string }> = [
  ...TERMS.map((m) => ({ key: `m${m}`, kind: "months" as PayKind, months: m, label: `${m} ${m === 1 ? "month" : "months"}` })),
  { key: "outright", kind: "outright", months: null, label: "Outright" },
  { key: "maintenance", kind: "maintenance", months: null, label: "Yearly maintenance" },
];

/** M-Pesa payments that could not be matched, for the provider to sort out. */
export function MpesaInbox({ shops, onApplied }: { shops: ShopOption[]; onApplied: () => void }) {
  const [list, setList] = useState<MpesaTx[] | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await mpesaList());
    } catch {
      setList(null); // before 0029, or offline: show nothing
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const waiting = (list ?? []).filter((t) => t.status === "unmatched");
  const auto = (list ?? []).filter((t) => t.status === "paid").length;
  if (!list || (waiting.length === 0 && auto === 0)) return null;

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <div>
        <h2 className="text-lg font-bold">
          M-Pesa payments{waiting.length > 0 ? ` · ${waiting.length} to sort out` : ""}
        </h2>
        <p className="text-sm text-muted">
          {auto} recorded by themselves in the last 30 days.
          {waiting.length > 0 && " These came in but could not be matched to a shop or a price:"}
        </p>
      </div>
      {waiting.length > 0 && (
        <ul className="flex flex-col gap-3">
          {waiting.map((t) => (
            <InboxRow
              key={t.id}
              t={t}
              shops={shops}
              onDone={() => {
                void load();
                onApplied();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function InboxRow({ t, shops, onDone }: { t: MpesaTx; shops: ShopOption[]; onDone: () => void }) {
  const [shop, setShop] = useState(t.shop_id ?? "");
  const [choice, setChoice] = useState("m1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = CHOICES.find((c) => c.key === choice)!;

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await mpesaApply(t.id, shop, pick.kind, pick.months);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply it");
      setBusy(false);
    }
  }
  async function ignore() {
    setBusy(true);
    setError(null);
    try {
      await mpesaIgnore(t.id, null);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set it aside");
      setBusy(false);
    }
  }

  const when = new Date(t.created_at).toLocaleString("en-KE", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Nairobi",
  });
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">
            {t.payer_name || (t.source === "stk" ? "Pay button" : "Paybill")} · {when}
          </p>
          <p className="text-sm break-words text-muted">
            {t.receipt ?? "No receipt"}
            {t.bill_ref ? ` · account typed: ${t.bill_ref}` : ""}
            {t.shop_name ? ` · ${t.shop_name}` : ""}
          </p>
          {t.result && <p className="text-sm text-warn">{t.result}</p>}
        </div>
        <p className="tabular text-lg font-bold">{kes(Number(t.amount))}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <Select value={shop} onChange={(e) => setShop(e.target.value)} aria-label="Which shop paid">
          <option value="">Which shop paid?</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({payCode(s.id)})
            </option>
          ))}
        </Select>
        <Select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="What it was for">
          {CHOICES.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </Select>
      </div>
      {error && <Notice>{error}</Notice>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button onClick={apply} disabled={busy || !shop} className="sm:w-48">
          {busy ? <Spinner /> : "Apply to this shop"}
        </Button>
        <Button variant="ghost" onClick={ignore} disabled={busy} className="sm:w-48">
          Not ours — set aside
        </Button>
      </div>
    </li>
  );
}
