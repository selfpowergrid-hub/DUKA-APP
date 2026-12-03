import { bearer, callbackUrls, config, isAdminToken, siteOrigin } from "@/lib/server/pay-server";

/**
 * For the admin's M-Pesa card: is the payment server set up, sandbox or
 * live, and which settings are missing. Names only — never a secret's value.
 */
export async function GET(request: Request) {
  const token = bearer(request);
  if (!token || !(await isAdminToken(token))) return Response.json({ error: "Admins only." }, { status: 403 });
  const cfg = config();
  if (!cfg.ok) return Response.json({ ready: false, env: cfg.env, missing: cfg.missing });
  const urls = callbackUrls(siteOrigin(request));
  return Response.json({
    ready: true,
    env: cfg.config.env,
    type: cfg.config.type,
    shortcode: cfg.config.shortcode,
    partyB: cfg.config.partyB,
    // Shown without the secret part, so the admin can check the address.
    confirmUrl: urls.confirm.replace(/[^/]+$/, "…"),
  });
}
