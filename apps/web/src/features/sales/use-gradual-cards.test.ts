import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGradualCards } from './use-gradual-cards';

const step = () => act(() => void vi.advanceTimersByTime(30));

describe('useGradualCards', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('adds the cards step by step until every one is drawn, and starts over on another board', () => {
    const { result, rerender } = renderHook(
      ({ board, longest }: { board: number; longest: number | null }) =>
        useGradualCards(board, longest),
      { initialProps: { board: 1, longest: null as number | null } },
    );
    step();
    expect(result.current).toBe(6);
    rerender({ board: 1, longest: 20 });
    step();
    expect(result.current).toBe(12);
    step();
    expect(result.current).toBe(18);
    step();
    expect(result.current).toBe(Infinity);
    // A card more on the same board is drawn at once.
    rerender({ board: 1, longest: 21 });
    expect(result.current).toBe(Infinity);
    rerender({ board: 2, longest: 21 });
    expect(result.current).toBe(6);
  });
});
