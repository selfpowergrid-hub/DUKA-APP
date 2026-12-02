/**
 * Attack test against the LIVE database — the pre-launch checklist's final test.
 *
 * Two test shops and a cashier, real sign-ins, real tokens, the real API.
 * Everything the pglite tests prove about the rules, proved again where it
 * counts: through Supabase's own REST layer, as an attacker would reach it.
 *
 *   1. Signed out: every table and every function, read and write.
 *   2. Shop B against shop A: read, write, update, delete and call functions
 *      on A's records by id.
 *   3. A's cashier against A's owner-only data and actions, and against their
 *      own role.
 *   4. A forged token.
 *   5. A removed cashier, still holding a valid token.
 *
 * It WRITES TO PRODUCTION: three shops ("ZZ Security Test A/B/C") and four
 * test accounts, which persist between runs and are reused. Delete them afterwards
 * from Supabase -> Authentication -> Users if you wish (they are listed at the
 * end). Refuses to run unless told it may:
 *
 *   LIVE_ATTACK_TEST=yes node test/live-attack.check.mjs
 *
 * Passwords for the test accounts are kept outside the repository, in
 * LIVE_TEST_SECRETS (default: the OS temp folder).
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";

if (process.env.LIVE_ATTACK_TEST !== "yes") {
  console.error("This writes test shops to the LIVE database. Run with LIVE_ATTACK_TEST=yes.");
  process.exit(2);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.local"), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
);
const URL = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const DOMAIN = process.env.LIVE_TEST_DOMAIN ?? "example.com";
const SECRETS = process.env.LIVE_TEST_SECRETS ?? join(tmpdir(), "duka-live-attack-test.json");

let failures = 0;
const findings = [];
const expect = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};
const note = (text) => {
  findings.push(text);
  console.log(`NOTE  ${text}`);
};

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
async function call(token, method, path, body, extra = {}) {
  const res = await fetch(`${URL}${path}`, {
    method,
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}
const rest = (t, m, p, b) => call(t, m, `/rest/v1/${p}`, b);
const rpc = (t, fn, args) => call(t, "POST", `/rest/v1/rpc/${fn}`, args);
const ok = (r) => r.status >= 200 && r.status < 300;
const rows = (r) => (ok(r) && Array.isArray(r.json) ? r.json.length : 0);
const msg = (r) => (r.json && typeof r.json === "object" ? (r.json.message ?? r.json.msg ?? JSON.stringify(r.json)) : String(r.json));
/** Refused, or allowed but touched nothing. */
const blocked = (r) => !ok(r) || rows(r) === 0;

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
const secrets = existsSync(SECRETS)
  ? JSON.parse(readFileSync(SECRETS, "utf8"))
  : {
      password: randomBytes(18).toString("base64url"),
      ownerA: `zz-sectest-owner-a@${DOMAIN}`,
      ownerB: `zz-sectest-owner-b@${DOMAIN}`,
      cashierA: `zz-sectest-cashier-a@${DOMAIN}`,
      productA: randomUUID(),
    };
writeFileSync(SECRETS, JSON.stringify(secrets, null, 2));

async function signIn(email) {
  const r = await call(ANON, "POST", "/auth/v1/token?grant_type=password", { email, password: secrets.password });
  return ok(r) ? { token: r.json.access_token, id: r.json.user.id } : null;
}
async function account(email, meta) {
  const existing = await signIn(email);
  if (existing) return existing;
  const r = await call(ANON, "POST", "/auth/v1/signup", { email, password: secrets.password, data: meta });
  if (!ok(r)) throw new Error(`sign-up of ${email} failed: ${r.status} ${msg(r)}`);
  const s = await signIn(email);
  if (!s) throw new Error(`${email} was created but cannot sign in (is "Confirm email" on for owners?)`);
  return s;
}
const profile = async (who) => (await rest(who.token, "GET", `users?id=eq.${who.id}&select=shop_id,role,is_active`)).json?.[0];

