/**
 * The price list and billing arithmetic (src/lib/billing.ts): what each
 * option costs, what a payment buys, and the one-line state the admin sees.
 * The database (admin_take_payment, test:admin) does the same sums; these
 * must agree with it.
 *
 * Run: npm run test:billing
 */
import {
  addMonths,
  billingState,
  daysBetween,
  payOption,
  paymentCovers,
  pauseDay,
  payCode,
  reminderFor,
  termLabel,
  termPrice,
  type Pricing,
} from "../src/lib/billing";

let failures = 0;
const expect = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};

// --- dates -----------------------------------------------------------------
expect("a month on keeps the day", addMonths("2026-12-03", 1) === "2027-01-03", addMonths("2026-12-03", 1));
expect("…but not past the end of a short month", addMonths("2027-01-31", 1) === "2027-02-28", addMonths("2027-01-31", 1));
expect("…and a leap year's February", addMonths("2028-01-31", 1) === "2028-02-29", addMonths("2028-01-31", 1));
expect("a year on", addMonths("2026-12-03", 12) === "2027-12-03");
expect("days between, either way", daysBetween("2026-12-03", "2026-12-10") === 7 && daysBetween("2026-12-10", "2026-12-03") === -7);

// --- the price list ------------------------------------------------------------
const p: Pricing = {
  billing_on: true, price_monthly: 1000, free_months_6: 1, free_months_12: 2,
  price_outright: 30000, maintenance_yearly: 3000, trial_days: 14, grace_days: 14,
};
expect("1 month = the monthly price", termPrice(p, 1) === 1000);
expect("3 months = 3 × monthly", termPrice(p, 3) === 3000);
expect("6 months = the price of 5", termPrice(p, 6) === 5000);
expect("12 months = the price of 10", termPrice(p, 12) === 10000);
expect("the free months are the provider's to change", termPrice({ ...p, free_months_12: 3 }, 12) === 9000);
expect("labels say what is free", termLabel(p, 6) === "6 months (1 free)" && termLabel(p, 3) === "3 months", termLabel(p, 6));
expect("no monthly price, no term price", termPrice({ ...p, price_monthly: null }, 6) === null);
expect("outright and maintenance come from the list", payOption(p, "outright").amount === 30000 && payOption(p, "maintenance").amount === 3000);

// --- what a payment buys ----------------------------------------------------------
expect("1 month from the day paid", paymentCovers({ kind: "months", months: 1, paidOn: "2026-12-03", currentEnd: null }) === "2027-01-03");
expect("6 months covers 6 months (the free one is in the price)", paymentCovers({ kind: "months", months: 6, paidOn: "2026-12-03", currentEnd: null }) === "2027-06-03");
expect("paying early loses no days", paymentCovers({ kind: "months", months: 1, paidOn: "2026-12-03", currentEnd: "2026-12-20" }) === "2027-01-20");
expect("paying late does not backdate", paymentCovers({ kind: "months", months: 3, paidOn: "2026-12-03", currentEnd: "2026-11-15" }) === "2027-03-03");
expect("paying in a trial starts after the trial", paymentCovers({ kind: "months", months: 12, paidOn: "2026-12-03", currentEnd: "2026-12-17" }) === "2027-12-17");
expect("outright includes a year from the day paid", paymentCovers({ kind: "outright", paidOn: "2026-12-03", currentEnd: "2027-05-01" }) === "2027-12-03");
expect("maintenance adds a year to the paid-up date", paymentCovers({ kind: "maintenance", paidOn: "2027-11-30", currentEnd: "2027-12-03" }) === "2028-12-03");

