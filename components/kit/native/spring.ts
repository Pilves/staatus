/** Shared critically damped physical presets; values are SI units per second. */
export const springs = {
  snappy: { mass: 1, stiffness: 500, damping: 45 },
  gentle: { mass: 1, stiffness: 280, damping: 34 },
  // Scaling time to 80% scales stiffness by 1/0.8² and damping by 1/0.8.
  snappyExit: { mass: 1, stiffness: 781.25, damping: 56.25 },
  gentleExit: { mass: 1, stiffness: 437.5, damping: 42.5 },
} as const;

export type Spring = { mass: number; stiffness: number; damping: number };
export type SpringState = { value: number; velocity: number };

/** Integrate with small steps, retaining velocity on a changed target. */
export function advanceSpring(state: SpringState, target: number, seconds: number, spring: Spring): SpringState {
  let { value, velocity } = state;
  let remaining = Math.min(Math.max(seconds, 0), 0.064);
  while (remaining > 0) {
    const step = Math.min(remaining, 1 / 120);
    velocity += ((target - value) * spring.stiffness - velocity * spring.damping) / spring.mass * step;
    value += velocity * step;
    remaining -= step;
  }
  return { value, velocity };
}

/** One driver per surface. Retargeting retains the current value and velocity. */
export function springDriver(initial: number, render: (value: number) => void, spring: Spring) {
  let state: SpringState = { value: initial, velocity: 0 };
  let target = initial;
  let currentSpring = spring;
  let frame = 0;
  let previous = 0;
  function tick(now: number) {
    const seconds = previous ? (now - previous) / 1000 : 1 / 60;
    previous = now;
    state = advanceSpring(state, target, seconds, currentSpring);
    if (Math.abs(state.value - target) < 0.01 && Math.abs(state.velocity) < 0.1) {
      state = { value: target, velocity: 0 };
      frame = 0;
      previous = 0;
      render(state.value);
      return;
    }
    render(state.value);
    frame = requestAnimationFrame(tick);
  }
  return {
    get value() { return state.value; },
    get velocity() { return state.velocity; },
    set(value: number, velocity = 0) { state = { value, velocity }; render(value); },
    to(value: number, velocity?: number, nextSpring: Spring = spring) {
      target = value;
      currentSpring = nextSpring;
      if (velocity !== undefined) state.velocity = velocity;
      if (!frame) { previous = 0; frame = requestAnimationFrame(tick); }
    },
    stop() { if (frame) cancelAnimationFrame(frame); frame = 0; previous = 0; },
  };
}

/** Resistance is applied only beyond the upper bound. */
export function rubberBand(distance: number, dimension: number) {
  return (distance * dimension * 0.55) / (dimension + 0.55 * Math.abs(distance));
}

/** Project a touch velocity onto the release direction (points per second). */
export function projectedDistance(distance: number, velocity: number) {
  return distance + velocity * 0.18;
}

/** Track from the presentation at grab time, resisting only further overshoot. */
export function sheetDragPosition(base: number, delta: number, height: number) {
  const bound = Math.min(base, 0);
  const position = base + delta;
  return position < bound ? bound + rubberBand(position - bound, Math.max(height, 1)) : position;
}

/** Dismissal is based on finger displacement, not the sheet's initial pose. */
export function shouldDismissSheetDrag(delta: number, velocity: number, height: number, cancelled: boolean) {
  const dragged = Math.max(0, delta);
  return !cancelled && dragged > 0 && projectedDistance(dragged, velocity) > Math.min(height * 0.35, 160);
}

/** Recover a top-left translated/scaled sheet's layout box without DOM writes. */
export function sheetLayoutBounds(rect: { left: number; top: number; width: number; height: number }, matrix: { m41: number; m42: number; m11: number; m22: number }, fallback: { width: number; height: number }) {
  return {
    left: rect.left - matrix.m41,
    top: rect.top - matrix.m42,
    width: matrix.m11 ? rect.width / Math.abs(matrix.m11) : fallback.width,
    height: matrix.m22 ? rect.height / Math.abs(matrix.m22) : fallback.height,
  };
}

/** A hidden or collapsed trigger must never create a zero-scale transition. */
export function usableSheetOrigin(box: { left: number; top: number; width: number; height: number } | undefined) {
  return !!box && [box.left, box.top, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0;
}
