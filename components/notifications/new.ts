/** Keep a recently viewed notification distinct across the mark-read refresh. */
export function isNewNotification(readAt: string | null, now: Date): boolean {
  return readAt === null || now.getTime() - new Date(readAt).getTime() < 10 * 60_000;
}
