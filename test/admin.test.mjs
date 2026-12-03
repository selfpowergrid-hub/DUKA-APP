/**
 * The provider's admin (migration 0023): every client in one place, pausing a
 * shop that has not paid, temporary passwords, and the groundwork for plans.
 *
 * Runs against the real migrations with Supabase's default grants, and with
 * pgcrypto loaded (in an `extensions` schema, as Supabase has it), so a
 * temporary password is proven to work the way Supabase checks one.
 *
 * Run: npm run test:admin
 */
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGDIR = join(HERE, "..", "supabase", "migrations");

let failures = 0;
const expect = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create schema extensions;
  create extension pgcrypto schema extensions;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    email_confirmed_at timestamptz,
    last_sign_in_at timestamptz,
    encrypted_password text,
    updated_at timestamptz,
    raw_user_meta_data jsonb default '{}'::jsonb
  );
  create table auth._ctx (uid uuid);
  insert into auth._ctx values (null);
  create function auth.uid() returns uuid language sql stable as $$
    select uid from auth._ctx limit 1; $$;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);
for (const f of readdirSync(MIGDIR).filter((f) => f.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(join(MIGDIR, f), "utf8").replace(/create extension if not exists "pgcrypto";/, ""));
}
await db.exec(`
  grant usage on schema auth to authenticated;
  grant select, update on auth._ctx to authenticated;
  grant execute on function auth.uid() to authenticated;
`);

const q = (s, p) => db.query(s, p);
async function as(uid, fn) {
  await q("reset role");
  await q("update auth._ctx set uid = $1", [uid]);
  await q("set role authenticated");
  try {
    return await fn();
  } finally {
    await q("reset role");
  }
}
async function refused(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.message;
  }
}
const signUp = async (email, meta) =>
  (await q(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, JSON.stringify(meta)]))
    .rows[0].id;
const shopOf = async (id) => (await q("select shop_id from public.users where id=$1", [id])).rows[0].shop_id;

// Two client shops, a cashier in the first, and the provider's own account.
const ownerA = await signUp("owner@a.ke", { shop_name: "Duka A", full_name: "Achieng", phone: "+254711111111" });
const ownerB = await signUp("owner@b.ke", { shop_name: "Duka B", full_name: "Baraka" });
const shopA = await shopOf(ownerA);
const shopB = await shopOf(ownerB);
await as(ownerA, () => q("select public.create_attendant('kamau@a.ke', 'Kamau')"));
const cashierA = await signUp("kamau@a.ke", {});
// Invited staff join when they confirm their email (0019).
await q("update auth.users set email_confirmed_at = now() where id = $1", [cashierA]);
const provider = await signUp("me@provider.ke", { shop_name: "Provider's own duka", full_name: "Provider" });
await q("insert into public.platform_admins (user_id) values ($1)", [provider]);
// An account with no shop: invited, signed up, never confirmed (0019).
await as(ownerA, () => q("select public.create_attendant('wanjiku@a.ke', 'Wanjiku')"));
const noShop = await signUp("wanjiku@a.ke", { full_name: "Wanjiku", phone: "+254722222222" });
await q(
  `insert into public.products (id, shop_id, name, unit, buying_price, selling_price)
   values ('00000000-0000-4000-8000-0000000000a1', $1, 'Unga', 'pc', 100, 150)`,
  [shopA],
);

// =========================================================================
// 1. Only the provider's admins
// =========================================================================
expect("a shop owner is not a platform admin", (await as(ownerA, () => q("select public.is_platform_admin() a"))).rows[0].a === false);
expect("the provider is", (await as(provider, () => q("select public.is_platform_admin() a"))).rows[0].a === true);

