/**
 * Responsive layout check — drives a real browser at phone, tablet and desktop
 * widths, seeds a session and a day's trade straight into IndexedDB, and fails
 * on the things that actually break a responsive layout:
 *
 *   - horizontal overflow (the page scrolling sideways)
 *   - any interactive element under 44px tall
 *   - uncaught JS errors
 *
 * It also writes screenshots to test/screenshots/ for eyeballing.
 *
 * Needs the app running:  npm run build && npm start -- -p 3100
 * Then:                   npm run test:responsive
 *
 * A 401 from Supabase is expected and ignored — the seeded session is a local
 * fixture, not a real auth token, so the sync engine's pull is refused. That
 * exercises exactly the path we want: the UI must render regardless.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "screenshots");
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844 },   // iPhone 14
  { name: "tablet", width: 820, height: 1180 },  // iPad Air portrait
  { name: "desktop", width: 1440, height: 900 },
];

const SESSION = {
  user_id: "00000000-0000-4000-8000-000000000001",
  shop_id: "00000000-0000-4000-8000-0000000000aa",
  shop_name: "Duka ya Mama Njeri",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
  // On the printed letterhead (the proprietor's contacts).
  phone: "+254712345678",
};

const NAMES = [
  // A deliberately unusual unit that the units table does not carry, so the
  // edit screen is exercised in the state a fresh device is actually in.
  ["Unga Jogoo 2kg", "gunia", 175, 200, 40, 8],
  ["Unga Pembe 2kg", "packet", 170, 195, 30, 8],
  ["Sukari Mumias 1kg", "packet", 145, 165, 50, 10],
  ["Sukari Kabras 2kg", "packet", 290, 330, 20, 5],
  ["Mchele Pishori 1kg", "packet", 180, 210, 25, 6],
  ["Maharagwe 1kg", "kg", 130, 160, 30, 6],
  ["Omo 500g", "packet", 95, 120, 40, 10],
  ["Sunlight Bar 800g", "pc", 90, 115, 25, 6],
  ["Blue Band 250g", "pc", 140, 170, 20, 5],
  ["Kimbo 500g", "pc", 165, 195, 3, 4],
  ["Kasuku 500ml", "pc", 130, 155, 24, 6],
  ["Mafuta Rina 1L", "litre", 250, 290, 15, 4],
  ["Royco Mchuzi Mix 10g", "pc", 8, 10, 100, 20],
  ["Chumvi Kensalt 1kg", "packet", 30, 40, 30, 8],
  ["Maziwa Fresha 500ml", "pc", 55, 65, 40, 12],
  ["Mkate Supa Loaf 400g", "pc", 60, 70, 2, 6],
  ["Mayai (tray 30)", "pc", 390, 450, 8, 2],
  ["Colgate 75ml", "pc", 130, 160, 16, 4],
  ["Dettol 100ml", "pc", 115, 145, 12, 3],
  ["Kiberiti (matchbox)", "pc", 3, 5, 200, 40],
];

const now = new Date().toISOString();
const PRODUCTS = NAMES.map(([name, unit, buy, sell, qty, low], i) => ({
  id: `00000000-0000-4000-8000-${String(i + 100).padStart(12, "0")}`,
  shop_id: SESSION.shop_id,
  name, unit,
  buying_price: buy,
  selling_price: sell,
  quantity: qty,
  low_stock_threshold: low,
  is_active: true,
  created_at: now,
  updated_at: now,
}));

// A day's trade so Closing has something real to show.
const today = new Date();
const bd = new Date(today.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
const KAMAU_ID = "00000000-0000-4000-8000-000000000002";
const SALES = [
  { total: 520, payment_method: "cash", amount_tendered: 600, mpesa_code: null },
  { total: 340, payment_method: "cash", amount_tendered: 500, mpesa_code: null },
  { total: 1250, payment_method: "mpesa", amount_tendered: null, mpesa_code: "SGH7X2K9LM" },
  { total: 210, payment_method: "mpesa", amount_tendered: null, mpesa_code: "TDF4M8P1QR" },
  { total: 890, payment_method: "mpesa", amount_tendered: null, mpesa_code: "RKJ9N3B7WZ" },
].map((s, i) => ({
  ...s,
  id: `00000000-0000-4000-8000-${String(i + 200).padStart(12, "0")}`,
  shop_id: SESSION.shop_id,
  // Two people served, so the Sales report's "Served by" filter and breakdown are laid out too.
  user_id: i % 2 ? KAMAU_ID : SESSION.user_id,
  business_date: bd,
  created_at: new Date(today.getTime() - (5 - i) * 3600 * 1000).toISOString(),
  synced_at: i < 3 ? now : null,
}));

// Line items, so the reports screen exercises top sellers and gross profit
// rather than rendering three empty blocks.
const SALE_ITEMS = SALES.flatMap((s, i) => {
  const p = PRODUCTS[i % PRODUCTS.length];
  const q = (i % 3) + 1;
  return [
    {
      id: `00000000-0000-4000-8000-${String(i + 500).padStart(12, "0")}`,
      sale_id: s.id,
      shop_id: SESSION.shop_id,
      product_id: p.id,
      product_name: p.name,
      unit_price: p.selling_price,
      quantity: q,
      line_total: p.selling_price * q,
      portion_name: null,
      portion_factor: null,
      base_quantity: q,
      // One line deliberately has no cost, so the "unknown cost" warning is
      // exercised too — it is the path most likely to be got wrong.
      unit_cost: i === 0 ? null : p.buying_price,
    },
  ];
});

const STAFF = [
  { id: SESSION.user_id, shop_id: SESSION.shop_id, role: "owner", full_name: "Njeri" },
  { id: KAMAU_ID, shop_id: SESSION.shop_id, role: "attendant", full_name: "Kamau" },
];

// Sales the server noted (0018), so the owner's "Sales to check" panel on
// /reports is laid out at every size too. Long product names on purpose.
const flagAt = new Date().toISOString();
const SALE_FLAGS = [
  { id: "f1", sale_id: "s1", kind: "below_list_price", expected: 200, actual: 120, created_at: flagAt,
    sales: { total: 120, created_at: flagAt, user_id: SESSION.user_id },
    sale_items: { product_name: "Unga wa Ngano Exe Home Baking Flour 2kg", quantity: 1, portion_name: null } },
  { id: "f2", sale_id: "s1", kind: "total_mismatch", expected: 120, actual: 100, created_at: flagAt,
    sales: { total: 120, created_at: flagAt, user_id: SESSION.user_id }, sale_items: null },
  { id: "f3", sale_id: "s2", kind: "line_total_mismatch", expected: 600, actual: 400, created_at: flagAt,
    sales: { total: 400, created_at: flagAt, user_id: SESSION.user_id },
    sale_items: { product_name: "Mafuta ya Kupikia", quantity: 3, portion_name: "½ litre" } },
];

// One of every kind of activity-log line (0020), long names included.
const ADMIN_SHOP = "00000000-0000-4000-8000-0000000ad001";
const ADMIN_USERS = [
  ["Njeri Wanjiru", "owner@duka.ke", "+254712345678", "owner", true, "Duka ya Mama Njeri", "active"],
  ["Kamau Mwangi wa Kariuki", "a.very.long.cashier.email.address@example.co.ke", null, "attendant", true, "Duka ya Mama Njeri", "active"],
  ["Otieno", "otieno@chemist.ke", "+254798765432", "owner", true, "Otieno Chemist & Cosmetics Limited, Kisumu Branch", "paused"],
  ["Achieng", "achieng@chemist.ke", null, "attendant", false, "Otieno Chemist & Cosmetics Limited, Kisumu Branch", "paused"],
].map(([full_name, email, phone, role, user_active, shop_name, shop_status], i) => ({
  user_id: `00000000-0000-4000-8000-0000000ad1${String(i).padStart(2, "0")}`,
  full_name, email, phone, role, user_active, joined_at: flagAt, last_sign_in_at: i === 3 ? null : flagAt,
  email_confirmed: i !== 3, shop_id: i < 2 ? ADMIN_SHOP : "00000000-0000-4000-8000-0000000ad002",
  // Billing (0027): one shop overdue on a subscription, the other bought outright.
  shop_name, shop_status,
  plan_code: i < 2 ? "subscription" : "outright",
  sub_status: "active",
  period_end: i < 2 ? "2026-11-30" : "2099-01-10",
}));
const ADMIN_DETAIL = {
  shop: { id: ADMIN_SHOP, name: "Duka ya Mama Njeri", status: "paused", paused_at: flagAt,
    paused_reason: "December subscription not paid", created_at: flagAt },
  subscription: { plan_code: "subscription", status: "past_due", started_at: flagAt, current_period_end: "2026-11-30", notes: "Promised to pay Friday", updated_at: flagAt },
  people: ADMIN_USERS.slice(0, 2).map((u) => ({ user_id: u.user_id, full_name: u.full_name, email: u.email, phone: u.phone,
    role: u.role, is_active: u.user_active, joined_at: u.joined_at, last_sign_in_at: u.last_sign_in_at, email_confirmed: u.email_confirmed })),
  usage: { products: 20, customers: 3, sales_30d: 142, takings_30d: 48210, sales_all: 610, last_sale_at: flagAt },
  payments: [{ id: "p1", amount: 500, method: "mpesa", reference: "SGH7X2K9LM", paid_on: "2026-11-02", covers_until: "2026-11-30", note: null, created_at: flagAt }],
  history: [{ action: "shop_paused", at: flagAt, detail: { reason: "December subscription not paid" }, actor: "Provider" },
    { action: "payment_recorded", at: flagAt, detail: {}, actor: "Provider" }],
};
// An account in no shop (0024): an invited cashier who has not confirmed.
const ADMIN_NOSHOP = {
  user_id: "00000000-0000-4000-8000-0000000ad1ff", full_name: "Wanjiku Kamau", email: "wanjiku.not.confirmed.yet@example.co.ke",
  phone: "+254722222222", role: null, user_active: false, joined_at: flagAt, last_sign_in_at: null, email_confirmed: false,
  shop_id: null, shop_name: null, shop_status: null, plan_code: null, sub_status: null, period_end: null,
};
ADMIN_USERS.push(ADMIN_NOSHOP);
const ADMIN_PERSON = {
  user_id: ADMIN_NOSHOP.user_id, email: ADMIN_NOSHOP.email, full_name: ADMIN_NOSHOP.full_name, phone: ADMIN_NOSHOP.phone,
  shop_name_given: null, created_at: flagAt, last_sign_in_at: null, email_confirmed: false, shop_id: null, role: null,
  is_active: null, invited_by: "Duka ya Mama Njeri",
};
const ADMIN_PLANS = [{ code: "free", name: "Free (complimentary)", price_kes: 0, billing_period: "free", trial_days: 0, max_staff: null, max_products: null, is_active: true }];
// The provider's price list (0027), with big numbers so the table is wide.
const ADMIN_PRICING = {
  billing_on: true, price_monthly: 125000, free_months_6: 1, free_months_12: 2,
  price_outright: 2500000, maintenance_yearly: 300000, trial_days: 14, grace_days: 14,
};
const ADMIN_BILLING = {
  today: "2026-12-03", income_this_month: 1234500, payments_this_month: 87, income_last_month: 998000,
  trialing: 12, due_soon: 7, overdue: 3, by_plan: { free: 18, subscription: 40, outright: 2 },
};

const ACTIVITY = [
  ["product_changed", { name: "Unga wa Ngano Exe Home Baking Flour 2kg", changes: { selling_price: [200, 180], buying_price: [150, 160] } }],
  ["product_added", { name: "Sukari", selling_price: 150, buying_price: 120 }],
  ["portion_changed", { product: "Mafuta ya Kupikia", portion: "½ litre", old_portion: "½ litre", price: [140, 130] }],
  ["staff_invited", { email: "a.very.long.email.address.for.a.cashier@example.co.ke", name: "Kamau" }],
  ["staff_joined", { name: "Kamau Mwangi", email: "kamau@duka.ke", role: "attendant" }],
  ["staff_removed", { name: "Kamau Mwangi", email: "kamau@duka.ke", role: "attendant" }],
  ["unsent_discarded", { kind: "sale", summary: "Sale of KES 1,250 (mpesa)", amount: 1250, error: "duplicate key value violates unique constraint \"sales_pkey\"" }],
].map(([action, detail], i) => ({
  id: `a${i}`, actor_id: SESSION.user_id, action, entity_id: null, detail, at: flagAt,
}));

const CASH_COUNTS = [
  {
    id: "00000000-0000-4000-8000-000000000900",
    shop_id: SESSION.shop_id,
    user_id: SESSION.user_id,
    business_date: bd,
    counted_amount: 820,
    created_at: now,
    updated_at: now,
    synced_at: now,
  },
];

// Debtors, because an empty Debts screen measures nothing. Three states that
// render differently: a broken promise, a promise still pending, and someone
// nobody has ever chased.
const CUSTOMERS = [
  { id: "00000000-0000-4000-8000-000000000c01", shop_id: SESSION.shop_id, name: "Wanjiku Mwangi", phone: "0722000111", credit_limit: 2000, is_active: true, created_at: now, updated_at: now, synced_at: now },
  { id: "00000000-0000-4000-8000-000000000c02", shop_id: SESSION.shop_id, name: "Otieno", phone: "0733222444", credit_limit: null, is_active: true, created_at: now, updated_at: now, synced_at: now },
  { id: "00000000-0000-4000-8000-000000000c03", shop_id: SESSION.shop_id, name: "Kamau wa Duka", phone: null, credit_limit: null, is_active: true, created_at: now, updated_at: now, synced_at: now },
];

const daysAgoIso = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const daysAgoDate = (n) => daysAgoIso(n).slice(0, 10);

const DEBT_ENTRIES = [
  // Old and unchased — the "never chased" branch.
  { id: "00000000-0000-4000-8000-000000000d01", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[0].id, user_id: SESSION.user_id, kind: "charge", amount: 1450, sale_id: SALES[0].id, payment_method: null, mpesa_code: null, note: null, business_date: daysAgoDate(41), created_at: daysAgoIso(41), synced_at: now },
  { id: "00000000-0000-4000-8000-000000000d02", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[1].id, user_id: SESSION.user_id, kind: "charge", amount: 620, sale_id: SALES[1].id, payment_method: null, mpesa_code: null, note: null, business_date: daysAgoDate(12), created_at: daysAgoIso(12), synced_at: now },
  { id: "00000000-0000-4000-8000-000000000d03", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[2].id, user_id: SESSION.user_id, kind: "charge", amount: 300, sale_id: SALES[2].id, payment_method: null, mpesa_code: null, note: null, business_date: daysAgoDate(3), created_at: daysAgoIso(3), synced_at: now },
  // A part-payment taken at the till today, against today's sale.
  { id: "00000000-0000-4000-8000-000000000d04", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[2].id, user_id: SESSION.user_id, kind: "payment", amount: 100, sale_id: SALES[2].id, payment_method: "cash", mpesa_code: null, note: null, business_date: bd, created_at: now, synced_at: now },
];

const DEBT_REMINDERS = [
  // Promised four days ago and nothing came — this must sort to the top.
  { id: "00000000-0000-4000-8000-000000000e01", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[1].id, user_id: SESSION.user_id, channel: "whatsapp", balance_at_time: 620, promised_date: daysAgoDate(4), note: "said Friday", created_at: daysAgoIso(9), synced_at: now },
  // Promised for a week from now — waiting is the correct action.
  { id: "00000000-0000-4000-8000-000000000e02", shop_id: SESSION.shop_id, customer_id: CUSTOMERS[2].id, user_id: SESSION.user_id, channel: "sms", balance_at_time: 300, promised_date: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), note: null, created_at: daysAgoIso(1), synced_at: now },
];

// A real 1x1 PNG. Small enough to inline, valid enough that the browser
// actually decodes and paints it — a fake string would render as a broken
// image and the tap-target and overflow checks would measure the wrong box.
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z/C/HgAGgwJ/lK3Q6wAAAABJRU5ErkJggg==";

// Deliberately only SOME products have photos, because the mixed row is the
// layout that breaks: a tile with a thumbnail next to one without must not
// change height or wrap differently.
// Chosen by NAME, not by index: the grid sorts alphabetically, and photos on
// products that sort last are photos nobody can see in a screenshot. These two
// land in the first visible row on a phone.
const PHOTO_NAMES = ["Blue Band 250g", "Colgate 75ml"];
const PRODUCT_IMAGES = PRODUCTS.filter((p) => PHOTO_NAMES.includes(p.name)).map((p) => ({
  product_id: p.id,
  shop_id: SESSION.shop_id,
  user_id: SESSION.user_id,
  data: PIXEL,
  width: 256,
  height: 256,
  bytes: 4096,
  created_at: now,
  updated_at: now,
  synced_at: now,
}));

// Suppliers and a part-paid delivery, so Manage, Suppliers and both supplier
// reports render with real rows rather than their empty states.
const SUPPLIERS = [
  { id: "00000000-0000-4000-8000-00000000f001", name: "Bidco Distributor", phone: "0711 000 000", note: "Mafuta, sabuni" },
  { id: "00000000-0000-4000-8000-00000000f002", name: "Mumias Wholesale", phone: null, note: null },
].map((s) => ({ ...s, shop_id: SESSION.shop_id, is_active: true, created_at: now, updated_at: now }));

const PURCHASE_ID = "00000000-0000-4000-8000-00000000f101";
// A custom range (opens the date panel) and a month older than the phone keeps.
const dayOffset = (n) => new Date(Date.now() + 3 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
const rangeFrom = dayOffset(20);
const rangeTo = dayOffset(5);
const oldMonth = dayOffset(130).slice(0, 7);
const purchaseDay = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

// The shop's own account (0028): three days overdue, so the red reminder
// strip is on every screen, with big prices and the longest pay details.
const SHOP_ACCOUNT = {
  shop_name: "Duka ya Mama Njeri", role: "owner", shop_status: "active", paused_reason: null, paused_at: null,
  plan_code: "subscription", plan_name: "Subscription", sub_status: "active", period_end: dayOffset(3),
  is_admin: false, provider_name: "LogiQ Systems Kenya", support_phone: "+254712345678", support_email: "accounts.and.support@example.co.ke",
  lapsed: false, today: dayOffset(0), grace_days: 14, pause_on: dayOffset(-12),
  prices: { price_monthly: 125000, free_months_6: 1, free_months_12: 2, price_outright: 2500000, maintenance_yearly: 300000 },
  pay_code: "DL000000", pay_paybill: "24724700", pay_till: "98765432", pay_stk: true,
  pay_note: "Bank: Equity Bank, Kenyatta Avenue branch\nAccount 0123456789012, LogiQ Systems Kenya Limited",
};
// …and the same shop once the grace period is over: paused for not paying.
const LAPSED_ACCOUNT = {
  ...SHOP_ACCOUNT, shop_status: "paused", lapsed: true, period_end: dayOffset(20), pause_on: dayOffset(5),
  paused_reason: "The payment is overdue", paused_at: new Date(Date.now() - 5 * 86_400_000).toISOString(),
};
const MY_PAYMENTS = [
  { id: "mp1", paid_on: dayOffset(40), amount: 625000, method: "mpesa", reference: "SGH7X2K9LM", kind: "months", months: 6, free_months: 1, covers_until: dayOffset(3) },
  { id: "mp2", paid_on: dayOffset(220), amount: 125000, method: "mpesa", reference: null, kind: "months", months: 1, free_months: 0, covers_until: dayOffset(190) },
];
let currentAccount = SHOP_ACCOUNT;
// M-Pesa (0029): two payments that did not match, with long names and refs.
const MPESA_LIST = [
  { id: "tx1", source: "c2b", shop_id: null, shop_name: null, kind: null, months: null, amount: 2750, phone: "2547 ***** 126",
    receipt: "SLK3H7QX2B", bill_ref: "DUKA YA MAMA NJERI KISUMU", payer_name: "WANJIKU MWANGI KARIUKI", status: "unmatched",
    result: "no shop has this account number", created_at: flagAt },
  { id: "tx2", source: "stk", shop_id: ADMIN_SHOP, shop_name: "Duka ya Mama Njeri", kind: "months", months: 6, amount: 625000,
    phone: "254712345678", receipt: "SLK3H7QX2C", bill_ref: null, payer_name: null, status: "unmatched",
    result: "paid less than was asked", created_at: flagAt },
  { id: "tx3", source: "c2b", shop_id: ADMIN_SHOP, shop_name: "Duka ya Mama Njeri", kind: "months", months: 1, amount: 125000,
    phone: null, receipt: "SLK3H7QX2D", bill_ref: "DL000000", payer_name: "NJERI", status: "paid", result: "recorded", created_at: flagAt },
];
async function setAccount(page, account) {
  return page.evaluate(async (value) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("duka-lite");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ key: "account_status", value });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, account);
}
const PURCHASES = [
  {
    id: PURCHASE_ID,
    shop_id: SESSION.shop_id,
    user_id: SESSION.user_id,
    supplier_id: SUPPLIERS[0].id,
    invoice_ref: "INV-2291",
    total: 4350,
    note: null,
    business_date: purchaseDay,
    created_at: now,
    synced_at: now,
  },
];
const PURCHASE_MOVES = [
  [PRODUCTS[11], 10, 2500],
  [PRODUCTS[6], 20, 1850],
].map(([p, delta, cost], i) => ({
  id: `00000000-0000-4000-8000-00000000f2${String(i).padStart(2, "0")}`,
  shop_id: SESSION.shop_id,
  product_id: p.id,
  user_id: SESSION.user_id,
  delta,
  reason: "restock",
  buying_price: cost / delta,
  total_cost: cost,
  sale_id: null,
  batch_id: null,
  purchase_id: PURCHASE_ID,
  note: null,
  note_ref: "INV-2291",
  created_at: now,
  synced_at: now,
}));
const SUPPLIER_PAYMENTS = [
  { id: "00000000-0000-4000-8000-00000000f301", supplier_id: SUPPLIERS[0].id, purchase_id: PURCHASE_ID, amount: 2000, paid_from: "till_cash" },
  { id: "00000000-0000-4000-8000-00000000f302", supplier_id: SUPPLIERS[0].id, purchase_id: null, amount: 500, paid_from: "mpesa" },
].map((p) => ({
  ...p,
  shop_id: SESSION.shop_id,
  user_id: SESSION.user_id,
  note: null,
  business_date: purchaseDay,
  created_at: now,
  synced_at: now,
}));

// One credit note with a carton going back, so the account, the report and
// Closing render their credit rows rather than empty states.
const CREDIT_ID = "00000000-0000-4000-8000-00000000f401";
const SUPPLIER_CREDITS = [
  {
    id: CREDIT_ID,
    shop_id: SESSION.shop_id,
    user_id: SESSION.user_id,
    supplier_id: SUPPLIERS[0].id,
    purchase_id: PURCHASE_ID,
    credit_ref: "CN-118",
    reason: "damaged",
    amount: 250,
    settled_as: "account",
    note: null,
    business_date: purchaseDay,
    created_at: now,
    synced_at: now,
  },
];
const CREDIT_MOVES = [
  {
    id: "00000000-0000-4000-8000-00000000f501",
    shop_id: SESSION.shop_id,
    product_id: PRODUCTS[11].id,
    user_id: SESSION.user_id,
    delta: -1,
    reason: "supplier_return",
    buying_price: 250,
    total_cost: 250,
    sale_id: null,
    batch_id: null,
    supplier_credit_id: CREDIT_ID,
    note: null,
    note_ref: "CN-118",
    created_at: now,
    synced_at: now,
  },
];

async function seed(page, data) {
  return page.evaluate(async ({ session, products, sales, items, staff, counts, customers, debts, reminders, images, suppliers, purchases, moves, payments, credits }) => {
    const open = () =>
      new Promise((res, rej) => {
        const r = indexedDB.open("duka-lite");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    const db = await open();
    const put = (store, rows) =>
      new Promise((res, rej) => {
        const tx = db.transaction(store, "readwrite");
        const os = tx.objectStore(store);
        rows.forEach((row) => os.put(row));
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    await put("meta", [{ key: "session", value: session }]);
    await put("products", products);
    await put("sales", sales);
    await put("sale_items", items);
    await put("staff", staff);
    await put("cash_counts", counts);
    await put("customers", customers);
    await put("debt_entries", debts);
    await put("debt_reminders", reminders);
    await put("product_images", images);
    await put("suppliers", suppliers);
    await put("purchases", purchases);
    await put("stock_movements", moves);
    await put("supplier_payments", payments);
    await put("supplier_credits", credits);
    db.close();
    return true;
  }, data);
}

const browser = await chromium.launch();
const report = [];
let bad = 0;

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 1,
    hasTouch: vp.name !== "desktop",
  });
  // The browser's install offer, as Chrome hands it over: the desktop menu's
  // "Install app" and the phones' install strip are then laid out everywhere.
  await ctx.addInitScript(() => {
    window.__dukaInstall = { prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }), preventDefault() {} };
  });
  await ctx.route("**/rest/v1/sale_flags*", (route) => route.fulfill({ json: SALE_FLAGS }));
  await ctx.route("**/rest/v1/activity_log*", (route) => route.fulfill({ json: ACTIVITY }));
  // The provider's admin (0023), with long names, a paused shop and no phone.
  await ctx.route("**/rest/v1/rpc/admin_list_users*", (route) => route.fulfill({ json: ADMIN_USERS }));
  await ctx.route("**/rest/v1/rpc/admin_shop_detail*", (route) => route.fulfill({ json: ADMIN_DETAIL }));
  await ctx.route("**/rest/v1/rpc/admin_list_plans*", (route) => route.fulfill({ json: ADMIN_PLANS }));
  await ctx.route("**/rest/v1/rpc/admin_person_detail*", (route) => route.fulfill({ json: ADMIN_PERSON }));
  await ctx.route("**/rest/v1/rpc/is_platform_admin*", (route) => route.fulfill({ json: true }));
  await ctx.route("**/rest/v1/rpc/admin_billing_summary*", (route) => route.fulfill({ json: ADMIN_BILLING }));
  await ctx.route("**/rest/v1/rpc/admin_get_pricing*", (route) => route.fulfill({ json: ADMIN_PRICING }));
  await ctx.route("**/rest/v1/rpc/my_account_status*", (route) => route.fulfill({ json: currentAccount }));
  await ctx.route("**/rest/v1/rpc/my_payments*", (route) => route.fulfill({ json: MY_PAYMENTS }));
  await ctx.route("**/rest/v1/rpc/admin_mpesa_list*", (route) => route.fulfill({ json: MPESA_LIST }));
  await ctx.route("**/api/pay/status*", (route) =>
    route.fulfill({
      json: { ready: true, env: "sandbox", type: "paybill", shortcode: "174379", partyB: "174379",
        confirmUrl: "https://www.logiqshop.co.ke/api/pay/confirm/…" },
    }),
  );
  await ctx.route("**/rest/v1/rpc/admin_get_settings*", (route) =>
    route.fulfill({ json: { provider_name: "LogiQ", support_phone: "+254712345678", support_email: "support@example.com" } }),
  );
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // Open the app once so Dexie creates the database, then seed it.
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await seed(page, {
    session: SESSION,
    products: PRODUCTS,
    sales: SALES,
    items: SALE_ITEMS,
    staff: STAFF,
    counts: CASH_COUNTS,
    customers: CUSTOMERS,
    debts: DEBT_ENTRIES,
    reminders: DEBT_REMINDERS,
    images: PRODUCT_IMAGES,
    suppliers: SUPPLIERS,
    purchases: PURCHASES,
    moves: [...PURCHASE_MOVES, ...CREDIT_MOVES],
    payments: SUPPLIER_PAYMENTS,
    credits: SUPPLIER_CREDITS,
  });
  currentAccount = SHOP_ACCOUNT;
  await setAccount(page, SHOP_ACCOUNT);
  // The admin dashboard has its own sign-in (app/admin), stored under its own
  // key: give this browser one, so the admin pages are laid out, not the
  // admin sign-in page.
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem(
      "duka-admin-auth",
      JSON.stringify({
        access_token: "fixture.admin.token", refresh_token: "fixture-refresh", token_type: "bearer",
        expires_in: 3600, expires_at: exp,
        user: { id: "00000000-0000-4000-8000-0000000adfff", aud: "authenticated", role: "authenticated", email: "admin@example.com" },
      }),
    );
  });

  for (const route of [
    "/admin/login",
    "/sell",
    "/products",
    "/debts",
    `/debts/customer?id=${CUSTOMERS[1].id}`,
    "/closing",
    "/reports",
    `/reports?period=range&from=${rangeFrom}&to=${rangeTo}`,
    `/reports/products?period=calendar_month&from=${oldMonth}-01`,
    "/products/low-stock",
    "/products/new",
    "/products/adjust",
    "/products/history",
    "/products/restock",
    "/products/edit?id=00000000-0000-4000-8000-000000000100",
    "/products/expiry",
    "/reports/products",
    "/reports/stock",
    "/reports/trading",
    "/expenses",
    "/products/batches",
    "/reports/dispensing",
    "/manage",
    "/suppliers",
    `/suppliers/view?id=${SUPPLIERS[0].id}`,
    `/purchases/new?supplier=${SUPPLIERS[0].id}`,
    `/suppliers/credit?supplier=${SUPPLIERS[0].id}&purchase=${PURCHASE_ID}`,
    "/reports/sales",
    "/reports/sales?period=month",
    // Filtered: one way of paying, one person — the heading must say so in print.
    `/reports/sales?pay=mpesa&by=${KAMAU_ID}`,
    "/reports/purchases",
    "/reports/suppliers",
    "/settings",
    "/settings?tab=plan",
    "/sell?lapsed",
    "/help",
    "/activity",
    "/admin",
    "/admin?tab=settings",
    `/admin/client?shop=${ADMIN_DETAIL.shop.id}&user=${ADMIN_USERS[1].user_id}`,
    `/admin/client?user=${ADMIN_NOSHOP.user_id}`,
  ]) {
    // "?lapsed": the shop paused for not paying (0028) — the paused screen
    // with the way to pay on it. Every other page: overdue, with the strip.
    const account = route.endsWith("?lapsed") ? LAPSED_ACCOUNT : SHOP_ACCOUNT;
    if (account !== currentAccount) {
      currentAccount = account;
      await setAccount(page, account);
    }
    await page.goto(`${BASE}${route}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);

    // Build a cart on the Sell screen so the till panel is exercised.
    //
    // TEN distinct lines, not two. The cart list caps at 45vh with its own
    // scroll, and the picker at 38dvh, so the page only grows past the viewport
    // once the cart list reaches its cap. Below that everything fits, the
    // buried-content check has nothing to find, and it passes whether the
    // layout is right or not — which is exactly what it did at two lines, and
    // still did at six. A real sale is several items anyway.
    if (route === "/sell") {
      const tiles = page.locator("main button", { hasText: "KES" });
      const n = await tiles.count();
      if (n > 2) {
        for (let i = 0; i < Math.min(10, n); i++) {
          await tiles.nth(i).click();
          await page.waitForTimeout(120);
        }
        await tiles.nth(0).click(); // a second unit, so a line shows a count
        await page.waitForTimeout(400);
      }
    }

    // Open the chase sheet and the credit step — panels that only exist after
    // a tap, and therefore the ones most likely to overflow a 390px screen
    // unnoticed.
    // The refund sheet only exists after two taps, so it would never be
    // measured otherwise — and it is the densest panel on the screen.
    if (route === "/closing") {
      const show = page.getByRole("button", { name: /Show \/ refund|Show/ });
      if (await show.count()) {
        await show.first().click();
        await page.waitForTimeout(300);
        const refundBtn = page.getByRole("button", { name: "Refund" });
        if (await refundBtn.count()) {
          await refundBtn.first().click();
          await page.waitForTimeout(300);
          const why = page.getByRole("button", { name: /Rung up wrong/ });
          if (await why.count()) {
            await why.first().click();
            await page.waitForTimeout(300);
          }
          await page.screenshot({ path: `${OUT}/${vp.name}_closing_refund.png` });
        }
      }
    }

    if (route === "/debts") {
      const chase = page.getByRole("button", { name: "Chase" });
      if (await chase.count()) {
        await chase.first().click();
        await page.waitForTimeout(400);
      }
    }

    // The Sales report as it prints: letterhead, table, totals at the bottom.
    if (route.startsWith("/reports/sales") && !route.includes("month") && vp.name === "desktop") {
      await page.emulateMedia({ media: "print" });
      const name = route.includes("pay=") ? "sales_filtered_print" : "sales_print";
      await page.screenshot({ path: `${OUT}/${vp.name}_${name}.png`, fullPage: true });
      // …and as real A4 paper, the letterhead included.
      await page.pdf({ path: `${OUT}/${name}.pdf`, format: "A4", printBackground: false }).catch(() => {});
      await page.emulateMedia({ media: "screen" });
    }

    // The Sales report's other view: one line per day, the widest table.
    if (route === "/reports/sales?period=month") {
      const days = page.getByRole("button", { name: "Day by day" });
      if (await days.count()) {
        await days.click();
        await page.waitForTimeout(300);
      }
    }

    const slug = route.replace(/[\/?=]/g, "_") || "_root";

    // The price list (0027): the widest form in the admin.
    if (route === "/admin?tab=settings") {
      const form = page.locator("form", { has: page.getByRole("button", { name: "Save price list" }) });
      if (await form.count()) {
        await form.scrollIntoViewIfNeeded();
        await form.screenshot({ path: `${OUT}/${vp.name}${slug}_pricing.png` });
      }
    }

    // How to pay (0028): below the fold on every screen, with the longest
    // Paybill, Till and bank details.
    if (route === "/settings?tab=plan") {
      const card = page.locator("section", { has: page.getByRole("heading", { name: "Pay for Duka Lite" }) });
      if (await card.count()) {
        await card.scrollIntoViewIfNeeded();
        await card.screenshot({ path: `${OUT}/${vp.name}_plan_pay.png` });
      }
    }
    if (route === "/admin?tab=settings") {
      const form = page.locator("form", { has: page.getByRole("heading", { name: "How clients pay you" }) });
      if (await form.count()) {
        await form.scrollIntoViewIfNeeded();
        await form.screenshot({ path: `${OUT}/${vp.name}_admin_contacts.png` });
      }
    }

    // On a client, open "Record a payment" — only there after a tap.
    if (route.startsWith("/admin/client?shop")) {
      const rec = page.getByRole("button", { name: "+ Record a payment" });
      if (await rec.count()) {
        await rec.click();
        await page.waitForTimeout(300);
        const form = page.locator("form", { has: page.getByRole("button", { name: "Record payment" }) });
        await form.scrollIntoViewIfNeeded();
        await form.screenshot({ path: `${OUT}/${vp.name}_admin_payment.png` });
      }
    }

    // Open the delete-for-good box (0026), with the name or email half typed:
    // it only exists after a tap, sits at the very bottom, and carries the
    // longest strings on the page.
    if (route.startsWith("/admin/client")) {
      const del = page.getByRole("button", { name: /^Delete this (client|account)…$/ });
      if (await del.count()) {
        await del.first().click();
        await page.waitForTimeout(300);
        await page.getByLabel(/to confirm/).fill("Duka");
        const box = page.locator("section", { has: page.getByRole("button", { name: "Delete for good" }) });
        await box.scrollIntoViewIfNeeded();
        await box.screenshot({ path: `${OUT}/${vp.name}${slug}_delete.png` });
      }
    }

    await page.screenshot({ path: `${OUT}/${vp.name}${slug}.png`, fullPage: false });

    // Does the page reserve enough room below its content for the fixed bars?
    //
    // This is the invariant, and it is what the bug actually was: `main`
    // reserved 112px of bottom padding while the nav plus the running-total bar
    // occupied 147, so the last 35px could never be scrolled clear. The suite
    // was blind to it — buried content neither overflows nor is undersized, so
    // both existing checks passed while a real phone showed the cart panel cut
    // in half.
    //
    // Stated as `reserved >= furniture` rather than by hunting for covered
    // elements, which three earlier attempts got wrong in three different ways:
    // comparing rectangles flagged every scrollable page (content below the
    // fold is further down, not buried); doing it after scrolling to the bottom
    // still flagged tiles inside the picker's own scroll area (clipped by their
    // container, not by a bar); and hit-testing missed it entirely, because the
    // element a bar actually overlaps is a wrapper rather than a leaf.
    //
    // Measured HERE, before the checkout walk below, because the pinned total
    // only exists during the cart stage — afterwards there is no bar at all and
    // the check would pass without ever having looked.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(350);
    const barGap = await page.evaluate(() => {
      const vh = window.innerHeight;
      const bars = [...document.querySelectorAll("body *")].filter((el) => {
        if (getComputedStyle(el).position !== "fixed") return false;
        const r = el.getBoundingClientRect();
        // NOT `bottom >= vh`: bars stack. The running total sits at bottom-16,
        // 64px clear of the floor, and requiring a flush edge missed it —
        // which made the whole check measure the nav alone and pass.
        return r.height > 0 && r.top > vh / 2 && r.bottom > vh * 0.6;
      });
      if (!bars.length) return null;
      const furniture = Math.round(vh - Math.min(...bars.map((b) => b.getBoundingClientRect().top)));

      // The lowest point any real content reaches, in document coordinates.
      // "Real" means painted where it claims to be: an element scrolled out of
      // its own container fails the hit test and is skipped, which is what
      // keeps the capped product picker from counting.
      const y = window.scrollY;
      let lowest = 0;
      for (const el of document.querySelectorAll("main *")) {
        if (el.children.length > 0) continue;
        const t = (el.textContent || "").trim();
        if (!t) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        for (let n = el; n && n !== document.body; n = n.parentElement) {
          if (getComputedStyle(n).position === "fixed") { r.painted = false; break; }
        }
        if (r.painted === false) continue;
        const cx = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
        const cy = Math.min(Math.max(r.top + r.height / 2, 1), vh - 1);
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || (hit !== el && !el.contains(hit) && !hit.contains(el))) continue;
        lowest = Math.max(lowest, r.bottom + y);
      }

      return {
        furniture,
        reserved: Math.round(document.documentElement.scrollHeight - lowest),
      };
    });
    // A bar may cover the very bottom of the page only if the page keeps that
    // much empty room beneath its last content.
    await page.evaluate(() => window.scrollTo(0, 0));
    const barShortfall =
      barGap && barGap.reserved < barGap.furniture
        ? `reserves ${barGap.reserved}px below the content but the fixed bars occupy ${barGap.furniture}px`
        : null;

    // Walk the checkout steps too — that is where the layout differs most
    // between a phone (full-bleed step) and a desktop (side panel).
    if (route === "/sell") {
      const charge = page.getByRole("button", { name: "Charge" });
      if (await charge.count()) {
        await charge.first().click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${OUT}/${vp.name}_sell_pay.png` });

        await page.getByRole("button", { name: "Cash", exact: true }).first().click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${OUT}/${vp.name}_sell_cash.png` });

        // Back out to the payment step, then into the credit step, which now
        // carries the customer picker AND the part-payment block.
        await page.getByRole("button", { name: "Back" }).first().click();
        await page.waitForTimeout(250);
        const credit = page.getByRole("button", { name: /On credit/ });
        if (await credit.count()) {
          await credit.first().click();
          await page.waitForTimeout(300);
          const pick = page.locator("main li button").first();
          if (await pick.count()) {
            await pick.click();
            await page.waitForTimeout(300);
          }
          const partField = page.locator('input[type="number"]').first();
          if (await partField.count()) {
            await partField.fill("100");
            await page.waitForTimeout(300);
          }
          await page.screenshot({ path: `${OUT}/${vp.name}_sell_credit.png` });
        }
      }
    }

    // A <select> whose value matches no option silently shows the FIRST one,
    // so the screen can disagree with the record while nothing errors. Checked
    // in a real browser because that substitution is browser behaviour, not
    // something React or a unit test would reveal.
    // A <select> given a value that matches none of its options does NOT report
    // an empty value — the browser snaps to the FIRST option and reports that.
    // So the screen can confidently display "pc" for a product sold in "gunia"
    // while nothing errors and the stored record stays correct. A test looking
    // for an empty value never fires; the only honest check is to compare what
    // the select shows against the record it claims to be showing.
    const badSelects = route.startsWith("/products/edit")
      ? await page.evaluate(async () => {
          const id = new URL(location.href).searchParams.get("id");
          if (!id) return [];
          const db = await new Promise((res, rej) => {
            const r = indexedDB.open("duka-lite");
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
          });
          const product = await new Promise((res) => {
            const rq = db.transaction("products", "readonly").objectStore("products").get(id);
            rq.onsuccess = () => res(rq.result);
            rq.onerror = () => res(null);
          });
          db.close();
          if (!product) return [];

          const out = [];
          const check = (name, expected) => {
            const el = document.querySelector(`select[name="${name}"]`);
            if (!el) return;
            if (el.value !== (expected ?? "")) {
              out.push(`${name}: showing "${el.value}" for a record that says "${expected ?? ""}"`);
            }
          };
          check("unit", product.unit);
          check("category", product.category_id);
          return out;
        })
      : [];

    // Thumbnails: count the ones that actually DECODED. A blank-looking tile
    // can mean "no photo", "photo failed to decode", or "the seed silently did
    // not land", and a screenshot cannot tell those three apart —
    // `naturalWidth > 0` can.
    const thumbs =
      route === "/sell" || route === "/products"
        ? await page.evaluate(
            () =>
              [...document.querySelectorAll("main img")].filter(
                (i) => i.currentSrc.startsWith("data:image") && i.naturalWidth > 0,
              ).length,
          )
        : null;

    // Horizontal overflow is the classic responsive failure. Measure it.
    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      offenders: [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .slice(0, 5)
        .map((el) => `${el.tagName.toLowerCase()}.${(el.className || "").toString().slice(0, 60)}`),
    }));

    // Every interactive element must still clear 44px.
    const small = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll("button, a, input, select")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.height < 44) {
          out.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").trim().slice(0, 24)}" h=${Math.round(r.height)}`);
        }
      }
      return out.slice(0, 6);
    });

    report.push({
      viewport: vp.name,
      route,
      overflowPx: overflow.scrollW - overflow.clientW,
      offenders: overflow.offenders,
      smallTargets: small,
      thumbs,
      badSelects,
      barShortfall,
      errors: [...new Set(errors)].slice(0, 3),
    });
    errors.length = 0;
  }
  await ctx.close();
}

