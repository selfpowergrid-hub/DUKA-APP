import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { darajaConfig, darajaTimestamp, stkPassword, type DarajaConfig } from "@/lib/mpesa";

/**
 * The payment server: this app's own server code on Vercel (app/api/pay/*).
 * SERVER ONLY — it holds Supabase's service key and the M-Pesa secrets, all
 * from Vercel's environment settings, never from the repository.
 *
 * It talks to the database only through the pay_* functions (0029), which
 * refuse every caller but the service key.
 */

export function config() {
  return darajaConfig(process.env);
}

let service: SupabaseClient | null = null;
/** Supabase as the payment server (service key). */
export function serviceDb(): SupabaseClient {
  if (!service) {
    service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return service;
}

/** Supabase as whoever sent this token (a shop owner, or the admin). */
function asCaller(token: string): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export function bearer(request: Request): string | null {
  const h = request.headers.get("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() || null : null;
}

/** The signed-in person behind a token, as Supabase vouches for it. */
export async function userFromToken(token: string): Promise<string | null> {
  const { data, error } = await serviceDb().auth.getUser(token);
  return error ? null : (data.user?.id ?? null);
}

/** Is this token one of the provider's admins? */
export async function isAdminToken(token: string): Promise<boolean> {
  const { data, error } = await asCaller(token).rpc("is_platform_admin");
  return !error && data === true;
}

/**
 * The secret part of the callback addresses Safaricom posts to. Derived from
 * the service key, so there is nothing more to set up; anyone without it
 * cannot post a fake "paid" to us.
 */
export function callbackToken(): string {
  return createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "")
    .update("duka-lite-pay-callback")
    .digest("hex")
    .slice(0, 40);
}

export function tokenMatches(given: string): boolean {
  const want = Buffer.from(callbackToken());
  const got = Buffer.from(given ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * This site's public address, for the callback URLs. PUBLIC_SITE_URL if set;
 * otherwise wherever the request came in (the live domain, on Vercel).
 */
export function siteOrigin(request: Request): string {
  const set = process.env.PUBLIC_SITE_URL?.trim().replace(/\/+$/, "");
  return set || new URL(request.url).origin;
}

/**
 * The callback addresses. NB: Safaricom refuses URLs containing words such
 * as "mpesa", "safaricom", "sql" or "query" — hence /api/pay/….
 */
export function callbackUrls(origin: string) {
  const t = callbackToken();
  return {
    stk: `${origin}/api/pay/stk-result/${t}`,
    confirm: `${origin}/api/pay/confirm/${t}`,
    validate: `${origin}/api/pay/validate/${t}`,
  };
}

// ---------------------------------------------------------------------------
// Daraja
// ---------------------------------------------------------------------------

let cachedToken: { value: string; until: number; key: string } | null = null;

async function accessToken(c: DarajaConfig): Promise<string> {
  if (cachedToken && cachedToken.key === c.consumerKey && Date.now() < cachedToken.until) return cachedToken.value;
  const res = await fetch(`${c.base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${btoa(`${c.consumerKey}:${c.consumerSecret}`)}` },
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: string | number } | null;
  if (!res.ok || !body?.access_token) {
    throw new Error(`M-Pesa sign-in failed (${res.status}). Check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET.`);
  }
  // A minute short of what Safaricom says, to be safe.
  cachedToken = {
    value: body.access_token,
    until: Date.now() + (Number(body.expires_in) || 3599) * 1000 - 60_000,
    key: c.consumerKey,
  };
  return body.access_token;
}

async function daraja<T>(c: DarajaConfig, path: string, payload: unknown): Promise<T> {
  const res = await fetch(`${c.base}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(c)}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) {
    const why = (body?.errorMessage as string) || (body?.ResponseDescription as string) || `HTTP ${res.status}`;
    throw new Error(`M-Pesa refused the request: ${why}`);
  }
  return body as T;
}

/** Ask the phone for the M-Pesa PIN. */
export async function stkPush(
  c: DarajaConfig,
  args: { amount: number; phone: string; accountRef: string; description: string; callbackUrl: string },
) {
  const ts = darajaTimestamp();
  const r = await daraja<{ CheckoutRequestID?: string; ResponseCode?: string; ResponseDescription?: string; CustomerMessage?: string }>(
    c,
    "/mpesa/stkpush/v1/processrequest",
    {
      BusinessShortCode: c.shortcode,
      Password: stkPassword(c.shortcode, c.passkey, ts),
      Timestamp: ts,
      TransactionType: c.type === "till" ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline",
      Amount: Math.ceil(args.amount),
      PartyA: args.phone,
      PartyB: c.partyB,
      PhoneNumber: args.phone,
      CallBackURL: args.callbackUrl,
      AccountReference: args.accountRef.slice(0, 12),
      TransactionDesc: args.description.slice(0, 13),
    },
  );
  if (r.ResponseCode !== "0" || !r.CheckoutRequestID) {
    throw new Error(`M-Pesa refused the request: ${r.ResponseDescription ?? "no reason given"}`);
  }
  return { checkoutId: r.CheckoutRequestID, message: r.CustomerMessage ?? "" };
}

/** Tell Safaricom where to send Paybill/Till payment notices. */
export async function registerC2B(c: DarajaConfig, urls: { confirm: string; validate: string }) {
  return daraja<Record<string, unknown>>(c, "/mpesa/c2b/v2/registerurl", {
    ShortCode: c.type === "till" ? c.partyB : c.shortcode,
    ResponseType: "Completed",
    ConfirmationURL: urls.confirm,
    ValidationURL: urls.validate,
  });
}
