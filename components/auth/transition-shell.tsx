'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import motion from './auth-motion.module.css';

/** Only the decorative outline exits; previous children are never retained. */
export function TransitionShell({ stage, children }: { stage: string; children: ReactNode }) {
  const lastStage = useRef(stage);
  const nextId = useRef(0);
  const [exitId, setExitId] = useState(0);

  useLayoutEffect(() => {
    if (lastStage.current !== stage) {
      lastStage.current = stage;
      setExitId(++nextId.current);
    }
  }, [stage]);

  // Animation may be disabled or unsupported; a decorative shell must not persist.
  useEffect(() => {
    if (!exitId) return;
    const id = exitId;
    const timeout = window.setTimeout(() => setExitId(current => current === id ? 0 : current), 1000);
    return () => window.clearTimeout(timeout);
  }, [exitId]);

  return <div className={motion.stage}>
    {exitId !== 0 && <span key={exitId} data-auth-exit-shell aria-hidden="true" className={motion.exitShell}
      onAnimationEnd={() => setExitId(current => current === exitId ? 0 : current)} />}
    <div key={stage} className={motion.appear}>{children}</div>
  </div>;
}
