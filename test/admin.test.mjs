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
  admin_delete_shop: `select public.admin_delete_shop('${shopB}', 'Duka B')`,
  admin_delete_person: `select public.admin_delete_person('${noShop}', 'wanjiku@a.ke')`,
  admin_get_pricing: "select public.admin_get_pricing()",
  admin_save_pricing: "select public.admin_save_pricing(true, 1, 1, 2, null, null, 14, 14)",
  admin_take_payment: `select public.admin_take_payment('${shopB}', 'months', 12, 1, 'cash', null, null, null)`,
  admin_billing_summary: "select public.admin_billing_summary()",
  admin_mpesa_list: "select public.admin_mpesa_list()",
  admin_mpesa_apply: `select public.admin_mpesa_apply(gen_random_uuid(), '${shopB}', 'months', 1)`,
  admin_mpesa_ignore: "select public.admin_mpesa_ignore(gen_random_uuid(), null)",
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

// =========================================================================
// 7. Deleting for good (0026)
// =========================================================================
// A client with something in as many tables as possible — the shape a real
// shop has after months of use — plus a cashier, a payment and a pending
// invitation. Then delete it and look everywhere.
const ownerD = await signUp("owner@d.ke", { shop_name: "Duka D", full_name: "Dorcas", phone: "+254733333333" });
const shopD = await shopOf(ownerD);
await as(ownerD, () => q("select public.create_attendant('cashier@d.ke', 'Daudi')"));
const cashierD = await signUp("cashier@d.ke", {});
await q("update auth.users set email_confirmed_at = now() where id = $1", [cashierD]);
await as(ownerD, () => q("select public.create_attendant('later@d.ke', 'Later')"));
const seedSql = [
  [`insert into public.categories (id, shop_id, name, created_at, updated_at) values (gen_random_uuid(), $1, 'Food', now(), now())`, [shopD]],
  [`insert into public.products (id, shop_id, name, unit, buying_price, selling_price) values ('00000000-0000-4000-8000-0000000000d1', $1, 'Sukari', 'pc', 100, 150)`, [shopD]],
  [`insert into public.customers (id, shop_id, name, created_at, updated_at) values ('00000000-0000-4000-8000-0000000000d2', $1, 'Mama Dee', now(), now())`, [shopD]],
  [`insert into public.sales (id, shop_id, user_id, total, payment_method, amount_tendered, business_date, created_at) values ('00000000-0000-4000-8000-0000000000d3', $1, $2, 150, 'cash', 150, current_date, now())`, [shopD, cashierD]],
  [`insert into public.sale_items (id, sale_id, shop_id, product_id, product_name, quantity, unit_price, line_total) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000d3', $1, '00000000-0000-4000-8000-0000000000d1', 'Sukari', 1, 150, 150)`, [shopD]],
  [`insert into public.stock_movements (id, shop_id, product_id, user_id, delta, reason, sale_id, created_at) values (gen_random_uuid(), $1, '00000000-0000-4000-8000-0000000000d1', $2, -1, 'sale', '00000000-0000-4000-8000-0000000000d3', now())`, [shopD, cashierD]],
  [`insert into public.expenses (id, shop_id, user_id, category, amount, paid_from, business_date, created_at, updated_at) values (gen_random_uuid(), $1, $2, 'rent', 500, 'other', current_date, now(), now())`, [shopD, ownerD]],
  [`insert into public.dispensing_records (id, shop_id, sale_id, user_id, patient_name, prescriber, business_date, created_at) values (gen_random_uuid(), $1, '00000000-0000-4000-8000-0000000000d3', $2, 'Patient D', 'Dr X', current_date, now())`, [shopD, cashierD]],
  [`insert into public.product_batches (id, shop_id, product_id, batch_no, expiry_date, created_at, updated_at) values (gen_random_uuid(), $1, '00000000-0000-4000-8000-0000000000d1', 'D-1', current_date + 100, now(), now())`, [shopD]],
];
for (const [sql, params] of seedSql) {
  const err = await refused(() => q(sql, params));
  if (err) console.log(`      (seed skipped: ${sql.slice(12, 40)}… — ${err})`);
}
await as(provider, () => q(`select public.admin_record_payment($1, 500, 'mpesa', 'QWE123', current_date, null, null)`, [shopD]));

