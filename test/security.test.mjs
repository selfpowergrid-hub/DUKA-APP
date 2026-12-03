/**
 * Security audit of the database: who may call what, and what a cashier, a
 * removed cashier, a stranger and another shop can and cannot do.
 *
 * Like the tenancy audit, the structural half does not test a sample. It
 * enumerates every function and requires each one to be closed to signed-out
 * visitors, pinned to a search path if it runs with elevated rights, and —
 * if the app calls it — open to signed-in users. A function added without
 * thinking about this fails here on the day it is written.
 *
 * The harness gives auth.users the `email_confirmed_at` column a real
 * Supabase database has, so the confirmation triggers (0015, 0019) are
 * installed and exercised exactly as they are in production.
 *
 * Run: npm run test:security
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const MIGDIR = join(ROOT, "supabase", "migrations");
const MIGRATIONS = readdirSync(MIGDIR).filter((f) => f.endsWith(".sql")).sort();

let failures = 0;
const expect = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}'::jsonb
  );
  create table auth._ctx (uid uuid);
  insert into auth._ctx values (null);
  create function auth.uid() returns uuid language sql stable as $$
    select uid from auth._ctx limit 1; $$;
`);
// Supabase gives every new table, function and sequence in `public` to anon
// and authenticated BY DEFAULT. Without this the harness is stricter than
// production, and a hole that exists only because of those defaults — a
// column list silently overridden by a table-wide grant, as 0021 fixes —
// passes here and is wide open live. So: the same defaults, before any
// migration runs.
if (process.env.SECURITY_NO_SUPABASE_DEFAULTS !== "1") {
  await db.exec(`
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);
}
for (const f of MIGRATIONS) {
  await db.exec(
    readFileSync(join(MIGDIR, f), "utf8").replace(/create extension if not exists "pgcrypto";/, ""),
  );
}
await db.exec(`
  grant usage on schema auth to authenticated;
  grant select, update on auth._ctx to authenticated;
  grant execute on function auth.uid() to authenticated;
`);

const q = (s, p) => db.query(s, p);
/** Run `fn` as a signed-in user, under RLS, as the app would. */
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

// =========================================================================
// 1. Structural: every function, not a sample
// =========================================================================
const fns = (
  await q(`
    select p.proname, p.oid::regprocedure::text as sig, p.prosecdef as definer,
           coalesce(array_to_string(p.proconfig, ','), '') as cfg,
           t.typname = 'trigger' as is_trigger,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authd
      from pg_proc p join pg_type t on t.oid = p.prorettype
     where p.pronamespace = 'public'::regnamespace`)
).rows;

expect(
  "no function can be called by a signed-out visitor",
  fns.every((f) => !f.anon),
  fns.filter((f) => f.anon).map((f) => f.sig).join(", "),
);
expect(
  "every SECURITY DEFINER function pins its search path",
  fns.filter((f) => f.definer).every((f) => f.cfg.includes("search_path")),
  fns.filter((f) => f.definer && !f.cfg.includes("search_path")).map((f) => f.sig).join(", "),
);
expect(
  "the auto-confirm trigger (Supabase only) exists here, so it was audited too",
  fns.some((f) => f.proname === "auto_confirm_user"),
);

// Every RPC the app calls must be callable by a signed-in user — a lockdown
// that breaks the till is not security, it is an outage.
//
// The payment server (src/lib/server, src/app/api — 0029) is the exception:
// it calls with the SERVICE key, and its pay_* functions must be CLOSED to
// signed-in users. Those are collected apart and checked the other way.
const called = new Set();
const serverCalled = new Set();
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name)) {
      const server = /[\\/](lib[\\/]server|app[\\/]api)[\\/]/.test(p);
      for (const m of readFileSync(p, "utf8").matchAll(/\.rpc\(\s*"([a-z0-9_]+)"/g)) {
        if (server && m[1].startsWith("pay_")) serverCalled.add(m[1]);
        else called.add(m[1]);
      }
    }
  }
};
walk(join(ROOT, "src"));
const serverOpen = [...serverCalled].filter((n) => fns.some((f) => f.proname === n && f.authd));
expect(
  `the payment server's ${serverCalled.size} functions are closed to signed-in users`,
  serverCalled.size >= 5 && serverOpen.length === 0,
  serverOpen.join(", "),
);
const notCallable = [...called].filter((n) => !fns.some((f) => f.proname === n && f.authd));
expect(
  `all ${called.size} RPCs the app calls are open to signed-in users`,
  called.size > 10 && notCallable.length === 0,
  notCallable.join(", "),
);

