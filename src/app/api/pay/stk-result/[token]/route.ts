import { ACCEPTED, parseStkCallback } from "@/lib/mpesa";
import { serviceDb, tokenMatches } from "@/lib/server/pay-server";

/**
 * Safaricom's answer to a Pay button request: paid (with a receipt) or not.
 * The secret in the address proves it came from a request we sent.
 */
export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!tokenMatches(token)) return new Response("Not found", { status: 404 });

  const body = await request.json().catch(() => null);
  const r = parseStkCallback(body);
  if (!r) return Response.json(ACCEPTED);

  const { error } = await serviceDb().rpc("pay_stk_result", {
    p_checkout: r.checkoutId,
    p_code: r.code,
    p_desc: r.desc,
    p_receipt: r.receipt,
    p_amount: r.amount,
    p_phone: r.phone,
    p_raw: body,
  });
  // A failure here must not be lost silently: Safaricom does not resend, so
  // say so loudly in the server log (the request stays pending for the admin).
  if (error) console.error("pay_stk_result failed", r.checkoutId, error.message);
  return Response.json(ACCEPTED);
}
