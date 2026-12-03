"use client";

import Link from "next/link";
import type { AccountStatus } from "@/lib/admin";
import { pausedSince, ProviderContacts, providerName } from "./paused-help";
import { Button } from "./ui";
import { PayPanel } from "./billing-help";

/**
 * What a paused shop sees instead of the till (migration 0023).
 *
 * Plain about three things: the shop is paused and why; nothing has been
 * lost — every sale on this phone is kept and sends once it is resumed; and
 * who to call. Settings stays open so unsent work can be checked or copied.
 * The sign-in page says the same (PausedSignIn) to someone signing in.
 */
export function PausedScreen({ account }: { account: AccountStatus }) {
  const provider = providerName(account);
  const shop = account.shop_name?.trim();
  const since = pausedSince(account.paused_at);
  const cashier = account.role === "attendant";
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 p-4 pt-10 lg:p-10">
      <div className="rounded-2xl border-2 border-danger/40 bg-danger-soft p-5 sm:p-6">
        <h1 className="text-2xl font-bold text-danger">
          {shop ? `${shop}'s account is paused` : "This shop's account is paused"}
        </h1>
        {since && <p className="mt-1 text-base text-ink">Since {since}</p>}
        {account.paused_reason && (
          <p className="mt-2 text-base font-semibold text-ink">Reason: {account.paused_reason}</p>
        )}
        <p className="mt-3 text-base text-ink">
          {account.lapsed
            ? "Selling and records are on hold until the payment is made."
            : `Selling and records are on hold until ${provider} restores the account.`}{" "}
          Nothing has been deleted: every sale already on this phone is kept, and sends by itself as
          soon as the account is restored.
        </p>
      </div>

      {account.lapsed && !cashier && (
        <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
          <h2 className="text-lg font-bold">Pay to carry on</h2>
          <p className="mt-1 mb-3 text-base text-muted">
            The shop opens again as soon as {provider} records the payment.
          </p>
          <PayPanel account={account} provider={provider} canPush />
        </div>
      )}

      <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
        <h2 className="text-lg font-bold">
          {cashier
            ? `Your shop owner can sort this out with ${provider}`
            : account.lapsed
              ? `Questions? Contact ${provider}`
              : `To restore it, contact ${provider}`}
        </h2>
        {cashier && <p className="mt-1 text-base text-muted">Or reach them yourself:</p>}
        <div className="mt-3">
          <ProviderContacts account={account} />
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Link href="/settings?tab=sync" className="sm:flex-1">
          <Button variant="neutral" className="w-full">
            See work waiting to send
          </Button>
        </Link>
        <Link href="/help" className="sm:flex-1">
          <Button variant="ghost" className="w-full">
            Help
          </Button>
        </Link>
      </div>
    </div>
  );
}
