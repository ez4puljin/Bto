import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useStableActions } from './use-stable-actions';

describe('useStableActions', () => {
  it('hands out one object whose functions are those of the latest render', () => {
    const said: string[] = [];
    const { result, rerender } = renderHook(
      ({ who }) => useStableActions({ say: (what: string) => void said.push(`${who} ${what}`) }),
      { initialProps: { who: 'a' } },
    );
    const first = result.current;
    rerender({ who: 'b' });
    expect(result.current).toBe(first);
    first.say('x');
    expect(said).toEqual(['b x']);
  });
});
