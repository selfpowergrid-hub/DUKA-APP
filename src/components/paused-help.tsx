"use client";

import type { AccountStatus } from "@/lib/admin";
import { formatKenyaPhone, KENYA_PHONE } from "@/lib/phone";
import { buttonLook } from "./ui";
import { PayPanel } from "./billing-help";

/**
 * What a paused shop is told, wherever it meets the pause (migrations 0023,
 * 0025): on the sign-in page, and in place of the till when it happens
 * mid-shift. Both say the same things — which shop, since when, why, that
 * nothing is lost, and how to reach the provider — so they share this.
 *
 * The contacts are the PROVIDER's, set in the admin's Settings. A cashier is
 * shown them too, and told their owner is the one to sort it out.
 */

const PROVIDER_FALLBACK = "the provider of Duka Lite";

export function providerName(account: AccountStatus | null): string {
  return account?.provider_name?.trim() || PROVIDER_FALLBACK;
}

/** "Thu, 3 Dec 2026", in Kenya's time — paused_at is a timestamp, not a day. */
export function pausedSince(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-KE", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Nairobi",
  });
}

/** The message WhatsApp and email open with, so the provider knows who is asking. */
export function restoreRequest(account: AccountStatus | null): string {
  const shop = account?.shop_name?.trim();
  return (
    `Hello ${account?.provider_name?.trim() || "Duka Lite"}, ` +
    `my shop${shop ? ` "${shop}"` : ""} on Duka Lite is paused` +
    `${account?.paused_reason ? ` (${account.paused_reason})` : ""}. ` +
    `I would like to restore it.`
  );
}

/** Call, WhatsApp and Email buttons — whichever the provider has filled in. */
export function ProviderContacts({ account }: { account: AccountStatus | null }) {
  const phone = account?.support_phone && KENYA_PHONE.test(account.support_phone) ? account.support_phone : null;
  const email = account?.support_email?.trim() || null;
  const text = restoreRequest(account);
  const shop = account?.shop_name?.trim();

  if (!phone && !email) {
    return (
      <p className="text-base text-muted">
        Contact the person who set up Duka Lite for your shop.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {phone && (
          <a href={`tel:${phone}`} className={`${buttonLook("primary")} sm:flex-1`}>
            Call
          </a>
        )}
        {phone && (
          <a
            href={`https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonLook("neutral")} sm:flex-1`}
          >
            WhatsApp
          </a>
        )}
        {email && (
          <a
            href={`mailto:${email}?subject=${encodeURIComponent(
              `Duka Lite: ${shop ? `${shop} is` : "my shop is"} paused`,
            )}&body=${encodeURIComponent(text)}`}
            className={`${buttonLook("neutral")} sm:flex-1`}
          >
            Email
          </a>
        )}
      </div>
      {/* The details in writing too: a shared phone may have no mail app or
          WhatsApp, and a number can be copied down or dialled from another
          phone. The buttons stay one word so they fit side by side. */}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base">
        {phone && (
          <>
            <dt className="text-muted">Phone</dt>
            <dd className="tabular font-semibold">{formatKenyaPhone(phone)}</dd>
          </>
        )}
        {email && (
          <>
            <dt className="text-muted">Email</dt>
            <dd className="font-semibold break-all">{email}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/**
 * The sign-in page's answer to a paused shop, in place of a red line: the
 * person typed the right password, so they are told everything they need.
 */
export function PausedSignIn({ account }: { account: AccountStatus | null }) {
  const provider = providerName(account);
  const shop = account?.shop_name?.trim();
  const since = pausedSince(account?.paused_at);
  const cashier = account?.role === "attendant";

  return (
    <div className="flex flex-col gap-4" role="alert">
      <div className="rounded-2xl border-2 border-danger/40 bg-danger-soft p-4 sm:p-5">
        <h2 className="text-xl font-bold text-danger">
          {shop ? `${shop}'s account is paused` : "This shop's account is paused"}
        </h2>
        {since && <p className="mt-1 text-base text-ink">Since {since}</p>}
        {account?.paused_reason && (
          <p className="mt-2 text-base font-semibold text-ink">Reason: {account.paused_reason}</p>
        )}
        <p className="mt-2 text-base text-ink">
          Nothing has been deleted. Once {account?.lapsed ? "the payment is recorded" : `${provider} restores it`}, sign
          in again and carry on — any sales already on your phone send by themselves.
        </p>
      </div>

      {account?.lapsed && !cashier && (
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-5">
          <h2 className="text-lg font-bold">Pay to carry on</h2>
          <p className="mt-1 mb-3 text-base text-muted">
            The shop opens again as soon as {provider} records the payment.
          </p>
          <PayPanel account={account} provider={provider} />
        </div>
      )}

      <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-5">
        <h2 className="text-lg font-bold">
          {cashier
            ? `Your shop owner can sort this out with ${provider}`
            : account?.lapsed
              ? `Questions? Contact ${provider}`
              : `To restore it, contact ${provider}`}
        </h2>
        {cashier && <p className="mt-1 text-base text-muted">Or reach them yourself:</p>}
        <div className="mt-3">
          <ProviderContacts account={account} />
        </div>
      </div>
    </div>
  );
}
