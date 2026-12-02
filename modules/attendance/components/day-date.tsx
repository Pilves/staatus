'use client';

/** A native date input remains a GET form when JavaScript is unavailable. */
export function DayDate({ date, label, valueLabel, go, locationId, filter }: {
  date: string; label: string; valueLabel: string; go: string; locationId?: string; filter?: string;
}) {
  return <>
    <form action="/owner/attendance" method="get" className="attendance-date-enhanced relative">
      {locationId && <input type="hidden" name="locationId" value={locationId} />}
      {filter && <input type="hidden" name="filter" value={filter} />}
      <label className="relative inline-flex min-h-11 min-w-28 cursor-pointer items-center justify-center rounded-md px-2 font-medium focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
        <span aria-hidden="true" className="pointer-events-none">{valueLabel}</span>
        <input name="date" type="date" key={date} defaultValue={date} aria-label={label}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* Native input remains usable. */ } }}
          onChange={(event) => { if (event.currentTarget.value && event.currentTarget.validity.valid) event.currentTarget.form?.requestSubmit(); }} />
      </label>
    </form>
    <noscript>
      <style>{'.attendance-date-enhanced{display:none}'}</style>
      <form action="/owner/attendance" method="get" className="flex items-center gap-1">
        {locationId && <input type="hidden" name="locationId" value={locationId} />}
        {filter && <input type="hidden" name="filter" value={filter} />}
        <input name="date" type="date" defaultValue={date} aria-label={label} className="min-h-11 w-36 rounded-md border border-zinc-500 bg-transparent px-1" />
        <button type="submit" className="min-h-11 underline">{go}</button>
      </form>
    </noscript>
  </>;
}
