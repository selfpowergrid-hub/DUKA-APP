/**
 * History on demand — a report for a month the phone no longer keeps.
 *
 * The regular sync keeps 62 days. Reports can now cover any month or range, so
 * a period further back must be fetched — completely — or the report must say
 * it is not the whole picture. A partial total shown as if it were complete is
 * the one thing a report must never do.
 *
 * Runs the real sync engine and the real Supabase client against a fake server
 * holding 150 days of trade.
 *
 * Run: npm run test:history
 */
import "fake-indexeddb/auto";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

// A browser cookie jar so the Supabase browser client can hold a session.
const jar = new Map<string, string>();
Object.assign(globalThis, {
  window: globalThis,
  document: {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(str: string) {
      const [pair, ...attrs] = str.split(";");
      const i = pair.indexOf("=");
      const key = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (value === "" || attrs.some((a) => /max-age=0\b|expires=thu, 01 jan 1970/i.test(a.trim()))) jar.delete(key);
      else jar.set(key, value);
    },
  },
});

import { db, META_KEYS, metaSet } from "../src/lib/db";
import { ensureHistory, heldFrom, pullAll } from "../src/lib/sync";
import { buildReport, calendarMonth, shiftDate } from "../src/lib/reports";
import { productLines } from "../src/lib/report-detail";
import { businessDate } from "../src/lib/format";
import { supabase } from "../src/lib/supabase";
import type { Session } from "../src/lib/types";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const SESSION: Session = {
  user_id: "00000000-0000-4000-8000-000000000001",
  shop_id: "00000000-0000-4000-8000-0000000000aa",
  shop_name: "Duka ya Historia",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
};
const PRODUCT = "00000000-0000-4000-8000-00000000c0de";
const today = businessDate();

// ---------------------------------------------------------------------------
// The server: 150 days of trade, two sales a day, one line each.
// ---------------------------------------------------------------------------
type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = { sales: [], sale_items: [], stock_movements: [], products: [] };
let seq = 0;
const id = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

const openingDay = shiftDate(today, -200);
tables.stock_movements.push({
  id: id("00000001"), shop_id: SESSION.shop_id, product_id: PRODUCT, user_id: SESSION.user_id,
  delta: 1000, reason: "opening", buying_price: 100, total_cost: null, sale_id: null, batch_id: null,
  note: null, note_ref: null, created_at: `${openingDay}T09:00:00.000Z`,
});
for (let back = 149; back >= 0; back--) {
  const day = shiftDate(today, -back);
  for (let k = 0; k < 2; k++) {
    const saleId = id("5a1e0000");
    const qty = 1 + k;
    const at = `${day}T0${9 + k}:00:00.000Z`;
    tables.sales.push({
      id: saleId, shop_id: SESSION.shop_id, user_id: SESSION.user_id, total: qty * 150,
      payment_method: "cash", amount_tendered: qty * 150, mpesa_code: null, business_date: day,
      created_at: at, synced_at: at, customer_id: null,
    });
    tables.sale_items.push({
      id: id("17e50000"), sale_id: saleId, shop_id: SESSION.shop_id, product_id: PRODUCT,
      product_name: "Unga", unit_price: 150, quantity: qty, line_total: qty * 150,
      portion_name: null, portion_factor: null, base_quantity: qty, unit_cost: 100,
    });
    tables.stock_movements.push({
      id: id("30e50000"), shop_id: SESSION.shop_id, product_id: PRODUCT, user_id: SESSION.user_id,
      delta: -qty, reason: "sale", buying_price: null, total_cost: null, sale_id: saleId,
      batch_id: null, note: null, note_ref: null, created_at: at,
    });
  }
}
const soldUnits = tables.sale_items.reduce((t, i) => t + (i.quantity as number), 0);
tables.products.push({
  id: PRODUCT, shop_id: SESSION.shop_id, name: "Unga", unit: "packet", buying_price: 100,
  selling_price: 150, quantity: 1000 - soldUnits, low_stock_threshold: 5, is_active: true,
  track_stock: true, track_batches: false, category_id: null, group_name: null, is_pom: false,
  updated_at: `${today}T09:00:00.000Z`,
});

