'use client';

import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { sheetDragPosition, sheetLayoutBounds, shouldDismissSheetDrag, springDriver, springs, usableSheetOrigin } from './spring';

// Bend the Home trigger-to-sheet movement while keeping both endpoints fixed.
function arcOffset(progress: number, distance: number) {
  const t = Math.max(0, Math.min(1, progress));
  return 4 * Math.min(Math.abs(distance) * 0.15, 48) * t * (1 - t);
}

type Driver = ReturnType<typeof springDriver>;
type Gesture = { id: number; handle: HTMLElement; start: number; base: number; last: number; time: number; velocity: number };

function clearGesture(ref: RefObject<Gesture | null>) {
  const active = ref.current;
  if (!active) return;
  // Clear first: releasing capture may queue a lost-capture event.
  ref.current = null;
  delete active.handle.dataset.dragging;
  try {
    if (active.handle.hasPointerCapture(active.id)) active.handle.releasePointerCapture(active.id);
  } catch {
    // The handle or pointer may already have been removed by the browser.
  }
}

function layoutBounds(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const transform = getComputedStyle(el).transform;
  const matrix = transform === 'none' ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
  return sheetLayoutBounds(rect, matrix, { width: el.offsetWidth, height: el.offsetHeight });
}

function visibleOrigin(el: HTMLElement | null | undefined) {
  if (!el) return undefined;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return undefined;
  }
  return el.getBoundingClientRect();
}

