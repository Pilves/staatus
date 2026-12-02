'use client';

import { useRef, type ReactNode } from 'react';
import { clearExitShells, fadeExitShell } from './exit-shell';
import styles from './animated-details.module.css';

/** Native disclosure keeps unsaved form state; only an empty surface exits. */
export function AnimatedDetails({ label, children, className, captureChild = false }: {
  label: ReactNode; children: ReactNode; className?: string; captureChild?: boolean;
}) {
  const body = useRef<HTMLDivElement>(null);
  return <details className={`${styles.details} ${className ?? ''}`}>
    <summary onClick={event => {
      if (event.currentTarget.parentElement?.hasAttribute('open')) {
        const target = captureChild ? body.current?.firstElementChild : body.current;
        fadeExitShell(target instanceof HTMLElement ? target : null);
      } else clearExitShells();
    }}>{label}</summary>
    <div ref={body} className={styles.body} data-absolute={captureChild || undefined}>{children}</div>
  </details>;
}
