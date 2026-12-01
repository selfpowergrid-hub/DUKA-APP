/**
 * Report periods — the date arithmetic behind "choose any month or range".
 *
 * Pure functions, so these run instantly; they pin down the edges that are
 * easy to get quietly wrong: month lengths, leap years, the current month
 * running only to today, like-for-like comparisons, and round-tripping a
 * period through the URL so a drill-down reports exactly the same days.
 *
 * Run: npm run test:periods
 */
import {
  buildPeriod,
  calendarMonth,
  comparisonLabel,
  MAX_RANGE_DAYS,
  periodBetween,
  periodFromParams,
  periodQuery,
  previousPeriod,
} from "../src/lib/reports";
import { businessDate } from "../src/lib/format";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const params = (q: string) => new URLSearchParams(q);
const today = businessDate();

// --- named months -------------------------------------------------------------
const aug = calendarMonth("2026-08", "2026-12-01");
expect("August has 31 days, 1st to 31st", aug.dates.length === 31 && aug.from === "2026-08-01" && aug.to === "2026-08-31");
expect("…and is labelled by name", aug.label === "August 2026", aug.label);
expect("February 2028 is a leap month (29 days)", calendarMonth("2028-02", "2028-12-01").dates.length === 29);
expect("February 2027 has 28", calendarMonth("2027-02", "2027-12-01").dates.length === 28);
const thisMonth = calendarMonth("2026-12", "2026-12-15");
expect(
  "the current month runs only to today, and says so",
  thisMonth.to === "2026-12-15" && thisMonth.dates.length === 15 && thisMonth.label.endsWith("(to date)"),
  `${thisMonth.to} · ${thisMonth.label}`,
);

// --- comparisons ----------------------------------------------------------------
const prevAug = previousPeriod(aug);
expect("a whole month compares with the whole month before", prevAug.from === "2026-07-01" && prevAug.dates.length === 31);
expect("…called 'previous month'", comparisonLabel(aug) === "previous month");
const prevThis = previousPeriod(thisMonth);
expect(
  "a month to date compares like for like: the same days of last month",
  prevThis.from === "2026-11-01" && prevThis.to === "2026-11-15" && prevThis.dates.length === 15,
  `${prevThis.from}..${prevThis.to}`,
);
expect("…called 'same days last month'", comparisonLabel(thisMonth) === "same days last month");
const march = calendarMonth("2027-03", "2027-12-01");
const prevMarch = previousPeriod(march);
expect("March against February cannot borrow days February does not have", prevMarch.to === "2027-02-28" && prevMarch.dates.length === 28);
const jan = previousPeriod(calendarMonth("2027-01", "2027-12-01"));
expect("January's previous month is December of the year before", jan.from === "2026-12-01");
const day = buildPeriod("day", "2026-11-18");
expect("a single day still compares with the same weekday last week", previousPeriod(day).to === "2026-11-11");

// --- ranges -------------------------------------------------------------------------
const r = periodBetween("2026-09-10", "2026-10-05");
expect("a range includes both ends", r.dates.length === 26 && r.from === "2026-09-10" && r.to === "2026-10-05");
const pr = previousPeriod(r);
expect("…and compares with the same number of days just before", pr.dates.length === 26 && pr.to === "2026-09-09");
expect("…called 'previous 26 days'", comparisonLabel(r) === "previous 26 days");
expect("dates typed the wrong way round are swapped, not refused", periodBetween("2026-10-05", "2026-09-10").from === "2026-09-10");
expect("a one-day range is a day", periodBetween("2026-10-05", "2026-10-05").kind === "day");
expect(
  `a range is capped at ${MAX_RANGE_DAYS} days`,
  periodBetween("2020-01-01", "2026-01-01").dates.length === MAX_RANGE_DAYS,
);

// --- through the URL and back ------------------------------------------------------
for (const p of [aug, r, buildPeriod("week", today), buildPeriod("day", today), calendarMonth(today.slice(0, 7))]) {
  const back = periodFromParams(params(periodQuery(p)));
  expect(
    `${p.kind} survives the round trip through a link (${p.label})`,
    back.kind === p.kind && back.from === p.from && back.to === p.to,
    `${back.kind} ${back.from}..${back.to}`,
  );
}
expect("an old-style link (?period=week&end=…) still works", periodFromParams(params("period=week&end=2026-11-30")).to === "2026-11-30");
expect("a mangled link falls back instead of crashing", periodFromParams(params("period=range&from=garbage")).kind === "week");
expect("a future date in a link is pulled back to today", periodFromParams(params("period=range&from=2020-01-01&to=2999-01-01")).to <= today);

console.log(failures ? `\n${failures} PERIOD CHECK(S) FAILED` : "\nALL PERIOD CHECKS PASSED");
process.exit(failures ? 1 : 0);
