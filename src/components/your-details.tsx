"use client";

import { useState } from "react";
import { updateMyDetails } from "@/lib/auth";
import { useSession } from "./session-provider";
import { Button, Field, Input, Notice, Spinner } from "./ui";

/**
 * Settings → Your details. Your name (it is on every sale, count and report
 * you make), your email and role as they are, and — for the owner — the
 * shop's name. Nothing is saved until Save; Undo puts the form back.
 */
export function YourDetails() {
  const { session, refresh } = useSession();
  const isOwner = session?.role === "owner";
  const savedName = session?.full_name ?? "";
  const savedShop = session?.shop_name ?? "";

  const [name, setName] = useState(savedName);
  const [shop, setShop] = useState(savedShop);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const changed = name.trim() !== savedName || (isOwner && shop.trim() !== savedShop);

  function undo() {
    setName(savedName);
    setShop(savedShop);
    setError(null);
    setSaved(false);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await updateMyDetails({ fullName: name, shopName: isOwner ? shop : undefined });
      await refresh();
      setName(next.full_name ?? "");
      setShop(next.shop_name);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={save}
      className="flex flex-col gap-5 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6"
    >
      <div>
        <h2 className="text-lg font-bold">Your details</h2>
        <p className="text-sm text-muted">
          Your name is on every sale, count and report you make, so the shop can tell who did what.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Full name">
          <Input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
            autoComplete="name"
            maxLength={80}
            required
          />
        </Field>
        <Field label="Email" hint="The address you sign in with. It cannot be changed here.">
          <Input value={session?.email ?? ""} readOnly disabled />
        </Field>
        {isOwner ? (
          <Field label="Shop name" hint="On every printed report, and on cashiers' phones once they sign in again.">
            <Input
              value={shop}
              onChange={(e) => {
                setShop(e.target.value);
                setSaved(false);
              }}
              maxLength={120}
              required
            />
          </Field>
        ) : (
          <Field label="Shop">
            <Input value={savedShop} readOnly disabled />
          </Field>
        )}
        <Field label="Role" hint={isOwner ? "You run this shop." : "Only the owner can change roles."}>
          <Input value={isOwner ? "Owner" : "Cashier"} readOnly disabled />
        </Field>
      </div>

      {error && <Notice>{error}</Notice>}
      {saved && !changed && <Notice tone="cash">Saved.</Notice>}

      {/* Undo, then Save — the order in the reference design, and the safe
          one: the button under the thumb last is the one that commits. */}
      <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" disabled={!changed || busy} onClick={undo} className="sm:w-40">
          Undo changes
        </Button>
        <Button type="submit" disabled={!changed || busy} className="sm:w-40">
          {busy ? <Spinner /> : "Save"}
        </Button>
      </div>
    </form>
  );
}