const ADMIN_CALLS = {
  admin_list_users: "select * from public.admin_list_users()",
  admin_shop_detail: `select public.admin_shop_detail('${shopB}')`,
  admin_set_shop_status: `select public.admin_set_shop_status('${shopB}', 'paused', 'x')`,
  admin_set_subscription: `select public.admin_set_subscription('${shopB}', 'free', 'active', null, null)`,
  admin_record_payment: `select public.admin_record_payment('${shopB}', 100, 'cash', null, current_date, null, null)`,
  admin_set_user_active: `select public.admin_set_user_active('${ownerB}', false)`,
  admin_set_password: `select public.admin_set_password('${ownerB}', 'hijacked-password')`,
  admin_list_plans: "select * from public.admin_list_plans()",
  admin_person_detail: `select public.admin_person_detail('${ownerB}')`,
  admin_get_settings: "select public.admin_get_settings()",
  admin_set_setting: "select public.admin_set_setting('support_phone', '+254700000000')",
};
for (const [fn, sql] of Object.entries(ADMIN_CALLS)) {
  const ownerTry = await refused(() => as(ownerA, () => q(sql)));
  const cashierTry = await refused(() => as(cashierA, () => q(sql)));
  expect(
    `${fn}: refused to a shop owner and to a cashier`,
    /provider's admins/.test(ownerTry ?? "") && /provider's admins/.test(cashierTry ?? ""),
    `${ownerTry} | ${cashierTry}`,
  );
}
const selfPromote = await refused(() =>
  as(ownerA, () => q("insert into public.platform_admins (user_id) values ($1)", [ownerA])),
);
expect("nobody can make themselves an admin", selfPromote !== null, selfPromote);
expect(
  "the admin list is invisible to everyone",
  (await as(ownerA, () => q("select count(*)::int n from public.platform_admins"))).rows[0].n === 0 &&
    (await as(provider, () => q("select count(*)::int n from public.platform_admins"))).rows[0].n === 0,
);

// =========================================================================
// 2. Everyone in one list; one client in full
// =========================================================================
const everyone = (await as(provider, () => q("select * from public.admin_list_users()"))).rows;
const inShops = everyone.filter((u) => u.shop_id);
expect(
  "the admin sees every person in every shop, with their shop and plan",
  inShops.length === 4 &&
    inShops.some((u) => u.email === "kamau@a.ke" && u.shop_name === "Duka A" && u.role === "attendant") &&
    inShops.every((u) => u.plan_code === "free" && u.shop_status === "active"),
  JSON.stringify(everyone.map((u) => [u.email, u.shop_name, u.role, u.plan_code])),
);
const unattached = everyone.find((u) => u.email === "wanjiku@a.ke");
expect(
  "…and EVERY account that can sign in, even one in no shop yet (0024)",
  everyone.length === (await q("select count(*)::int n from auth.users")).rows[0].n &&
    !!unattached && unattached.shop_id === null && unattached.full_name === "Wanjiku" &&
    unattached.phone === "+254722222222" && unattached.email_confirmed === false,
  JSON.stringify(unattached),
);
const person = (await as(provider, () => q("select public.admin_person_detail($1) d", [noShop]))).rows[0].d;
expect(
  "an account with no shop has its own page: who invited them, whether they confirmed",
  person.email === "wanjiku@a.ke" && person.shop_id === null && person.invited_by === "Duka A" && person.email_confirmed === false,
  JSON.stringify(person),
);
await as(provider, () => q("select public.admin_set_password($1, 'Wanjiku-2026')", [noShop]));
expect(
  "…and can be given a temporary password too",
  (await q("select encrypted_password = extensions.crypt('Wanjiku-2026', encrypted_password) ok from auth.users where id=$1", [noShop])).rows[0].ok === true,
);
expect(
  "…including the phone given at sign-up",
  everyone.find((u) => u.email === "owner@a.ke")?.phone === "+254711111111",
);
const detail = (await as(provider, () => q(`select public.admin_shop_detail($1) d`, [shopA]))).rows[0].d;
expect(
  "a client's page has the shop, plan, people, usage, payments and history",
  detail.shop?.name === "Duka A" &&
    detail.subscription?.plan_code === "free" &&
    detail.people.length === 2 &&
    detail.usage?.products === 1 &&
    Array.isArray(detail.payments) &&
    Array.isArray(detail.history),
  JSON.stringify(Object.keys(detail)),
);
expect("…and never the shop's private reminder wording", !("reminder_template" in detail.shop));
expect(
  "every new shop starts on the free plan",
  (await q("select count(*)::int n from public.subscriptions where plan_code='free'")).rows[0].n === 3,
);

// =========================================================================
// 3. Pausing a shop that has not paid
// =========================================================================
const noReason = await refused(() => as(provider, () => q(`select public.admin_set_shop_status($1, 'paused', '')`, [shopA])));
expect("pausing needs a reason — the shop is shown it", /reason/.test(noReason ?? ""), noReason);
await as(provider, () => q(`select public.admin_set_shop_status($1, 'paused', 'November not paid')`, [shopA]));

