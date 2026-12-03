"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { adminSupabase, supabase } from "./supabase";
import type { PayKind, PriceList, Pricing, Term } from "./billing";

/**
 * The provider's admin (migration 0023). Every call here is a database
 * function that refuses anyone who is not in `platform_admins`, so this file
 * holds no secrets and grants nothing — it is only the typed doorway.
 *
 * Online only: it reads every shop's people, which this phone must never keep.
 */

/** What any signed-in person learns about their own account. */
export type AccountStatus = {
  /** From 0025; absent on a database that has not had it. */
  shop_name?: string | null;
  role?: "owner" | "attendant" | null;
  shop_status: "active" | "paused";
  paused_reason: string | null;
  paused_at: string | null;
  plan_code: string | null;
  plan_name: string | null;
  sub_status: "trialing" | "active" | "past_due" | "cancelled" | null;
  period_end: string | null;
  is_admin: boolean;
  provider_name: string | null;
  support_phone: string | null;
  support_email: string | null;
  // From 0028; absent on a database that has not had it.
  /** Paused for not paying (not by hand): paying brings it straight back. */
  lapsed?: boolean;
  /** The server's Kenyan date when this was asked. */
  today?: string;
  grace_days?: number;
  /** The day an unpaid shop pauses. */
  pause_on?: string | null;
  /** The price list, for a shop that pays (null for a free one). */
  prices?: ShopPrices | null;
  /** The Paybill account number for this shop. */
  pay_code?: string | null;
  pay_paybill?: string | null;
  pay_till?: string | null;
  pay_note?: string | null;
  /** From 0029: the provider has switched the M-Pesa Pay button on. */
  pay_stk?: boolean;
};

/** What a paying shop is shown of the price list (0028). */
export type ShopPrices = PriceList;

/** One of the shop's own payments, as its owner sees it (0028). */
export type MyPayment = {
  id: string;
  paid_on: string;
  amount: number;
  method: string;
  reference: string | null;
  kind: "months" | "outright" | "maintenance" | "other" | null;
  months: number | null;
  free_months: number | null;
  covers_until: string | null;
};

export type AdminUser = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  /** Null for an account in no shop (an unconfirmed invite, say) — 0024. */
  role: "owner" | "attendant" | null;
  user_active: boolean;
  joined_at: string;
  last_sign_in_at: string | null;
  email_confirmed: boolean;
  shop_id: string | null;
  shop_name: string | null;
  shop_status: "active" | "paused" | null;
  plan_code: string | null;
  sub_status: string | null;
  period_end: string | null;
};

export type Plan = {
  code: string;
  name: string;
  price_kes: number;
  billing_period: "free" | "monthly" | "quarterly" | "yearly";
  trial_days: number;
  max_staff: number | null;
  max_products: number | null;
  is_active: boolean;
  sort_order?: number;
};

/** The admin's billing picture (0027). Counts are shops; money is KES. */
export type BillingSummary = {
  today: string;
  income_this_month: number;
  payments_this_month: number;
  income_last_month: number;
  trialing: number;
  due_soon: number;
  overdue: number;
  /** From 0028. */
  grace_days?: number;
  unpaid_paused?: number;
  by_plan: Record<string, number>;
};

export type ShopDetail = {
  shop: {
    id: string;
    name: string;
    status: "active" | "paused";
    paused_at: string | null;
    paused_reason: string | null;
    created_at: string;
  };
  subscription: {
    plan_code: string;
    status: string;
    started_at: string;
    current_period_end: string | null;
    notes: string | null;
    updated_at: string;
  } | null;
  people: Array<{
    user_id: string;
    full_name: string | null;
    email: string | null;
    phone: string | null;
    role: "owner" | "attendant";
    is_active: boolean;
    joined_at: string;
    last_sign_in_at: string | null;
    email_confirmed: boolean;
  }>;
  usage: {
    products: number;
    customers: number;
    sales_30d: number;
    takings_30d: number;
    sales_all: number;
    last_sale_at: string | null;
  };
  payments: Array<{
    id: string;
    amount: number;
    method: string;
    reference: string | null;
    paid_on: string;
    covers_until: string | null;
    note: string | null;
    created_at: string;
    /** From 0027: what it was for. */
    kind?: "months" | "outright" | "maintenance" | "other" | null;
    months?: number | null;
    free_months?: number | null;
  }>;
  history: Array<{ action: string; at: string; detail: Record<string, unknown>; actor: string | null }>;
};

/**
 * Every admin call goes out under the ADMIN DASHBOARD's own sign-in
 * (adminSupabase), never a shop user's. The one exception is the shop app
 * asking about its own account, which uses the shop's sign-in.
 */
