import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin();

// Tenant, admin and apex are one Next application distinguished only by host, so
// a single source covers all three. Middleware rewrites the apex root to
// `/landing`, and these match the incoming path, so the rewrite is covered too.
const securityHeaders = [
  // Password-reset and invitation links carry their token in the URL fragment
  // (`lib/auth/reset-email.ts`, `lib/auth/owner-invitation-email.ts`), so a page
  // an attacker can frame is a token-theft surface. `frame-ancestors` supersedes
  // `X-Frame-Options` in every browser that implements CSP; this is deliberately
  // only the framing directive, not a full content policy, which would need
  // nonces for Next's inline bootstrap scripts.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Tokens live in the fragment, which is never sent in `Referer`, so this is
  // defence in depth for ordinary paths rather than the token control.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Tenants are subdomains of the root domain, so `includeSubDomains` is what
  // reaches them. No `preload`: submission to the browser preload lists is
  // effectively irreversible and binds every future `*.olek.app` host, which is
  // the owner's call, not this work package's.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  // Nothing in the product uses these; kiosk clock-in is a PIN, not a camera.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // Ships a self-contained server bundle so the runtime image needs no node_modules.
  output: "standalone",
  poweredByHeader: false,
  experimental: {
    // The browser keeps a page it showed, and one the nav warmed in the
    // background (`components/shell/nav-prefetch.tsx`), for 30 s, so a revisit
    // renders from memory while another person's change shows within half a
    // minute. A save drops both, so a client write calls `router.refresh`
    // or revalidates .
    staleTimes: { dynamic: 30, static: 30 },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The browser must see a new service worker as soon as it ships; an
      // HTTP-cached copy would keep an old one in charge of the offline page.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },
};

export default withNextIntl(nextConfig);
