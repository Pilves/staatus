/** CSS serializes time tokens in either seconds or milliseconds; timers use ms. */
export function motionMilliseconds(value: string, fallback: number): number {
  const token = value.trim();
  const amount = Number.parseFloat(token);
  if (!Number.isFinite(amount) || amount <= 0) return fallback;
  if (token.endsWith('ms')) return amount;
  if (token.endsWith('s')) return amount * 1000;
  return fallback;
}
