import { describe, expect, it } from 'vitest';
import { orderedStops, progressOf } from './stops';

const stop = (customerId: number, planned: boolean, result: string | null) => ({
  customerId,
  planned,
  visit: result === null ? null : { result },
});

describe('the rep visit list (ADR-0183)', () => {
  const stops = [
    stop(1, true, null),
    stop(2, true, 'ORDERED'),
    stop(3, true, null),
    stop(4, false, 'CLOSED'),
  ];

  it('works the open stores first, in the plan order', () => {
    const { open, done } = orderedStops(stops);
    expect(open.map((one) => one.customerId)).toEqual([1, 3]);
    expect(done.map((one) => one.customerId)).toEqual([2, 4]);
  });

  it('counts the planned stores visited, not the extra ones', () => {
    expect(progressOf(stops)).toEqual({ visited: 1, planned: 3 });
    expect(progressOf([])).toEqual({ visited: 0, planned: 0 });
  });
});
