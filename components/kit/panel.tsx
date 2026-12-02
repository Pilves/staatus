'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-kit';
import styles from './panel.module.css';
import { useSheetMotion } from './native/use-sheet-motion';
import { usePressMotion } from './native/use-press-motion';

const PanelContext = createContext<{
  close: () => void;
  /** True when leaving is fine now. With unsaved changes it asks first and runs `go` only on discard. */
  confirmDiscard: (go?: () => void) => boolean;
  setDirty: (id: string, dirty: boolean) => void;
  setPending: (id: string, pending: boolean) => void;
}>({ close: () => {}, confirmDiscard: () => true, setDirty: () => {}, setPending: () => {} });

/**
 * The unsaved-changes guard behind every in-app dismissal. `confirm` is the
 * panel's own localized `<dialog>`, in place of `window.confirm`, whose chrome
 * (origin title, English buttons) sat outside the app's language.
 */
export function discardGuard(confirm: () => { showModal: () => void; close: () => void } | null, dirty: Set<string>, pending: Set<string>) {
  let go = () => {};
  return {
    ask(then: () => void = () => {}) {
      if (pending.size > 0) return false;
      if (dirty.size > 0) { go = then; confirm()?.showModal(); return false; }
      dirty.clear();
      return true;
    },
    keep() { confirm()?.close(); },
    discard() { confirm()?.close(); dirty.clear(); go(); },
  };
}

/** For content inside a panel that finishes its job, e.g. a form after a save. */
export function usePanel() {
  return useContext(PanelContext);
}

/** Returns a way to mark only this form saved before navigating within a panel. */
export function usePanelDirty(dirty: boolean) {
  const id = useId();
  const { setDirty } = usePanel();
  useEffect(() => {
    setDirty(id, dirty);
    return () => setDirty(id, false);
  }, [dirty, id, setDirty]);
  return () => setDirty(id, false);
}

/** Register a request synchronously, before awaiting it, so dismissal cannot hide its result. */
export function usePanelPending() {
  const id = useId();
  const { setPending } = usePanel();
  useEffect(() => () => setPending(id, false), [id, setPending]);
  return useCallback((value: boolean) => setPending(id, value), [id, setPending]);
}

/**
 * The side panel every create and edit opens: a native modal
 * `<dialog>`, so the browser owns the focus trap, Escape and the return of focus
 * to whatever opened it. `components/schedule/shift-panel.tsx` is the reference
 * this follows.
 *
 * With `param`, open state lives in the URL (`?add=1`, `?edit=<id>`): opening
 * pushes it, closing goes back (or replaces, when the page was loaded with it),
 * and Back closes the panel. That also lets a server-rendered link or a `Menu`
 * item open the panel without any client code of its own. The trigger opens
 * the dialog at once and pushes the URL behind it: the children are already
 * here, so nobody waits a server round trip for the panel to appear.
 *
 * Children mount only while open, so every open starts from a fresh form.
 */
