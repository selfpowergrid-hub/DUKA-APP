/**
 * Installing the app: a desktop icon, a home-screen icon, its own window.
 *
 * Duka Lite is a PWA (manifest + service worker), so every modern browser can
 * install it — but only Chromium browsers (Chrome, Edge, Opera, Brave,
 * Samsung Internet) let a page show its own one-tap Install button, by handing
 * it a `beforeinstallprompt` event. Safari and Firefox never do; there the
 * install lives in the browser's own menu, and the most a page can do is say
 * exactly where. So the button is shown everywhere, and does what the browser
 * allows: install at once, or open the steps for THAT browser.
 *
 * The event fires once, early, on page load — not again on client-side
 * navigation. A listener that waits for Settings to mount misses it, so an
 * inline script in the document (app/layout.tsx, INSTALL_CAPTURE) catches it
 * before React starts and parks it on `window`. This module reads it from
 * there.
 *
 * An installed app updates itself: it is the website in its own window, so
 * every deploy reaches it the next time it opens online. Nobody re-installs.
 */

export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __dukaInstall?: InstallPromptEvent | null;
  }
}

/** Fired on window whenever the install state changes (see INSTALL_CAPTURE). */
export const INSTALL_EVENT = "duka-install-change";
/** Remembered once the app has been installed or run installed on this device. */
export const INSTALLED_KEY = "duka-installed";
/** The phone strip's "Not now", remembered for a while. */
export const DISMISSED_KEY = "duka-install-dismissed";
export const DISMISS_DAYS = 30;

/**
 * The inline script for the document head. Plain ES5 inside a template
 * literal: no regexes or backslashes (the literal would eat them).
 */
export const INSTALL_CAPTURE = `(function(){
  function tell(){try{dispatchEvent(new Event("${INSTALL_EVENT}"));}catch(e){}}
  addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__dukaInstall=e;tell();});
  addEventListener("appinstalled",function(){
    window.__dukaInstall=null;
    try{localStorage.setItem("${INSTALLED_KEY}","1");}catch(e){}
    tell();
  });
})();`;

export type BrowserKind =
  | "ios" // iPhone/iPad, any browser: Share → Add to Home Screen
  | "mac-safari" // Safari on a Mac: File → Add to Dock
  | "firefox-desktop"
  | "firefox-android"
  | "samsung"
  | "in-app" // a link opened inside Facebook, Instagram or another app's own browser
  | "chromium-android"
  | "chromium-desktop"
  | "other";

/** Which browser this is, from its user agent. Pure, so it can be tested. */
export function detectBrowser(ua: string, maxTouchPoints = 0): BrowserKind {
  const has = (s: string) => ua.includes(s);
  // iPadOS reports itself as a Mac; a Mac with a touchscreen is an iPad.
  const ios = has("iPhone") || has("iPad") || has("iPod") || (has("Macintosh") && maxTouchPoints > 1);
  if (ios) return "ios";
  if (has("FBAN") || has("FBAV") || has("Instagram") || has("; wv)")) return "in-app";
  const android = has("Android");
  if (has("Firefox/")) return android ? "firefox-android" : "firefox-desktop";
  if (has("SamsungBrowser")) return "samsung";
  const chromium = has("Chrome/") || has("Chromium/") || has("Edg/") || has("OPR/");
  if (chromium) return android ? "chromium-android" : "chromium-desktop";
  if (has("Macintosh") && has("Safari/")) return "mac-safari";
  return "other";
}

/** Where the install lives in this browser, step by step. */
export function installSteps(kind: BrowserKind): { title: string; steps: string[]; note?: string } {
  switch (kind) {
    case "ios":
      return {
        title: "Add Duka Lite to your home screen",
        steps: [
          "Tap the Share button — the square with an arrow. In Safari it is at the bottom; in Chrome or Edge, in the address bar at the top.",
          "Scroll down and tap “Add to Home Screen”.",
          "Tap Add. Duka Lite is now an icon on your home screen.",
        ],
        note: "On older iPhones (before iOS 16.4) only Safari can do this — open this page in Safari first.",
      };
    case "mac-safari":
      return {
        title: "Add Duka Lite to your Dock",
        steps: [
          "In the menu bar at the top of the screen, click File.",
          "Click “Add to Dock…”, then Add.",
          "Duka Lite is now in your Dock and in Launchpad, in its own window.",
        ],
        note: "This needs macOS Sonoma or newer. On an older Mac, open this page in Chrome or Edge and install from there.",
      };
    case "firefox-desktop":
      return {
        title: "Install Duka Lite on this computer",
        steps: [
          "If your Firefox shows an “Add to taskbar” icon at the right end of the address bar, click it.",
          "If it does not, open this same address in Microsoft Edge (already on every Windows computer) or Google Chrome.",
          "There, click Install app — Duka Lite gets its own icon on the desktop and taskbar.",
        ],
        note: "Most versions of Firefox on a computer cannot install apps; Edge and Chrome can.",
      };
    case "firefox-android":
      return {
        title: "Add Duka Lite to your home screen",
        steps: [
          "Tap the menu (⋮) next to the address bar.",
          "Tap “Add app to Home screen” (on some versions “Install” or “Add to Home screen”).",
          "Tap Add. Duka Lite is now an icon on your home screen.",
        ],
      };
    case "samsung":
      return {
        title: "Add Duka Lite to your home screen",
        steps: [
          "Tap the menu (☰) at the bottom right.",
          "Tap “Add page to”, then “Home screen”.",
          "Tap Add. Duka Lite is now an icon on your home screen.",
        ],
      };
    case "in-app":
      return {
        title: "Open Duka Lite in your browser first",
        steps: [
          "This page opened inside another app, which cannot install apps.",
          "Tap the menu (⋮ or …) and choose “Open in browser” (or “Open in Chrome”).",
          "In the browser, tap Install app again.",
        ],
      };
    case "chromium-android":
      return {
        title: "Add Duka Lite to your home screen",
        steps: [
          "Tap the menu (⋮) at the top right of the browser.",
          "Tap “Install app” or “Add to Home screen”.",
          "Tap Install. Duka Lite is now an icon on your home screen.",
        ],
        note: "If it is already installed, open it from its icon instead.",
      };
    case "chromium-desktop":
      return {
        title: "Install Duka Lite on this computer",
        steps: [
          "Click the install icon at the right end of the address bar (a screen with a down arrow).",
          "No icon? Open the browser menu (⋮ or …). In Chrome: “Cast, save and share” → “Install page as app”. In Edge: “Apps” → “Install this site as an app”.",
          "Click Install. Duka Lite gets its own icon on the desktop, Start menu and taskbar.",
        ],
        note: "If it is already installed, open it from its desktop icon instead.",
      };
    default:
      return {
        title: "Install Duka Lite",
        steps: [
          "Open your browser’s menu and look for “Install”, “Add to Home screen” or “Add to Dock”.",
          "If there is none, open this address in Chrome, Edge or Safari and install from there.",
        ],
      };
  }
}

/** Running as the installed app right now? */
export function runningInstalled(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: minimal-ui)").matches ||
    (window.navigator as { standalone?: boolean }).standalone === true
  );
}

/** Installed on this device, as far as this browser can tell. */
export function knownInstalled(): boolean {
  if (runningInstalled()) return true;
  try {
    return localStorage.getItem(INSTALLED_KEY) === "1";
  } catch {
    return false;
  }
}