const ownerRead = await refused(() => as(ownerA, () => q("select * from public.products")));
expect("a paused shop's owner is refused, loudly — not shown an empty shop", /account is paused/.test(ownerRead ?? ""), ownerRead);
const cashierRead = await refused(() => as(cashierA, () => q("select * from public.sales")));
expect("…and so is its cashier", /account is paused/.test(cashierRead ?? ""), cashierRead);
const write = await refused(() =>
  as(cashierA, () =>
    q(`select public.sync_movement($1::jsonb)`, [
      JSON.stringify({ id: "00000000-0000-4000-8000-0000000000f1", product_id: "00000000-0000-4000-8000-0000000000a1", delta: 1, reason: "restock", created_at: new Date().toISOString() }),
    ]),
  ),
);
expect("…nothing can be recorded", /account is paused/.test(write ?? ""), write);
const status = (await as(ownerA, () => q("select public.my_account_status() s"))).rows[0].s;
expect(
  "…but the shop can still learn that it is paused, and why",
  status.shop_status === "paused" && status.paused_reason === "November not paid",
  JSON.stringify(status),
);
expect(
  "…including which shop it is, and that this person is its owner (0025)",
  status.shop_name === "Duka A" && status.role === "owner" && status.paused_at !== null,
  JSON.stringify(status),
);
const cashierStatus = (await as(cashierA, () => q("select public.my_account_status() s"))).rows[0].s;
expect(
  "…and a cashier learns the same, marked as a cashier — so the sign-in page can say who to involve",
  cashierStatus.shop_name === "Duka A" && cashierStatus.role === "attendant" && cashierStatus.paused_reason === "November not paid",
  JSON.stringify(cashierStatus),
);
expect(
  "…while someone in another shop learns only about their own",
  (await as(ownerB, () => q("select public.my_account_status() s"))).rows[0].s.shop_status === "active",
);
const unpause = await refused(() => as(ownerA, () => q("update public.shops set status = 'active' where id = $1", [shopA])));
expect("a paused owner cannot un-pause their own shop", unpause !== null && (await q("select status from public.shops where id=$1", [shopA])).rows[0].status === "paused", unpause);
expect(
  "another shop carries on untouched",
  (await as(ownerB, () => q("select count(*)::int n from public.shops"))).rows[0].n === 1,
);
expect(
  "nothing in the paused shop was deleted",
  (await q("select count(*)::int n from public.products where shop_id=$1", [shopA])).rows[0].n === 1,
);
await as(provider, () => q(`select public.admin_set_shop_status($1, 'active', null)`, [shopA]));
expect(
  "resumed, it works again at once",
  (await as(ownerA, () => q("select count(*)::int n from public.products"))).rows[0].n === 1,
);
const ownerStatus = await refused(() =>
  as(ownerA, () => q("update public.shops set paused_reason = 'x' where id = $1", [shopA])),
);
expect("an owner can never write the pause fields, even on an active shop", ownerStatus !== null, ownerStatus);
const rename = await refused(() => as(ownerA, () => q("update public.shops set name = 'Duka A Ltd' where id = $1", [shopA])));
expect("…but can still rename their shop", rename === null, rename);

