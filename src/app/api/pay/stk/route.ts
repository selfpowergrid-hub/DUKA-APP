import { mpesaPhone } from "@/lib/mpesa";
import { bearer, callbackUrls, config, serviceDb, siteOrigin, stkPush, userFromToken } from "@/lib/server/pay-server";

/**
 * The Pay button: a shop OWNER asks to pay for 1/3/6/12 months, outright, or
 * maintenance. The database decides the price and checks who is asking
 * (pay_stk_start); this sends Safaricom the request that makes the owner's
 * phone ask for the M-Pesa PIN. The answer arrives at stk-result.
 */
export async function POST(request: Request) {
  const cfg = config();
  if (!cfg.ok) return Response.json({ error: "M-Pesa payments are not set up yet." }, { status: 503 });

  const token = bearer(request);
  const user = token ? await userFromToken(token) : null;
  if (!user) return Response.json({ error: "Sign in again, then pay." }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { kind?: string; months?: number; phone?: string } | null;
  const phone = mpesaPhone(body?.phone);
  if (!phone) return Response.json({ error: "Enter the M-Pesa number as +254 and nine digits." }, { status: 400 });
  const kind = body?.kind;
  if (kind !== "months" && kind !== "outright" && kind !== "maintenance") {
    return Response.json({ error: "Choose what to pay for." }, { status: 400 });
  }

  const db = serviceDb();
  const { data: start, error } = await db.rpc("pay_stk_start", {
    p_user: user,
    p_kind: kind,
    p_months: kind === "months" ? Number(body?.months) : null,
    p_phone: phone,
  });
  if (error || !start) return Response.json({ error: error?.message ?? "Could not start the payment." }, { status: 400 });
  const s = start as { id: string; amount: number; pay_code: string };

  try {
    const sent = await stkPush(cfg.config, {
      amount: Number(s.amount),
      phone,
      accountRef: s.pay_code,
      description: "Duka Lite",
      callbackUrl: callbackUrls(siteOrigin(request)).stk,
    });
    await db.rpc("pay_stk_sent", { p_id: s.id, p_checkout: sent.checkoutId });
    return Response.json({ id: s.id, amount: s.amount, message: sent.message });
  } catch (err) {
    const why = err instanceof Error ? err.message : "M-Pesa could not be reached.";
    await db.rpc("pay_stk_not_sent", { p_id: s.id, p_reason: why });
    return Response.json({ error: why }, { status: 502 });
  }
}
