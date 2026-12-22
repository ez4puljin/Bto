import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { DETAIL_ROWS, groupCap, useDrill, useShownRows } from './book-state';

const at = (url: string) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;
  };

const keys = Array.from({ length: DETAIL_ROWS + 5 }, (_, index) => `k${index}`);

describe('groupCap', () => {
  it('draws everything within the budget and shares it among the long groups past it', () => {
    expect(groupCap([3, 4], 10)).toBe(Number.POSITIVE_INFINITY);
    expect(groupCap([2, 100, 50], 22)).toBe(10);
    expect(groupCap([], 10)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('useShownRows', () => {
  it('keeps what is left out countable and draws a group whole on a click', () => {
    const groups = [
      { key: 'a', name: 'A', rows: Array.from({ length: 6_000 }, (_, i) => i) },
      { key: 'b', name: 'B', rows: [1, 2] },
    ];
    const { result } = renderHook(() => useShownRows(groups));
    expect(result.current.groups.map((g) => [g.shown.length, g.rest])).toEqual([
      [4_998, 1_002],
      [2, 0],
    ]);
    act(() => result.current.showAll('a'));
    expect(result.current.groups[0]?.rest).toBe(0);
  });
});

describe('useDrill', () => {
  it('opens only the clicked rows without «Дэлгэрэнгүй харах»', () => {
    const { result } = renderHook(() => useDrill(keys), { wrapper: at('/r?o=k3') });
    expect([...result.current.open]).toEqual(['k3']);
    expect(result.current.hidden).toBe(0);
  });

  it('opens the first rows by itself with it, and a click still closes or opens one', () => {
    const { result } = renderHook(() => useDrill(keys), { wrapper: at('/r?dt=1') });
    expect(result.current.open.size).toBe(DETAIL_ROWS);
    expect(result.current.open.has('k0')).toBe(true);
    expect(result.current.open.has(`k${DETAIL_ROWS}`)).toBe(false);
    expect(result.current.hidden).toBe(5);
    act(() => result.current.toggle('k0'));
    expect(result.current.open.has('k0')).toBe(false);
    act(() => result.current.toggle(`k${DETAIL_ROWS}`));
    expect(result.current.open.has(`k${DETAIL_ROWS}`)).toBe(true);
  });
});