// =========================================================================
// 4. Plans and payments
// =========================================================================
await q(`insert into public.plans (code, name, price_kes, billing_period) values ('basic', 'Basic', 500, 'monthly')`);
await as(provider, () => q(`select public.admin_set_subscription($1, 'basic', 'past_due', '2026-11-30', 'owes Nov')`, [shopA]));
await as(provider, () =>
  q(`select public.admin_record_payment($1, 500, 'mpesa', 'sgh7x2k9lm', '2026-12-02', '2026-12-31', 'December')`, [shopA]),
);
const sub = (
  await q("select plan_code, status, to_char(current_period_end, 'YYYY-MM-DD') as period_end from public.subscriptions where shop_id=$1", [shopA])
).rows[0];
expect(
  "a payment that says what it covers moves the paid-up date and clears past-due",
  sub.plan_code === "basic" && sub.status === "active" && sub.period_end === "2026-12-31",
  JSON.stringify(sub),
);
expect(
  "the M-Pesa code is kept in capitals",
  (await q("select reference from public.subscription_payments where shop_id=$1", [shopA])).rows[0].reference === "SGH7X2K9LM",
);
expect(
  "an owner can see their own plan and payments",
  (await as(ownerA, () => q("select count(*)::int n from public.subscriptions"))).rows[0].n === 1 &&
    (await as(ownerA, () => q("select count(*)::int n from public.subscription_payments"))).rows[0].n === 1,
);
expect(
  "…but not another shop's, and a cashier sees neither",
  (await as(ownerB, () => q("select count(*)::int n from public.subscription_payments"))).rows[0].n === 0 &&
    (await as(cashierA, () => q("select count(*)::int n from public.subscriptions"))).rows[0].n === 0,
);
for (const [what, sql] of [
  ["give themselves a plan", `update public.subscriptions set plan_code = 'basic', current_period_end = '2099-01-01' where shop_id = '${shopB}'`],
  ["record a payment", `insert into public.subscription_payments (shop_id, amount, method, paid_on) values ('${shopB}', 1, 'cash', current_date)`],
  ["change the price list", `update public.plans set price_kes = 0`],
]) {
  const r = await as(ownerB, async () => {
    try {
      return (await q(sql + " returning 1")).rows.length;
    } catch {
      return 0;
    }
  });
  expect(`an owner cannot ${what}`, r === 0);
}

// =========================================================================
// 5. A temporary password, and switching one person off
// =========================================================================
await q("update auth.users set encrypted_password = extensions.crypt('old-password', extensions.gen_salt('bf')) where id = $1", [ownerB]);
const shortPw = await refused(() => as(provider, () => q(`select public.admin_set_password($1, 'short')`, [ownerB])));
expect("a temporary password needs 8 characters", /8 characters/.test(shortPw ?? ""), shortPw);
await as(provider, () => q(`select public.admin_set_password($1, 'Temp-Pass-2026')`, [ownerB]));
const pw = (await q(
  `select encrypted_password = extensions.crypt('Temp-Pass-2026', encrypted_password) as ok,
          encrypted_password like '$2%' as bcrypt,
          encrypted_password <> 'Temp-Pass-2026' as hidden
     from auth.users where id = $1`,
  [ownerB],
)).rows[0];
expect("the new password works, checked the way Supabase checks one (bcrypt)", pw.ok && pw.bcrypt, JSON.stringify(pw));
expect("…and is stored scrambled, never readable", pw.hidden);
const pwAudit = (await q("select detail::text d from public.platform_audit where action = 'password_set'")).rows;
expect("setting it is recorded, but never what it was set to", pwAudit.length === 2 && !pwAudit[0].d.includes("Temp-Pass"));

await as(provider, () => q(`select public.admin_set_user_active($1, false)`, [ownerB]));
expect(
  "a person switched off sees nothing",
  (await as(ownerB, () => q("select public.current_shop_id() s"))).rows[0].s === null,
);
await as(provider, () => q(`select public.admin_set_user_active($1, true)`, [ownerB]));
expect("…and switched back on, sees their shop again", (await as(ownerB, () => q("select public.current_shop_id() s"))).rows[0].s === shopB);

// =========================================================================
// 6. Settings, and the admin's own trail
// =========================================================================
await as(provider, () => q(`select public.admin_set_setting('support_phone', '+254700123456')`));
expect(
  "a shop's status carries the provider's contact number",
  (await as(ownerA, () => q("select public.my_account_status() s"))).rows[0].s.support_phone === "+254700123456",
);
const badKey = await refused(() => as(provider, () => q(`select public.admin_set_setting('anything', 'x')`)));
expect("only known settings can be set", badKey !== null);
const actions = (await q("select action from public.platform_audit order by at")).rows.map((r) => r.action);
expect(
  "every admin action is in the trail",
  ["shop_paused", "shop_resumed", "subscription_changed", "payment_recorded", "password_set", "user_disabled", "user_enabled", "setting_changed"].every((a) => actions.includes(a)),
  actions.join(", "),
);
const wipe = await refused(() => q("delete from public.platform_audit"));
expect("the trail cannot be deleted, even by the database administrator", /cannot be changed/.test(wipe ?? ""), wipe);
expect(
  "…and no shop can read it",
  (await as(ownerA, () => q("select count(*)::int n from public.platform_audit"))).rows[0].n === 0,
);

console.log(failures ? `\n${failures} ADMIN CHECK(S) FAILED` : "\nALL ADMIN CHECKS PASSED");
process.exit(failures ? 1 : 0);
