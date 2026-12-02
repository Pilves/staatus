'use client';

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { exitShell } from './motion';
import styles from './motion.module.css';

/** Remove the message immediately and leave only an inert surface to fade. */
export function MotionFeedback({ children, className, role, paragraphRef, inline = false }: {
  children: ReactNode;
  className: string;
  role?: 'alert' | 'status';
  paragraphRef?: RefObject<HTMLParagraphElement | null>;
  inline?: boolean;
}) {
  const root = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    return () => exitShell(element);
  }, []);
  if (inline) return <span ref={root} role={role} className={`${styles.enter} ${className}`}>{children}</span>;
  return <p ref={(element) => { root.current = element; if (paragraphRef) paragraphRef.current = element; }} tabIndex={-1} role={role} className={`${styles.enter} ${className}`}>{children}</p>;
}
