import mn from '@tugeel/shared/i18n/mn.json';
import { businessDateTime } from '@tugeel/shared/time';
import type { OrderDetail } from '../../sales';
import { BASE_PX, fill, numberOf, plain, quantity, urgentBand } from './pick-slip';
import type { SlipBlock } from './slip-render';

const T = mn.sales.movementPaper;
/** What Code 128 writes; any other number goes without bars. */
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

/**
 * «Хөдөлгөөний баримт» of one warehouse's part of a hall movement (ADR-0411), for its 80 mm printer:
 * what the warehouse prepared, in base units, with the order's number as the door lock's barcode
 * (ADR-0381). The web draws the same paper (`movement-paper.tsx`). Null when nothing was prepared.
 */
export function movementSlip(input: {
  order: Pick<OrderDetail, 'id' | 'number' | 'urgent' | 'createdByName' | 'note' | 'lines'>;
  warehouse: { id: number; name: string };
  hallName: string | null;
  at: Date;
}): SlipBlock[] | null {
  const { order, warehouse, hallName, at } = input;
  const lines = order.lines.filter(
    (line) => line.warehouseId === warehouse.id && (line.qtyPicked?.gt(0) ?? false),
  );
  if (lines.length === 0) return null;
  const px = BASE_PX;
  return [
    ...(order.urgent ? [urgentBand(px)] : []),
    { kind: 'text', text: `${T.title} · ${numberOf(order)}`, px: px * 1.2, weight: 'bold' },
    {
      kind: 'text',
      text: hallName ? fill(T.route, { from: warehouse.name, to: hallName }) : warehouse.name,
      px: px * 1.1,
      weight: 'bold',
      inverse: true,
    },
    ...(order.number && PRINTABLE_ASCII.test(order.number)
      ? [{ kind: 'barcode' as const, text: order.number }]
      : []),
    ...(order.createdByName
      ? [{ kind: 'text' as const, text: `${T.orderedBy}: ${order.createdByName}`, px }]
      : []),
    ...(order.note
      ? [{ kind: 'text' as const, text: `${mn.sales.order.note}: ${order.note}`, px }]
      : []),
    { kind: 'text', text: fill(mn.sales.print.printedAt, { at: businessDateTime(at) }), px },
    { kind: 'rule', rule: 'thick' },
    ...lines.flatMap((line, index): SlipBlock[] => {
      const picked = line.qtyPicked ?? line.qtyBase;
      return [
        { kind: 'text', text: `${index + 1}. ${line.productName}`, px, weight: 'bold' },
        {
          kind: 'row',
          left: picked.eq(line.qtyBase) ? '' : fill(T.ordered, { qty: plain(line.qtyBase) }),
          right: quantity(plain(picked), line.baseUnitName),
          px: px * 1.1,
        },
        { kind: 'space', px: 4 },
      ];
    }),
    { kind: 'rule', rule: 'solid' },
    ...[T.handedOver, T.received].flatMap((label): SlipBlock[] => [
      { kind: 'space', px: 14 },
      { kind: 'text', text: `${label}: ____________________`, px },
    ]),
  ];
}
