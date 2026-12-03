import { bearer, callbackUrls, config, isAdminToken, registerC2B, siteOrigin } from "@/lib/server/pay-server";

/**
 * Tell Safaricom where to send Paybill/Till payment notices. The admin does
 * this once per Paybill (and again if the site's address changes).
 */
export async function POST(request: Request) {
  const token = bearer(request);
  if (!token || !(await isAdminToken(token))) return Response.json({ error: "Admins only." }, { status: 403 });
  const cfg = config();
  if (!cfg.ok) return Response.json({ error: `Missing settings: ${cfg.missing.join(", ")}` }, { status: 503 });
  try {
    const r = await registerC2B(cfg.config, callbackUrls(siteOrigin(request)));
    return Response.json({ ok: true, response: (r.ResponseDescription as string) ?? "Registered" });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Could not register" }, { status: 502 });
  }
}
