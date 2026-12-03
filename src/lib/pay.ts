"use client";

import { supabase } from "./supabase";
import type { PayKind, Term } from "./billing";

/**
 * The shop app's side of the Pay button (0029): ask the payment server to
 * send the M-Pesa PIN request, then watch how it went. Both work while the
 * shop is paused for not paying — that is when it matters most.
 */

export type PayRequest = {
  status: "pending" | "paid" | "failed" | "unmatched" | "ignored";
  result: string | null;
  amount: number;
  receipt: string | null;
  covers_until: string | null;
};

export async function startPayment(args: { kind: PayKind; months?: Term; phone: string }): Promise<{ id: string; amount: number }> {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sign in again, then pay.");
  let res: Response;
  try {
    res = await fetch("/api/pay/stk", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: args.kind, months: args.months ?? null, phone: args.phone }),
    });
  } catch {
    throw new Error("No connection. Connect to the internet and try again.");
  }
  const body = (await res.json().catch(() => null)) as { id?: string; amount?: number; error?: string } | null;
  if (!res.ok || !body?.id) throw new Error(body?.error || "Could not start the payment.");
  return { id: body.id, amount: Number(body.amount) };
}

export async function payRequestStatus(id: string): Promise<PayRequest | null> {
  const { data, error } = await supabase().rpc("my_pay_request", { p_id: id });
  if (error) throw new Error(error.message);
  return (data as PayRequest | null) ?? null;
}
