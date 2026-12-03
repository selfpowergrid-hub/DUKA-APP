"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { AccountStatus } from "@/lib/admin";
import {
  kes,
  payOption,
  paymentCovers,
  reminderFor,
  shortDay,
  TERMS,
  type PayKind,
  type Term,
} from "@/lib/billing";
import { todayInNairobi } from "@/lib/format";
import { KENYA_PHONE, localPart } from "@/lib/phone";
import { payRequestStatus, startPayment } from "@/lib/pay";
import { checkAccount } from "@/lib/sync";
import { PhoneInput } from "./phone-input";
import { useSyncStatus } from "@/hooks/use-sync-status";
import { useSession } from "./session-provider";
import { Button, buttonLook, Field, Notice, Spinner } from "./ui";

/**
 * What a paying shop sees of its plan (migration 0028): the reminder strip,
 * the ways it can pay and what each buys, and how to send the money.
 *
 * Everything comes from my_account_status(), which the sync engine keeps and
 * which works while the shop is paused — so all of this shows on the paused
 * screen and the sign-in page too. Payment is by M-Pesa to the provider —
 * through the Pay button or the Paybill (0029) it records itself; anything
 * that does not match, the provider
 * records in the admin. Either way the shop carries on by itself.
 */

export type PayChoice = {
  key: string;
  kind: PayKind;
  months?: Term;
  label: string;
  amount: number;
};

/** What this shop can pay for, at list price. */
export function payChoices(account: AccountStatus): PayChoice[] {
  const p = account.prices;
  if (!p) return [];
  const out: PayChoice[] = [];
  if (account.plan_code === "outright") {
    const m = payOption(p, "maintenance");
    if (m.amount)
      out.push({
        key: "maintenance",
        kind: "maintenance",
        label: m.label,
        amount: Number(m.amount),
      });
    return out;
  }
  for (const months of TERMS) {
    const o = payOption(p, "months", months);
    if (o.amount)
      out.push({
        key: `m${months}`,
        kind: "months",
        months,
        label: o.label,
        amount: Number(o.amount),
      });
  }
  const o = payOption(p, "outright");
  if (o.amount)
    out.push({
      key: "outright",
      kind: "outright",
      label: "Buy outright (includes the first year)",
      amount: Number(o.amount),
    });
  return out;
}

/**
 * The ways to pay, one tap each. Each shows what it costs and the date it
 * would pay up to if paid today — paying early loses no days.
 */
