import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { CheckboxGroup } from '@/components/checkbox-group';
import { RecordSheet } from '@/components/record-sheet';
import { i18n } from '@/lib/i18n';

// jsdom has no layout, so these pin the classes that keep the panel to one scroll.
describe('record panel scrolls once', () => {
  it('scrolls the body under the header, never the sheet, and keeps hidden inputs in the body', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <RecordSheet open onClose={() => undefined} title="Бараа">
          <form>
            <CheckboxGroup
              name="people"
              options={[
                { value: 1, label: 'Бат' },
                { value: 2, label: 'Сараа' },
              ]}
              value={[]}
              onChange={() => undefined}
            />
          </form>
        </RecordSheet>
      </I18nextProvider>,
    );
    const sheet = await screen.findByRole('dialog');
    expect(sheet).toHaveClass('overflow-hidden');
    expect(sheet).not.toHaveClass('overflow-y-auto');
    const body = screen.getByRole('checkbox', { name: 'Бат' }).closest('.overflow-y-auto');
    expect(body).not.toBeNull();
    expect(body).toHaveClass('relative');
    expect(screen.getByRole('checkbox', { name: 'Бат' }).parentElement).toHaveClass('relative');
  });
});
