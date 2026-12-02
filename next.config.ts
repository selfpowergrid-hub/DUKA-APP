import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Where the browser may talk to. The app has no server of its own: every page
 * is static and all data goes to Supabase, so `connect-src` is this site plus
 * that one project. Anything else — an injected script phoning home, a page
 * framing the till — is refused by the browser.
 */
function supabaseOrigin(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin;
  } catch {
    return "https://*.supabase.co";
  }
}

/**
 * Content Security Policy, the "without nonces" form from Next's CSP guide
 * (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md).
 *
 * Nonces would need every page rendered per request, which breaks the offline
 * page cache the whole app depends on. So inline scripts stay allowed (Next's
 * own bootstrap needs them) but scripts from anywhere else do not, and the
 * rest is locked to this origin. `unsafe-eval` is for the dev server only.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // Product photos are data: URLs; the photo picker previews blob: URLs.
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${supabaseOrigin()}${isDev ? " ws:" : ""}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // Two years of HTTPS-only. No `preload`: that list is very slow to leave.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The product photo button opens the camera; nothing else is needed.
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // People type /Admin. That is handled by app/not-found.tsx, NOT here: Next
  // matches redirect sources case-INsensitively, so a "/Admin" rule also
  // matches "/admin" and redirects it to itself forever.
};

export default nextConfig;