export function PayChooser({
  account,
  chosen,
  onChoose,
}: {
  account: AccountStatus;
  chosen: string | null;
  onChoose: (key: string) => void;
}) {
  const today = todayInNairobi();
  const choices = payChoices(account);
  if (choices.length === 0) return null;
  const months = account.prices?.price_monthly;
  return (
    <div className="flex flex-col gap-2">
      <ul
        className="flex flex-col gap-2"
        role="radiogroup"
        aria-label="What to pay for"
      >
        {choices.map((c) => {
          const until = paymentCovers({
            kind: c.kind,
            months: c.months,
            paidOn: today,
            currentEnd: account.period_end,
          });
          const on = chosen === c.key;
          const perMonth =
            c.kind === "months" && c.months && c.months > 1
              ? c.amount / c.months
              : null;
          return (
            <li key={c.key}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChoose(c.key)}
                className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border-2 px-4 py-2 text-left transition-colors ${
                  on
                    ? "border-brand bg-brand-soft"
                    : "border-line bg-surface hover:border-brand"
                }`}
              >
                <span className="min-w-0">
                  <span className="block font-semibold">{c.label}</span>
                  <span className="block text-sm text-muted">
                    Paid up to {shortDay(until)}
                    {perMonth && months && perMonth < Number(months)
                      ? ` · ${kes(perMonth)} a month`
                      : ""}
                  </span>
                </span>
                <span className="tabular shrink-0 text-lg font-bold">
                  {kes(c.amount)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The text WhatsApp opens with, so the provider can match the money to the shop. */
function paidMessage(
  account: AccountStatus,
  provider: string,
  amount: number | null,
) {
  const shop = account.shop_name?.trim();
  return (
    `Hello ${provider}, I have paid${amount ? ` ${kes(amount)}` : ""} for Duka Lite` +
    `${shop ? ` for "${shop}"` : ""} (account ${account.pay_code ?? ""}). The M-Pesa message: `
  );
}

/**
 * How to send the money: the provider's Paybill (with this shop's own
 * account number), Till, and anything else they wrote. A cashier is not
 * shown this — the owner pays.
 */
export function HowToPay({
  account,
  provider,
  amount,
}: {
  account: AccountStatus;
  provider: string;
  amount: number | null;
}) {
  const paybill = account.pay_paybill?.trim() || null;
  const till = account.pay_till?.trim() || null;
  const note = account.pay_note?.trim() || null;
  const code = account.pay_code ?? null;
  const phone =
    account.support_phone && KENYA_PHONE.test(account.support_phone)
      ? account.support_phone
      : null;

  return (
    <div className="flex flex-col gap-3">
      {paybill && (
        <div className="rounded-xl bg-panel p-3 sm:p-4">
          <p className="font-semibold">M-Pesa → Lipa na M-Pesa → Paybill</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
            <dt className="text-muted">Business number</dt>
            <dd className="tabular text-xl font-bold select-all">{paybill}</dd>
            {code && (
              <>
                <dt className="text-muted">Account number</dt>
                <dd className="tabular text-xl font-bold select-all">{code}</dd>
              </>
            )}
            {amount != null && (
              <>
                <dt className="text-muted">Amount</dt>
                <dd className="tabular text-xl font-bold">{kes(amount)}</dd>
              </>
            )}
          </dl>
        </div>
      )}
      {till && (
        <div className="rounded-xl bg-panel p-3 sm:p-4">
          <p className="font-semibold">
            {paybill ? "Or " : ""}M-Pesa → Lipa na M-Pesa → Buy Goods and
            Services
          </p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
            <dt className="text-muted">Till number</dt>
            <dd className="tabular text-xl font-bold select-all">{till}</dd>
            {amount != null && !paybill && (
              <>
                <dt className="text-muted">Amount</dt>
                <dd className="tabular text-xl font-bold">{kes(amount)}</dd>
              </>
            )}
          </dl>
        </div>
      )}
      {note && <p className="text-base whitespace-pre-line">{note}</p>}
      {!paybill && !till && !note && (
        <p className="text-base">
          Ask {provider} how to pay
          {code ? (
            <>
              , and give them your shop&apos;s code:{" "}
              <b className="tabular">{code}</b>
            </>
          ) : (
            ""
          )}
          .
        </p>
      )}
      <p className="text-sm text-muted">
        {paybill && code
          ? `Use ${code} as the account number so the payment is matched to your shop. `
          : ""}
        Once {provider} has recorded your payment, Duka Lite carries on by
        itself.
      </p>
      {phone && (paybill || till) && (
        <a
          href={`https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(paidMessage(account, provider, amount))}`}
          target="_blank"
          rel="noopener noreferrer"
          className={`${buttonLook("neutral")} sm:w-auto sm:self-start`}
        >
          Send the M-Pesa message on WhatsApp
        </a>
      )}
    </div>
  );
}

/** Choose what to pay for, then how — the two together, as one card's body. */
export function PayPanel({
  account,
  provider,
  canPush = false,
}: {
  account: AccountStatus;
  provider: string;
  /** Signed in, so the Pay button can be offered (when the provider has it on). */
  canPush?: boolean;
}) {
  const choices = payChoices(account);
  const [chosen, setChosen] = useState<string | null>(choices[0]?.key ?? null);
  const pick = choices.find((c) => c.key === chosen) ?? null;
  const push = canPush && account.pay_stk === true && pick !== null;
  return (
    <div className="flex flex-col gap-4">
      <PayChooser account={account} chosen={chosen} onChoose={setChosen} />
      {push && <StkPay key={pick.key} choice={pick} provider={provider} />}
      {push && <p className="text-sm font-semibold text-muted">Or pay from the M-Pesa menu:</p>}
      <HowToPay account={account} provider={provider} amount={pick?.amount ?? null} />
    </div>
  );
}

type StkState =
  | { step: "idle" }
  | { step: "sending" }
  | { step: "waiting"; id: string; since: number }
  | { step: "paid"; receipt: string | null; until: string | null }
  | { step: "stuck"; message: string }
  | { step: "failed"; message: string };

/** How long to watch for Safaricom's answer before saying so. */
const WAIT_MS = 120_000;

/**
 * The Pay button (0029): the owner's phone asks for the M-Pesa PIN, and this
 * watches for the answer. Paid → the plan updates and a paused shop opens.
 */
function StkPay({ choice, provider }: { choice: PayChoice; provider: string }) {
  const { session } = useSession();
  const [phone, setPhone] = useState(() => localPart(session?.phone));
  const [state, setState] = useState<StkState>({ step: "idle" });

  useEffect(() => {
    if (state.step !== "waiting") return;
    const { id, since } = state;
    const timer = setInterval(async () => {
      try {
        const r = await payRequestStatus(id);
        if (r?.status === "paid") {
          setState({ step: "paid", receipt: r.receipt, until: r.covers_until });
          void checkAccount();
        } else if (r?.status === "failed") {
          setState({ step: "failed", message: friendlyFailure(r.result) });
        } else if (r?.status === "unmatched" || r?.status === "ignored") {
          setState({
            step: "stuck",
            message: `M-Pesa took the money, but it needs checking: ${provider} will sort it out and your plan will update.`,
          });
        } else if (Date.now() - since > WAIT_MS) {
          setState({
            step: "stuck",
            message: "No answer from M-Pesa yet. If you entered your PIN, your plan updates here as soon as M-Pesa confirms.",
          });
        }
      } catch {
        // Offline for a moment: keep watching.
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [state, provider]);

  async function pay() {
    setState({ step: "sending" });
    try {
      const r = await startPayment({ kind: choice.kind, months: choice.months, phone: `+254${phone}` });
      setState({ step: "waiting", id: r.id, since: Date.now() });
    } catch (err) {
      setState({ step: "failed", message: err instanceof Error ? err.message : "Could not start the payment." });
    }
  }

  if (state.step === "paid") {
    return (
      <Notice tone="cash">
        Paid — thank you.{state.until ? ` Duka Lite is paid up to ${shortDay(state.until)}.` : ""}
        {state.receipt ? ` M-Pesa receipt ${state.receipt}.` : ""}
      </Notice>
    );
  }

  const busy = state.step === "sending" || state.step === "waiting";
  return (
    <div className="flex flex-col gap-3 rounded-xl border-2 border-mpesa/40 bg-mpesa-soft p-3 sm:p-4">
      <Field label="M-Pesa number to pay from" hint="Your phone asks for your M-Pesa PIN.">
        <PhoneInput value={phone} onChange={setPhone} disabled={busy} />
      </Field>
      {state.step === "waiting" && (
        <Notice tone="warn">Check your phone and enter your M-Pesa PIN to pay {kes(choice.amount)}.</Notice>
      )}
      {(state.step === "failed" || state.step === "stuck") && (
        <Notice tone={state.step === "failed" ? "danger" : "warn"}>{state.message}</Notice>
      )}
      <Button onClick={pay} disabled={busy || phone.length !== 9} className="sm:self-start">
        {busy ? <Spinner /> : `Pay ${kes(choice.amount)} with M-Pesa`}
      </Button>
    </div>
  );
}

/** Safaricom's reasons, said plainly. */
function friendlyFailure(result: string | null): string {
  const r = (result ?? "").toLowerCase();
  if (r.includes("cancel")) return "The payment was cancelled on the phone. Nothing was paid.";
  if (r.includes("insufficient")) return "Not enough money in M-Pesa. Nothing was paid.";
  if (r.includes("timeout") || r.includes("expired") || r.includes("unable to lock") || r.includes("no response"))
    return "The PIN request timed out. Nothing was paid — try again.";
  if (r.includes("pin") || r.includes("initiator")) return "Wrong M-Pesa PIN. Nothing was paid — try again.";
  return result ? `Not paid: ${result}` : "Not paid. Try again.";
}

const DISMISS_KEY = "duka-billing-reminder-hidden";

/**
 * The strip under the header, on every screen, from 5 days before the
 * paid-up date (or trial) ends until the day the shop would pause. Hidden
 * for the rest of the day with ×; back the next morning.
 */
export function BillingBanner() {
  const { account } = useSyncStatus();
  const { session } = useSession();
  const [hidden, setHidden] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : window.localStorage.getItem(DISMISS_KEY),
  );
  if (!account || account.shop_status === "paused") return null;
  const today = todayInNairobi();
  const r = reminderFor({
    planCode: account.plan_code,
    status: account.sub_status,
    periodEnd: account.period_end,
    today,
    graceDays: account.grace_days ?? 14,
  });
  if (!r) return null;
  const stamp = `${today}|${account.period_end}`;
  if (hidden === stamp) return null;
  const owner = session?.role === "owner";

  function hide() {
    window.localStorage.setItem(DISMISS_KEY, stamp);
    setHidden(stamp);
  }

  return (
    <div className="no-print px-4 pt-3 lg:px-6">
      <div
        role="status"
        className={`mx-auto flex max-w-4xl items-center gap-2 rounded-xl py-1 pr-1 pl-4 text-sm font-semibold ${
          r.tone === "danger"
            ? "bg-danger-soft text-danger"
            : "bg-warn-soft text-warn"
        }`}
      >
        <p className="min-w-0 flex-1">
          {r.text}
          {!owner && " Let the owner know."}
        </p>
        {owner && (
          <Link
            href="/settings?tab=plan"
            className="flex min-h-11 shrink-0 items-center rounded-lg px-2 underline underline-offset-2"
          >
            How to pay
          </Link>
        )}
        <button
          type="button"
          onClick={hide}
          aria-label="Hide until tomorrow"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg hover:bg-black/5"
        >
          ×
        </button>
      </div>
    </div>
  );
}