// Stale-build recovery must survive refactors: it is the thing that saves a
// shop when a deploy lands while their till is open, and it is invisible until
// it is needed. Verified here rather than trusted.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);

  const trial = async (message, presetGuard) => {
    await page.evaluate((g) => {
      window.__alive = 1;
      if (g) sessionStorage.setItem("duka-chunk-reload", "1");
      else sessionStorage.removeItem("duka-chunk-reload");
    }, presetGuard);
    await page.evaluate((m) => window.dispatchEvent(new ErrorEvent("error", { message: m })), message);
    await page.waitForTimeout(2000);
    return (await page.evaluate(() => window.__alive ?? null)) === null;
  };

  const recovered = await trial("ChunkLoadError: Loading chunk app/reports/page failed.", false);
  await page.waitForTimeout(400);
  const looped = await trial("ChunkLoadError: again", true);
  const overreacted = await trial("TypeError: unrelated", false);

  // Resource failures throw nothing, so they need their own trial. A missing
  // stylesheet is the nastiest case: the page works perfectly and renders as
  // unstyled HTML, with no error for the handler above to see. This also
  // guards the inline script as a whole — a syntax error in it (a regex
  // mangled by the template literal, say) kills every listener silently.
  const byResource = async (inject) => {
    await page.evaluate(() => {
      window.__alive = 1;
      sessionStorage.removeItem("duka-chunk-reload");
    });
    await page.evaluate(inject);
    await page.waitForTimeout(2200);
    return (await page.evaluate(() => window.__alive ?? null)) === null;
  };

  const cssRecovered = await byResource(() => {
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = "/_next/static/chunks/does-not-exist.css";
    document.head.appendChild(l);
  });
  await page.waitForTimeout(400);
  const imageIgnored = !(await byResource(() => {
    const i = document.createElement("img");
    i.src = "/does-not-exist.png";
    document.body.appendChild(i);
  }));

  const ok = recovered && !looped && !overreacted && cssRecovered && imageIgnored;
  if (!ok) bad++;
  console.log(
    `${ok ? "PASS " : "FAIL "} recovery  stale-build reload    ` +
      `${ok ? "" : `thrown=${recovered} looped=${looped} overreacted=${overreacted} css=${cssRecovered} imageIgnored=${imageIgnored}`}`,
  );
  await ctx.close();
}

