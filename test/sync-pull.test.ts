/**
 * Pull-path verification — does what the server holds actually reach this
 * device, and therefore the reports?
 *
 * Reports are computed only from IndexedDB, and Reports is owner-only while
 * cashiers ring up the sales. So on the owner's phone every sale a cashier made
 * is visible ONLY if `pullAll`/`flush` brought it down. This test runs the
 * real supabase-js client and the real sync engine against a fake PostgREST
 * that behaves like Supabase's: filters, ordering, limit/offset — and the
 * project-wide cap of 1,000 rows per response (Supabase's default
 * `max_rows`), applied silently, with no error, exactly as the real API does.
 *
 * Run: npm run test:pull
 */
import "fake-indexeddb/auto";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

import { db, META_KEYS, metaSet } from "../src/lib/db";
import { pullAll, selectAll } from "../src/lib/sync";
import { buildPeriod, buildReport } from "../src/lib/reports";
import { businessDate } from "../src/lib/format";
import type { Session } from "../src/lib/types";

const MAX_ROWS = 1000;

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const SHOP = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-000000000001";
const CASHIER = "00000000-0000-4000-8000-000000000002";

const SESSION: Session = {
  user_id: OWNER,
  shop_id: SHOP,
  shop_name: "Duka ya Mama Njeri",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
};

// ---------------------------------------------------------------------------
// The fake server's data. Rows are kept in insertion order, which is the order
// Postgres hands back an append-only table when no ORDER BY is given — oldest
// first. That is what makes a silent cap drop the NEWEST sales.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {
  products: [],
  sales: [],
  sale_items: [],
  stock_movements: [],
  cash_counts: [],
  debt_entries: [],
  debt_reminders: [],
  refunds: [],
  expenses: [],
  dispensing_records: [],
  categories: [],
  units: [],
  product_portions: [],
  users: [],
  customers: [],
  shops: [],
  product_batches: [],
  product_images: [],
};

