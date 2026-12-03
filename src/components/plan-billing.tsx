"use client";

import { useEffect, useState } from "react";
import { myPayments, type AccountStatus, type MyPayment } from "@/lib/admin";
import {
  billingState,
  kes,
  reminderFor,
  shortDay,
  termLabel,
  type Term,
} from "@/lib/billing";
import { checkAccount } from "@/lib/sync";
import { todayInNairobi } from "@/lib/format";
import { useSyncStatus } from "@/hooks/use-sync-status";
import { PayPanel } from "./billing-help";
import { ProviderContacts, providerName } from "./paused-help";
import { Notice, Spinner } from "./ui";

/**
 * Settings → Plan & billing, for the OWNER (migration 0028): how the shop
 * stands, what it can pay for and what each buys, how to pay, and what it
 * has paid. Works while the shop is paused — Settings stays open then.
 */
export function PlanAndBilling() {
  const { account } = useSyncStatus();
  const [payments, setPayments] = useState<MyPayment[] | null>(null);
  const [paymentsError, setPaymentsError] = useState(false);

  // Fresh on opening: the provider may have just recorded a payment.
  useEffect(() => {
    const t = setTimeout(async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine)
        return setPaymentsError(true);
      void checkAccount();
      try {
        setPayments(await myPayments());
      } catch {
        setPaymentsError(true);
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  if (!account) {
    return (
      <Notice tone="warn">
        Connect to the internet once to see your plan.
      </Notice>
    );
  }
  const provider = providerName(account);

  if (account.plan_code === "free" || !account.plan_code) {
    return (
      <Card title="Your plan">
        <p className="text-base">
          Duka Lite is free for {account.shop_name?.trim() || "your shop"}
          {account.provider_name?.trim()
            ? `, courtesy of ${account.provider_name.trim()}`
            : ""}
          . There is nothing to pay.
        </p>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Standing account={account} />
      {account.today !== undefined &&
        account.plan_code !== "free" &&
        account.sub_status !== "cancelled" && (
          <Card
            title={
              account.plan_code === "outright"
                ? "Pay the yearly maintenance"
                : "Pay for Duka Lite"
            }
            hint={
              account.plan_code === "outright"
                ? undefined
                : "Choose how long to pay for. Longer is cheaper a month."
            }
          >
            <PayPanel account={account} provider={provider} canPush />
          </Card>
        )}
      <Card title="Your payments">
        {payments === null && !paymentsError && (
          <div className="flex justify-center p-4 text-muted">
            <Spinner />
          </div>
        )}
        {payments === null && paymentsError && (
          <p className="text-muted">
            Connect to the internet to see your payments.
          </p>
        )}
        {payments?.length === 0 && (
          <p className="text-muted">No payments yet.</p>
        )}
        {payments && payments.length > 0 && (
          <ul className="divide-y divide-line">
            {payments.map((p) => (
              <li
                key={p.id}
                className="flex items-start justify-between gap-3 py-2"
              >
                <span className="min-w-0">
                  <span className="block font-semibold">{paymentWhat(p)}</span>
                  <span className="block text-sm text-muted">
                    {shortDay(p.paid_on)}
                    {p.covers_until
                      ? ` · paid up to ${shortDay(p.covers_until)}`
                      : ""}
                    {p.reference ? ` · ${p.reference}` : ""}
                  </span>
                </span>
                <span className="tabular shrink-0 font-bold">
                  {kes(Number(p.amount))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={`Questions? Contact ${provider}`}>
        <ProviderContacts account={account} />
      </Card>
    </div>
  );
}

function paymentWhat(p: MyPayment): string {
  if (p.kind === "months" && p.months) {
    const free = p.free_months ?? 0;
    return termLabel(
      {
        free_months_6: p.months === 6 ? free : 0,
        free_months_12: p.months === 12 ? free : 0,
      },
      p.months as Term,
    );
  }
  if (p.kind === "outright") return "Bought outright";
  if (p.kind === "maintenance") return "Yearly maintenance";
  return "Payment";
}

/** Where the shop stands, in one card. */
function Standing({ account }: { account: AccountStatus }) {
  const today = todayInNairobi();
  const grace = account.grace_days ?? 14;
  const state = billingState({
    planCode: account.plan_code,
    status: account.sub_status,
    periodEnd: account.period_end,
    today,
    graceDays: grace,
  });
  const r = reminderFor({
    planCode: account.plan_code,
    status: account.sub_status,
    periodEnd: account.period_end,
    today,
    graceDays: grace,
  });
  const end = account.period_end ? shortDay(account.period_end) : null;
  const trial = account.sub_status === "trialing";
  const title = trial
    ? "Free trial"
    : account.plan_code === "outright"
      ? "Bought outright"
      : "Subscription";

  let line: string;
  if (state.kind === "lapsed" || account.shop_status === "paused") {
    line = account.lapsed
      ? "Paused because the payment is overdue. Pay below and the shop carries on as soon as it is recorded."
      : `Paused${account.paused_reason ? `: ${account.paused_reason}` : ""}.`;
  } else if (state.kind === "unset") {
    line = "No paid-up date yet.";
  } else if (state.kind === "cancelled") {
    line = "Cancelled.";
  } else if (trial && end) {
    line = `Free until ${end} (${state.days === 0 ? "ends today" : `${state.days} ${state.days === 1 ? "day" : "days"} left`}).`;
  } else if (account.plan_code === "outright" && end) {
    line = `Maintenance paid up to ${end}.`;
  } else {
    line = end ? `Paid up to ${end}.` : "";
  }

  return (
    <Card title={title}>
      <p className="text-base">{line}</p>
      {r && (
        <Notice tone={r.tone === "danger" ? "danger" : "warn"}>{r.text}</Notice>
      )}
      {!r &&
        state.kind !== "lapsed" &&
        account.period_end &&
        account.grace_days != null && (
          <p className="text-sm text-muted">
            You are reminded here from 5 days before. If it runs out, you have{" "}
            {grace} more days to pay before the shop pauses.
          </p>
        )}
    </Card>
  );
}

function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <div>
        <h2 className="text-lg font-bold">{title}</h2>
        {hint && <p className="text-sm text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