// An attendant reaching an owner-only screen by URL (not the hidden link)
// used to succeed completely — the local write happened, an outbox entry
// queued, and RLS only refused it much later on sync, in a shape the sync
// engine did not recognise as final. The fix is a client-side redirect;
// verified here because it is easy to lose silently in a later refactor.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const attendantSession = { ...SESSION, role: "attendant", full_name: "Kamau" };

  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.evaluate((session) => {
    return new Promise((res, rej) => {
      const req = indexedDB.open("duka-lite");
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("meta", "readwrite");
        tx.objectStore("meta").put({ key: "session", value: session });
        tx.oncomplete = () => {
          db.close();
          res();
        };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
  }, attendantSession);

  let redirectedFromNew = false;
  let redirectedFromEdit = false;
  try {
    await page.goto(`${BASE}/products/new`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1200);
    redirectedFromNew = !new URL(page.url()).pathname.includes("/products/new");

    await page.goto(`${BASE}/products/edit?id=nonexistent`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1200);
    redirectedFromEdit = !new URL(page.url()).pathname.includes("/products/edit");
  } catch {
    /* leave both false — reported below */
  }

  const ok = redirectedFromNew && redirectedFromEdit;
  if (!ok) bad++;
  console.log(
    `${ok ? "PASS " : "FAIL "} guard     attendant blocked from owner screens    ` +
      `${ok ? "" : `new=${redirectedFromNew} edit=${redirectedFromEdit}`}`,
  );
  await ctx.close();
}

// Installing in browsers that give no one-tap install: the button is still
// there, and opens the steps for THAT browser. And "Not now" puts the phone
// strip away.
{
  const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";
  const result = {};
  try {
    const fx = await browser.newContext({ viewport: { width: 1280, height: 900 }, userAgent: FIREFOX });
    const p1 = await fx.newPage();
    await p1.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await p1.getByRole("button", { name: "Install Duka Lite on this device" }).click();
    const dlg = p1.getByRole("dialog", { name: "How to install Duka Lite" });
    await dlg.waitFor({ timeout: 3000 });
    result.firefoxSteps = (await dlg.textContent()).includes("Edge");
    await p1.screenshot({ path: `${OUT}/desktop_install_firefox.png` });
    await p1.keyboard.press("Escape");
    await p1.waitForTimeout(200);
    result.escapeCloses = !(await dlg.isVisible());
    await fx.close();

    const ip = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, hasTouch: true });
    const p2 = await ip.newPage();
    await p2.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await seed(p2, { session: SESSION, products: [], sales: [], items: [], staff: STAFF, counts: [], customers: [], debts: [],
      reminders: [], images: [], suppliers: [], purchases: [], moves: [], payments: [], credits: [] }).catch(() => {});
    await p2.goto(`${BASE}/sell`, { waitUntil: "networkidle" });
    await p2.waitForTimeout(600);
    const strip = p2.getByRole("button", { name: "Install", exact: true });
    result.stripShown = await strip.isVisible();
    await strip.click();
    const dlg2 = p2.getByRole("dialog", { name: "How to install Duka Lite" });
    await dlg2.waitFor({ timeout: 3000 });
    result.iphoneSteps = (await dlg2.textContent()).includes("Add to Home Screen");
    await p2.screenshot({ path: `${OUT}/mobile_install_iphone.png` });
    await p2.getByRole("button", { name: "Got it" }).click();
    await p2.getByRole("button", { name: "Not now" }).click();
    await p2.waitForTimeout(200);
    result.notNowHides = !(await strip.isVisible());
    await p2.reload({ waitUntil: "networkidle" });
    await p2.waitForTimeout(600);
    result.staysHidden = !(await p2.getByRole("button", { name: "Install", exact: true }).isVisible());
    await ip.close();
  } catch (e) {
    result.error = String(e).slice(0, 200);
  }
  const ok = result.firefoxSteps && result.escapeCloses && result.stripShown && result.iphoneSteps &&
    result.notNowHides && result.staysHidden;
  if (!ok) bad++;
  console.log(`${ok ? "PASS " : "FAIL "} install   steps per browser, Not now    ${ok ? "" : JSON.stringify(result)}`);
}