let seq = 0;
function uuidFor(prefix: number): string {
  seq++;
  return `${prefix.toString(16).padStart(8, "0")}-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
}

const DAY_MS = 86_400_000;
const PRODUCT = "00000000-0000-4000-8000-00000000c0de";

function seed() {
  tables.shops.push({ id: SHOP, name: SESSION.shop_name });
  tables.users.push(
    { id: OWNER, shop_id: SHOP, role: "owner", full_name: "Njeri" },
    { id: CASHIER, shop_id: SHOP, role: "attendant", full_name: "Wanjiku" },
  );
  tables.products.push({
    id: PRODUCT,
    shop_id: SHOP,
    name: "Unga Jogoo 2kg",
    unit: "packet",
    buying_price: 175,
    selling_price: 200,
    quantity: 10_000,
    low_stock_threshold: 8,
    is_active: true,
    track_stock: true,
  });

  // 40 days of trade, 40 sales a day by the cashier, oldest first — a busy
  // duka, but an ordinary one: 1,600 sales, well past the 1,000-row cap.
  // Each sale has 2 lines and 2 movements, so items and movements pass the
  // cap too.
  const now = Date.now();
  for (let d = 39; d >= 0; d--) {
    for (let k = 0; k < 40; k++) {
      // Spread across the shop day, always in the past.
      const at = new Date(now - d * DAY_MS - (40 - k) * 60_000);
      const saleId = uuidFor(0x5a1e);
      const qty = 1 + (k % 3);
      const total = qty * 200 + 120;
      tables.sales.push({
        id: saleId,
        shop_id: SHOP,
        user_id: CASHIER,
        total,
        payment_method: k % 2 === 0 ? "cash" : "mpesa",
        amount_tendered: k % 2 === 0 ? total : null,
        mpesa_code: k % 2 === 0 ? null : `QK${k}X`,
        business_date: businessDate(at),
        created_at: at.toISOString(),
        synced_at: at.toISOString(),
        customer_id: null,
      });
      for (const [price, q] of [
        [200, qty],
        [120, 1],
      ]) {
        tables.sale_items.push({
          id: uuidFor(0x17e5),
          sale_id: saleId,
          shop_id: SHOP,
          product_id: PRODUCT,
          product_name: "Unga Jogoo 2kg",
          unit_price: price,
          quantity: q,
          line_total: price * q,
          portion_name: null,
          portion_factor: null,
          base_quantity: q,
          unit_cost: 150,
        });
        tables.stock_movements.push({
          id: uuidFor(0x30e5),
          shop_id: SHOP,
          product_id: PRODUCT,
          user_id: CASHIER,
          delta: -q,
          reason: "sale",
          sale_id: saleId,
          created_at: at.toISOString(),
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// A fake PostgREST, just enough of it.
// ---------------------------------------------------------------------------

let requests = 0;
/** Uploads the fake server accepted, in order: function name + the entity id. */
const rpcCalls: Array<{ fn: string; id: string }> = [];
/** Simulated radio: when true every request fails like a dropped connection. */
let offline = false;
/** Simulated 3G: every request waits this long. */
let latencyMs = 0;

function parseFilter(raw: string): (v: unknown) => boolean {
  const dot = raw.indexOf(".");
  const op = raw.slice(0, dot);
  const val = raw.slice(dot + 1);
  const s = (v: unknown) => (v == null ? null : String(v));
  switch (op) {
    case "eq":
      return (v) => s(v) === val;
    case "gt":
      return (v) => s(v) != null && s(v)! > val;
    case "gte":
      return (v) => s(v) != null && s(v)! >= val;
    case "lt":
      return (v) => s(v) != null && s(v)! < val;
    case "lte":
      return (v) => s(v) != null && s(v)! <= val;
    case "in": {
      const set = new Set(
        val
          .replace(/^\(/, "")
          .replace(/\)$/, "")
          .split(",")
          .map((x) => x.replace(/^"|"$/g, "")),
      );
      return (v) => set.has(String(v));
    }
    default:
      throw new Error(`fake PostgREST: unsupported operator ${op}`);
  }
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

  if (offline) throw new TypeError("Failed to fetch");
  if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));

  if (url.pathname.startsWith("/auth/v1/health")) {
    return new Response(null, { status: 200, headers: { date: new Date().toUTCString() } });
  }
  if (url.pathname.startsWith("/rest/v1/rpc/") && method === "POST") {
    // An upload. Accepted and recorded; the payload's id identifies it.
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const first = Object.values(body)[0] as { id?: string } | undefined;
    rpcCalls.push({ fn: url.pathname.slice("/rest/v1/rpc/".length), id: String(first?.id ?? "") });
    return new Response("null", { status: 200, headers: { "content-type": "application/json" } });
  }
  if (!url.pathname.startsWith("/rest/v1/")) {
    return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
  }
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ message: "read-only fake" }), { status: 405 });
  }
  requests++;

  const table = url.pathname.slice("/rest/v1/".length);
  const source = tables[table];
  if (!source) {
    return new Response(JSON.stringify({ message: `relation "${table}" does not exist` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  let rows = source.slice();
  for (const [key, value] of url.searchParams) {
    if (RESERVED.has(key)) continue;
    const pred = parseFilter(value);
    rows = rows.filter((r) => pred(r[key]));
  }

  const order = url.searchParams.get("order");
  if (order) {
    const keys = order.split(",").map((o) => {
      const [col, dir] = o.split(".");
      return { col, desc: dir === "desc" };
    });
    rows.sort((a, b) => {
      for (const { col, desc } of keys) {
        const x = String(a[col] ?? "");
        const y = String(b[col] ?? "");
        if (x !== y) return (x < y ? -1 : 1) * (desc ? -1 : 1);
      }
      return 0;
    });
  }

  // Range header (`.range()` in older clients) or limit/offset params.
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  let offset = Number(url.searchParams.get("offset") ?? 0);
  let limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : Infinity;
  const range = headers.get("range");
  if (range) {
    const [a, b] = range.split("-").map(Number);
    offset = a;
    limit = b - a + 1;
  }
  const total = rows.length;
  // The silent cap. No error, no warning — exactly like the real thing.
  const page = rows.slice(offset, offset + Math.min(limit, MAX_ROWS));

  const wantsObject = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
  const contentRange = `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${
    (headers.get("prefer") ?? "").includes("count=exact") ? total : "*"
  }`;
  const body = wantsObject ? (page[0] ?? null) : page;
  if (wantsObject && page.length !== 1) {
    return new Response(
      JSON.stringify({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }),
      { status: 406, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "content-range": contentRange },
  });
}

// ---------------------------------------------------------------------------

async function main() {
  seed();
  globalThis.fetch = fakeFetch as typeof fetch;
  await metaSet(META_KEYS.session, SESSION);

  const today = businessDate();
  const sinceDay = businessDate(new Date(Date.now() - 62 * DAY_MS));
  const serverSalesInWindow = tables.sales.filter((s) => (s.business_date as string) >= sinceDay);

  await pullAll(SESSION);

  // --- every sale in the window reached the device --------------------------
  const localSales = await db.sales.count();
  expect(
    "every sale in the history window is pulled, past the 1,000-row cap",
    localSales === serverSalesInWindow.length,
    `${localSales} of ${serverSalesInWindow.length} on the device`,
  );

  const newest = tables.sales[tables.sales.length - 1];
  expect(
    "the NEWEST sale is on the device (the one a capped pull drops first)",
    (await db.sales.get(newest.id as string)) != null,
  );

  const localItems = await db.sale_items.count();
  const serverItems = tables.sale_items.filter((i) =>
    serverSalesInWindow.some((s) => s.id === i.sale_id),
  ).length;
  expect(
    "every sale line is pulled, so product and profit figures are whole",
    localItems === serverItems,
    `${localItems} of ${serverItems}`,
  );

  const localMoves = await db.stock_movements.count();
  const sinceTs = new Date(Date.now() - 62 * DAY_MS).toISOString();
  const serverMoves = tables.stock_movements.filter(
    (m) => (m.created_at as string) >= sinceTs,
  ).length;
  expect(
    "every stock movement in the window is pulled, so the stock ledger is whole",
    localMoves === serverMoves,
    `${localMoves} of ${serverMoves}`,
  );

  // --- and therefore the reports agree with the server ----------------------
  for (const kind of ["day", "week", "month"] as const) {
    const report = await buildReport(buildPeriod(kind, today));
    const dates = new Set(report.period.dates);
    const expected = round2(
      tables.sales
        .filter((s) => dates.has(s.business_date as string))
        .reduce((t, s) => t + (s.total as number), 0),
    );
    expect(
      `${kind} report total matches the server`,
      report.sales.total === expected,
      `report ${report.sales.total}, server ${expected}`,
    );
  }

  // --- a second sync stays complete and does not duplicate -----------------
  await metaSet(META_KEYS.lastPullAt, 0);
  await pullAll(SESSION);
  expect(
    "re-pulling is idempotent — no duplicates, nothing lost",
    (await db.sales.count()) === serverSalesInWindow.length,
    `${await db.sales.count()}`,
  );

  // --- a small shop does not pay extra round trips --------------------------
  // One table that fits in a page must cost one request, not two: this runs
  // every 20 seconds over 3G.
  const before = requests;
  const small = await selectAll((q) => q.from("users").select("*").eq("shop_id", SHOP));
  const smallRows = small.data;
  expect(
    "a table that fits in one page costs one request",
    requests - before === 1 && smallRows.length === 2,
    `${requests - before} requests, ${smallRows.length} rows`,
  );

  console.log(failures ? `\n${failures} PULL CHECK(S) FAILED` : "\nALL PULL CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
