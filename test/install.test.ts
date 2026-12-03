/**
 * Installing the app (src/lib/install.ts): every browser gets the right
 * offer — a one-tap install where the browser allows it, otherwise the steps
 * for THAT browser — and the early capture script is valid JavaScript.
 *
 * Run: npm run test:install
 */
import { detectBrowser, installSteps, INSTALL_CAPTURE, type BrowserKind } from "../src/lib/install";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const UA: [string, string, number, BrowserKind][] = [
  ["Chrome on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 0, "chromium-desktop"],
  ["Edge on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", 0, "chromium-desktop"],
  ["Opera on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0", 0, "chromium-desktop"],
  ["Chrome on a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 0, "chromium-desktop"],
  ["Safari on a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15", 0, "mac-safari"],
  ["Firefox on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", 0, "firefox-desktop"],
  ["Chrome on Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", 5, "chromium-android"],
  ["Firefox on Android", "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0", 5, "firefox-android"],
  ["Samsung Internet", "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", 5, "samsung"],
  ["Safari on iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1", 5, "ios"],
  ["Chrome on iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", 5, "ios"],
  ["iPad (says it is a Mac)", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15", 5, "ios"],
  ["Facebook's own browser", "Mozilla/5.0 (Linux; Android 13; SM-A135F Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]", 5, "in-app"],
  ["An Android app's web view", "Mozilla/5.0 (Linux; Android 13; Infinix X6833B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36", 5, "in-app"],
];
for (const [name, ua, touch, want] of UA) {
  const got = detectBrowser(ua, touch);
  expect(`${name} → ${want}`, got === want, got);
}

const kinds: BrowserKind[] = ["ios", "mac-safari", "firefox-desktop", "firefox-android", "samsung", "in-app", "chromium-android", "chromium-desktop", "other"];
expect("every browser has a title and at least two steps", kinds.every((k) => installSteps(k).title && installSteps(k).steps.length >= 2));
expect("the iPhone steps say Add to Home Screen", installSteps("ios").steps.some((s) => s.includes("Add to Home Screen")));
expect("the Mac steps say Add to Dock", installSteps("mac-safari").steps.some((s) => s.includes("Add to Dock")));
expect("Firefox on a computer is pointed to Edge or Chrome", installSteps("firefox-desktop").steps.some((s) => s.includes("Edge")));

// The capture script runs before React: a syntax error there would be silent.
let parsed = true;
try {
  new Function(INSTALL_CAPTURE);
} catch (e) {
  parsed = false;
  console.error(e);
}
expect("the early capture script is valid JavaScript", parsed);

// …and it actually parks the browser's offer and stops the browser's own bar.
const listeners: Record<string, (e: unknown) => void> = {};
const win: Record<string, unknown> = {
  addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f),
  dispatchEvent: () => true,
};
new Function("window", "addEventListener", "dispatchEvent", "localStorage", "Event", INSTALL_CAPTURE)(
  win, win.addEventListener, win.dispatchEvent, { setItem() {} }, class { constructor(public type: string) {} },
);
let prevented = false;
const offer = { preventDefault: () => (prevented = true) };
listeners["beforeinstallprompt"]?.(offer);
expect("the offer is kept for the Install button", win.__dukaInstall === offer && prevented);
listeners["appinstalled"]?.({});
expect("once installed, the offer is cleared", win.__dukaInstall === null);

console.log(failures ? `\n${failures} INSTALL CHECK(S) FAILED` : "\nALL INSTALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