let offline = false;
let signedIn = true;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const ACCESS = `${b64({ alg: "HS256" })}.${b64({ sub: SESSION.user_id, exp, role: "authenticated" })}.sig`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function matches(row: Row, key: string, raw: string): boolean {
  const dot = raw.indexOf(".");
  const op = raw.slice(0, dot);
  const val = raw.slice(dot + 1);
  const v = row[key] == null ? null : String(row[key]);
  if (op === "eq") return v === val;
  if (op === "gt") return v != null && v > val;
  if (op === "gte") return v != null && v >= val;
  if (op === "lt") return v != null && v < val;
  if (op === "lte") return v != null && v <= val;
  if (op === "in") {
    const set = new Set(val.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")));
    return v != null && set.has(v);
  }
  return true;
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (offline) throw new TypeError("Failed to fetch");
  if (url.pathname === "/auth/v1/health") return new Response(null, { status: 200, headers: { date: new Date().toUTCString() } });
  if (url.pathname === "/auth/v1/token") {
    return json({
      access_token: ACCESS, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "r1",
      user: { id: SESSION.user_id, aud: "authenticated", role: "authenticated", email: SESSION.email },
    });
  }
  if (url.pathname === "/auth/v1/user") {
    return signedIn
      ? json({ id: SESSION.user_id, aud: "authenticated", role: "authenticated", email: SESSION.email })
      : json({ msg: "invalid JWT" }, 401);
  }
  if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (!url.pathname.startsWith("/rest/v1/")) return json({}, 404);

  const table = url.pathname.slice("/rest/v1/".length);
  let rows = (tables[table] ?? []).slice();
  for (const [key, value] of url.searchParams) {
    if (["select", "order", "limit", "offset"].includes(key)) continue;
    rows = rows.filter((r) => matches(r, key, value));
  }
  if (url.searchParams.get("order")?.startsWith("id")) {
    rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  const limit = Number(url.searchParams.get("limit") ?? 1000);
  return json(rows.slice(0, Math.min(limit, 1000)));
}

const serverTotal = (dates: string[]) => {
  const set = new Set(dates);
  return tables.sales.filter((s) => set.has(s.business_date as string)).reduce((t, s) => t + (s.total as number), 0);
};

async function main() {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.defineProperty(globalThis.navigator, "onLine", { get: () => !offline, configurable: true });
  await metaSet(META_KEYS.session, SESSION);
  await supabase().auth.signInWithPassword({ email: SESSION.email, password: "x" });
  await pullAll(SESSION);

  // A whole month about four months back: outside the 62 days this phone keeps.
  const month = calendarMonth(shiftDate(today, -120).slice(0, 7));
  const held = await heldFrom();
  expect("that month is older than what the phone keeps", month.from < held, `${month.from} < ${held}`);
  const before = await buildReport(month);
  expect(
    "without fetching, the phone holds only part of it (the trap this closes)",
    before.sales.total < serverTotal(month.dates),
    `${before.sales.total} of ${serverTotal(month.dates)}`,
  );

  // Offline: nothing fetched, nothing written, and the caller is told.
  offline = true;
  const salesBefore = await db.sales.count();
  expect("offline, it says so instead of fetching", (await ensureHistory(month.from)) === "offline");
  expect("…and writes nothing", (await db.sales.count()) === salesBefore);
  offline = false;

  // Signed out at the server: told, nothing fetched.
  signedIn = false;
  await supabase().auth.signOut({ scope: "local" });
  expect("with no server sign-in, it says so", (await ensureHistory(month.from)) === "signed_out");
  signedIn = true;
  await supabase().auth.signInWithPassword({ email: SESSION.email, password: "x" });

  // Online and signed in: fetched, completely.
  expect("online, the older records are fetched", (await ensureHistory(month.from)) === "ready");
  const after = await buildReport(month);
  expect(
    "the old month's report now matches the server exactly",
    after.sales.total === serverTotal(month.dates),
    `${after.sales.total} vs ${serverTotal(month.dates)}`,
  );
  expect("…sale by sale", after.sales.count === month.dates.length * 2, `${after.sales.count}`);

  // The comparison month is older still and must be complete too.
  const prevMonth = calendarMonth(shiftDate(month.from, -1).slice(0, 7));
  await ensureHistory(prevMonth.from);
  const withPrev = await buildReport(month);
  expect(
    "the month it is compared with is complete as well",
    withPrev.previous.total === serverTotal(prevMonth.dates),
    `${withPrev.previous.total} vs ${serverTotal(prevMonth.dates)}`,
  );

  // The stock ledger works back from today's stock through every movement
  // since the month began — it balances only if nothing in between is missing.
  const line = (await productLines(month)).find((l) => l.product_id === PRODUCT)!;
  const soldThen = tables.sale_items
    .filter((i) => month.dates.includes(tables.sales.find((s) => s.id === i.sale_id)!.business_date as string))
    .reduce((t, i) => t + (i.quantity as number), 0);
  expect("the old month's stock ledger balances", Math.abs(line.discrepancy) < 0.001, `${line.discrepancy}`);
  expect("…and shows what really sold that month", line.sold === soldThen, `${line.sold} vs ${soldThen}`);

  // Kept while the report is in use: the ordinary sync's pruning leaves it.
  await metaSet(META_KEYS.lastPullAt, 0);
  await pullAll(SESSION);
  const kept = await buildReport(month);
  expect("an ordinary sync does not prune history that is being kept", kept.sales.total === serverTotal(month.dates));

  // …and released afterwards, so a phone does not fill up with old trade.
  await metaSet(META_KEYS.historyUntil, Date.now() - 1);
  await pullAll(SESSION);
  const released = await buildReport(month);
  expect("once its day is up, it is pruned like anything old", released.sales.total < serverTotal(month.dates));
  expect("…and the phone no longer claims to hold it", (await heldFrom()) > month.from);

  // A period inside the window never fetches at all.
  expect("a recent period needs no fetch", (await ensureHistory(shiftDate(today, -10))) === "ready");

  console.log(failures ? `\n${failures} HISTORY CHECK(S) FAILED` : "\nALL HISTORY CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
