import { Pulse } from './pulse';

/**
 * The continuous calendar's shape while it loads (§4.5): a sticky person
 * column, a row of day headers, then role bands with two person rows each.
 */
export function RosterGrid() {
  const edge = 'border-r border-b border-zinc-200 dark:border-zinc-800';
  const days = Array.from({ length: 11 }, (_, i) => i);
  return (
    <div aria-hidden className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
      <div className="flex">
        <div className={`${edge} flex h-[52px] w-44 shrink-0 items-center px-3`}><Pulse className="h-3 w-20" /></div>
        {days.map((i) => (
          <div key={i} className={`${edge} flex h-[52px] min-w-[70px] flex-1 flex-col items-center justify-center gap-1.5`}>
            <Pulse className="h-2 w-6" /><Pulse className="h-3.5 w-5" />
          </div>
        ))}
      </div>
      {Array.from({ length: 6 }, (_, band) => (
        <div key={band}>
          <div className="flex h-10 items-center border-b border-zinc-200 bg-zinc-100 px-3 dark:border-zinc-800 dark:bg-zinc-900"><Pulse className="h-2.5 w-16" /></div>
          {[0, 1].map((row) => (
            <div key={row} className="flex">
              <div className={`${edge} flex w-44 shrink-0 flex-col justify-center gap-1.5 px-3`}><Pulse className="h-3 w-28" /><Pulse className="h-2 w-12" /></div>
              {days.map((i) => (
                <div key={i} className={`${edge} h-12 min-w-[70px] flex-1 p-1`}>{(i + row + band) % 3 === 0 && <Pulse className="h-full w-full rounded" />}</div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