/** Direct handle tracking and interruptible release on an existing native dialog. */
export function useSheetMotion(dialog: RefObject<HTMLDialogElement | null>, open: boolean, dismiss: () => boolean, scaleStage = false, origin?: RefObject<HTMLElement | null>) {
  const driver = useRef<Driver | null>(null);
  const travel = useRef(48);
  const shape = useRef<{ x: Driver; sx: Driver; sy: Driver; alpha: Driver } | null>(null);
  const pose = useRef({ x: 0, y: 0, sx: 1, sy: 1, alpha: 1 });
  const finalBounds = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const arc = useRef<{ scale: number; distance: number } | null>(null);
  const openedBefore = useRef(false);
  const backdrop = useRef<{ element: HTMLElement; spring: Driver } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const wasOpen = useRef(false);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    // Undo the driver's top-left translation/scale without changing the DOM.
    const bounds = layoutBounds(el);
    if (open && bounds.width && bounds.height) finalBounds.current = bounds;
    if (open && bounds.height) travel.current = Math.max(bounds.height, 240);
    const render = () => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const { x, y, sx, sy } = pose.current;
      const curve = arc.current && Math.abs(1 - arc.current.scale) > 0.001
        ? arcOffset((1 - sx) / (1 - arc.current.scale), arc.current.distance) : 0;
      el.style.transformOrigin = 'top left';
      el.style.transform = reduced ? 'none' : `translate3d(${x + curve}px, ${y}px, 0) scale(${sx}, ${sy})`;
      el.style.opacity = String(Math.max(0, Math.min(1, pose.current.alpha)));
    };
    if (!driver.current) driver.current = springDriver(0, (y) => { pose.current.y = y; render(); }, springs.gentle);
    if (!shape.current) shape.current = {
      x: springDriver(0, (x) => { pose.current.x = x; render(); }, springs.gentle),
      sx: springDriver(1, (sx) => { pose.current.sx = sx; render(); }, springs.gentle),
      sy: springDriver(1, (sy) => { pose.current.sy = sy; render(); }, springs.gentle),
      alpha: springDriver(1, (alpha) => { pose.current.alpha = alpha; render(); }, springs.gentle),
    };
    if (open && !wasOpen.current) {
      const settledClosed = !openedBefore.current || (shape.current.alpha.value < 0.001 && Math.abs(shape.current.alpha.velocity) < 0.1);
      const source = visibleOrigin(origin?.current);
      if (settledClosed && usableSheetOrigin(source) && source && bounds.width > 0 && bounds.height > 0) {
        arc.current = { scale: source.width / bounds.width, distance: Math.hypot(source.left - bounds.left, source.top - bounds.top) };
        shape.current.x.set(source.left - bounds.left);
        shape.current.sx.set(source.width / bounds.width);
        shape.current.sy.set(source.height / bounds.height);
        driver.current.set(source.top - bounds.top);
      } else if (settledClosed) {
        // A hidden origin uses a normal sheet entrance, including after reopen.
        arc.current = null;
        shape.current.x.set(0); shape.current.sx.set(1); shape.current.sy.set(1);
        driver.current.set(travel.current);
      }
      openedBefore.current = true;
      shape.current.alpha.to(1);
      shape.current.x.to(0); shape.current.sx.to(1); shape.current.sy.to(1);
      driver.current.to(0);
    } else if (!open && wasOpen.current) {
      shape.current.alpha.to(0, undefined, springs.gentleExit);
      const source = visibleOrigin(origin?.current);
      const target = finalBounds.current;
      if (usableSheetOrigin(source) && source && target && target.width > 0 && target.height > 0) {
        arc.current = { scale: source.width / target.width, distance: Math.hypot(source.left - target.left, source.top - target.top) };
        shape.current.x.to(source.left - target.left, undefined, springs.gentleExit);
        shape.current.sx.to(source.width / target.width, undefined, springs.gentleExit);
        shape.current.sy.to(source.height / target.height, undefined, springs.gentleExit);
        driver.current.to(source.top - target.top, undefined, springs.gentleExit);
      } else {
        shape.current.x.to(0); shape.current.sx.to(1); shape.current.sy.to(1);
        driver.current.to(travel.current, undefined, springs.gentleExit);
      }
    }
    wasOpen.current = open;
    const stage = scaleStage ? document.querySelector<HTMLElement>('[data-native-stage]') : null;
    if (stage && !backdrop.current) {
      const scale = springDriver(1, (value) => {
        stage.style.transform = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? '' : `scale(${value})`;
      }, springs.gentle);
      backdrop.current = { element: stage, spring: scale };
    }
    backdrop.current?.spring.to(open ? 0.97 : 1, undefined, open ? springs.gentle : springs.gentleExit);
  }, [dialog, open, scaleStage, origin]);

  // Content, viewport or keyboard changes can move the open dialog after its
  // entrance. Keep the identity target in sync without touching its transform.
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const update = () => {
      if (!el.open) return;
      const bounds = layoutBounds(el);
      if (bounds.width > 0 && bounds.height > 0) {
        finalBounds.current = bounds;
        travel.current = Math.max(bounds.height, 240);
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [dialog, open]);

  useLayoutEffect(() => {
    if (!open) clearGesture(gesture);
  }, [open]);

  useLayoutEffect(() => () => {
    clearGesture(gesture);
    driver.current?.stop();
    driver.current = null;
    shape.current?.x.stop(); shape.current?.sx.stop(); shape.current?.sy.stop(); shape.current?.alpha.stop();
    shape.current = null;
    backdrop.current?.spring.stop();
    if (backdrop.current) backdrop.current.element.style.transform = '';
    backdrop.current = null;
  }, []);

  function down(event: PointerEvent<HTMLElement>) {
    if (!open || gesture.current || event.button !== 0) return;
    const el = dialog.current;
    if (!el) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = 'true';
    driver.current?.stop();
    shape.current?.x.stop(); shape.current?.sx.stop(); shape.current?.sy.stop();
    gesture.current = { id: event.pointerId, handle: event.currentTarget, start: event.clientY, base: driver.current?.value ?? 0, last: event.clientY, time: event.timeStamp, velocity: 0 };
  }
  function move(event: PointerEvent<HTMLElement>) {
    const active = gesture.current;
    const el = dialog.current;
    if (!active || !el || active.id !== event.pointerId || active.handle !== event.currentTarget) return;
    const elapsed = Math.max(event.timeStamp - active.time, 1);
    active.velocity = (event.clientY - active.last) / elapsed * 1000;
    active.last = event.clientY;
    active.time = event.timeStamp;
    const value = sheetDragPosition(active.base, event.clientY - active.start, el.clientHeight);
    // No tween while the pointer is down: the surface tracks the finger.
    driver.current?.set(value, active.velocity);
  }
  function end(event: PointerEvent<HTMLElement>, cancelled: boolean) {
    const active = gesture.current;
    const el = dialog.current;
    if (!active || !el || active.id !== event.pointerId || active.handle !== event.currentTarget) return;
    gesture.current = null;
    delete event.currentTarget.dataset.dragging;
    shape.current?.x.to(0); shape.current?.sx.to(1); shape.current?.sy.to(1);
    // A flick followed by a pause has no release velocity.
    const velocity = event.timeStamp - active.time > 100 ? 0 : active.velocity;
    const shouldDismiss = shouldDismissSheetDrag(event.clientY - active.start, velocity, el.clientHeight, cancelled);
    if (shouldDismiss && dismiss()) {
      driver.current?.to(travel.current, velocity, springs.gentleExit);
    } else driver.current?.to(0, velocity);
  }
  return {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, false),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => end(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      // A queued event from a previous capture must not end a newer capture.
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) end(event, true);
    },
  };
}
