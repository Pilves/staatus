import { sessionCookieName } from './http';

export type RenderRequest = {
  headers: Pick<Headers, 'get'>;
  cookies: { get(name: string): { value: string } | undefined };
};

const renders = new WeakMap<object, Map<string, Promise<unknown>>>();

/**
 * Makes `request` one server render's request, so access answers can be reused
 * for as long as that render holds it (ADR 0067). Nothing else opens a scope: a
 * route handler's request and a server action's are never in this map.
 */
export function openRenderScope<T extends object>(request: T): T {
  renders.set(request, new Map());
  return request;
}

/**
 * `read` once per render, or on every call for a request with no scope. The
 * default is the full check, so forgetting a scope costs queries and nothing else.
 */
export function oncePerRender<T>(request: RenderRequest, what: string, read: () => Promise<T>): Promise<T> {
  const answers = renders.get(request);
  if (!answers) return read();

  // One object is one render, so these cannot differ today. Keying on them means
  // an answer cannot cross a person or a tenant if that ever stops being true.
  const key = [what, request.headers.get('host'), request.cookies.get(sessionCookieName())?.value].join('\n');
  const known = answers.get(key) as Promise<T> | undefined;
  if (known) return known;

  const answer = read();
  answers.set(key, answer);
  // A failed read is not an answer. The next reader tries again, as it always did,
  // so one transient error costs that reader and not the rest of the page.
  void answer.catch(() => answers.delete(key));
  return answer;
}