const INTERNAL = ["seed_default_units", "recompute_product_quantity", "join_invited_shop", "write_activity",
  "admin_audit", "require_platform_admin",
  "require_payment_server", "apply_payment", "pay_price", "pay_match",
  "handle_new_user", "handle_user_confirmed", "auto_confirm_user", "check_sale"];
const leaked = fns.filter((f) => INTERNAL.includes(f.proname) && f.authd);
expect(
  "internal helpers cannot be called by any client",
  leaked.length === 0,
  leaked.map((f) => f.sig).join(", "),
);
expect(
  "no trigger function is callable directly",
  fns.filter((f) => f.is_trigger).every((f) => !f.authd),
);

// =========================================================================
// 2. Two shops, an owner and a cashier in the first
// =========================================================================
const signUp = async (email, meta = {}) =>
  (
    await q(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [
      email,
      JSON.stringify(meta),
    ])
  ).rows[0].id;
const confirm = (id) => q("update auth.users set email_confirmed_at = now() where id = $1", [id]);
const profile = async (id) =>
  (await q("select shop_id, role, is_active from public.users where id = $1", [id])).rows[0];

const owner = await signUp("owner@a.ke", { shop_name: "Duka A", full_name: "Achieng" });
const shopA = (await profile(owner)).shop_id;
expect("an owner's own sign-up is confirmed and lands in a new shop at once", (await profile(owner))?.role === "owner");

const ownerB = await signUp("owner@b.ke", { shop_name: "Duka B" });
const shopB = (await profile(ownerB)).shop_id;

// -------------------------------------------------------------------------
// Invited staff must prove the address (0019)
// -------------------------------------------------------------------------
expect(
  "owner invites a cashier",
  (await as(owner, () => q("select public.create_attendant('kamau@a.ke', 'Kamau') as r"))).rows[0].r ===
    "invited",
);
const squatter = await signUp("kamau@a.ke", { full_name: "Not Kamau" });
expect("signing up with an invited address does NOT join the shop yet", !(await profile(squatter)));
expect(
  "…and that account is not confirmed on its behalf",
  (await q("select email_confirmed_at from auth.users where id=$1", [squatter])).rows[0]
    .email_confirmed_at === null,
);
expect(
  "…it sees nothing at all",
  (await as(squatter, () => q("select count(*)::int as n from public.sales"))).rows[0].n === 0 &&
    (await as(squatter, () => q("select count(*)::int as n from public.products"))).rows[0].n === 0,
);
const roster1 = (await as(owner, () => q("select * from public.get_shop_staff()"))).rows;
expect(
  "the owner's roster shows the invite as awaiting confirmation",
  roster1.some((s) => s.email === "kamau@a.ke" && s.status === "awaiting_confirmation"),
);
await confirm(squatter);
const att = squatter; // whoever opened the link in kamau@a.ke's inbox IS Kamau
expect(
  "opening the confirmation link joins the shop as a cashier",
  (await profile(att))?.role === "attendant" && (await profile(att)).shop_id === shopA,
);
expect(
  "…and uses up the invite",
  (await q("select count(*)::int as n from public.pending_invites where email='kamau@a.ke'")).rows[0].n === 0,
);

await as(owner, () => q("select public.create_attendant('gone@a.ke')"));
const late = await signUp("gone@a.ke");
await as(owner, () => q("select public.revoke_invite('gone@a.ke')"));
await confirm(late);
expect("an invite revoked before confirmation joins nothing", !(await profile(late)));

