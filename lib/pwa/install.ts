import { useSyncExternalStore } from 'react';

/**
 * The browser's offer to install Olek. Chromium fires
 * `beforeinstallprompt` once, early, whatever page is open, so it is held from
 * module load by `holdInstallOffer`, which only the tenant-only service worker
 * registration calls (admin has no installable app). iOS never fires it:
 * installing there is Share → Add to Home Screen, which a page can only explain.
 * Every other browser without an offer (Firefox, Safari on a Mac, Chromium after
 * a dismissed prompt) gets `manual`: where its own menu hides the install, or
 * that it cannot. An app already installed from a browser tab looks the same as
 * a dismissed prompt to Chromium, so `getInstalledRelatedApps` (Chromium only;
 * the manifest lists the app as its own related application) settles it.
 */
type InstallPrompt = Event & { prompt: () => Promise<unknown> };
type ManualBrowser = 'chromium' | 'firefox-android' | 'firefox-desktop' | 'safari-mac' | 'other';
export type InstallState = 'prompt' | 'ios' | 'ios-other' | `manual.${ManualBrowser}` | 'none';

let offer: InstallPrompt | null = null;
let held = false;
let installed = false;
let device: Exclude<InstallState, 'prompt'> | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function holdInstallOffer(): void {
  if (held || typeof window === 'undefined') return;
  held = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    // Our button replaces the browser's own banner.
    event.preventDefault();
    offer = event as InstallPrompt;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    installed = true;
    changed();
  });
  const related = (navigator as { getInstalledRelatedApps?: () => Promise<unknown[]> }).getInstalledRelatedApps;
  related?.call(navigator).then((apps) => {
    if (apps.length === 0) return;
    installed = true;
    changed();
  }, () => undefined);
}

/** What this browser is without an offer. Nothing here changes while a page lives, so it is read once. */
function deviceKind() {
  if (device) return device;
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as { standalone?: boolean }).standalone === true;
  // iPadOS reports itself as a Mac; touch tells them apart.
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
  if (standalone) device = 'none';
  // Chrome, Firefox, Edge and Opera on iOS name themselves; their share menu is not Safari's.
  else if (ios) device = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua) ? 'ios-other' : 'ios';
  else if (ua.includes('Firefox/')) device = ua.includes('Android') ? 'manual.firefox-android' : 'manual.firefox-desktop';
  // Edge, Opera and Samsung Internet all carry Chrome's token.
  else if (/Chrom(e|ium)\//.test(ua)) device = 'manual.chromium';
  else if (ua.includes('Macintosh') && ua.includes('Safari/')) device = 'manual.safari-mac';
  else device = 'manual.other';
  return device;
}

export function installState(): InstallState {
  const kind = deviceKind();
  if (installed) return 'none';
  return offer && kind !== 'none' ? 'prompt' : kind;
}

export function subscribeInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Nothing on the server, where no browser can say whether it installs. */
export const useInstallState = () => useSyncExternalStore(subscribeInstall, installState, () => 'none' as const);

/** A prompt can be shown once; the browser offers again later if it is dismissed. */
export async function promptInstall(): Promise<void> {
  const current = offer;
  offer = null;
  changed();
  await current?.prompt().catch(() => undefined);
}
