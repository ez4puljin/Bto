import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/lib/i18n';
import { toast } from '@/lib/toast';
import { Toaster } from './toaster';

const say = (show: () => void) => act(show);

describe('Toaster', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes the step a message offers, once, and closes it (ADR-0404)', async () => {
    const run = vi.fn();
    render(<Toaster />);
    say(() => void toast.success('0005 шилжлээ', { action: { label: 'Буцаах', run } }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Буцаах' }));
    expect(run).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('shows only the latest of one group beside the other messages', () => {
    render(<Toaster />);
    say(() => {
      toast.info('Хадгалагдлаа');
      toast.success('0005 шилжлээ', { group: 'moves' });
      toast.success('0006 шилжлээ', { group: 'moves' });
    });
    expect(screen.getAllByRole('status').map((entry) => entry.textContent)).toEqual([
      'Хадгалагдлаа',
      '0006 шилжлээ',
    ]);
  });

  it('keeps a message with a step longer than a plain one', () => {
    vi.useFakeTimers();
    render(<Toaster />);
    say(() => {
      toast.success('Хадгалагдлаа');
      toast.success('0005 шилжлээ', { action: { label: 'Буцаах', run: () => undefined } });
    });
    act(() => void vi.advanceTimersByTime(4_500));
    expect(screen.getByRole('status')).toHaveTextContent('0005 шилжлээ');
    act(() => void vi.advanceTimersByTime(4_000));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('closes with its cross', async () => {
    render(<Toaster />);
    say(() => void toast.info('Хадгалагдлаа'));
    await userEvent.setup().click(screen.getByRole('button', { name: mn.toast.dismiss }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
