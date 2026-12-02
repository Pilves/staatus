import * as Sentry from '@sentry/vercel-edge';

// The edge half of `sentry.server.config.ts`; same reasoning, same settings.
// Middleware runs here, so this is what covers `middleware.ts` (ADR 0016).
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  sendDefaultPii: false,
});
