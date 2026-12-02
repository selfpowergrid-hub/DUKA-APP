"use client";

import Link from "next/link";
import type { AccountStatus } from "@/lib/admin";
import { formatKenyaPhone } from "@/lib/phone";
import { Button } from "./ui";

/**
 * What a paused shop sees instead of the till (migration 0023).
 *
 * Plain about three things: the shop is paused and why; nothing has been
 * lost — every sale on this phone is kept and sends once it is resumed; and
 * who to call. Settings stays open so unsent work can be checked or copied.
 */
export function PausedScreen({ account }: { account: AccountStatus }) {
  const provider = account.provider_name || "the provider of Duka Lite";
  const phone = account.support_phone;
  const email = account.support_email;
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 p-4 pt-10 lg:p-10">
      <div className="rounded-2xl border-2 border-danger/40 bg-danger-soft p-5 sm:p-6">
        <h1 className="text-2xl font-bold text-danger">This shop&apos;s account is paused</h1>
        {account.paused_reason && (
          <p className="mt-2 text-base font-semibold text-ink">Reason: {account.paused_reason}</p>
        )}
        <p className="mt-3 text-base text-ink">
          Selling and records are on hold until {provider} restores the account. Nothing has been
          deleted: every sale already on this phone is kept, and sends by itself as soon as the
          account is restored.
        </p>
      </div>

      <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
        <h2 className="text-lg font-bold">To restore it, contact {provider}</h2>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          {phone && (
            <a href={`tel:${phone}`} className="sm:flex-1">
              <Button className="w-full">Call {formatKenyaPhone(phone)}</Button>
            </a>
          )}
          {email && (
            <a href={`mailto:${email}`} className="sm:flex-1">
              <Button variant="neutral" className="w-full">
                Email {email}
              </Button>
            </a>
          )}
        </div>
        {!phone && !email && (
          <p className="mt-2 text-muted">The person who set up this app for your shop can help.</p>
        )}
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
