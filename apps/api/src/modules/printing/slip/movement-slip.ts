import mn from '@tugeel/shared/i18n/mn.json';
import type { Decimal } from '@tugeel/shared/money';
import { movementByOrderer } from '@tugeel/shared/sales';
import { businessDateTime } from '@tugeel/shared/time';
import type { BatchDetail, BatchWarehouse, OrderDetail } from '../../sales';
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
    ...heading(numberOf(order), warehouse.name, hallName, order.number),
    ...(order.createdByName
      ? [{ kind: 'text' as const, text: `${T.orderedBy}: ${order.createdByName}`, px }]
      : []),
    ...(order.note
      ? [{ kind: 'text' as const, text: `${mn.sales.order.note}: ${order.note}`, px }]
      : []),
    { kind: 'text', text: fill(mn.sales.print.printedAt, { at: businessDateTime(at) }), px },
    { kind: 'rule', rule: 'thick' },
    ...lines.flatMap((line, index) =>
      goods(
        index,
        line.productName,
        line.qtyBase,
        line.qtyPicked ?? line.qtyBase,
        line.baseUnitName,
      ),
    ),
    ...signatures(),
  ];
}

/**
 * The same document of a batch (ADR-0413): one a warehouse, its goods under the name of the person who
 * ordered them, so the hall hands them out by it. The door lock takes the number of the first order
 * the warehouse sent goods for. Null when nothing was prepared.
 */
export function batchMovementSlip(input: {
  batch: Pick<BatchDetail, 'id' | 'orders'>;
  warehouse: Pick<BatchWarehouse, 'warehouseName' | 'products'>;
  hallName: string | null;
  at: Date;
}): SlipBlock[] | null {
  const { batch, warehouse, hallName, at } = input;
  const groups = movementByOrderer(batch.orders, warehouse.products);
  const door = groups[0]?.orderNumbers[0] ?? null;
  if (groups.length === 0) return null;
  const px = BASE_PX;
  return [
    ...heading(
      fill(mn.sales.batch.title, { id: batch.id }),
      warehouse.warehouseName,
      hallName,
      door,
    ),
    { kind: 'text', text: fill(mn.sales.print.printedAt, { at: businessDateTime(at) }), px },
    ...groups.flatMap((group, index): SlipBlock[] => [
      { kind: 'rule', rule: 'thick' },
      {
        kind: 'text',
        text: `${index + 1}. ${group.name ?? T.nobody}`,
        px: px * 1.2,
        weight: 'bold',
        inverse: true,
      },
      ...(group.orderNumbers.length > 0
        ? [{ kind: 'text' as const, text: group.orderNumbers.join(', '), px: px * 0.9 }]
        : []),
      ...group.products.flatMap((product, no) =>
        goods(no, product.productName, product.ordered, product.picked, product.baseUnitName),
      ),
    ]),
    ...signatures(),
  ];
}

/** What paper it is, from which warehouse to which hall, and the door lock's barcode. */
function heading(
  name: string,
  from: string,
  hallName: string | null,
  door: string | null,
): SlipBlock[] {
  return [
    { kind: 'text', text: `${T.title} · ${name}`, px: BASE_PX * 1.2, weight: 'bold' },
    {
      kind: 'text',
      text: hallName ? fill(T.route, { from, to: hallName }) : from,
      px: BASE_PX * 1.1,
      weight: 'bold',
      inverse: true,
    },
    ...(door && PRINTABLE_ASCII.test(door) ? [{ kind: 'barcode' as const, text: door }] : []),
  ];
}

function goods(
  index: number,
  name: string,
  ordered: Decimal,
  picked: Decimal,
  unit: string,
): SlipBlock[] {
  return [
    { kind: 'text', text: `${index + 1}. ${name}`, px: BASE_PX, weight: 'bold' },
    {
      kind: 'row',
      left: picked.eq(ordered) ? '' : fill(T.ordered, { qty: plain(ordered) }),
      right: quantity(plain(picked), unit),
      px: BASE_PX * 1.1,
    },
    { kind: 'space', px: 4 },
  ];
}

const signatures = (): SlipBlock[] => [
  { kind: 'rule', rule: 'solid' },
  ...[T.handedOver, T.received].flatMap((label): SlipBlock[] => [
    { kind: 'space', px: 14 },
    { kind: 'text', text: `${label}: ____________________`, px: BASE_PX },
  ]),
];