const tablesWithShop = (
  await q(`select c.table_name t from information_schema.columns c
             join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
            where c.table_schema = 'public' and c.column_name = 'shop_id' and tb.table_type = 'BASE TABLE'
              and c.table_name <> 'platform_audit' order by 1`)
).rows.map((r) => r.t);
const rowsOf = async (shop) => {
  const out = {};
  for (const t of tablesWithShop) {
    const n = (await q(`select count(*)::int n from public.${t} where shop_id = $1`, [shop])).rows[0].n;
    if (n) out[t] = n;
  }
  return out;
};
const before = await rowsOf(shopD);
expect(
  "a well-used client has data in many tables before deleting",
  Object.keys(before).length >= 12,
  Object.entries(before).map(([t, n]) => `${t}:${n}`).join(", "),
);
const otherShopsBefore = JSON.stringify([await rowsOf(shopA), await rowsOf(shopB)]);

const wrongName = await refused(() => as(provider, () => q(`select public.admin_delete_shop($1, 'duka d')`, [shopD])));
expect("deleting needs the shop's name typed exactly", /exactly/.test(wrongName ?? ""), wrongName);
expect("…and a wrong name deletes nothing", JSON.stringify(await rowsOf(shopD)) === JSON.stringify(before));

const summary = (await as(provider, () => q(`select public.admin_delete_shop($1, ' Duka D ') s`, [shopD]))).rows[0].s;
expect(
  "the provider deletes the whole client, and is told what was in it",
  summary.shop_name === "Duka D" && summary.people === 2 && summary.payments === 1 && Number(summary.paid_total) === 500,
  JSON.stringify(summary),
);
const after = await rowsOf(shopD);
expect("…nothing of it is left in any table", Object.keys(after).length === 0, JSON.stringify(after));
expect("…the shop itself is gone", (await q("select count(*)::int n from public.shops where id = $1", [shopD])).rows[0].n === 0);
expect(
  "…and so are its logins, owner and cashier",
  (await q("select count(*)::int n from auth.users where id = any($1)", [[ownerD, cashierD]])).rows[0].n === 0,
);
expect("…other shops are untouched", JSON.stringify([await rowsOf(shopA), await rowsOf(shopB)]) === otherShopsBefore);
const delAudit = (await q("select detail from public.platform_audit where action = 'shop_deleted' and shop_id = $1", [shopD])).rows;
expect(
  "…the admin's trail keeps one line: counts and the payment total, no emails",
  delAudit.length === 1 && !JSON.stringify(delAudit[0].detail).includes("@"),
  JSON.stringify(delAudit[0]?.detail),
);
expect(
  "…and the database's safety checks are back on afterwards",
  /cannot be changed/.test((await refused(() => q("delete from public.platform_audit"))) ?? "") &&
    (await q("show session_replication_role")).rows[0].session_replication_role === "origin",
);
expect(
  "the same email can sign up again as a brand-new shop",
  !!(await shopOf(await signUp("owner@d.ke", { shop_name: "Duka D again" }))),
);

// One stray login, in no shop.
const wrongEmail = await refused(() => as(provider, () => q(`select public.admin_delete_person($1, 'someone@else.ke')`, [noShop])));
expect("deleting a login needs its email typed", /exactly/.test(wrongEmail ?? ""), wrongEmail);
const inShop = await refused(() => as(provider, () => q(`select public.admin_delete_person($1, 'kamau@a.ke')`, [cashierA])));
expect("someone in a shop cannot be deleted on their own — their sales keep their name", /in a shop/.test(inShop ?? ""), inShop);
const self = await refused(() => as(provider, () => q(`select public.admin_delete_person($1, 'me@provider.ke')`, [provider])));
expect("the admin cannot delete their own account", /own admin account/.test(self ?? ""), self);
await as(provider, () => q(`select public.admin_delete_person($1, 'WANJIKU@a.ke')`, [noShop]));
expect("a login in no shop is deleted", (await q("select count(*)::int n from auth.users where id = $1", [noShop])).rows[0].n === 0);
expect(
  "…while the shop's invitation to that email stays the shop owner's",
  (await q("select count(*)::int n from public.pending_invites where email = 'wanjiku@a.ke'")).rows[0].n === 1,
);
expect(
  "…and it is in the trail",
  (await q("select count(*)::int n from public.platform_audit where action = 'person_deleted' and user_id = $1", [noShop])).rows[0].n === 1,
);

