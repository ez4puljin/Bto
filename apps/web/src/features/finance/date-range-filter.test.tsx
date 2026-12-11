import { render as rtlRender, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { type ReactElement, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { i18n } from '@/lib/i18n';
import { DateRangeFilter } from './date-range-filter';

const render = (ui: ReactElement) => rtlRender(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

// Owner 2026-12-11: one day or a range, switched in the filter itself.
describe('DateRangeFilter', () => {
  const base = { label: 'Огноо', fromLabel: 'Эхлэх', toLabel: 'Дуусах' };

  it('opens on one day when both ends match and sets both ends from one date', async () => {
    const user = userEvent.setup();
    const onRange = vi.fn();
    function Harness() {
      const [range, setRange] = useState({ from: '2026-12-07', to: '2026-12-07' });
      return (
        <DateRangeFilter
          {...base}
          from={range.from}
          to={range.to}
          onFrom={vi.fn()}
          onTo={vi.fn()}
          onRange={(from, to) => {
            onRange(from, to);
            setRange({ from: from ?? '', to: to ?? '' });
          }}
        />
      );
    }
    render(<Harness />);
    expect(screen.getByRole('radio', { name: mn.common.dateMode.day })).toBeChecked();
    expect(screen.queryByRole('textbox', { name: 'Дуусах' })).toBeNull();
    const day = screen.getByRole('textbox', { name: 'Огноо' });
    await user.clear(day);
    await user.type(day, '2026-12-08');
    expect(onRange).toHaveBeenCalledWith('2026-12-08', '2026-12-08');
  });

  it('switching a range to one day sets both ends to its start', async () => {
    const user = userEvent.setup();
    const onFrom = vi.fn();
    const onTo = vi.fn();
    render(
      <DateRangeFilter {...base} from="2026-12-01" to="2026-12-07" onFrom={onFrom} onTo={onTo} />,
    );
    expect(screen.getByRole('textbox', { name: 'Дуусах' })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: mn.common.dateMode.day }));
    expect(onFrom).toHaveBeenCalledWith('2026-12-01');
    expect(onTo).toHaveBeenCalledWith('2026-12-01');
  });
});
