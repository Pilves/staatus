import type { Instrumentation } from 'next';

// A fresh installation loads telemetry only when the operator supplies a DSN.
export async function register(): Promise<void> {
  if (!process.env.SENTRY_DSN) return;
  if (process.env.NEXT_RUNTIME === 'nodejs') await import('./sentry.server.config');
  if (process.env.NEXT_RUNTIME === 'edge') await import('./sentry.edge.config');
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (!process.env.SENTRY_DSN) return;
  const { captureException, flush, withScope } = await import('@sentry/core');
  withScope(scope => {
    scope.setTransactionName(`${request.method} ${context.routePath}`);
    scope.setContext('nextjs', { router_kind: context.routerKind, router_path: context.routePath, route_type: context.routeType });
    captureException(error, { mechanism: { handled: false, type: 'nextjs.on_request_error' } });
  });
  await flush(2_000);
};