// =========================================================================
// 8. Prices, trials and payments (0027)
// =========================================================================
const plusDays = async (n) => (await q("select (public.nairobi_today() + $1::int)::text d", [n])).rows[0].d;
const today = await plusDays(0);
const [in14, in3, ago1, ago20] = [await plusDays(14), await plusDays(3), await plusDays(-1), await plusDays(-20)];
const addMonthsSql = async (iso, m) => (await q("select ($1::date + make_interval(months => $2))::date::text d", [iso, m])).rows[0].d;
const subOf = async (shop) =>
  (await q("select plan_code, status, current_period_end::text pe from public.subscriptions where shop_id = $1", [shop])).rows[0];
const pay = (shop, kind, months, amount, paidOn = null) =>
  as(provider, () =>
    q("select public.admin_take_payment($1, $2, $3, $4, 'mpesa', 'QX1', $5::date, null) r", [shop, kind, months, amount, paidOn]),
  ).then((r) => r.rows[0].r);

const pricing0 = (await as(provider, () => q("select public.admin_get_pricing() p"))).rows[0].p;
expect(
  "billing starts switched off, with 1 and 2 free months, a 14-day trial and 14 days' grace",
  pricing0.billing_on === false && pricing0.free_months_6 === 1 && pricing0.free_months_12 === 2 &&
    pricing0.trial_days === 14 && pricing0.grace_days === 14,
  JSON.stringify(pricing0),
);
const freeShop = await shopOf(await signUp("before@plans.ke", { shop_name: "Before Billing" }));
expect("while billing is off, a new shop is free as before", (await subOf(freeShop)).plan_code === "free");

const noPrice = await refused(() => as(provider, () => q("select public.admin_save_pricing(true, null, 1, 2, null, null, 14, 14)")));
expect("billing cannot be switched on without a monthly price", /monthly price/.test(noPrice ?? ""), noPrice);
const halfOutright = await refused(() => as(provider, () => q("select public.admin_save_pricing(false, 1000, 1, 2, 30000, null, 14, 14)")));
expect("outright needs its price and its maintenance fee together", /both/.test(halfOutright ?? ""), halfOutright);
await as(provider, () => q("select public.admin_save_pricing(true, 1000, 1, 2, 30000, 3000, 14, 14)"));
expect("the provider sets every amount", (await as(provider, () => q("select public.admin_get_pricing() p"))).rows[0].p.price_outright === 30000);
const peek = await refused(() => as(ownerA, () => q("select * from public.billing_settings")));
expect("no shop can read the price list table directly", /permission denied/.test(peek ?? ""), peek);

const trialShop = await shopOf(await signUp("new@plans.ke", { shop_name: "New After Billing" }));
const trialSub = await subOf(trialShop);
expect(
  "with billing on, a new shop starts a 14-day free trial",
  trialSub.plan_code === "subscription" && trialSub.status === "trialing" && trialSub.pe === in14,
  JSON.stringify(trialSub),
);
expect("shops that existed before stay free", (await subOf(freeShop)).plan_code === "free" && (await subOf(shopB)).plan_code !== "subscription");
const trialOwner = (await q("select id from public.users where shop_id = $1", [trialShop])).rows[0].id;
expect("…and a shop on trial works normally", (await as(trialOwner, () => q("select public.current_shop_id() s"))).rows[0].s === trialShop);

// 6 months paid during the trial: 6 + 1 free, from the end of the trial.
const r6 = await pay(trialShop, "months", 6, 5000);
expect(
  "6 months (the price of 5) covers 6 months, running on from the end of the trial",
  r6.covers_until === (await addMonthsSql(in14, 6)) && r6.free_months === 1,
  JSON.stringify(r6),
);
const afterPay = await subOf(trialShop);
expect("…and ends the trial", afterPay.status === "active" && afterPay.plan_code === "subscription", JSON.stringify(afterPay));
const r12 = await pay(trialShop, "months", 12, 10000);
expect("12 months (the price of 10) covers 12 more", r12.covers_until === (await addMonthsSql(r6.covers_until, 12)) && r12.free_months === 2, JSON.stringify(r12));
const r1 = await pay(trialShop, "months", 1, 1000);
expect("1 month adds 1, no free months", r1.covers_until === (await addMonthsSql(r12.covers_until, 1)) && r1.free_months === 0);
const bad = await refused(() => pay(trialShop, "months", 2, 2000));
expect("only 1, 3, 6 or 12 months", /1, 3, 6 or 12/.test(bad ?? ""), bad);
const paidRow = (await q("select kind, months, free_months from public.subscription_payments where shop_id = $1 and months = 6", [trialShop])).rows[0];
expect("the payment remembers what it was for", paidRow.kind === "months" && paidRow.free_months === 1, JSON.stringify(paidRow));

