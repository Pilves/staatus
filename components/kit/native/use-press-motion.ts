'use client';

import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { springDriver, springs } from './spring';

/** React to pointer-down immediately, then return from the current value on release. */
export function usePressMotion(target: RefObject<HTMLElement | null>) {
  const driver = useRef<ReturnType<typeof springDriver> | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanup.current?.(); driver.current?.stop(); driver.current = null; }, []);
  function down(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || cleanup.current) return;
    const el = target.current;
    if (!el) return;
    if (!driver.current) driver.current = springDriver(1, (value) => {
      el.style.transform = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? '' : `scale(${value})`;
    }, springs.snappy);
    driver.current.stop();
    driver.current.set(0.97);
    const id = event.pointerId;
    const cancel = () => {
      cleanup.current?.();
      driver.current?.to(1);
    };
    const release = (up: globalThis.PointerEvent) => {
      if (up.pointerId === id) cancel();
    };
    cleanup.current = () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('lostpointercapture', release);
      window.removeEventListener('blur', cancel);
      cleanup.current = null;
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('lostpointercapture', release);
    window.addEventListener('blur', cancel);
  }
  return { onPointerDown: down };
}
