import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkSearch } from './work-search';

const asked = vi.fn();

function Page() {
  const [search, setSearch] = useState('');
  return (
    <>
      <WorkSearch
        label="search"
        value={search}
        onSearch={(text) => {
          asked(text);
          setSearch(text);
        }}
      />
      <button onClick={() => setSearch('')}>clear</button>
    </>
  );
}

const type = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('WorkSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    asked.mockClear();
    render(<Page />);
  });
  afterEach(() => vi.useRealTimers());

  it('tells the page once, when the typing pauses', () => {
    for (const text of ['1', '10', '100']) {
      type(text);
      wait(100);
    }
    expect(asked).not.toHaveBeenCalled();
    wait(300);
    expect(asked.mock.calls).toEqual([['100']]);
    wait(1000);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('tells it at once on Enter and when emptied', () => {
    type('26');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    expect(asked.mock.calls).toEqual([['26']]);
    type('');
    expect(asked.mock.calls).toEqual([['26'], ['']]);
    wait(1000);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('keeps letters typed while the page takes in the ones before', () => {
    type('12');
    act(() => {
      vi.advanceTimersByTime(300);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: '123' } });
    });
    expect(screen.getByRole('searchbox')).toHaveValue('123');
    wait(300);
    expect(asked.mock.calls).toEqual([['12'], ['123']]);
  });

  it('empties when the page clears the search itself', () => {
    type('12');
    wait(300);
    fireEvent.click(screen.getByText('clear'));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    wait(1000);
    expect(asked.mock.calls).toEqual([['12']]);
  });
});
