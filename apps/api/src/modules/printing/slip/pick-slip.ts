import mn from '@tugeel/shared/i18n/mn.json';
import { inSheetOrder } from '@tugeel/shared/inventory';
import type { Decimal } from '@tugeel/shared/money';
import { fillReceiptText } from '@tugeel/shared/pos';
import {
  defaultDocumentLayout,
  type DocumentBlock,
  documentBlockShown,
  type DocumentColumn,
  type DocumentLayout,
} from '@tugeel/shared/sales';
import { businessDate, businessDateTime } from '@tugeel/shared/time';
import type { BatchDetail, BatchWarehouse, OrderDetail, OrderLine } from '../../sales';
import type { SlipBlock } from './slip-render';

// What a warehouse's picking slip says (ADR-0410): the browser's 80 mm pick list
// (`apps/web/src/features/sales/document-view.tsx`, `batch-sheets.tsx`) cut to one warehouse, in
// the words of mn.json. The order's template (ADR-0143) chooses the facts, the columns, the texts
// and the signatures; the company's name, logos and QR codes stay off a paper that never leaves the
// warehouse.

const S = mn.sales;
/** Over an urgent order's slip (ADR-0411): the keeper sees at once what to begin with. */
export const urgentBand = (px: number): SlipBlock => ({
  kind: 'text',
  text: S.priority.urgent.toUpperCase(),
  px: px * 1.6,
  weight: 'bold',
  align: 'center',
  inverse: true,
});
const SIZE: Record<DocumentLayout['size'], number> = { SM: 0.9, MD: 1, LG: 1.12 };
const TEXT_SIZE = { SM: 0.9, MD: 1, LG: 1.3 } as const;
const SPACE_PX = { SM: 8, MD: 16, LG: 32 } as const;
export const BASE_PX = 13;

/** An mn.json message with its {{placeholders}} filled. */
export const fill = (message: string, values: Record<string, string | number>) =>
  message.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => String(values[name] ?? whole));