// --- where a shop stands -------------------------------------------------------
const today = "2026-12-03";
const st = (planCode: string, status: string, periodEnd: string | null) => billingState({ planCode, status, periodEnd, today });
expect("a free shop is just Free, never due", st("free", "active", "2020-01-01").kind === "free");
expect("a trial shows days left", st("subscription", "trialing", "2026-12-17").label === "Trial · 14 days left", st("subscription", "trialing", "2026-12-17").label);
expect("…and the last day", st("subscription", "trialing", "2026-12-03").label === "Trial ends today");
expect("an ended trial is overdue", st("subscription", "trialing", "2026-12-01").label === "Trial ended 2 days ago");
expect("due within 7 days", st("subscription", "active", "2026-12-10").label === "Payment due in 7 days", st("subscription", "active", "2026-12-10").label);
expect("…one day, singular", st("subscription", "active", "2026-12-04").label === "Payment due in 1 day");
expect("outright: maintenance due", st("outright", "active", "2026-12-05").label === "Maintenance due in 2 days");
expect("outright: maintenance overdue", st("outright", "active", "2026-11-30").label === "Maintenance overdue 3 days");
expect("paid further ahead", st("subscription", "active", "2027-01-03").label === "Paid until 3 Jan 2027", st("subscription", "active", "2027-01-03").label);
expect("overdue counts the days", st("subscription", "active", "2026-11-30").label === "Overdue 3 days" && st("subscription", "active", "2026-11-30").days === -3);
expect("no date says so", st("subscription", "active", null).kind === "unset");
expect("cancelled", st("subscription", "cancelled", "2027-01-03").kind === "cancelled");

// --- the automatic pause and the reminders (0028) ----------------------------
const g = (planCode: string, status: string, periodEnd: string | null) =>
  billingState({ planCode, status, periodEnd, today, graceDays: 14 });
expect("in the grace period it is still just overdue", g("subscription", "active", "2026-11-19").kind === "overdue");
expect("after it, paused", g("subscription", "active", "2026-11-18").label === "Paused · unpaid 15 days", g("subscription", "active", "2026-11-18").label);
expect("…a trial too", g("subscription", "trialing", "2026-11-01").label === "Paused · trial ended 32 days ago");
expect("…never a free shop", g("free", "active", "2020-01-01").kind === "free");
expect("the pause day is the day after the grace period", pauseDay("2026-12-03", 14) === "2026-12-18" && pauseDay("2027-02-20", 14) === "2027-03-07");
expect("the pay code matches the database's", payCode("3f9a2c1d-0000-4000-8000-000000000000") === "DL3F9A2C");

const rem = (planCode: string, status: string, periodEnd: string | null) =>
  reminderFor({ planCode, status, periodEnd, today, graceDays: 14 });
expect("no reminder six days out", rem("subscription", "active", "2026-12-09") === null);
expect("a reminder from five days out", rem("subscription", "active", "2026-12-08")?.text === "Your Duka Lite subscription ends in 5 days.", rem("subscription", "active", "2026-12-08")?.text);
expect("…on the day", rem("subscription", "active", "2026-12-03")?.text === "Your Duka Lite subscription ends today.");
expect("a trial's end", rem("subscription", "trialing", "2026-12-04")?.text === "Your free trial ends in 1 day.");
expect("outright: maintenance due", rem("outright", "active", "2026-12-06")?.text === "Your yearly maintenance is due in 3 days.");
const late = rem("subscription", "active", "2026-11-30");
expect("overdue: says when it pauses", late?.tone === "danger" && late.pauseOn === "2026-12-15" && /3 days overdue.*15 Dec 2026/.test(late.text), late?.text);
expect("…until the last day of grace", rem("subscription", "active", "2026-11-19")?.pauseOn === "2026-12-04");
expect("…then the paused screen takes over", rem("subscription", "active", "2026-11-18") === null);
expect("never for a free or cancelled shop", rem("free", "active", "2026-12-03") === null && rem("subscription", "cancelled", "2026-12-03") === null);

console.log(failures ? `\n${failures} BILLING CHECK(S) FAILED` : "\nALL BILLING CHECKS PASSED");
process.exit(failures ? 1 : 0);