// -------------------------------------------------------------------------
// Invites cannot be redirected between shops
// -------------------------------------------------------------------------
await as(owner, () => q("select public.create_attendant('wanjiku@a.ke')"));
const hijack = await refused(() => as(ownerB, () => q("select public.create_attendant('wanjiku@a.ke')")));
expect("another shop cannot take over a pending invite", /another shop/i.test(hijack ?? ""), hijack);
expect(
  "…and the invite still points at the shop that sent it",
  (await q("select shop_id from public.pending_invites where email='wanjiku@a.ke'")).rows[0].shop_id === shopA,
);
const poach = await refused(() => as(ownerB, () => q("select public.create_attendant('kamau@a.ke')")));
expect("another shop cannot invite someone already working elsewhere", /another shop/i.test(poach ?? ""), poach);
const junk = await refused(() => as(owner, () => q("select public.create_attendant('not-an-email')")));
expect("a malformed email is refused", /valid email/i.test(junk ?? ""), junk);

// -------------------------------------------------------------------------
// Internal helpers really are closed
// -------------------------------------------------------------------------
const seed = await refused(() => as(owner, () => q("select public.seed_default_units($1)", [shopB])));
expect("a user cannot add rows to another shop through seed_default_units", /permission denied/i.test(seed ?? ""), seed);
const join_ = await refused(() =>
  as(att, () => q("select public.join_invited_shop($1, 'wanjiku@a.ke', '{}'::jsonb)", [att])),
);
expect("nobody can call join_invited_shop to slip into a shop", /permission denied/i.test(join_ ?? ""), join_);

// =========================================================================
// 3. What a cashier cannot do
// =========================================================================
const PRODUCT = "00000000-0000-4000-8000-0000000000a1";
const PORTIONED = "00000000-0000-4000-8000-0000000000a2";
await q(
  `insert into public.products (id, shop_id, name, unit, buying_price, selling_price)
   values ($1, $3, 'Unga', 'packet', 150, 200), ($2, $3, 'Mafuta', 'litre', 200, 260)`,
  [PRODUCT, PORTIONED, shopA],
);
await q(
  `insert into public.product_portions (id, shop_id, product_id, name, factor, price)
   values (gen_random_uuid(), $1, $2, '½ litre', 0.5, 140)`,
  [shopA, PORTIONED],
);
await q(
  `insert into public.stock_movements (id, shop_id, product_id, user_id, delta, reason, buying_price, created_at)
   values (gen_random_uuid(), $1, $2, $4, 100, 'restock', 150, now()),
          (gen_random_uuid(), $1, $3, $4, 100, 'restock', 200, now())`,
  [shopA, PRODUCT, PORTIONED, owner],
);

const roleChange = await refused(() => as(att, () => q("update public.users set role = 'owner' where id = $1", [att])));
expect("a cashier cannot make themselves owner", /permission denied/i.test(roleChange ?? ""), roleChange);
const activeChange = await refused(() =>
  as(att, () => q("update public.users set shop_id = $2 where id = $1", [att, shopB])),
);
expect("a cashier cannot move themselves to another shop", /permission denied/i.test(activeChange ?? ""), activeChange);
const priceRows = await as(att, async () => {
  try {
    return (await q("update public.products set selling_price = 1 where id = $1 returning id", [PRODUCT])).rows.length;
  } catch {
    return 0;
  }
});
expect(
  "a cashier cannot change a price",
  priceRows === 0 && Number((await q("select selling_price from public.products where id=$1", [PRODUCT])).rows[0].selling_price) === 200,
);

// Owner-only RPCs, called by a cashier. Each must refuse BECAUSE it is
// owner-only — not because the arguments were rubbish.
const OWNER_ONLY = {
  create_attendant: "select public.create_attendant('x@a.ke')",
  get_shop_staff: "select * from public.get_shop_staff()",
  remove_attendant: `select public.remove_attendant('${owner}')`,
  revoke_invite: "select public.revoke_invite('wanjiku@a.ke')",
  review_sale_flags: `select public.review_sale_flags(gen_random_uuid())`,
};
for (const [name, sql] of Object.entries(OWNER_ONLY)) {
  const msg = await refused(() => as(att, () => q(sql)));
  expect(`a cashier cannot ${name}`, /owner/i.test(msg ?? ""), msg ?? "it was allowed");
}

