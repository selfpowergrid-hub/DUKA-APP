"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Notice } from "@/components/ui";
import {
  DISMISS_DAYS,
  DISMISSED_KEY,
  INSTALL_EVENT,
  INSTALLED_KEY,
  detectBrowser,
  installSteps,
  knownInstalled,
  runningInstalled,
  type BrowserKind,
} from "@/lib/install";

/**
 * Installing the app, offered in every browser (see lib/install.ts):
 *
 *   - InstallButton — the full panel in Settings and Help;
 *   - InstallRailButton — "Install app" in the desktop menu;
 *   - InstallStrip — a slim strip on phones, with "Not now";
 *   - InstallLink — on the sign-in page, before anyone is signed in.
 *
 * Each one installs in one tap where the browser allows it (Chrome, Edge and
 * the other Chromium browsers) and elsewhere opens the steps for THAT browser.
 * None shows once the app is installed.
 */

function subscribe(cb: () => void) {
  window.addEventListener(INSTALL_EVENT, cb);
  const mq = window.matchMedia?.("(display-mode: standalone)");
  mq?.addEventListener("change", cb);
  return () => {
    window.removeEventListener(INSTALL_EVENT, cb);
    mq?.removeEventListener("change", cb);
  };
}
const tell = () => window.dispatchEvent(new Event(INSTALL_EVENT));
const NO_CHANGE = () => () => {};

/** Chromium browsers hand over a one-tap install; when none has come, the app is most likely installed already. */
const ONE_TAP: BrowserKind[] = ["chromium-android", "chromium-desktop"];

function dismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISSED_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86_400_000;
  } catch {
    return false;
  }
}

function useInstall() {
  const prompt = useSyncExternalStore(subscribe, () => window.__dukaInstall ?? null, () => null);
  const flagged = useSyncExternalStore(subscribe, knownInstalled, () => false);
  const standalone = useSyncExternalStore(subscribe, runningInstalled, () => false);
  const kind = useSyncExternalStore(
    NO_CHANGE,
    () => detectBrowser(navigator.userAgent, navigator.maxTouchPoints),
    () => "other" as BrowserKind,
  );
  // A browser that still offers to install says it is NOT installed — it was
  // removed since — so the remembered flag gives way to it.
  const installed = standalone || (flagged && !prompt);

  useEffect(() => {
    try {
      if (runningInstalled()) localStorage.setItem(INSTALLED_KEY, "1");
      else if (prompt) localStorage.removeItem(INSTALLED_KEY);
    } catch {
      /* private mode: nothing to remember */
    }
  }, [prompt]);

  /** Whether to offer at all: not installed, and either a one-tap install or steps worth showing. */
  const offer = !installed && (!!prompt || !ONE_TAP.includes(kind));

  /** True if the browser's own install window was shown; false if the steps should be. */
  const install = useCallback(async (): Promise<boolean> => {
    const p = window.__dukaInstall;
    if (!p) return false;
    try {
      await p.prompt();
      await p.userChoice;
    } finally {
      // Single use, whatever the answer.
      window.__dukaInstall = null;
      tell();
    }
    return true;
  }, []);

  return { prompt, installed, standalone, kind, offer, install };
}

function DownloadIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

function Steps({ kind }: { kind: BrowserKind }) {
  const s = installSteps(kind);
  return (
    <div>
      <p className="font-semibold">{s.title}</p>
      <ol className="mt-2 ml-5 flex list-decimal flex-col gap-1.5 text-sm">
        {s.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {s.note && <p className="mt-2 text-sm text-muted">{s.note}</p>}
    </div>
  );
}

const UPDATES =
  "Updates arrive by themselves: each time the app opens with internet it is the latest version. Nobody installs it again.";

/** The steps, in a proper dialog: Escape and the backdrop close it. */
function StepsDialog({ kind, open, onClose }: { kind: BrowserKind; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-label="How to install Duka Lite"
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-5 text-ink shadow-xl backdrop:bg-black/40"
    >
      <Steps kind={kind} />
      <p className="mt-3 rounded-xl bg-panel p-3 text-sm">{UPDATES}</p>
      <div className="mt-4 flex justify-end">
        <Button variant="neutral" onClick={onClose} className="sm:w-32">
          Got it
        </Button>
      </div>
    </dialog>
  );
}

/** One tap: the browser's install window if it offers one, else the steps. */
function useInstallAction() {
  const state = useInstall();
  const [stepsOpen, setStepsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const shown = await state.install();
      if (!shown) setStepsOpen(true);
    } finally {
      setBusy(false);
    }
  };
  const dialog = <StepsDialog kind={state.kind} open={stepsOpen} onClose={() => setStepsOpen(false)} />;
  return { ...state, go, busy, dialog };
}