async function call<T>(
  fn: string,
  args: Record<string, unknown> = {},
  client: SupabaseClient = adminSupabase(),
): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** For the SHOP app: how this shop's own account stands. */
export const myAccountStatus = () => call<AccountStatus | null>("my_account_status", {}, supabase());
/** For the SHOP app: the owner's payment history (a cashier gets none). Works while paused. */
export const myPayments = () => call<MyPayment[]>("my_payments", {}, supabase());

// ---------------------------------------------------------------------------
// The admin dashboard's own sign-in
// ---------------------------------------------------------------------------

/** Who is signed in to the admin dashboard, if anyone. */
export async function adminSessionEmail(): Promise<string | null> {
  const { data } = await adminSupabase().auth.getSession();
  return data.session?.user.email ?? null;
}

/**
 * Sign in to the admin dashboard. Refuses — and signs straight back out — an
 * account that is not one of the provider's admins, so a shop owner's
 * password opens nothing here.
 */
export async function adminSignIn(email: string, password: string): Promise<void> {
  const sb = adminSupabase();
  const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
  if (error) {
    throw new Error(/invalid login credentials/i.test(error.message) ? "Wrong email or password." : error.message);
  }
  const { data: isAdmin, error: e2 } = await sb.rpc("is_platform_admin");
  if (e2 || isAdmin !== true) {
    await sb.auth.signOut({ scope: "local" });
    throw new Error("That account is not an admin of Duka Lite.");
  }
}

/** Still an admin? (Checked on every visit, not just at sign-in.) */
export async function adminCheck(): Promise<"admin" | "not_admin" | "signed_out" | "offline"> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return "offline";
  const sb = adminSupabase();
  const { data } = await sb.auth.getSession();
  if (!data.session) return "signed_out";
  const { data: isAdmin, error } = await sb.rpc("is_platform_admin");
  if (error) return /jwt|token/i.test(error.message) ? "signed_out" : "offline";
  return isAdmin === true ? "admin" : "not_admin";
}

export async function adminSignOut(): Promise<void> {
  await adminSupabase().auth.signOut({ scope: "local" });
}

/** Change the admin's own password. Supabase enforces its minimum length. */
export async function changeAdminPassword(password: string): Promise<void> {
  if (password.length < 8) throw new Error("Use at least 8 characters.");
  const { error } = await adminSupabase().auth.updateUser({ password });
  if (error) throw new Error(error.message);
}
export const listUsers = () => call<AdminUser[]>("admin_list_users");
export const shopDetail = (shopId: string) => call<ShopDetail>("admin_shop_detail", { p_shop: shopId });
export const listPlans = () => call<Plan[]>("admin_list_plans");

/** One account, whether or not it is in a shop (0024). */
export type PersonDetail = {
  user_id: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  shop_name_given: string | null;
  created_at: string | null;
  last_sign_in_at: string | null;
  email_confirmed: boolean;
  shop_id: string | null;
  role: string | null;
  is_active: boolean | null;
  invited_by: string | null;
};
export const personDetail = (userId: string) => call<PersonDetail>("admin_person_detail", { p_user: userId });
export const getSettings = () => call<Record<string, string | null>>("admin_get_settings");

export const setShopStatus = (shopId: string, status: "active" | "paused", reason: string | null) =>
  call<void>("admin_set_shop_status", { p_shop: shopId, p_status: status, p_reason: reason });

export const setSubscription = (
  shopId: string,
  plan: string,
  status: string,
  periodEnd: string | null,
  notes: string | null,
) =>
  call<void>("admin_set_subscription", {
    p_shop: shopId,
    p_plan: plan,
    p_status: status,
    p_period_end: periodEnd,
    p_notes: notes,
  });

export const recordPayment = (args: {
  shopId: string;
  amount: number;
  method: "mpesa" | "cash" | "bank" | "other";
  reference: string | null;
  paidOn: string;
  coversUntil: string | null;
  note: string | null;
}) =>
  call<string>("admin_record_payment", {
    p_shop: args.shopId,
    p_amount: args.amount,
    p_method: args.method,
    p_reference: args.reference,
    p_paid_on: args.paidOn,
    p_covers_until: args.coversUntil,
    p_note: args.note,
  });

export const setUserActive = (userId: string, active: boolean) =>
  call<void>("admin_set_user_active", { p_user: userId, p_active: active });

export const setPassword = (userId: string, password: string) =>
  call<void>("admin_set_password", { p_user: userId, p_password: password });

