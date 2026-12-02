'use client';

import { useEffect, useRef } from 'react';

/** One accessible heading; its visual reflection follows the shell's own scroller. */
export function LargeTitle({ title }: { title: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const element = heading.current;
    const scroll = element?.closest<HTMLElement>('#main');
    const header = scroll?.parentElement?.querySelector<HTMLElement>(':scope > header');
    if (!element || !scroll || !header) return;
    const mirror = document.createElement('span');
    mirror.className = 'native-collapsed-title';
    mirror.textContent = title;
    mirror.setAttribute('aria-hidden', 'true');
    // Participate in header flex layout, so workspace controls keep their space.
    header.insertBefore(mirror, header.lastElementChild);
    const update = () => { mirror.dataset.visible = String(element.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top); };
    update();
    scroll.addEventListener('scroll', update, { passive: true });
    return () => { scroll.removeEventListener('scroll', update); mirror.remove(); };
  }, [title]);
  return <h1 ref={heading} className="native-large-title mb-6 text-3xl font-medium text-balance">{title}</h1>;
}