// =========================================================================
// 4. Every sale checked
// =========================================================================
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
async function sell(who, lines, total, mpesa = null) {
  const saleId = id();
  const now = new Date().toISOString();
  const items = lines.map((l) => ({
    id: id(),
    product_id: l.product,
    product_name: "x",
    unit_price: l.price,
    quantity: l.qty,
    line_total: l.line ?? Math.round(l.price * l.qty * 100) / 100,
    portion_name: l.portion ?? null,
    portion_factor: l.portion ? 0.5 : null,
    base_quantity: l.portion ? l.qty * 0.5 : l.qty,
  }));
  const sum = total ?? Math.round(items.reduce((t, i) => t + i.line_total, 0) * 100) / 100;
  const moves = lines.map((l, k) => ({
    id: id(),
    product_id: l.product,
    delta: -(items[k].base_quantity),
    created_at: now,
  }));
  await as(who, () =>
    q("select public.sync_sale($1::jsonb, $2::jsonb, $3::jsonb)", [
      JSON.stringify({
        id: saleId,
        total: sum,
        payment_method: mpesa === null ? "cash" : "mpesa",
        amount_tendered: mpesa === null ? sum + 100 : null,
        mpesa_code: mpesa,
        business_date: now.slice(0, 10),
        created_at: now,
      }),
      JSON.stringify(items),
      JSON.stringify(moves),
    ]),
  );
  return saleId;
}
const flagsOf = async (saleId) =>
  (await q("select kind, expected, actual from public.sale_flags where sale_id = $1 order by kind", [saleId])).rows;

const honest = await sell(att, [
  { product: PRODUCT, price: 200, qty: 2 },
  { product: PORTIONED, price: 140, qty: 3, portion: "½ litre" },
]);
expect("an honest sale, with a portion at its own price, raises nothing", (await flagsOf(honest)).length === 0);

const cheap = await sell(att, [{ product: PRODUCT, price: 120, qty: 1 }]);
const cheapFlags = await flagsOf(cheap);
expect(
  "a line below the list price is noted for the owner",
  cheapFlags.length === 1 && cheapFlags[0].kind === "below_list_price" &&
    Number(cheapFlags[0].expected) === 200 && Number(cheapFlags[0].actual) === 120,
  JSON.stringify(cheapFlags),
);
expect(
  "…and the sale itself is kept, not refused",
  (await q("select count(*)::int as n from public.sales where id=$1", [cheap])).rows[0].n === 1,
);

const badLine = await sell(att, [{ product: PRODUCT, price: 200, qty: 3, line: 400 }]);
expect(
  "a line that is not price × quantity is noted",
  (await flagsOf(badLine)).some((f) => f.kind === "line_total_mismatch" && Number(f.expected) === 600),
);
const badTotal = await sell(att, [{ product: PRODUCT, price: 200, qty: 1 }], 150);
expect(
  "a total that is not the sum of its lines is noted",
  (await flagsOf(badTotal)).some((f) => f.kind === "total_mismatch" && Number(f.expected) === 200),
);
const halfCent = await sell(att, [{ product: PORTIONED, price: 260, qty: 0.005, line: 1.3 }]);
expect("a half-cent rounded the other way is not noise", (await flagsOf(halfCent)).length === 0);

// Re-sending the same sale (the sync engine retries) must not duplicate notes.
const before = (await q("select count(*)::int as n from public.sale_flags")).rows[0].n;
await as(att, () =>
  q("select public.sync_sale($1::jsonb, '[]'::jsonb, '[]'::jsonb)", [
    JSON.stringify({ id: cheap, total: 120, payment_method: "cash", amount_tendered: 200,
      business_date: new Date().toISOString().slice(0, 10), created_at: new Date().toISOString() }),
  ]),
);
expect("a retried sale is not noted twice", (await q("select count(*)::int as n from public.sale_flags")).rows[0].n === before);