/** The provider's price list (0027). */
export const getPricing = () => call<Pricing>("admin_get_pricing");
export const savePricing = (p: Pricing) =>
  call<void>("admin_save_pricing", {
    p_billing_on: p.billing_on,
    p_price_monthly: p.price_monthly,
    p_free_months_6: p.free_months_6,
    p_free_months_12: p.free_months_12,
    p_price_outright: p.price_outright,
    p_maintenance_yearly: p.maintenance_yearly,
    p_trial_days: p.trial_days,
    p_grace_days: p.grace_days,
  });
export const billingSummary = () => call<BillingSummary>("admin_billing_summary");

/**
 * A payment for 1/3/6/12 months, outright, or maintenance. The DATABASE works
 * out the new paid-up date (and refuses what does not fit the shop) — the
 * amount is what was paid, which need not be the list price.
 */
export const takePayment = (args: {
  shopId: string;
  kind: PayKind;
  months: Term | null;
  amount: number;
  method: "mpesa" | "cash" | "bank" | "other";
  reference: string | null;
  paidOn: string;
  note: string | null;
}) =>
  call<{ id: string; covers_until: string; free_months: number; plan: string }>("admin_take_payment", {
    p_shop: args.shopId,
    p_kind: args.kind,
    p_months: args.months,
    p_amount: args.amount,
    p_method: args.method,
    p_reference: args.reference,
    p_paid_on: args.paidOn,
    p_note: args.note,
  });

/** What a deleted client had in it — kept in the admin's trail (0026). */
export type DeletedShop = {
  shop_name: string;
  people: number;
  products: number;
  customers: number;
  sales: number;
  payments: number;
  paid_total: number;
};
/** A whole client, for good. The database checks the typed name too. */
export const deleteShop = (shopId: string, typedName: string) =>
  call<DeletedShop>("admin_delete_shop", { p_shop: shopId, p_confirm_name: typedName });
/** One login that is in no shop. The database checks the typed email too. */
export const deletePerson = (userId: string, typedEmail: string) =>
  call<void>("admin_delete_person", { p_user: userId, p_confirm_email: typedEmail });

export type SettingKey =
  | "provider_name"
  | "support_phone"
  | "support_email"
  | "pay_paybill"
  | "pay_till"
  | "pay_note"
  | "pay_stk";
export const setSetting = (key: SettingKey, value: string) =>
  call<void>("admin_set_setting", { p_key: key, p_value: value });

/** A temporary password that is easy to read out over the phone. */
export function makeTemporaryPassword(): string {
  const words = ["duka", "soko", "chai", "mvua", "jua", "simba", "tembo", "nyota", "pesa", "unga", "maji", "mto"];
  const pick = () => words[crypto.getRandomValues(new Uint32Array(1))[0] % words.length];
  const n = 100 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900);
  return `${pick()}-${pick()}-${n}`;
}

/** The message every paused shop's request fails with (0023's current_shop_id). */
export function isShopPaused(message: string | null | undefined): boolean {
  return /account is paused/i.test(message ?? "");
}

// ---------------------------------------------------------------------------
// M-Pesa (0029)
// ---------------------------------------------------------------------------

/** One M-Pesa message the payment server was told about. */
export type MpesaTx = {
  id: string;
  source: "stk" | "c2b";
  shop_id: string | null;
  shop_name: string | null;
  kind: "months" | "outright" | "maintenance" | null;
  months: number | null;
  amount: number;
  phone: string | null;
  receipt: string | null;
  bill_ref: string | null;
  payer_name: string | null;
  status: "pending" | "paid" | "failed" | "unmatched" | "ignored";
  result: string | null;
  created_at: string;
};
export const mpesaList = () => call<MpesaTx[]>("admin_mpesa_list");
export const mpesaApply = (txId: string, shopId: string, kind: PayKind, months: Term | null) =>
  call<{ covers_until: string }>("admin_mpesa_apply", { p_tx: txId, p_shop: shopId, p_kind: kind, p_months: months });
export const mpesaIgnore = (txId: string, note: string | null) =>
  call<void>("admin_mpesa_ignore", { p_tx: txId, p_note: note });

/** The payment server's own state (app/api/pay/status) — names, never secrets. */
export type PayServerStatus =
  | { ready: false; env: "sandbox" | "production"; missing: string[] }
  | { ready: true; env: "sandbox" | "production"; type: "paybill" | "till"; shortcode: string; partyB: string; confirmUrl: string };

async function payServer<T>(path: string, method: "GET" | "POST"): Promise<T> {
  const { data } = await adminSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sign in again.");
  const res = await fetch(path, { method, headers: { Authorization: `Bearer ${token}` } });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error || `The payment server answered ${res.status}`);
  return body;
}
export const payServerStatus = () => payServer<PayServerStatus>("/api/pay/status", "GET");
export const registerPaybill = () => payServer<{ ok: true; response: string }>("/api/pay/register", "POST");