// Paying late does not backdate.
const lateShop = await shopOf(await signUp("late@plans.ke", { shop_name: "Late Payer" }));
await as(provider, () => q(`select public.admin_set_subscription($1, 'subscription', 'active', $2::date, null)`, [lateShop, ago20]));
const r3 = await pay(lateShop, "months", 3, 3000);
expect("3 months paid 20 days late runs from the day paid, not the old date", r3.covers_until === (await addMonthsSql(today, 3)), JSON.stringify(r3));

// Outright, then maintenance.
const ownShop = await shopOf(await signUp("own@plans.ke", { shop_name: "Bought It" }));
const maintFirst = await refused(() => pay(ownShop, "maintenance", null, 3000));
expect("maintenance is only for shops that bought outright", /outright/.test(maintFirst ?? ""), maintFirst);
const ro = await pay(ownShop, "outright", null, 30000);
expect("outright includes the first year", ro.covers_until === (await addMonthsSql(today, 12)) && ro.plan === "outright", JSON.stringify(ro));
const monthsOnOutright = await refused(() => pay(ownShop, "months", 1, 1000));
expect("…after which it pays maintenance, not months", /maintenance/.test(monthsOnOutright ?? ""), monthsOnOutright);
const rm = await pay(ownShop, "maintenance", null, 3000);
expect("a maintenance payment adds a year", rm.covers_until === (await addMonthsSql(ro.covers_until, 12)), JSON.stringify(rm));

// Free (complimentary), due soon, overdue.
await as(provider, () => q(`select public.admin_set_subscription($1, 'free', 'active', null, 'Given free')`, [lateShop]));
expect("the provider can make any shop free", (await subOf(lateShop)).plan_code === "free");
const dueShop = await shopOf(await signUp("due@plans.ke", { shop_name: "Due Soon" }));
await as(provider, () => q(`select public.admin_set_subscription($1, 'subscription', 'active', $2::date, null)`, [dueShop, in3]));
const overShop = await shopOf(await signUp("over@plans.ke", { shop_name: "Over Due" }));
await as(provider, () => q(`select public.admin_set_subscription($1, 'subscription', 'active', $2::date, null)`, [overShop, ago1]));

const bill = (await as(provider, () => q("select public.admin_billing_summary() s"))).rows[0].s;
const monthIncome = Number(
  (await q("select coalesce(sum(amount),0) n from public.subscription_payments where paid_on >= date_trunc('month', public.nairobi_today())")).rows[0].n,
);
expect(
  "the billing summary counts trials, due soon and overdue",
  bill.trialing === 0 && bill.due_soon === 1 && bill.overdue === 1,
  JSON.stringify({ trialing: bill.trialing, due_soon: bill.due_soon, overdue: bill.overdue }),
);
expect("…this month's income", Number(bill.income_this_month) === monthIncome && monthIncome >= 52000, `${bill.income_this_month} vs ${monthIncome}`);
expect("…shops by how they stand", bill.by_plan.subscription === 3 && bill.by_plan.outright === 1, JSON.stringify(bill.by_plan));
expect("…dated in Kenya", bill.today === today);
const actionsNow = (await q("select action from public.platform_audit")).rows.map((r) => r.action);
expect("price changes are in the trail", actionsNow.includes("pricing_changed"));

