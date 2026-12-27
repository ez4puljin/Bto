import { render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { i18n } from '@/lib/i18n';
import type { SalesOrderLine } from './api';
import { sampleOrder } from './document-sample';
import { DocumentView, type DocumentOrder } from './document-view';
import { lineAtPrepared } from './prepared';

const draw = (
  order: DocumentOrder,
  narrow = true,
  kind: 'DELIVERY_NOTE' | 'PICK_LIST' = 'DELIVERY_NOTE',
) =>
  render(
    <I18nextProvider i18n={i18n}>
      <DocumentView
        kind={kind}
        order={order}
        layout={null}
        narrow={narrow}
        company={{ name: 'Test', tin: null, registerNo: null }}
        printedAt={Date.UTC(2026, 11, 10)}
        warehouseName={() => 'Warehouse'}
      />
    </I18nextProvider>,
  );

describe('delivery-note ruled table', () => {
  it.each([true, false])('omits the order note from delivery notes, narrow=%s', (narrow) => {
    const order = sampleOrder(true);
    draw(order, narrow);
    expect(screen.queryByText(order.note!)).toBeNull();
    expect(screen.queryByText(i18n.t('sales.order.note'))).toBeNull();
  });

  it('keeps the order note on an A4 pick list and off the 80 mm one', () => {
    const order = sampleOrder(true);
    const { unmount } = draw(order, false, 'PICK_LIST');
    expect(screen.getByText(order.note!)).toBeInTheDocument();
    unmount();
    draw(order, true, 'PICK_LIST');
    expect(screen.queryByText(order.note!)).toBeNull();
  });

  it('shows known boxes, piece-only sales and real barcode fields in the compact sample', () => {
    draw(sampleOrder(false));
    const table = within(screen.getByRole('table'));
    expect(table.getByText('4901234567894')).toBeInTheDocument();
    expect(table.getByText('20Х × 12Ш')).toBeInTheDocument();
    expect(table.getByText('3,500')).toBeInTheDocument();
    expect(table.queryByText(/\/\s*ш/)).toBeNull();
    expect(table.getByText('840,000')).toBeInTheDocument();
    expect(table.queryByText('1001')).toBeNull();
    expect(table.getByText('50Ш')).toBeInTheDocument();
    expect(screen.queryByText(/12 ширхэгтэй/)).toBeNull();
  });

  it('prints a prepared 25-piece sale as two boxes plus one piece at the unchanged price', () => {
    const order = sampleOrder(false);
    const source: SalesOrderLine = {
      ...order.lines[0]!,
      lineNo: 1,
      productId: 1,
      originalQty: '20',
      qtyBackordered: '0',
      pickBinId: null,
      qtyPicked: '25',
      subtotal: '840000',
      discountAmount: '0',
      productUnitId: 1,
      factorSnapshot: '12',
      parts: [
        {
          productUnitId: 1,
          uomName: 'box',
          basis: 'WAREHOUSE',
          qty: '20',
          qtyBase: '240',
          factorSnapshot: '12',
          listPrice: '42000',
          unitPrice: '42000',
          subtotal: '840000',
          discountAmount: '0',
          total: '840000',
          applied: [],
        },
      ],
    };
    const prepared = lineAtPrepared(source);
    expect(prepared?.total).toBe('87500.00');
    draw({ ...order, lines: prepared ? [prepared] : [] });
    const table = within(screen.getByRole('table'));
    expect(prepared?.boxFactorSnapshot).toBe('12');
    expect(table.getByText('2Х × 12Ш + 1Ш')).toBeInTheDocument();
    expect(table.getByText('87,500')).toBeInTheDocument();
    expect(table.getByText('3,500')).toBeInTheDocument();
    expect(table.queryByText(/\/\s*ш/)).toBeNull();
  });

  it('keeps free parts separate and prints a dash when no barcode exists', () => {
    const order = sampleOrder(false);
    const first = order.lines[0]!;
    draw(
      {
        ...order,
        lines: [
          {
            ...first,
            barcode: null,
            parts: [
              ...first.parts,
              { qty: '2', qtyBase: '2', uomName: 'ш', unitPrice: '0', total: '0' },
            ],
          },
        ],
      },
      false,
    );
    const table = within(screen.getByRole('table'));
    expect(table.getByText('-')).toBeInTheDocument();
    expect(table.getByText('2Ш')).toBeInTheDocument();
    // A4 draws the 80 mm design too (owner 2026-12-12): the free row prints plain 0 and 0.
    expect(table.getAllByText('0')).toHaveLength(2);
    expect(table.getByText('Баркод')).toBeInTheDocument();
    expect(table.queryByText(/\/\s*ш/)).toBeNull();
  });
});
