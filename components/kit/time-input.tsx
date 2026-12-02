import type { ComponentProps } from 'react';

const clock = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const isClockTime = (value: string) => clock.test(value);

/** A locale-independent 24-hour clock value, matching the scheduling API. */
export function TimeInput(props: ComponentProps<'input'>) {
  return <input {...props} type="text" pattern={clock.source.slice(1, -1)} placeholder="HH:mm" maxLength={5} />;
}
