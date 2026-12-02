import { describe, expect, it } from 'vitest';
import { motionMilliseconds } from '../modules/scheduling/components/schedule/motion-duration';

describe('Schedule motion time tokens', () => {
  it('converts CSS seconds and milliseconds to timer milliseconds', () => {
    expect(motionMilliseconds(' 0.15s ', 1)).toBe(150);
    expect(motionMilliseconds('150ms', 1)).toBe(150);
    expect(motionMilliseconds('', 150)).toBe(150);
    expect(motionMilliseconds('invalid', 150)).toBe(150);
  });
});