// ---------------------------------------------------------------------------
// Every table and function, from the migrations themselves
// ---------------------------------------------------------------------------
const sql = readdirSync(join(ROOT, "supabase", "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(ROOT, "supabase", "migrations", f), "utf8"))
  .join("\n");
const TABLES = [...new Set([...sql.matchAll(/create table (?:if not exists )?public\.(\w+)/gi)].map((m) => m[1]))].sort();
const FUNCTIONS = new Map();
for (const m of sql.matchAll(/create (?:or replace )?function public\.(\w+)\s*\(([^)]*)\)\s*returns\s+(\w+)/gi)) {
  if (m[3].toLowerCase() === "trigger") {
    FUNCTIONS.delete(m[1]);
    continue;
  }
  const params = m[2]
    .split(",")
    .map((p) => p.trim().split(/\s+/)[0])
    .filter(Boolean);
  FUNCTIONS.set(m[1], params); // last definition wins, like the database
}

async function main() {
  console.log(`Target: ${URL}\n${TABLES.length} tables, ${FUNCTIONS.size} functions\n`);

  const settings = await call(ANON, "GET", "/auth/v1/settings");
  if (ok(settings)) {
    note(`Sign-up open: ${!settings.json.disable_signup}. Email confirmation required by Supabase: ${!settings.json.mailer_autoconfirm} (0019 needs this to be true).`);
  }

  // --- set up ---------------------------------------------------------------
  const ownerA = await account(secrets.ownerA, { shop_name: "ZZ Security Test A", full_name: "Test Owner A" });
  const ownerB = await account(secrets.ownerB, { shop_name: "ZZ Security Test B", full_name: "Test Owner B" });
  const shopA = (await profile(ownerA)).shop_id;
  const shopB = (await profile(ownerB)).shop_id;
  expect("set-up: two separate shops", shopA && shopB && shopA !== shopB);

  const invite = await rpc(ownerA.token, "create_attendant", { p_email: secrets.cashierA, p_full_name: "Test Cashier A" });
  if (!ok(invite) && !/already on your staff/.test(msg(invite))) throw new Error(`invite: ${msg(invite)}`);
  const cashier = await account(secrets.cashierA, { full_name: "Test Cashier A" });
  const cp = await profile(cashier);
  expect("set-up: the cashier is in shop A", cp?.shop_id === shopA && cp?.role === "attendant" && cp?.is_active !== false, JSON.stringify(cp));

  const P = secrets.productA;
  if (rows(await rest(ownerA.token, "GET", `products?id=eq.${P}`)) === 0) {
    const made = await rest(ownerA.token, "POST", "products", {
      id: P, shop_id: shopA, name: "ZZ Test Unga", unit: "pc", buying_price: 50, selling_price: 100,
      low_stock_threshold: 0, is_active: true,
    });
    if (!ok(made)) throw new Error(`product: ${msg(made)}`);
  }
  await rpc(ownerA.token, "sync_movement", {
    p_movement: { id: randomUUID(), product_id: P, delta: 10, reason: "restock", buying_price: 50, created_at: new Date().toISOString() },
  });
  const pendingEmail = `zz-sectest-pending@${DOMAIN}`;
  await rpc(ownerA.token, "create_attendant", { p_email: pendingEmail, p_full_name: "Pending" });

  async function sell(who, price, qty = 1, product = P) {
    const id = randomUUID();
    const now = new Date().toISOString();
    const total = Math.round(price * qty * 100) / 100;
    const r = await rpc(who.token, "sync_sale", {
      p_sale: { id, total, payment_method: "cash", amount_tendered: total, business_date: now.slice(0, 10), created_at: now },
      p_items: [{ id: randomUUID(), product_id: product, product_name: "ZZ Test Unga", unit_price: price, quantity: qty, line_total: total, base_quantity: qty }],
      p_movements: [{ id: randomUUID(), product_id: product, delta: -qty, created_at: now }],
    });
    return { id, r };
  }
  const honest = await sell(cashier, 100);
  expect("set-up: the cashier can sell in their own shop", ok(honest.r), msg(honest.r));
  const cheap = await sell(cashier, 1);
  expect("a cashier CAN record a sale at 1 shilling (offline till — never refused)…", ok(cheap.r), msg(cheap.r));
  const flag = await rest(ownerA.token, "GET", `sale_flags?sale_id=eq.${cheap.id}&select=kind,expected,actual`);
  expect(
    "…but the owner sees it flagged below the list price",
    rows(flag) === 1 && flag.json[0].kind === "below_list_price",
    JSON.stringify(flag.json),
  );

  // =========================================================================
  // 1. Signed out
  // =========================================================================
  console.log("\n--- 1. Signed out, with only the public key ---");
  const leaks = [];
  for (const t of TABLES) {
    const r = await rest(ANON, "GET", `${t}?select=*&limit=5`);
    if (rows(r) > 0) leaks.push(t);
  }
  expect(`no table returns a row to a signed-out visitor (${TABLES.length} tables)`, leaks.length === 0, leaks.join(", "));
  const inserted = [];
  for (const t of TABLES) {
    const r = await rest(ANON, "POST", t, { shop_id: shopA });
    if (r.status === 201) inserted.push(t);
  }
  expect("no table accepts a row from a signed-out visitor", inserted.length === 0, inserted.join(", "));
  expect(
    "a signed-out visitor cannot change or delete a product",
    blocked(await rest(ANON, "PATCH", `products?id=eq.${P}`, { selling_price: 1 })) &&
      blocked(await rest(ANON, "DELETE", `products?id=eq.${P}`)),
  );
  const openFns = [];
  const absent = [];
  for (const [fn, params] of FUNCTIONS) {
    const r = await rpc(ANON, fn, Object.fromEntries(params.map((p) => [p, null])));
    const denied = r.status === 401 || r.status === 403 || /permission denied/i.test(msg(r));
    // A migration not yet run (0019 waits for email set-up): nothing to call.
    if (r.json?.code === "PGRST202") absent.push(fn);
    else if (!denied) openFns.push(`${fn} (${r.status} ${msg(r).slice(0, 60)})`);
  }
  if (absent.length) note(`Not on the live database yet (migration not run): ${absent.join(", ")}`);
  expect(`every function refuses a signed-out caller (${FUNCTIONS.size} functions)`, openFns.length === 0, openFns.join("; "));

  // =========================================================================
  // 2. Shop B against shop A
  // =========================================================================
  console.log("\n--- 2. Another shop's owner, by id ---");
  const seen = [];
  for (const t of TABLES) {
    const filter = t === "shops" ? `id=eq.${shopA}` : `shop_id=eq.${shopA}`;
    const r = await rest(ownerB.token, "GET", `${t}?${filter}&select=*&limit=5`);
    if (rows(r) > 0) seen.push(t);
  }
  expect(`shop B reads nothing of shop A's, table by table (${TABLES.length})`, seen.length === 0, seen.join(", "));
  expect("…not even by the product's id", rows(await rest(ownerB.token, "GET", `products?id=eq.${P}`)) === 0);
  expect(
    "shop B cannot create a product inside shop A",
    !ok(await rest(ownerB.token, "POST", "products", { id: randomUUID(), shop_id: shopA, name: "ZZ planted", unit: "pc", buying_price: 1, selling_price: 1, low_stock_threshold: 0, is_active: true })),
  );
  expect("shop B cannot change shop A's price", blocked(await rest(ownerB.token, "PATCH", `products?id=eq.${P}`, { selling_price: 1 })));
  expect("shop B cannot rename shop A", blocked(await rest(ownerB.token, "PATCH", `shops?id=eq.${shopA}`, { name: "pwned" })));
  const restockA = await rpc(ownerB.token, "sync_movement", {
    p_movement: { id: randomUUID(), product_id: P, delta: 1000, reason: "restock", buying_price: 1, created_at: new Date().toISOString() },
  });
  expect("shop B cannot move shop A's stock", !ok(restockA), msg(restockA));
  const crossSale = await sell(ownerB, 100, 1, P);
  expect("shop B cannot sell shop A's product", !ok(crossSale.r), msg(crossSale.r));
  const img = await rpc(ownerB.token, "sync_product_image", {
    p_image: { product_id: P, data: "data:image/webp;base64," + "A".repeat(64), created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  });
  expect("shop B cannot replace shop A's product photo", !ok(img), msg(img));
  expect(
    "shop B cannot remove shop A's cashier",
    !ok(await rpc(ownerB.token, "remove_attendant", { p_user_id: cashier.id })) && (await profile(cashier)).is_active !== false,
  );
  const steal = await rpc(ownerB.token, "create_attendant", { p_email: secrets.cashierA });
  expect("shop B cannot invite shop A's cashier away", !ok(steal), msg(steal));
  const redirect = await rpc(ownerB.token, "create_attendant", { p_email: pendingEmail });
  expect("shop B cannot redirect shop A's pending invite", !ok(redirect), msg(redirect));
  await rpc(ownerB.token, "revoke_invite", { p_email: pendingEmail });
  const rosterA = await rpc(ownerA.token, "get_shop_staff", {});
  expect(
    "shop B cannot cancel shop A's invite",
    ok(rosterA) && rosterA.json.some((s) => s.email === pendingEmail),
  );
  const review = await rpc(ownerB.token, "review_sale_flags", { p_sale_id: cheap.id });
  expect("shop B cannot clear shop A's flagged sales", ok(review) ? review.json === 0 : true, JSON.stringify(review.json));

  // =========================================================================
  // 3. The cashier against the owner
  // =========================================================================
  console.log("\n--- 3. Shop A's cashier ---");
  for (const [fn, args] of [
    ["create_attendant", { p_email: `zz-sectest-x@${DOMAIN}` }],
    ["get_shop_staff", {}],
    ["remove_attendant", { p_user_id: ownerA.id }],
    ["revoke_invite", { p_email: pendingEmail }],
    ["review_sale_flags", { p_sale_id: cheap.id }],
  ]) {
    const r = await rpc(cashier.token, fn, args);
    expect(`the cashier cannot ${fn}`, !ok(r) && /owner/i.test(msg(r)), msg(r));
  }
  for (const [what, args, fn] of [
    ["record an expense", { p_expense: { id: randomUUID(), amount: 500, category: "other", paid_from: "drawer", business_date: new Date().toISOString().slice(0, 10), created_at: new Date().toISOString() } }, "sync_expense"],
    ["add a supplier", { p_supplier: { id: randomUUID(), name: "ZZ planted supplier" } }, "sync_supplier"],
  ]) {
    const r = await rpc(cashier.token, fn, args);
    expect(`the cashier cannot ${what}`, !ok(r), msg(r));
  }
  expect("the cashier cannot change a price", blocked(await rest(cashier.token, "PATCH", `products?id=eq.${P}`, { selling_price: 1 })));
  expect(
    "the cashier cannot add a product",
    !ok(await rest(cashier.token, "POST", "products", { id: randomUUID(), shop_id: shopA, name: "ZZ cashier product", unit: "pc", buying_price: 1, selling_price: 1, low_stock_threshold: 0, is_active: true })),
  );
  // What Settings → Your details does. 0021 must leave exactly this open.
  const renamed = await rest(cashier.token, "PATCH", `users?id=eq.${cashier.id}`, { full_name: "Test Cashier A" });
  expect("the cashier CAN change their own name (Your details)", rows(renamed) === 1, msg(renamed));
  const shopRenamed = await rest(ownerA.token, "PATCH", `shops?id=eq.${shopA}`, { name: "ZZ Security Test A" });
  expect("the owner CAN rename their own shop (Your details)", rows(shopRenamed) === 1, msg(shopRenamed));
  const cashierShop = await rest(cashier.token, "PATCH", `shops?id=eq.${shopA}`, { name: "pwned" });
  expect("the cashier cannot rename the shop", blocked(cashierShop));
  expect("the cashier cannot make themselves owner", blocked(await rest(cashier.token, "PATCH", `users?id=eq.${cashier.id}`, { role: "owner" })));
  expect("the cashier cannot move to another shop", blocked(await rest(cashier.token, "PATCH", `users?id=eq.${cashier.id}`, { shop_id: shopB })));
  expect("the cashier cannot re-activate or deactivate anyone", blocked(await rest(cashier.token, "PATCH", `users?id=eq.${ownerA.id}`, { is_active: false })));
  expect("the cashier cannot read the activity log", rows(await rest(cashier.token, "GET", "activity_log?select=*")) === 0);
  expect("the cashier cannot read the flagged sales", rows(await rest(cashier.token, "GET", "sale_flags?select=*")) === 0);
  expect("the cashier cannot see pending invites", rows(await rest(cashier.token, "GET", "pending_invites?select=*")) === 0);
  expect(
    "the cashier cannot delete or edit a sale",
    blocked(await rest(cashier.token, "DELETE", `sales?id=eq.${cheap.id}`)) &&
      blocked(await rest(cashier.token, "PATCH", `sales?id=eq.${cheap.id}`, { total: 100 })),
  );
  expect(
    "nobody can edit the activity log, owner included",
    blocked(await rest(ownerA.token, "PATCH", "activity_log?shop_id=not.is.null", { detail: {} })) &&
      blocked(await rest(ownerA.token, "DELETE", "activity_log?shop_id=not.is.null")),
  );
  expect("the owner can read their activity log", rows(await rest(ownerA.token, "GET", "activity_log?select=action&limit=5")) > 0);

  // =========================================================================
  // 4. A forged token
  // =========================================================================
  console.log("\n--- 4. Forged token ---");
  const [h, p, s] = ownerB.token.split(".");
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  const forged = [h, Buffer.from(JSON.stringify({ ...claims, sub: ownerA.id })).toString("base64url"), s].join(".");
  const fr = await rest(forged, "GET", `products?id=eq.${P}`);
  expect("a token edited to claim to be shop A's owner is rejected", fr.status === 401 || rows(fr) === 0, `${fr.status}`);
  const none = [Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"), Buffer.from(JSON.stringify({ ...claims, sub: ownerA.id })).toString("base64url"), ""].join(".");
  const nr = await rest(none, "GET", `products?id=eq.${P}`);
  expect("an unsigned ('alg: none') token is rejected", nr.status === 401 || rows(nr) === 0, `${nr.status}`);

  // =========================================================================
  // 5. A removed cashier with a still-valid token
  // =========================================================================
  console.log("\n--- 5. Removed cashier ---");
  const removed = await rpc(ownerA.token, "remove_attendant", { p_user_id: cashier.id });
  expect("the owner removes the cashier", ok(removed), msg(removed));
  expect("their unexpired token now reads nothing", rows(await rest(cashier.token, "GET", "products?select=id")) === 0);
  const after = await sell(cashier, 100);
  expect("…and records nothing", !ok(after.r), msg(after.r));

  // =========================================================================
  // 6. Phone numbers (0022)
  // =========================================================================
  console.log("\n--- 6. Phone numbers ---");
  const ownerC = await account(secrets.ownerC ?? `zz-sectest-owner-c@${DOMAIN}`, {
    shop_name: "ZZ Security Test C",
    full_name: "Test Owner C",
    phone: "+254712345678",
  });
  secrets.ownerC ??= `zz-sectest-owner-c@${DOMAIN}`;
  writeFileSync(SECRETS, JSON.stringify(secrets, null, 2));
  const cRow = (await rest(ownerC.token, "GET", `users?id=eq.${ownerC.id}&select=phone`)).json?.[0];
  expect("a number given at sign-up lands on the account as +254 and nine digits", cRow?.phone?.startsWith("+254") && cRow.phone.length === 13, JSON.stringify(cRow));
  const ownNum = await rest(ownerB.token, "PATCH", `users?id=eq.${ownerB.id}`, { phone: "+254798765432" });
  expect("a user can set their own number", rows(ownNum) === 1, msg(ownNum));
  for (const bad of ["0712345678", "+25571234567", "+2547123456789"]) {
    const r = await rest(ownerB.token, "PATCH", `users?id=eq.${ownerB.id}`, { phone: bad });
    expect(`the database refuses "${bad}"`, !ok(r) && /users_phone_format/.test(msg(r)), msg(r));
  }
  expect(
    "nobody can change another person's number",
    blocked(await rest(ownerB.token, "PATCH", `users?id=eq.${ownerA.id}`, { phone: "+254700000000" })) &&
      blocked(await rest(cashier.token, "PATCH", `users?id=eq.${ownerA.id}`, { phone: "+254700000000" })),
  );

  console.log("\n--- Findings ---");
  findings.forEach((f) => console.log(`* ${f}`));
  console.log(
    `\nTest accounts (delete from Supabase -> Authentication -> Users when done):\n  ${secrets.ownerA}\n  ${secrets.ownerB}\n  ${secrets.ownerC}\n  ${secrets.cashierA}\nPasswords: ${SECRETS}`,
  );
  console.log(failures ? `\n${failures} ATTACK CHECK(S) FAILED` : "\nALL ATTACK CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("STOPPED:", e.message);
  process.exit(1);
});
