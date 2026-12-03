import { ACCEPTED, parseC2B } from "@/lib/mpesa";
import { serviceDb, tokenMatches } from "@/lib/server/pay-server";

/**
 * Safaricom's notice of a payment made from the M-Pesa menu to the Paybill
 * or Till. The database finds the shop by the account number (its pay code)
 * and records it if the amount is a list price; otherwise it waits in the
 * admin.
 */
export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!tokenMatches(token)) return new Response("Not found", { status: 404 });

  const body = await request.json().catch(() => null);
  const p = parseC2B(body);
  if (!p) return Response.json(ACCEPTED);

  const { error } = await serviceDb().rpc("pay_c2b", {
    p_trans_id: p.transId,
    p_amount: p.amount,
    p_bill_ref: p.billRef,
    p_phone: p.phone,
    p_name: p.name,
    p_trans_time: p.transTime,
    p_raw: body,
  });
  if (error) {
    console.error("pay_c2b failed", p.transId, error.message);
    // Not accepted: Safaricom tries again later.
    return Response.json({ ResultCode: 1, ResultDesc: "Try again" }, { status: 500 });
  }
  return Response.json(ACCEPTED);
}
