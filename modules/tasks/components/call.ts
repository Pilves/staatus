/** One JSON call to the Tasks routes; a refusal or a lost connection comes back as `{ error }`. */
export async function call<T>(path: string, method: string, body?: unknown): Promise<T | { error: string }> {
  try {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({})) as T & { error?: unknown };
    if (!response.ok) return { error: typeof data.error === 'string' ? data.error : 'service_unavailable' };
    return data;
  } catch {
    return { error: 'network' };
  }
}

/**
 * Reads of one thing where only the newest counts: a read that comes back
 * after a newer one started, or after `stop`, resolves to null and is dropped.
 */
export function latestRead() {
  let newest = 0;
  return {
    read<T>(path: string): Promise<T | { error: string } | null> {
      const mine = ++newest;
      return call<T>(path, 'GET').then((result) => (mine === newest ? result : null));
    },
    stop() { newest += 1; },
  };
}