await browser.close();

for (const r of report) {
  const problems = [];
  if (r.overflowPx > 0) problems.push(`H-OVERFLOW ${r.overflowPx}px ${JSON.stringify(r.offenders)}`);
  if (r.smallTargets.length) problems.push(`SMALL ${JSON.stringify(r.smallTargets)}`);
  if (r.barShortfall) {
    problems.push(`BURIED: the page ${r.barShortfall}`);
  }
  if (r.badSelects?.length) {
    problems.push(`SELECT disagrees with the record: ${JSON.stringify(r.badSelects)}`);
  }
  if (r.thumbs !== null && r.thumbs !== PRODUCT_IMAGES.length) {
    problems.push(`THUMBS expected ${PRODUCT_IMAGES.length} decoded photos, saw ${r.thumbs}`);
  }
  // The seeded session is a local fixture, not a real auth token, so every
  // call to Supabase is refused (401) or unreachable (404 on a project without
  // the latest migrations). That is the point of the fixture — the UI must
  // render regardless — so those are not layout failures.
  const realErrors = r.errors.filter(
    (e) => !/\b(401|404)\b/.test(e) && !e.toLowerCase().includes("supabase"),
  );
  if (realErrors.length) problems.push(`JSERR ${JSON.stringify(realErrors)}`);
  if (problems.length) bad++;
  console.log(
    `${problems.length ? "FAIL " : "PASS "} ${r.viewport.padEnd(8)} ${r.route.padEnd(22)} ${problems.join(" | ")}`,
  );
}
console.log(
  bad === 0
    ? `\nALL LAYOUT CHECKS PASSED (${report.length} screen/width combinations)`
    : `\n${bad} ISSUE(S)`,
);
process.exit(bad === 0 ? 0 : 1);
