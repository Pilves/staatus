/** "Hide tips" is a per-browser preference, read on the server so a hidden tip is never rendered. */
export const TIPS_COOKIE = 'olek_tips';

export function tipsOff(cookies: { get(name: string): { value: string } | undefined }): boolean {
  return cookies.get(TIPS_COOKIE)?.value === 'off';
}