export function Panel({
  title,
  trigger,
  triggerClassName,
  param,
  paramValue = '1',
  urlReturnFocusId,
  settleBeforeClose = false,
  footer,
  children,
}: {
  title: ReactNode;
  /** Content of the button that opens the panel. Omit when a link opens it through `param`. */
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Search param that mirrors the open state. */
  param?: string;
  /** Value of `param` that opens this panel; one panel per row uses the row id. */
  paramValue?: string;
  /** Keyboard destination for a URL-opened dialog whose original trigger may be on another page. */
  urlReturnFocusId?: string;
  /** Keep the dialog open until its URL transition finishes. */
  settleBeforeClose?: boolean;
  /** Sticky at the bottom: the panel's primary action. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('Kit');
  const m = useTranslations('M18Shared');
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const press = usePressMotion(triggerRef);
  const confirm = useRef<HTMLDialogElement>(null);
  // Attendance can render several entry editors in one panel.
  const dirty = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const guard = useRef(discardGuard(() => confirm.current, dirty.current, pending.current)).current;
  const [busy, setBusy] = useState(false);
  const setPending = useCallback((id: string, value: boolean) => {
    if (value) pending.current.add(id);
    else pending.current.delete(id);
    setBusy(pending.current.size > 0);
  }, []);
  const setDirty = useCallback((id: string, value: boolean) => {
    if (value) dirty.current.add(id);
    else dirty.current.delete(id);
  }, []);
  const pushed = useRef(false);
  // Closed before the opening push landed: that push is undone when it does.
  const undo = useRef(false);
  const [open, setOpen] = useState(false);
  const [settling, setSettling] = useState(false);
  const [recoveryHref, setRecoveryHref] = useState('');
  const recovery = useRef<HTMLAnchorElement>(null);
  const closePhase = useRef<'opening' | 'closing' | null>(null);
  const openSession = useRef(false);
  const [session, setSession] = useState(0);
  const titleId = useId();
  const confirmId = useId();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const wanted = !!param && searchParams.get(param) === paramValue;

  function show() {
    const el = dialog.current;
    if (!el || el.open) return;
    el.showModal();
    openSession.current = true;
    setSession(value => value + 1);
    setOpen(true);
  }

  const finishClose = useCallback((updateUrl: boolean) => {
    if (!openSession.current) return;
    openSession.current = false;
    dirty.current.clear();
    pending.current.clear();
    setBusy(false);
    setOpen(false);
    if (!updateUrl) {
      pushed.current = false;
      undo.current = false;
      return;
    }
    if (!param) return;
    // Discard can run after Back's restoration has landed; use the URL now, not the asking render.
    const current = new URLSearchParams(window.location.search);
    if (current.get(param) !== paramValue) {
      if (pushed.current) undo.current = true;
      return;
    }
    if (pushed.current) {
      pushed.current = false;
      router.back();
      return;
    }
    const next = new URLSearchParams(current);
    next.delete(param);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [param, paramValue, pathname, router]);

  const closeDialog = useCallback((updateUrl = true) => {
    const el = dialog.current;
    if (!el?.open) return;
    if (settleBeforeClose && updateUrl && param) {
      if (closePhase.current) return;
      const current = new URLSearchParams(window.location.search);
      const hasParam = current.get(param) === paramValue;
      if (hasParam || pushed.current) {
        current.delete(param);
        const query = current.toString();
        const href = query ? `${pathname}?${query}` : pathname;
        setRecoveryHref(href);
        setSettling(true);
        if (!hasParam) {
          // A trigger push is still in flight: wait for it before undoing it.
          closePhase.current = 'opening';
        } else {
          closePhase.current = 'closing';
          if (pushed.current) { pushed.current = false; router.back(); }
          else router.replace(href, { scroll: false });
        }
        return;
      }
    }
    closePhase.current = null;
    setSettling(false);
    el.close();
    // Native close events are queued. Consume this session now, so an old
    // event cannot clear a reopened form or navigate its newer URL.
    finishClose(updateUrl);
  }, [finishClose, settleBeforeClose, param, paramValue, pathname, router]);

  // The URL is the source of truth in `param` mode: a push, a Back or a pasted
  // link all land here.
  useEffect(() => {
    if (!param) return;
    if (settleBeforeClose && closePhase.current) {
      if (wanted && closePhase.current === 'opening') {
        closePhase.current = 'closing';
        if (pushed.current) { pushed.current = false; router.back(); }
        else router.replace(recoveryHref, { scroll: false });
      } else if (!wanted && closePhase.current === 'closing') {
        closeDialog(false);
      }
      return;
    }
    if (wanted) {
      if (undo.current) {
        undo.current = false;
        pushed.current = false;
        router.back();
      } else if (!dialog.current?.open) {
        // showModal remembers the focused element and restores it on dismissal.
        if (urlReturnFocusId) document.getElementById(urlReturnFocusId)?.focus({ preventScroll: true });
        show();
      }
    } else if (dialog.current?.open) {
      if (pending.current.size > 0 || dirty.current.size > 0) {
        // Back removed the panel's parameter, but the form is still mounted.
        // Restore its URL before asking so keeping retains every field.
        const next = new URLSearchParams(searchParams);
        next.set(param, paramValue);
        router.push(`${pathname}?${next}`, { scroll: false });
        guard.ask(() => closeDialog());
      } else closeDialog(false);
    }
  }, [param, wanted, paramValue, pathname, router, searchParams, guard, closeDialog, settleBeforeClose, recoveryHref, urlReturnFocusId]);

  useEffect(() => {
    if (settling) recovery.current?.focus();
  }, [settling]);

  // Keep only the last visible dimensions after close; content itself is
  // removed immediately, including private fields, while the shell exits.
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const measure = () => {
      if (el.open && el.offsetHeight > 0) el.style.setProperty('--native-panel-exit-height', `${el.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current.size === 0 && pending.current.size === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [open]);

  function onTrigger() {
    if (!param) return show();
    // A second click while the first push is in flight adds nothing.
    if (dialog.current?.open || wanted) return;
    show();
    // Reopened before the earlier push landed: it lands on this open panel.
    if (undo.current) { undo.current = false; return; }
    const next = new URLSearchParams(searchParams);
    next.set(param, paramValue);
    pushed.current = true;
    router.push(`${pathname}?${next}`, { scroll: false });
  }

  function onClose() {
    if (dialog.current?.open) return;
    // Fallback for a native close not initiated by this component. Owned
    // closes already consumed the session, including close→open→close.
    finishClose(true);
  }

  // A successful form save uses close directly. User dismissals confirm first.
  const close = () => { dirty.current.clear(); closeDialog(); };
  const confirmDiscard = guard.ask;
  const dismiss = () => { if (confirmDiscard(close)) close(); };
  const drag = useSheetMotion(dialog, open, () => {
    if (!confirmDiscard(close)) return false;
    close();
    // The guarded URL transition may intentionally keep the modal open.
    return !dialog.current?.open;
  });

  return (
    <>
      {trigger && (
        <button ref={triggerRef} type="button" {...press} onClick={onTrigger} className={`${styles.trigger} ${triggerClassName ?? ''}`}>{trigger}</button>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={onClose}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
          if (dirty.current.size === 0 && pending.current.size === 0) return;
          // Handle guarded Escape before the browser requests an uncancelable close.
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) dismiss();
        }}
        onCancel={(event) => { event.preventDefault(); dismiss(); }}
        // A click on the backdrop targets the dialog itself; one inside the
        // panel targets its content.
        onClick={(event) => { if (event.target === dialog.current) dismiss(); }}
        className="native-surface native-panel native-driven m-auto w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] overflow-hidden border border-zinc-300 p-0 text-zinc-950 backdrop:bg-zinc-950/60 dark:border-zinc-700 dark:text-zinc-50"
      >
        <div className="native-panel-surface">
        {open && (
          <PanelContext key={session} value={{ close, confirmDiscard, setDirty, setPending }}>
            <div className="flex max-h-[90dvh] flex-col">
              <div aria-hidden {...drag} className="native-sheet-handle flex h-11 shrink-0 items-center justify-center"><span className="h-1 w-10 rounded-[var(--native-radius-sheet)] bg-zinc-300 dark:bg-zinc-700" /></div>
              <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-4">
                <h2 id={titleId} className="text-xl font-medium text-balance">{title}</h2>
                <button
                  type="button"
                  onClick={dismiss}
                  disabled={busy || settling}
                  className="-m-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-[var(--native-radius-small)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <X size={20} {...icon} />
                  <span className="sr-only">{t('close')}</span>
                </button>
              </div>
              {settling && <p role="status" className="px-6 pb-4 text-sm">{t('closing')}{' '}<a ref={recovery} href={recoveryHref} className="inline-flex min-h-11 items-center underline">{t('returnPage')}</a></p>}
              <div inert={settling || undefined} className="flex-1 overflow-y-auto px-6 pb-6">{children}</div>
              {footer && (
                <div inert={settling || undefined} className="border-t border-zinc-300 px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-zinc-700">
                  {footer}
                </div>
              )}
            </div>
          </PanelContext>
        )}
        </div>
        <dialog
          ref={confirm}
          role="alertdialog"
          aria-labelledby={confirmId}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Escape keeps editing; the panel behind must not see it as its own dismissal.
            event.preventDefault();
            event.stopPropagation();
            guard.keep();
          }}
          onCancel={(event) => { event.preventDefault(); event.stopPropagation(); guard.keep(); }}
          onClick={(event) => { if (event.target === confirm.current) guard.keep(); }}
          className={`${styles.dialog} m-auto w-[calc(100%-2rem)] max-w-sm rounded-[var(--native-radius-large)] bg-zinc-50 p-6 text-zinc-950 backdrop:bg-zinc-950/40 dark:bg-zinc-950 dark:text-zinc-50`}
        >
          <p id={confirmId} className="text-base font-medium text-balance">{m('discardChanges')}</p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
            <button type="button" onClick={guard.keep} className={buttonClass}>{m('keepEditing')}</button>
            <button type="button" onClick={guard.discard} className={secondaryButtonClass}>{m('discardConfirm')}</button>
          </div>
        </dialog>
      </dialog>
    </>
  );
}