export const plain = (value: Decimal) => value.toString();
const grouped = (value: Decimal) => {
  const [whole = '0', fraction = ''] = value.toFixed().split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''}`;
};
export const quantity = (qty: string, unit: string) => fill(S.order.qtyIn, { qty, unit });

export const numberOf = (order: { id: number; number: string | null }) =>
  order.number ?? fill(S.order.draftNo, { id: order.id });

/** «Туршиж хэвлэх» on a warehouse's printer: which printer this is and whose slips come here. */
export function testSlip(
  station: { name: string; warehouses: readonly { name: string }[] },
  at: Date,
): SlipBlock[] {
  return [
    { kind: 'text', text: mn.printing.testSlip.title, px: 17, weight: 'bold', inverse: true },
    { kind: 'text', text: station.name, px: 17, weight: 'bold' },
    ...station.warehouses.map((warehouse): SlipBlock => ({
      kind: 'text',
      text: `• ${warehouse.name}`,
    })),
    { kind: 'text', text: mn.printing.testSlip.text },
    { kind: 'text', text: businessDateTime(at) },
  ];
}

/** One order's goods of one warehouse; null when the order has none there. */
export function orderSlip(input: {
  order: OrderDetail;
  warehouse: { id: number; name: string };
  layout: DocumentLayout | null;
  at: Date;
}): SlipBlock[] | null {
  const { order, warehouse, at } = input;
  const lines = order.lines.filter((line) => line.warehouseId === warehouse.id);
  if (lines.length === 0) return null;
  const layout = input.layout ?? defaultDocumentLayout('PICK_LIST');
  const px = BASE_PX * SIZE[layout.size];
  const day = businessDate(at);
  return layout.blocks
    .filter((block) => documentBlockShown(block, day))
    .flatMap((block) => orderBlock(block, { order, lines, warehouse, at, px }));
}

interface OrderContext {
  order: OrderDetail;
  lines: OrderLine[];
  warehouse: { id: number; name: string };
  at: Date;
  px: number;
}

function orderBlock(block: DocumentBlock, context: OrderContext): SlipBlock[] {
  const { order, px } = context;
  switch (block.type) {
    case 'HEADING':
      // Whose order and which warehouse first: the slips of several orders lie on one table.
      return [
        ...(order.urgent ? [urgentBand(px)] : []),
        { kind: 'text', text: order.customerName, px: px * 1.35, weight: 'bold' },
        {
          kind: 'text',
          text: `${context.warehouse.name} · ${fill(S.order.lineCount, { count: context.lines.length })}`,
          px: px * 1.1,
          weight: 'bold',
          inverse: true,
        },
        {
          kind: 'text',
          text: `${block.title ?? S.printKinds.PICK_LIST} · ${numberOf(order)}`,
          px: px * 1.1,
          weight: 'bold',
        },
        ...(block.showPrintedAt
          ? [
              {
                kind: 'text' as const,
                text: fill(S.print.printedAt, { at: businessDateTime(context.at) }),
                px,
              },
            ]
          : []),
        { kind: 'rule', rule: 'dashed' },
      ];
    case 'ORDER_INFO':
      return orderFacts(block.fields, order).map(({ label, value }) => ({
        kind: 'text',
        label: `${label}: `,
        text: value,
        px,
      }));
    case 'LINES':
      return orderLines(block, context);
    case 'SIGNATURES':
      return [
        { kind: 'space', px: 14 },
        ...block.labels.flatMap((label): SlipBlock[] => [
          { kind: 'text', text: `${label}: ____________________`, px },
          { kind: 'space', px: 14 },
        ]),
      ];
    case 'TEXT':
      return [
        {
          kind: 'text',
          text: fillReceiptText(block.text, {
            number: numberOf(order),
            date: businessDateTime(context.at).slice(0, 10),
            time: businessDateTime(context.at).slice(11, 16),
            customer: order.customerName,
            total: null,
            cashier: order.createdByName,
            store: '',
          }),
          px: px * TEXT_SIZE[block.size],
          weight: block.bold ? 'bold' : 'semibold',
          align: ALIGN[block.align],
          ...(block.inverse ? { inverse: true } : {}),
        },
      ];
    case 'DIVIDER':
      return [{ kind: 'rule', rule: RULES[block.rule] }];
    case 'SPACE':
      return [{ kind: 'space', px: SPACE_PX[block.size] }];
    case 'TOTALS':
    case 'LOGO':
    case 'QR':
      return [];
  }
}

const ALIGN = { LEFT: 'left', CENTER: 'center', RIGHT: 'right' } as const;
const RULES = { DASHED: 'dashed', SOLID: 'solid', DOUBLE: 'thick' } as const;

/** The facts the template lists; the store's name is the slip's heading already. */
function orderFacts(
  fields: Extract<DocumentBlock, { type: 'ORDER_INFO' }>['fields'],
  order: OrderDetail,
): { label: string; value: string }[] {
  const contact = [order.contactName, order.contactPhone].filter(Boolean).join(' · ');
  return [
    fields.fulfilment
      ? {
          label: S.order.fulfilment,
          value: `${S.fulfilments[order.fulfilment]} · ${order.deliveryDate}`,
        }
      : null,
    fields.address && order.addressText
      ? { label: S.order.address, value: order.addressText }
      : null,
    fields.contact && contact ? { label: S.order.contactName, value: contact } : null,
    fields.payment
      ? { label: S.order.paymentMethod, value: S.paymentMethods[order.paymentMethod] }
      : null,
    fields.createdBy && order.createdByName
      ? { label: S.order.createdBy, value: order.createdByName }
      : null,
    fields.note && order.note ? { label: S.order.note, value: order.note } : null,
  ].filter((fact) => fact !== null);
}

/** Each product: its name, the code against the quantity to pick, then the other columns. */
function orderLines(
  block: Extract<DocumentBlock, { type: 'LINES' }>,
  { lines, px }: OrderContext,
): SlipBlock[] {
  // The shelves are not in use yet: the browser's sheet leaves the column out too.
  const on = new Set(
    block.columns.filter((column) => column.on && column.key !== 'BIN').map((column) => column.key),
  );
  const named = (key: DocumentColumn, value: string) =>
    `${S.documentTemplates.columns[key]}: ${value}`;
  return [
    { kind: 'rule', rule: 'thick' },
    ...lines.flatMap((line, index): SlipBlock[] => {
      const base = on.has('BASE_QTY') ? named('BASE_QTY', baseQuantity(line)) : '';
      const picked = on.has('PICKED')
        ? named('PICKED', line.qtyPicked === null ? '______' : plain(line.qtyPicked))
        : '';
      return [
        {
          kind: 'text',
          text: `${on.has('NO') ? `${index + 1}. ` : ''}${line.productName}`,
          px,
          weight: 'bold',
        },
        {
          kind: 'row',
          left: on.has('SKU') ? line.productSku : '',
          right: quantity(plain(line.qty), line.unitName),
          px: px * 1.1,
        },
        ...(base || picked
          ? [{ kind: 'row' as const, left: base, right: picked, px: px * 0.9 }]
          : []),
        { kind: 'space', px: 4 },
      ];
    }),
    { kind: 'rule', rule: 'solid' },
  ];
}

/** The ordered quantity in the base unit; an N+M line says its split (ADR-0217). */
function baseQuantity(line: OrderLine): string {
  const free = line.freeQtyBase;
  return free?.gt(0)
    ? fill(S.order.qtyBonus, {
        qty: plain(line.qtyBase),
        unit: line.baseUnitName,
        main: plain(line.qtyBase.minus(free)),
        free: plain(free),
      })
    : quantity(plain(line.qtyBase), line.baseUnitName);
}

/** «Ачилтаар бэлдэх» (ADR-0280): a warehouse's sheet of a batch, in the order of the A4 one. */
export function batchSlip(input: {
  batch: BatchDetail;
  warehouse: BatchWarehouse;
  /** The proposed shelf's code of a product; empty when it has none. */
  shelfOf: (productId: number) => string;
  at: Date;
}): SlipBlock[] {
  const { batch, warehouse, shelfOf, at } = input;
  const T = S.batch.sheet;
  const px = BASE_PX;
  const orders = new Map(batch.orders.map((order) => [order.id, order]));
  const numbers = new Map(warehouse.orderIds.map((id, index) => [id, index + 1]));
  const nameOf = (id: number) => {
    const order = orders.get(id);
    if (!order) return String(id);
    return order.createdByName
      ? fill(T.orderer, { customer: order.customerName, author: order.createdByName })
      : order.customerName;
  };
  return [
    {
      kind: 'text',
      text: fill(T.heading, { warehouse: warehouse.warehouseName }),
      px: px * 1.2,
      weight: 'bold',
      inverse: true,
    },
    { kind: 'text', text: fill(T.batch, { id: batch.id }), px: px * 1.2, weight: 'bold' },
    {
      kind: 'text',
      text: fill(T.place, { pipeline: batch.pipelineName ?? '', stage: batch.stageName ?? '' }),
      px,
    },
    { kind: 'text', text: fill(T.printedAt, { date: businessDateTime(at) }), px },
    { kind: 'rule', rule: 'dashed' },
    { kind: 'text', text: T.orderers, px, weight: 'bold' },
    ...warehouse.orderIds.map((id): SlipBlock => {
      const number = orders.get(id)?.number;
      return {
        kind: 'text',
        text: `${numbers.get(id) ?? ''}. ${nameOf(id)}${number ? ` ${fill(T.ordererNo, { number })}` : ''}`,
        px: px * 0.95,
      };
    }),
    {
      kind: 'text',
      text: fill(T.summary, {
        orders: warehouse.orderIds.length,
        products: warehouse.products.length,
      }),
      px,
    },
    { kind: 'rule', rule: 'thick' },
    ...inSheetOrder(warehouse.products, shelfOf).flatMap((product, index): SlipBlock[] => [
      { kind: 'text', text: `${index + 1}. ${product.productName}`, px, weight: 'bold' },
      {
        kind: 'row',
        left: [product.productSku, shelfOf(product.productId)].filter(Boolean).join(' · '),
        right: `${grouped(product.qtyBase)} ${product.baseUnitName}`,
        px: px * 1.1,
      },
      ...product.shares.map((share): SlipBlock => {
        const count = share.qtyPicked ?? share.qtyBase;
        const was = count.eq(share.qtyBase)
          ? ''
          : `${fill(T.orderedWas, { qty: grouped(share.qtyBase) })} `;
        return {
          kind: 'row',
          left: fill(T.share, {
            index: numbers.get(share.orderId) ?? '',
            name: orders.get(share.orderId)?.customerName ?? String(share.orderId),
          }),
          right: `${was}${grouped(count)} ${product.baseUnitName}`,
          px: px * 0.9,
          rightWeight: 'semibold',
        };
      }),
      {
        kind: 'row',
        left: '',
        right: `${T.columns.picked}: ${product.qtyPicked === null ? '______' : grouped(product.qtyPicked)}`,
        px: px * 0.9,
      },
      { kind: 'space', px: 4 },
    ]),
    { kind: 'rule', rule: 'solid' },
    ...[T.signatures.prepared, T.signatures.checked, T.signatures.received].flatMap(
      (label): SlipBlock[] => [
        { kind: 'space', px: 14 },
        { kind: 'text', text: `${label} ____________________`, px },
      ],
    ),
  ];
}
