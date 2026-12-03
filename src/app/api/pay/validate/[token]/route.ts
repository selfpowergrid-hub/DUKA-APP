import { ACCEPTED } from "@/lib/mpesa";
import { tokenMatches } from "@/lib/server/pay-server";

/**
 * Safaricom may ask before taking a Paybill payment. We take every one: a
 * payment that does not match a shop still reaches the admin, where it is
 * sorted out — refusing it would only confuse the client.
 */
export async function POST(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!tokenMatches(token)) return new Response("Not found", { status: 404 });
  return Response.json(ACCEPTED);
}
