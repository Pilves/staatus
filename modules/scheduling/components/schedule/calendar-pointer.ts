/**
 * Owner decision 2026-10-28: in Schedule a touchpad tap selects what is
 * under the pointer and a physical click opens it. Browsers deliver both as the
 * same `click`, so the press that led to it tells them apart.
 */

/**
 * The OS synthesizes tap-to-click (macOS, Linux libinput) as a press and a
 * release a few milliseconds apart; a physical press lasts a human 60–150 ms.
 * Raise it if taps open, lower it if quick clicks only select.
 */
export const TAP_MAX_MS = 35;

/**
 * Firefox with resistFingerprinting rounds event times to 100 ms, and a coarse
 * timer can report a tap's press and release as one instant. Neither stamp pair
 * can tell a tap from a click, so it counts as a click.
 */
export const isCoarse = (down: number, up: number) => up === down || (down % 100 === 0 && up % 100 === 0);

/** A primary-button press on one grid button, in event `timeStamp`s. */
export type Press = {
  pointerType: string;
  down: number;
  /** Unset until the release arrives. */
  up?: number;
  /** Safari's `webkitForce` at mousedown. */
  force?: number;
};

/**
 * Safari reports a physical press with at least `WEBKIT_FORCE_AT_MOUSE_DOWN`.
 * A lower value is no proof of a tap, since a mouse without pressure hardware
 * may report 0, so then the duration decides.
 */
export function isTap({ down, up, force }: Press, forceAtMouseDown?: number) {
  if (up === undefined || isCoarse(down, up)) return false;
  if (force !== undefined && forceAtMouseDown !== undefined && force >= forceAtMouseDown) return false;
  return up - down < TAP_MAX_MS;
}

/**
 * `native` leaves the click to the button: keyboard (detail 0), touch and pen,
 * and a press without a release, which the browser cancelled for a drag.
 * `select` focuses the button and opens nothing; `open` focuses it and lets its
 * click open it. The later clicks of a double-click open, as before.
 */
export function chooseClick(press: Press | null | undefined, detail: number, forceAtMouseDown?: number) {
  if (detail === 0 || !press || press.pointerType !== 'mouse' || press.up === undefined) return 'native';
  return detail === 1 && isTap(press, forceAtMouseDown) ? 'select' : 'open';
}

/**
 * A surface that opens on the first click of a habitual double-click receives
 * the rest of that click sequence: it must not focus,
 * press or dismiss whatever is under the pointer. The browser's click count
 * says which clicks those are, not a clock, so a slow double-click, a held
 * press or a busy main thread is covered too. From `opened` every
 * mousedown and click with `detail` 2 or more is swallowed, until a fresh
 * click (`detail` 1) or a keyboard one (0) ends it. Capture both on the surface.
 */
export function secondClickGuard() {
  let armed = false;
  return {
    opened() { armed = true; },
    swallow(event: { detail: number; preventDefault(): void; stopPropagation(): void }) {
      if (event.detail < 2) armed = false;
      else if (armed) { event.preventDefault(); event.stopPropagation(); }
    },
  };
}
