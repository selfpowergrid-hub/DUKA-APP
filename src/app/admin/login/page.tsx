"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminSignIn } from "@/lib/admin";
import { Button, Field, Input, Notice, PasswordInput, Spinner } from "@/components/ui";

/**
 * Sign-in for the provider's admin dashboard — not the shop's till. Only an
 * account on the database's platform_admins list gets past it; a shop
 * owner's email and password are refused here.
 */
export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminSignIn(email, password);
      router.replace("/admin");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 p-5">
      <div>
        <p className="text-sm font-semibold tracking-wider text-muted uppercase">Duka Lite</p>
        <h1 className="text-3xl font-bold">Admin sign-in</h1>
        <p className="mt-1 text-muted">For the provider of Duka Lite. Shop owners sign in on the till.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5 shadow-sm">
        <Field label="Email">
          <Input
            type="email"
            inputMode="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password">
          <PasswordInput autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <Notice>{error}</Notice>}
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? <Spinner /> : "Sign in"}
        </Button>
      </form>
    </div>
  );
}
