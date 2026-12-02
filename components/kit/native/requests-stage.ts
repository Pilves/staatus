'use client';

import { useLayoutEffect, useRef } from 'react';
import { springDriver, springs } from '@/components/kit/native/spring';

type Stage = {
  element: HTMLElement;
  owners: Set<symbol>;
  driver: ReturnType<typeof springDriver>;
  original: string;
  priority: string;
  written: string | null;
  originalOrigin: string;
  originPriority: string;
  writtenOrigin: string | null;
  returning: symbol | null;
  media: MediaQueryList;
  onMedia: () => void;
  phone: MediaQueryList;
  onPhone: () => void;
};

const stages = new WeakMap<HTMLElement, Stage>();
type Lease = { release: (animate: boolean) => void; dispose: () => void };

function canReturn(stage: Stage) {
  const action = stage.element.closest('[data-shell]')?.querySelector('[data-schedule-viewport-action]');
  return !!action && !stage.element.contains(action) && !!stage.element.querySelector('main[data-schedule-view]');
}

function isCurrent(stage: Stage) {
  const value = stage.element.style.getPropertyValue('scale');
  const priority = stage.element.style.getPropertyPriority('scale');
  return value === (stage.written ?? stage.original) && priority === stage.priority;
}

function restore(stage: Stage) {
  if (stage.written !== null && isCurrent(stage)) {
    if (stage.original) stage.element.style.setProperty('scale', stage.original, stage.priority);
    else stage.element.style.removeProperty('scale');
    stage.written = null;
  }
}

function restoreOrigin(stage: Stage) {
  const style = stage.element.style;
  if (stage.writtenOrigin === null) return;
  if (style.getPropertyValue('transform-origin') === stage.writtenOrigin && style.getPropertyPriority('transform-origin') === stage.originPriority) {
    if (stage.originalOrigin) style.setProperty('transform-origin', stage.originalOrigin, stage.originPriority);
    else style.removeProperty('transform-origin');
  }
  stage.writtenOrigin = null;
}

function finish(stage: Stage) {
  if (stages.get(stage.element) !== stage) return;
  stage.driver.stop();
  stage.media.removeEventListener('change', stage.onMedia);
  stage.phone.removeEventListener('change', stage.onPhone);
  restore(stage);
  restoreOrigin(stage);
  stages.delete(stage.element);
}

/** Multiple requests dialogs share one owner-page spring and never write a resting transform. */
function retain(element: HTMLElement): Lease | null {
  let stage = stages.get(element);
  if (!stage) {
    // Do not override a scale owned by another feature.
    const computed = getComputedStyle(element);
    if (!CSS.supports('scale', '1') || computed.transform !== 'none' || (computed.scale !== 'none' && computed.scale !== '1')) return null;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const phone = window.matchMedia('(max-width: 639px)');
    const driver = springDriver(1, (value) => {
      // The driver's current tick schedules its next frame after rendering.
      // Stop it in a microtask so a competing style writer cannot leave a
      // detached animation running or have its new value overwritten.
      if (!isCurrent(initial) || getComputedStyle(element).transform !== 'none') { queueMicrotask(() => finish(initial)); return; }
      if (media.matches) { restore(initial); restoreOrigin(initial); return; }
      if (initial.owners.size === 0 && !canReturn(initial)) { queueMicrotask(() => finish(initial)); return; }
      if (initial.owners.size === 0 && value === 1) { finish(initial); return; }
      const expectedOrigin = initial.writtenOrigin ?? initial.originalOrigin;
      if (element.style.getPropertyValue('transform-origin') !== expectedOrigin || element.style.getPropertyPriority('transform-origin') !== initial.originPriority) {
        queueMicrotask(() => finish(initial)); return;
      }
      if (initial.writtenOrigin === null) {
        element.style.setProperty('transform-origin', 'center top', initial.originPriority);
        initial.writtenOrigin = element.style.getPropertyValue('transform-origin');
      }
      const next = String(value);
      element.style.setProperty('scale', next, initial.priority);
      initial.written = element.style.getPropertyValue('scale');
    }, springs.gentle);
    const onMedia = () => {
      if (!isCurrent(initial)) { finish(initial); return; }
      if (media.matches) {
        restore(initial);
        restoreOrigin(initial);
        if (initial.owners.size === 0) finish(initial);
      } else if (initial.owners.size > 0) initial.driver.to(0.97);
    };
    const onPhone = () => { if (!phone.matches) finish(initial); };
    const originalOrigin = element.style.getPropertyValue('transform-origin');
    const originPriority = element.style.getPropertyPriority('transform-origin');
    const initial: Stage = {
      element, owners: new Set(), original: element.style.getPropertyValue('scale'),
      priority: element.style.getPropertyPriority('scale'), written: null, originalOrigin, originPriority,
      writtenOrigin: null, returning: null, media, driver, onMedia, phone, onPhone,
    };
    media.addEventListener('change', onMedia);
    phone.addEventListener('change', onPhone);
    stages.set(element, initial);
    stage = initial;
  }
  const current = stage;
  const owner = Symbol();
  current.owners.add(owner);
  current.returning = null;
  current.driver.to(0.97);
  let active = true;
  const release = (animate: boolean) => {
    if (!active) return;
    active = false;
    current.owners.delete(owner);
    if (stages.get(element) === current && current.owners.size === 0) {
      if (!animate || current.media.matches || !canReturn(current)) finish(current);
      else { current.returning = owner; current.driver.to(1, undefined, springs.gentleExit); }
    }
  };
  return { release, dispose: () => { release(false); if (current.owners.size === 0 && current.returning === owner) finish(current); } };
}

/** A closed or unmounted dialog does not retain the owner page's containing block. */
export function useRequestsStage(open: boolean) {
  const last = useRef<Lease | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const element = document.querySelector<HTMLElement>('[data-requests-stage]');
    if (!element) return;
    const phone = window.matchMedia('(max-width: 639px)');
    let lease: Lease | null = null;
    const sync = () => {
      if (phone.matches && !lease) { lease = retain(element); last.current = lease; }
      else if (!phone.matches && lease) { lease.release(false); lease = null; last.current = null; }
    };
    sync();
    phone.addEventListener('change', sync);
    return () => { phone.removeEventListener('change', sync); lease?.release(true); };
  }, [open]);
  useLayoutEffect(() => () => { last.current?.dispose(); }, []);
}