expect(
  "a cashier cannot see the notes",
  (await as(att, () => q("select count(*)::int as n from public.sale_flags"))).rows[0].n === 0,
);
expect(
  "another shop cannot see them",
  (await as(ownerB, () => q("select count(*)::int as n from public.sale_flags"))).rows[0].n === 0,
);
expect(
  "the owner sees every one",
  (await as(owner, () => q("select count(*)::int as n from public.sale_flags"))).rows[0].n === before,
);
const writeFlag = await refused(() =>
  as(att, () => q("insert into public.sale_flags (shop_id, sale_id, kind) values ($1, $2, 'total_mismatch')", [shopA, honest])),
);
expect("nobody can write a note by hand", /permission denied|row-level security/i.test(writeFlag ?? ""), writeFlag);
expect(
  "another shop's owner cannot clear them",
  (await as(ownerB, () => q("select public.review_sale_flags($1) as n", [cheap]))).rows[0].n === 0,
);
expect(
  "the owner marks a sale as checked",
  (await as(owner, () => q("select public.review_sale_flags($1) as n", [cheap]))).rows[0].n === 1 &&
    (await q("select reviewed_by from public.sale_flags where sale_id=$1", [cheap])).rows[0].reviewed_by === owner,
);

// =========================================================================
// 5. Removing a cashier who has sold things
// =========================================================================
const attSales = (await q("select count(*)::int as n from public.sales where user_id=$1", [att])).rows[0].n;
const removeMsg = await refused(() => as(owner, () => q("select public.remove_attendant($1)", [att])));
expect("a cashier with sales on record can be removed (this used to fail)", removeMsg === null, removeMsg);
expect("…their sales are all still there", (await q("select count(*)::int as n from public.sales where user_id=$1", [att])).rows[0].n === attSales);
expect(
  "…and they lose access at once, whatever their phone still holds",
  (await as(att, () => q("select count(*)::int as n from public.sales"))).rows[0].n === 0 &&
    (await as(att, () => q("select public.current_shop_id() as s"))).rows[0].s === null,
);
const afterRemoval = await refused(() => sell(att, [{ product: PRODUCT, price: 200, qty: 1 }]));
expect("…and cannot record anything more", /no shop/i.test(afterRemoval ?? ""), afterRemoval);
expect(
  "…and drop off the roster",
  !(await as(owner, () => q("select * from public.get_shop_staff()"))).rows.some((s) => s.user_id === att),
);
// 0021: the row rule lets a user update their own row; only the column grant
// and the guard stand between that and changing who they are.
const backOn = await refused(() =>
  as(att, () => q("update public.users set is_active = true where id = $1", [att])),
);
expect(
  "a removed cashier cannot switch themselves back on",
  backOn !== null && (await profile(att)).is_active === false,
  backOn,
);
const selfRemove = await refused(() => as(owner, () => q("select public.remove_attendant($1)", [owner])));
expect("the owner cannot remove themselves", /owner/i.test(selfRemove ?? ""), selfRemove);
const crossRemove = await refused(() => as(ownerB, () => q("select public.remove_attendant($1)", [owner])));
expect("another shop cannot remove anyone here", /not found/i.test(crossRemove ?? ""), crossRemove);

expect(
  "adding them again reinstates the same account",
  (await as(owner, () => q("select public.create_attendant('kamau@a.ke') as r"))).rows[0].r === "reinstated" &&
    (await profile(att)).is_active === true &&
    (await as(att, () => q("select count(*)::int as n from public.sales"))).rows[0].n === attSales,
);

// =========================================================================
// 5b. What only the ledger or the owner's functions may change (0021)
// =========================================================================
const qtyBefore = Number((await q("select quantity from public.products where id=$1", [PRODUCT])).rows[0].quantity);
// Refused outright where the column grant holds; quietly ignored by the
// guard where Supabase's table-wide grant would otherwise let it through.
const typed = await refused(() =>
  as(owner, () => q("update public.products set quantity = 9999 where id = $1", [PRODUCT])),
);
const afterEdit = Number((await q("select quantity from public.products where id=$1", [PRODUCT])).rows[0].quantity);
expect(
  "an owner cannot type a stock quantity — only the ledger moves it",
  afterEdit === qtyBefore,
  typed ?? `ignored; still ${afterEdit}`,
);

