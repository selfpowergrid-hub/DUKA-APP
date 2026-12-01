"use client";

import { useEffect, useState } from "react";
import { getStatus, subscribe, type SyncStatus } from "@/lib/sync";
import { reauthenticate } from "@/lib/auth";
import { useSession } from "@/components/session-provider";
import { Button, Notice, PasswordInput } from "@/components/ui";

/**
 * Shown when the server has stopped recognising this device's sign-in.
 *
 * The till keeps working from the cached session, which is the point of
 * offline-first — but nothing can be SENT until the server knows who is
 * sending. Waiting does not fix that, and signing out would erase the unsent
 * work, so the only safe way back is to sign in again in place. This asks for
 * the password right here and keeps everything on the device.
 */
export function SessionExpiredBanner() {
  const [status, setStatus] = useState<SyncStatus>(getStatus);
  const { session, refresh } = useSession();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribe(setStatus), []);

  if (!status.authExpired || !session) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await reauthenticate(password);
      setPassword("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="no-print px-4 pt-4 lg:px-6 lg:pt-6">
      <form
        onSubmit={submit}
        className="mx-auto flex max-w-3xl flex-col gap-3 rounded-2xl border-2 border-warn/40 bg-warn-soft p-4 shadow-sm"
        role="alert"
      >
        <div>
          <p className="font-bold text-warn">Your sign-in has expired</p>
          <p className="text-sm text-ink">
            You can keep selling. {status.pending > 0 ? `${status.pending} item${status.pending === 1 ? " is" : "s are"} ` : "New work is "}
            safe on this device and will send the moment you sign in again as{" "}
            <strong>{session.email}</strong>. Nothing is lost, and you do not need to sign out.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex-1">
            <PasswordInput
              aria-label="Password"
              placeholder="Your password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy || !password} className="sm:w-44">
            {busy ? "Signing in…" : "Sign in and send"}
          </Button>
        </div>
        {error && <Notice>{error}</Notice>}
      </form>
    </div>
  );
}