/** Desktop menu: "Install app", above Help. Styled by the shell, whose frame it sits in. */
export function InstallRailButton({ className = "" }: { className?: string }) {
  const a = useInstallAction();
  if (!a.offer) return null;
  return (
    <>
      <button
        type="button"
        onClick={a.go}
        disabled={a.busy}
        className={`flex min-h-11 items-center gap-3 rounded-xl px-4 text-sm font-semibold transition-colors disabled:opacity-50 ${className}`}
      >
        <DownloadIcon />
        Install app
      </button>
      {a.dialog}
    </>
  );
}

/** Phones and tablets: a slim strip under the header, until installed or put off. */
export function InstallStrip() {
  const a = useInstallAction();
  const dismissed = useSyncExternalStore(subscribe, dismissedRecently, () => true);
  if (!a.offer || dismissed) return null;
  return (
    <div className="no-print mx-3 mt-3 flex items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2 shadow-sm lg:hidden">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand">
        <DownloadIcon />
      </span>
      <p className="min-w-0 flex-1 text-sm leading-snug">
        <span className="font-semibold">Install Duka Lite</span>
        <span className="block text-xs text-muted">An icon on your phone; opens faster, works offline.</span>
      </p>
      <Button onClick={a.go} disabled={a.busy} className="min-h-11 shrink-0 px-3 text-sm">
        Install
      </Button>
      <button
        type="button"
        aria-label="Not now"
        title="Not now"
        onClick={() => {
          try {
            localStorage.setItem(DISMISSED_KEY, String(Date.now()));
          } catch {
            /* private mode */
          }
          tell();
        }}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel hover:text-ink"
      >
        ×
      </button>
      {a.dialog}
    </div>
  );
}

/** The sign-in page: offered before anyone is signed in. */
export function InstallLink() {
  const a = useInstallAction();
  if (!a.offer) return null;
  return (
    <>
      <Button variant="neutral" size="lg" onClick={a.go} disabled={a.busy}>
        <DownloadIcon />
        Install Duka Lite on this device
      </Button>
      {a.dialog}
    </>
  );
}

/**
 * Whether a service worker is registered. Chrome will not offer to install
 * without one, and this app registers it only in production builds — so on
 * `npm run dev` no one-tap install can appear, which looks like a broken
 * feature unless the page says otherwise.
 */
function useHasServiceWorker(): boolean | null {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const answer =
      "serviceWorker" in navigator
        ? navigator.serviceWorker.getRegistrations().then((r) => r.length > 0)
        : Promise.resolve(false);
    answer
      .catch(() => false)
      .then((v) => {
        if (live) setHas(v);
      });
    return () => {
      live = false;
    };
  }, []);
  return has;
}

/** The full panel, in Settings and Help. */
export function InstallButton() {
  const a = useInstallAction();
  const hasSW = useHasServiceWorker();
  const secure = typeof window !== "undefined" ? window.isSecureContext : true;

  if (a.standalone || a.installed) {
    return (
      <Notice tone="cash">
        This device already has the app installed. Open it from its icon rather than the browser:
        it starts faster and works with no internet. {UPDATES}
      </Notice>
    );
  }

  if (a.prompt) {
    return (
      <div className="flex flex-col gap-2">
        <Button size="lg" disabled={a.busy} className="sm:w-64" onClick={a.go}>
          <DownloadIcon />
          {a.busy ? "Installing…" : "Install the app"}
        </Button>
        <p className="text-sm text-muted">
          It gets its own icon on the desktop or home screen, opens without the browser bar, and
          works with no internet. {UPDATES}
        </p>
      </div>
    );
  }

  // Neither hard requirement can be fudged, and both fail silently. Saying
  // which is missing turns "the button never appears" into something to fix.
  if (a.kind !== "ios" && (hasSW === false || !secure)) {
    return (
      <div className="flex flex-col gap-2">
        <Notice tone="warn">This copy of the app cannot be installed yet, and here is why.</Notice>
        <ul className="ml-5 flex list-disc flex-col gap-1 text-sm">
          {!secure && (
            <li>
              It is being served over plain <code>http://</code> to an address that is not
              localhost. Browsers only allow installing over <code>https://</code>. Use the
              deployed address rather than a bare IP on the network.
            </li>
          )}
          {hasSW === false && secure && (
            <li>
              No service worker is running. This app registers one only in a production build, so
              a development server can never offer to install. Run <code>npm run build</code> then{" "}
              <code>npm start</code>, or use the deployed address.
            </li>
          )}
        </ul>
        <p className="text-sm text-muted">
          Nothing is wrong with the app itself — everything else works exactly the same either way.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Steps kind={a.kind} />
      <p className="text-sm text-muted">{UPDATES}</p>
    </div>
  );
}
