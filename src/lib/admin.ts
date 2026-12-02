"use client";

import { supabase } from "./supabase";

/**
 * The provider's admin (migration 0023). Every call here is a database
 * function that refuses anyone who is not in `platform_admins`, so this file
 * holds no secrets and grants nothing — it is only the typed doorway.
 *
 * Online only: it reads every shop's people, which this phone must never keep.
 */

/** What any signed-in person learns about their own account. */
export type AccountStatus = {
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
  }>;
  history: Array<{ action: string; at: string; detail: Record<string, unknown>; actor: string | null }>;
};

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase().rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const myAccountStatus = () => call<AccountStatus | null>("my_account_status");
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

export const setSetting = (key: "provider_name" | "support_phone" | "support_email", value: string) =>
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