const expenseId = id();
await as(owner, () =>
  q("select public.sync_expense($1::jsonb)", [
    JSON.stringify({ id: expenseId, category: "rent", amount: 5000, paid_from: "till_cash",
      business_date: new Date().toISOString().slice(0, 10),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  ]),
);
const rewrite = await refused(() =>
  as(owner, () => q("update public.expenses set amount = 1 where id = $1", [expenseId])),
);
expect(
  "an expense cannot be rewritten after the fact, even by the owner — only voided",
  /permission denied/i.test(rewrite ?? "") &&
    Number((await q("select amount from public.expenses where id=$1", [expenseId])).rows[0].amount) === 5000,
  rewrite,
);

const anonTables = (
  await q(`select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
              and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
                or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))`)
).rows.map((r) => r.relname);
expect("a signed-out visitor holds no privilege on any table", anonTables.length === 0, anonTables.join(", "));

// =========================================================================
// 5c. The phone number on an account (0022)
// =========================================================================
const withPhone = await signUp("phone@c.ke", { shop_name: "Duka C", phone: "+254712345678" });
expect(
  "the phone typed at sign-up lands on the account, as +254 and nine digits",
  (await q("select phone from public.users where id=$1", [withPhone])).rows[0]?.phone === "+254712345678",
);
const badPhone = await signUp("badphone@c.ke", { shop_name: "Duka D", phone: "0712 345 678" });
expect(
  "a malformed number from sign-up is dropped, never allowed to fail the sign-up",
  (await profile(badPhone))?.role === "owner" &&
    (await q("select phone from public.users where id=$1", [badPhone])).rows[0].phone === null,
);
const ownPhone = await refused(() =>
  as(withPhone, () => q("update public.users set phone = '+254798765432' where id = $1", [withPhone])),
);
expect(
  "a user can change their own number",
  ownPhone === null &&
    (await q("select phone from public.users where id=$1", [withPhone])).rows[0].phone === "+254798765432",
  ownPhone,
);
const otherPhone = await as(withPhone, () =>
  q("update public.users set phone = '+254700000000' where id = $1 returning id", [owner]),
);
expect(
  "…but not anyone else's",
  otherPhone.rows.length === 0 &&
    (await q("select phone from public.users where id=$1", [owner])).rows[0].phone === null,
);
for (const bad of ["0712345678", "+25471234567", "+255712345678", "+2540712345678"]) {
  const msg = await refused(() =>
    as(withPhone, () => q("update public.users set phone = $2 where id = $1", [withPhone, bad])),
  );
  expect(`the database refuses "${bad}"`, /users_phone_format/.test(msg ?? ""), msg ?? "accepted");
}

// =========================================================================
// 6. Photos are photos
// =========================================================================
const photo = (data) =>
  as(owner, () =>
    q("select public.sync_product_image($1::jsonb)", [
      JSON.stringify({ product_id: PRODUCT, data, width: 1, height: 1, bytes: 1,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    ]),
  );
const svg = await refused(() =>
  photo("data:image/svg+xml;base64," + Buffer.from("<svg onload='alert(1)'/>".padEnd(64)).toString("base64")),
);
expect("an SVG 'photo' is refused", /product_images_data_type/i.test(svg ?? ""), svg);
const webp = await refused(() => photo("data:image/webp;base64," + "A".repeat(64)));
expect("a WebP photo is accepted", webp === null, webp);

// =========================================================================
// 7. A repeated M-Pesa code (0020)
// =========================================================================
const firstPay = await sell(owner, [{ product: PRODUCT, price: 200, qty: 1 }], undefined, "QWE123ABCD");
expect(
  "the first sale with an M-Pesa code is not noted",
  !(await flagsOf(firstPay)).some((f) => f.kind === "duplicate_mpesa_code"),
);
const secondPay = await sell(owner, [{ product: PRODUCT, price: 200, qty: 2 }], undefined, " qwe123abcd ");
const dup = (
  await q("select related_sale_id from public.sale_flags where sale_id=$1 and kind='duplicate_mpesa_code'", [secondPay])
).rows;
expect(
  "the same code on a second sale is noted, pointing at the first (case and spaces ignored)",
  dup.length === 1 && dup[0].related_sale_id === firstPay,
  JSON.stringify(dup),
);
const otherPay = await sell(owner, [{ product: PRODUCT, price: 200, qty: 1 }], undefined, "ZXC987LKJH");
expect("a different code is not noted", (await flagsOf(otherPay)).length === 0);
const shopBProduct = "00000000-0000-4000-8000-0000000000b1";
await q(
  `insert into public.products (id, shop_id, name, unit, buying_price, selling_price) values ($1, $2, 'Sukari', 'kg', 100, 150)`,
  [shopBProduct, shopB],
);
await q(
  `insert into public.stock_movements (id, shop_id, product_id, user_id, delta, reason, buying_price, created_at)
   values (gen_random_uuid(), $1, $2, $3, 10, 'restock', 100, now())`,
  [shopB, shopBProduct, ownerB],
);
const elsewhere = await sell(ownerB, [{ product: shopBProduct, price: 150, qty: 1 }], undefined, "QWE123ABCD");
expect("the same code in ANOTHER shop is not this shop's business", (await flagsOf(elsewhere)).length === 0);

// =========================================================================
// 8. The activity log (0020)
// =========================================================================
const log = async (action, where = "") =>
  (await q(`select * from public.activity_log where action = $1 ${where} order by at`, [action])).rows;

await as(owner, () => q("update public.products set selling_price = 220 where id = $1", [PRODUCT]));
const priceLog = (await log("product_changed")).filter(
  (e) => e.entity_id === PRODUCT && JSON.stringify(e.detail.changes?.selling_price?.map(Number)) === "[200,220]",
);
expect(
  "an owner's price change is logged with the old and new price, and who made it",
  priceLog.length === 1 && priceLog[0].actor_id === owner,
  JSON.stringify(priceLog.map((e) => e.detail)),
);
const before2 = (await log("product_changed")).length;
await q(
  `insert into public.stock_movements (id, shop_id, product_id, user_id, delta, reason, buying_price, created_at)
   values (gen_random_uuid(), $1, $2, $3, 50, 'restock', 190, now())`,
  [shopA, PRODUCT, owner],
);
const avgCost = Number((await q("select buying_price from public.products where id=$1", [PRODUCT])).rows[0].buying_price);
expect(
  "a delivery moving the average cost is NOT logged as a price change (it is arithmetic, and in the stock ledger)",
  avgCost !== 150 && (await log("product_changed")).length === before2,
  `cost now ${avgCost}`,
);
await sell(owner, [{ product: PRODUCT, price: 220, qty: 1 }]);
expect("a sale changes no product in the log", (await log("product_changed")).length === before2);

await as(owner, () =>
  q("update public.product_portions set price = 130 where product_id = $1", [PORTIONED]),
);
const portionLog = await log("portion_changed");
expect(
  "a measure's price change is logged",
  portionLog.length === 1 && JSON.stringify(portionLog[0].detail.price.map(Number)) === "[140,130]",
  JSON.stringify(portionLog.map((e) => e.detail)),
);

const emailsFor = async (action) => (await log(action)).map((e) => e.detail.email);
expect("invitations are logged", (await emailsFor("staff_invited")).includes("kamau@a.ke"));
expect("a revoked invitation is logged", (await emailsFor("invite_revoked")).includes("gone@a.ke"));
expect(
  "an invitation that was USED is not logged as revoked",
  !(await emailsFor("invite_revoked")).includes("kamau@a.ke"),
);
expect("joining is logged", (await emailsFor("staff_joined")).includes("kamau@a.ke"));
expect(
  "removal is logged, as the owner",
  (await log("staff_removed")).some((e) => e.entity_id === att && e.actor_id === owner),
);
expect("reinstating is logged", (await log("staff_reinstated")).some((e) => e.entity_id === att));

// The live database still signs staff up with 0015's trigger, which deletes the
// invite BEFORE adding the user. The revoked-or-used check must hold for that
// order too.
await as(owner, () => q("select public.create_attendant('legacy@a.ke')"));
await q("alter table auth.users disable trigger all");
const legacy = (await q("insert into auth.users (email) values ('legacy@a.ke') returning id")).rows[0].id;
await q("alter table auth.users enable trigger all");
await db.transaction(async (tx) => {
  await tx.query("delete from public.pending_invites where email = 'legacy@a.ke'");
  await tx.query(
    "insert into public.users (id, shop_id, role, full_name, email) values ($1, $2, 'attendant', 'Legacy', 'legacy@a.ke')",
    [legacy, shopA],
  );
});
expect(
  "with 0015's order (invite deleted first), a used invite is still not called revoked",
  !(await emailsFor("invite_revoked")).includes("legacy@a.ke") &&
    (await emailsFor("staff_joined")).includes("legacy@a.ke"),
);

// The phone's own record of giving up on unsent work.
const discardId = "00000000-0000-4000-8000-00000000d15c";
const discard = () =>
  as(att, () =>
    q("select public.log_event($1::jsonb)", [
      JSON.stringify({
        id: discardId,
        action: "unsent_discarded",
        entity_id: "00000000-0000-4000-8000-00000000aaaa",
        detail: { kind: "sale", summary: "Sale of KES 500 (cash)", amount: 500, error: "x".repeat(2000), happened_at: new Date().toISOString(), evil: "ignored" },
      }),
    ]),
  );
await discard();
await discard();
const discards = await log("unsent_discarded");
expect(
  "a cashier giving up on an unsent sale is logged, as them, once however often the phone retries",
  discards.length === 1 && discards[0].actor_id === att && discards[0].detail.summary === "Sale of KES 500 (cash)",
);
expect(
  "…keeping only known fields, cut short",
  !("evil" in discards[0].detail) && discards[0].detail.error.length === 300,
);
const forged = await refused(() =>
  as(att, () =>
    q("select public.log_event($1::jsonb)", [JSON.stringify({ id: id(), action: "staff_removed", detail: {} })]),
  ),
);
expect("a device cannot write any other kind of entry", /cannot be recorded/i.test(forged ?? ""), forged);

const total = (await q("select count(*)::int as n from public.activity_log where shop_id=$1", [shopA])).rows[0].n;
expect(
  "the owner reads their shop's log",
  (await as(owner, () => q("select count(*)::int as n from public.activity_log"))).rows[0].n === total && total > 5,
);
expect(
  "a cashier cannot read it",
  (await as(att, () => q("select count(*)::int as n from public.activity_log"))).rows[0].n === 0,
);
expect(
  "another shop cannot read it",
  (await as(ownerB, () => q("select count(*)::int as n from public.activity_log where shop_id = $1", [shopA]))).rows[0].n === 0,
);
for (const [what, sql] of [
  ["edit", "update public.activity_log set detail = '{}'::jsonb"],
  ["delete", "delete from public.activity_log"],
  ["add to", "insert into public.activity_log (shop_id, action) values ('" + shopA + "', 'staff_removed')"],
]) {
  const msg = await refused(() => as(owner, () => q(sql)));
  expect(`even the owner cannot ${what} the log`, /permission denied/i.test(msg ?? ""), msg ?? "allowed");
}
const superDelete = await refused(() => q("delete from public.activity_log"));
expect("…nor can the database's own administrator", /cannot be changed/i.test(superDelete ?? ""), superDelete);
const superTruncate = await refused(() => q("truncate public.activity_log"));
expect("…not even by truncating it", /cannot be changed/i.test(superTruncate ?? ""), superTruncate);

console.log(failures ? `\n${failures} SECURITY CHECK(S) FAILED` : "\nALL SECURITY CHECKS PASSED");
process.exit(failures ? 1 : 0);