// =========================================================================
// 9. How to pay, and the automatic pause after the grace period (0028)
// =========================================================================
await as(provider, () => q("select public.admin_set_setting('pay_paybill', '247247')"));
const badPaybill = await refused(() => as(provider, () => q("select public.admin_set_setting('pay_paybill', '24-72')")));
expect("a Paybill number is digits only", /5 to 8 digits/.test(badPaybill ?? ""), badPaybill);
const ownerSetsPay = await refused(() => as(ownerA, () => q("select public.admin_set_setting('pay_paybill', '111111')")));
expect("…and only the provider sets it", /provider's admins/.test(ownerSetsPay ?? ""), ownerSetsPay);

// A shop with an owner and a cashier, on a subscription.
const lapseOwner = await signUp("owner@lapse.ke", { shop_name: "Lapse Duka", full_name: "Lapse" });
const lapseShop = await shopOf(lapseOwner);
await as(lapseOwner, () => q("select public.create_attendant('cashier@lapse.ke', 'Cashier')"));
const lapseCashier = await signUp("cashier@lapse.ke", {});
await q("update auth.users set email_confirmed_at = now() where id = $1", [lapseCashier]);
await q(
  `insert into public.products (id, shop_id, name, unit, buying_price, selling_price)
   values ('00000000-0000-4000-8000-0000000000c1', $1, 'Sukari', 'pc', 100, 150)`,
  [lapseShop],
);
const setEnd = (shop, plan, status, end) =>
  as(provider, () => q(`select public.admin_set_subscription($1, $2, $3, $4::date, null)`, [shop, plan, status, end]));
const shopWorks = async (uid) =>
  (await refused(() => as(uid, () => q("select public.current_shop_id()")))) === null;
const statusOf = async (uid) => (await as(uid, () => q("select public.my_account_status() s"))).rows[0].s;

await setEnd(lapseShop, "subscription", "active", await plusDays(-14));
expect("on the last day of the grace period the shop still works", await shopWorks(lapseOwner));
const graceStatus = await statusOf(lapseOwner);
expect(
  "…and is told the day it would pause, and how to pay",
  graceStatus.shop_status === "active" && graceStatus.pause_on === (await plusDays(1)) &&
    graceStatus.pay_paybill === "247247" && /^DL[0-9A-F]{6}$/.test(graceStatus.pay_code) &&
    graceStatus.prices?.price_monthly === 1000 && graceStatus.grace_days === 14 && graceStatus.today === today,
  JSON.stringify(graceStatus),
);

await setEnd(lapseShop, "subscription", "active", await plusDays(-15));
const lapsedErr = await refused(() => as(lapseOwner, () => q("select public.current_shop_id()")));
expect("the day after the grace period, the shop pauses by itself", /account is paused/.test(lapsedErr ?? ""), lapsedErr);
const lapsedRead = await refused(() => as(lapseOwner, () => q("select count(*) from public.products")));
expect("…every read is refused, never answered empty", /account is paused/.test(lapsedRead ?? ""), lapsedRead);
expect("…for the cashier too", !(await shopWorks(lapseCashier)));
const lapsedStatus = await statusOf(lapseOwner);
expect(
  "…and the shop is told it is paused for an overdue payment, and how to pay",
  lapsedStatus.shop_status === "paused" && lapsedStatus.lapsed === true &&
    /overdue/.test(lapsedStatus.paused_reason) && lapsedStatus.pay_code === graceStatus.pay_code,
  JSON.stringify(lapsedStatus),
);
const sum2 = (await as(provider, () => q("select public.admin_billing_summary() s"))).rows[0].s;
expect("the admin's tiles count shops paused for not paying", sum2.unpaid_paused === 1 && sum2.grace_days === 14, JSON.stringify(sum2));
expect("nothing was changed in the shop itself", (await q("select status from public.shops where id = $1", [lapseShop])).rows[0].status === "active");

const paysBefore = (await as(lapseOwner, () => q("select public.my_payments() p"))).rows[0].p;
const rBack = await pay(lapseShop, "months", 1, 1000);
expect("recording a payment brings it straight back", await shopWorks(lapseOwner) && await shopWorks(lapseCashier));
expect("…for a month from the day paid", rBack.covers_until === (await addMonthsSql(today, 1)), JSON.stringify(rBack));
const mine = (await as(lapseOwner, () => q("select public.my_payments() p"))).rows[0].p;
expect("the owner sees their payment history", paysBefore.length === 0 && mine.length === 1 && mine[0].months === 1, JSON.stringify(mine));
const cashierPays = (await as(lapseCashier, () => q("select public.my_payments() p"))).rows[0].p;
expect("…a cashier does not", cashierPays.length === 0);
const otherPays = (await as(ownerB, () => q("select public.my_payments() p"))).rows[0].p;
expect("…nor does another shop", !otherPays.some((p) => p.id === mine[0].id));

await setEnd(lapseShop, "subscription", "active", await plusDays(-15));
const paidWhilePaused = (await as(lapseOwner, () => q("select public.my_payments() p"))).rows[0].p;
expect("a paused owner can still see what they paid", paidWhilePaused.length === 1);

await setEnd(lapseShop, "subscription", "trialing", await plusDays(-15));
expect("a trial that ended long ago pauses too", /trial has ended/.test((await statusOf(lapseOwner)).paused_reason ?? ""));
await setEnd(lapseShop, "outright", "active", await plusDays(-15));
expect("…and unpaid maintenance", /maintenance/.test((await statusOf(lapseOwner)).paused_reason ?? ""));
await setEnd(lapseShop, "free", "active", await plusDays(-400));
expect("a free (complimentary) shop never pauses for payment", await shopWorks(lapseOwner));
await setEnd(lapseShop, "subscription", "cancelled", await plusDays(-400));
expect("…nor does a cancelled subscription (the provider pauses those by hand)", await shopWorks(lapseOwner));

await setEnd(lapseShop, "subscription", "active", await plusDays(-15));
await as(provider, () => q("select public.admin_set_shop_status($1, 'paused', 'Moved away')", [lapseShop]));
const both = await statusOf(lapseOwner);
expect("a pause by hand keeps its own reason", both.paused_reason === "Moved away" && both.lapsed === false, JSON.stringify(both));
await as(provider, () => q("select public.admin_set_shop_status($1, 'active', null)", [lapseShop]));
expect("…and lifting it still leaves the unpaid pause", !(await shopWorks(lapseOwner)));
expect(
  "the pay code is the same in SQL and in the app",
  (await q("select public.shop_pay_code($1) c", [lapseShop])).rows[0].c === "DL" + lapseShop.replace(/-/g, "").slice(0, 6).toUpperCase(),
);

// =========================================================================
// 10. M-Pesa payments record themselves (0029)
// =========================================================================
// The payment server reaches the database with the SERVICE key: Supabase runs
// its calls as service_role, with role "service_role" in the token's claims.
async function asServer(fn) {
  await q("reset role");
  await q("update auth._ctx set uid = null");
  await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
  await q("set role service_role");
  try {
    return await fn();
  } finally {
    await q("reset role");
    await q(`select set_config('request.jwt.claims', '', false)`);
  }
}
const server = (sql, params) => asServer(() => q(sql, params)).then((r) => r.rows[0]);
const payCodeOf = async (shop) => (await q("select public.shop_pay_code($1) c", [shop])).rows[0].c;
const paymentsOf = async (shop) => Number((await q("select count(*) n from public.subscription_payments where shop_id = $1", [shop])).rows[0].n);

for (const [fn, sql] of [
  ["pay_stk_start", `select public.pay_stk_start('${lapseOwner}', 'months', 1, '254712345678')`],
  ["pay_stk_result", "select public.pay_stk_result('x', 0, 'ok', 'QX', 1, null, null)"],
  ["pay_c2b", `select public.pay_c2b('QFAKE1', 1000, 'DL000000', null, null, null, null)`],
  ["apply_payment", `select public.apply_payment('${lapseShop}', 'months', 12, 1, 'mpesa', 'FREE', null, null, null)`],
]) {
  const tryIt = await refused(() => as(lapseOwner, () => q(sql)));
  expect(`${fn}: a shop owner cannot call it`, /permission denied/.test(tryIt ?? ""), tryIt);
}
const anonNoClaims = await refused(() => q("select public.pay_c2b('QFAKE2', 1000, 'DL000000', null, null, null, null)"));
expect("…and without the service key's role it refuses even when it can be called", /payment server/.test(anonNoClaims ?? ""), anonNoClaims);

// The Pay button: 6 months, while the shop is paused for not paying.
expect("(the shop starts paused for not paying)", !(await shopWorks(lapseOwner)));
const notOwner = await refused(() => server("select public.pay_stk_start($1, 'months', 6, '254712345678') r", [lapseCashier]));
expect("only the owner can start a payment", /owner/.test(notOwner ?? ""), notOwner);
const badPhone = await refused(() => server("select public.pay_stk_start($1, 'months', 6, '0712345678') r", [lapseOwner]));
expect("the phone must be 2547… or 2541…", /\+254/.test(badPhone ?? ""), badPhone);
const notForSale = await refused(() => server("select public.pay_stk_start($1, 'maintenance', null, '254712345678') r", [lapseOwner]));
expect("a subscription shop cannot pay maintenance", /not something/.test(notForSale ?? ""), notForSale);
const start = (await server("select public.pay_stk_start($1, 'months', 6, '254712345678') r", [lapseOwner])).r;
expect("the database sets the price: 6 months is the price of 5", Number(start.amount) === 5000 && start.pay_code === (await payCodeOf(lapseShop)), JSON.stringify(start));
const again = await refused(() => server("select public.pay_stk_start($1, 'months', 1, '254712345678') r", [lapseOwner]));
expect("one request at a time", /just sent/.test(again ?? ""), again);
await server("select public.pay_stk_sent($1, 'ws_CO_A') r", [start.id]);
const pend = (await as(lapseOwner, () => q("select public.my_pay_request($1) r", [start.id]))).rows[0].r;
expect("the owner's phone sees it waiting", pend?.status === "pending", JSON.stringify(pend));
expect("…nobody else sees it", (await as(ownerB, () => q("select public.my_pay_request($1) r", [start.id]))).rows[0].r === null);

const before6 = await paymentsOf(lapseShop);
const res = (await server("select public.pay_stk_result('ws_CO_A', 0, 'The service request is processed successfully.', 'qab1cd2ef3', 5000, '254712345678', '{}'::jsonb) r")).r;
expect("a successful PIN records the payment", res.status === "paid" && (await paymentsOf(lapseShop)) === before6 + 1, JSON.stringify(res));
expect("…and the shop opens again at once", await shopWorks(lapseOwner));
const done = (await as(lapseOwner, () => q("select public.my_pay_request($1) r", [start.id]))).rows[0].r;
expect("…the phone sees it paid, with the receipt and the new date", done.status === "paid" && done.receipt === "QAB1CD2EF3" && done.covers_until === (await addMonthsSql(today, 6)), JSON.stringify(done));
const dup = (await server("select public.pay_stk_result('ws_CO_A', 0, 'again', 'QAB1CD2EF3', 5000, null, null) r")).r;
expect("Safaricom saying it twice records it once", dup.duplicate === true && (await paymentsOf(lapseShop)) === before6 + 1, JSON.stringify(dup));
const recorded = (await q("select method, reference, kind, months from public.subscription_payments where reference = 'QAB1CD2EF3'")).rows[0];
expect("…as an M-Pesa payment for 6 months, with its receipt", recorded?.method === "mpesa" && recorded.months === 6, JSON.stringify(recorded));

// Cancelled on the phone.
const s2 = (await server("select public.pay_stk_start($1, 'months', 1, '254712345678') r", [lapseOwner])).r;
await server("select public.pay_stk_sent($1, 'ws_CO_B')", [s2.id]);
const cancelled = (await server("select public.pay_stk_result('ws_CO_B', 1032, 'Request cancelled by user', null, null, null, null) r")).r;
const cancelledSeen = (await as(lapseOwner, () => q("select public.my_pay_request($1) r", [s2.id]))).rows[0].r;
expect("a cancelled PIN records nothing, and says why", cancelled.status === "failed" && /cancelled/.test(cancelledSeen.result) && (await paymentsOf(lapseShop)) === before6 + 1, JSON.stringify(cancelledSeen));
const s3 = (await server("select public.pay_stk_start($1, 'months', 3, '254712345678') r", [lapseOwner])).r;
await server("select public.pay_stk_sent($1, 'ws_CO_C')", [s3.id]);
const short = (await server("select public.pay_stk_result('ws_CO_C', 0, 'ok', 'QSHORT1', 10, null, null) r")).r;
expect("paying less than asked is not recorded; it waits for the provider", short.status === "unmatched" && (await paymentsOf(lapseShop)) === before6 + 1, JSON.stringify(short));
const s4 = (await server("select public.pay_stk_start($1, 'months', 1, '254712345678') r", [lapseOwner])).r;
await server("select public.pay_stk_not_sent($1, 'Safaricom unreachable')", [s4.id]);
expect("a request Safaricom never took is marked failed", (await as(lapseOwner, () => q("select public.my_pay_request($1) r", [s4.id]))).rows[0].r.status === "failed");
const freeOwner = (await q("select id from public.users where shop_id = $1", [freeShop])).rows[0].id;
const freeStart = await refused(() => server("select public.pay_stk_start($1, 'months', 1, '254712345678') r", [freeOwner]));
expect("a free shop has nothing to pay", /not something/.test(freeStart ?? ""), freeStart);

// The Paybill notice.
const code = await payCodeOf(lapseShop);
const c1 = (await server(`select public.pay_c2b('QPB0000001', 3000, $1, '2547xxxxx678', 'JANE', '20261203101500', '{}'::jsonb) r`, [` ${code.toLowerCase()} `])).r;
expect("a Paybill payment with the pay code and a list price is recorded by itself", c1.status === "paid" && (await paymentsOf(lapseShop)) === before6 + 2, JSON.stringify(c1));
const c1row = (await q("select months, paid_on::text d from public.subscription_payments where reference = 'QPB0000001'")).rows[0];
expect("…the amount says what for (3000 = 3 months), dated when it was paid", c1row?.months === 3 && c1row.d === "2026-12-03", JSON.stringify(c1row));
const c1dup = (await server(`select public.pay_c2b('QPB0000001', 3000, $1, null, null, null, null) r`, [code])).r;
expect("…once, however often Safaricom says it", c1dup.duplicate === true && (await paymentsOf(lapseShop)) === before6 + 2);
const odd = (await server(`select public.pay_c2b('QPB0000002', 2500, $1, null, 'JANE', null, null) r`, [code])).r;
const nobody = (await server(`select public.pay_c2b('QPB0000003', 1000, 'DUKA ZETU', null, 'OTIENO', null, null) r`)).r;
expect("an odd amount, or an unknown account number, waits for the provider", odd.status === "unmatched" && nobody.status === "unmatched" && (await paymentsOf(lapseShop)) === before6 + 2);
const stkAfterC2b = (await server("select public.pay_stk_start($1, 'months', 1, '254712345678') r", [lapseOwner])).r;
await server("select public.pay_stk_sent($1, 'ws_CO_D')", [stkAfterC2b.id]);
const both2 = (await server("select public.pay_stk_result('ws_CO_D', 0, 'ok', 'QPB0000001', 1000, null, null) r")).r;
expect("a receipt already recorded from the Paybill is not recorded again", both2.status === "ignored" && (await paymentsOf(lapseShop)) === before6 + 2, JSON.stringify(both2));

// The provider sorts out what did not match.
const inbox = (await as(provider, () => q("select public.admin_mpesa_list() l"))).rows[0].l;
const waiting = inbox.filter((t) => t.status === "unmatched");
expect("the admin sees what is waiting, with the shop where it is known", waiting.length === 3 && waiting.some((t) => t.receipt === "QPB0000002" && t.shop_name === "Lapse Duka"), JSON.stringify(waiting.map((t) => [t.receipt, t.shop_name])));
const oddTx = waiting.find((t) => t.receipt === "QPB0000002").id;
await as(provider, () => q("select public.admin_mpesa_apply($1, $2, 'months', 1)", [oddTx, lapseShop]));
expect("…can apply one to a shop", (await paymentsOf(lapseShop)) === before6 + 3);
const twice = await refused(() => as(provider, () => q("select public.admin_mpesa_apply($1, $2, 'months', 1)", [oddTx, lapseShop])));
expect("…only once", /not waiting/.test(twice ?? ""), twice);
await as(provider, () => q("select public.admin_mpesa_ignore($1, 'Not for Duka Lite')", [waiting.find((t) => t.receipt === "QPB0000003").id]));
const stillWaiting = (await as(provider, () => q("select public.admin_mpesa_list() l"))).rows[0].l.filter((t) => t.status === "unmatched");
expect("…and set one aside", stillWaiting.length === 1 && stillWaiting[0].receipt === "QSHORT1", JSON.stringify(stillWaiting.map((t) => t.receipt)));
const ownerSorts = await refused(() => as(lapseOwner, () => q("select public.admin_mpesa_list()")));
expect("…which no shop can", /provider's admins/.test(ownerSorts ?? ""), ownerSorts);

// The Pay button shows once the provider switches it on.
expect("the Pay button starts off", (await statusOf(lapseOwner)).pay_stk === false);
await as(provider, () => q("select public.admin_set_setting('pay_stk', 'on')"));
expect("…and the provider switches it on", (await statusOf(lapseOwner)).pay_stk === true);
const trailNow = (await q("select action from public.platform_audit")).rows.map((r) => r.action);
expect("M-Pesa payments are in the provider's trail", trailNow.includes("payment_mpesa"));

console.log(failures ? `\n${failures} ADMIN CHECK(S) FAILED` : "\nALL ADMIN CHECKS PASSED");
process.exit(failures ? 1 : 0);
