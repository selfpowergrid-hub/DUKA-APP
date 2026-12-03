/**
 * Safaricom Daraja (M-Pesa API) — the plain parts: configuration, the STK
 * password and timestamp, phone numbers, and reading what Safaricom sends
 * back. No network and no secrets here, so it is unit-tested
 * (test/mpesa.test.ts); the calls themselves are in lib/server/pay-server.ts.
 */

/** Safaricom's public sandbox till: anyone's sandbox app can use it. */
export const SANDBOX = {
  base: "https://sandbox.safaricom.co.ke",
  shortcode: "174379",
  passkey: "bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919",
} as const;
export const PRODUCTION_BASE = "https://api.safaricom.co.ke";

export type DarajaConfig = {
  env: "sandbox" | "production";
  base: string;
  consumerKey: string;
  consumerSecret: string;
  /** The Paybill number, or for a Till the store (head office) number. */
  shortcode: string;
  passkey: string;
  type: "paybill" | "till";
  /** Where the money goes: the Paybill, or the Till number. */
  partyB: string;
};

/**
 * Read the M-Pesa settings from the server's environment (Vercel). In the
 * sandbox only the app's key and secret are needed; live, everything is.
 * Returns the names of whatever is missing instead of a config.
 */
export function darajaConfig(
  env: Record<string, string | undefined>,
): { ok: true; config: DarajaConfig } | { ok: false; missing: string[]; env: "sandbox" | "production" } {
  const mode = env.MPESA_ENV === "production" ? "production" : "sandbox";
  const type = env.MPESA_TYPE === "till" ? "till" : "paybill";
  const need = ["MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET"];
  if (mode === "production") need.push("MPESA_SHORTCODE", "MPESA_PASSKEY");
  if (mode === "production" && type === "till") need.push("MPESA_TILL");
  if (!env.SUPABASE_SERVICE_ROLE_KEY) need.push("SUPABASE_SERVICE_ROLE_KEY");
  const missing = need.filter((k) => !env[k]?.trim());
  if (missing.length) return { ok: false, missing, env: mode };
  const shortcode = env.MPESA_SHORTCODE?.trim() || SANDBOX.shortcode;
  return {
    ok: true,
    config: {
      env: mode,
      base: mode === "production" ? PRODUCTION_BASE : SANDBOX.base,
      consumerKey: env.MPESA_CONSUMER_KEY!.trim(),
      consumerSecret: env.MPESA_CONSUMER_SECRET!.trim(),
      shortcode,
      passkey: env.MPESA_PASSKEY?.trim() || SANDBOX.passkey,
      type,
      partyB: type === "till" ? env.MPESA_TILL?.trim() || shortcode : shortcode,
    },
  };
}

/** "20261203141500" — Daraja wants Kenyan wall-clock time. */
export function darajaTimestamp(at: Date = new Date()): string {
  const k = new Date(at.getTime() + 3 * 3_600_000); // Nairobi is UTC+3, no summer time
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${k.getUTCFullYear()}${p(k.getUTCMonth() + 1)}${p(k.getUTCDate())}` +
    `${p(k.getUTCHours())}${p(k.getUTCMinutes())}${p(k.getUTCSeconds())}`
  );
}

/** The STK password: base64(shortcode + passkey + timestamp). */
export function stkPassword(shortcode: string, passkey: string, timestamp: string): string {
  return btoa(`${shortcode}${passkey}${timestamp}`);
}

/** Any way a Kenyan mobile is written → "2547XXXXXXXX" / "2541XXXXXXXX", or null. */
export function mpesaPhone(input: string | null | undefined): string | null {
  let d = (input ?? "").replace(/\D/g, "");
  if (d.startsWith("254")) d = d.slice(3);
  else if (d.startsWith("0")) d = d.slice(1);
  return /^[17]\d{8}$/.test(d) ? `254${d}` : null;
}

export type StkResult = {
  checkoutId: string;
  code: number;
  desc: string;
  receipt: string | null;
  amount: number | null;
  phone: string | null;
};

/** Safaricom's STK callback body → what happened, or null if it is not one. */
export function parseStkCallback(body: unknown): StkResult | null {
  const cb = (body as { Body?: { stkCallback?: Record<string, unknown> } })?.Body?.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== "string") return null;
  const items = ((cb.CallbackMetadata as { Item?: Array<{ Name?: string; Value?: unknown }> })?.Item ?? []).filter(
    (i) => i && typeof i.Name === "string",
  );
  const item = (name: string) => items.find((i) => i.Name === name)?.Value;
  const amount = Number(item("Amount"));
  const receipt = item("MpesaReceiptNumber");
  const phone = item("PhoneNumber");
  return {
    checkoutId: cb.CheckoutRequestID,
    code: Number(cb.ResultCode),
    desc: String(cb.ResultDesc ?? ""),
    receipt: typeof receipt === "string" && receipt ? receipt : null,
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    phone: phone == null ? null : String(phone),
  };
}

export type C2BPayment = {
  transId: string;
  amount: number;
  billRef: string;
  phone: string | null;
  name: string | null;
  transTime: string | null;
};

/** Safaricom's Paybill/Till confirmation body → the payment, or null. */
export function parseC2B(body: unknown): C2BPayment | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b.TransID !== "string" || !b.TransID) return null;
  const amount = Number(b.TransAmount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const name = [b.FirstName, b.MiddleName, b.LastName]
    .filter((x) => typeof x === "string" && x.trim())
    .join(" ");
  return {
    transId: b.TransID,
    amount,
    billRef: typeof b.BillRefNumber === "string" ? b.BillRefNumber : "",
    phone: b.MSISDN == null ? null : String(b.MSISDN),
    name: name || null,
    transTime: b.TransTime == null ? null : String(b.TransTime),
  };
}

/** What Safaricom expects back from every callback. */
export const ACCEPTED = { ResultCode: 0, ResultDesc: "Accepted" } as const;
