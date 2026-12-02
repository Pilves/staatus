import * as Sentry from '@sentry/node';

// Imported from `instrumentation.ts` only, and only when SENTRY_DSN is set.
// Errors and nothing else: this carries EU employee data, so `sendDefaultPii`
// stays off, and omitting `tracesSampleRate` leaves performance tracing and
// session replay unwired entirely (ADR 0016).
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  sendDefaultPii: false,
});
