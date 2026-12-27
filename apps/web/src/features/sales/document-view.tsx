import { Decimal } from '@tugeel/shared/money';
import {
  fillReceiptText,
  type ReceiptAlign,
  type ReceiptSize,
  type ReceiptTextVariable,
} from '@tugeel/shared/pos';
import {
  defaultDocumentLayout,
  type DocumentBlock,
  documentBlockShown,
  type DocumentColumn,
  type DocumentLayout,
  type DocumentTemplateKind,
  rollPickLayout,
} from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { cn } from 'cn';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatUbDateTime } from '@/lib/dayjs';
import { BINS_SOON } from '@/lib/features';
import { formatMnt, plainDecimal } from '@/lib/money';
import { QrCode } from '@/pos/components/qr-code';
import { DocumentBarcode } from '@/components/document-barcode';
import type { SalesOrder, SalesOrderLine } from './api';
import { bonusSplitOf } from './pick-drafts';
import { deliveryParts, deliveryQuantity } from './delivery-lines';
import type { OrderEbarimt } from './order-ebarimt';
import { OrderEbarimtSection } from './order-ebarimt-section';

/** The order's facts a document prints (a real order or the editor's made-up one). */
export type DocumentOrder = Pick<
  SalesOrder,
  | 'id'
  | 'number'
  | 'customerName'
  | 'customerCode'
  | 'fulfilment'
  | 'deliveryDate'
  | 'addressText'
  | 'contactName'
  | 'contactPhone'
  | 'paymentMethod'
  | 'createdByName'
  | 'note'
  | 'subtotal'
  | 'discountTotal'
  | 'total'
> & {
  lines: (Pick<
    SalesOrderLine,
    | 'id'
    | 'warehouseId'
    | 'productName'
    | 'productSku'
    | 'qty'
    | 'unitName'
    | 'qtyApproved'
    | 'baseUnitName'
    | 'qtyPicked'
    | 'pickBinCode'
    | 'total'
    | 'qtyDelivered'
    | 'qtyBase'
  > &
    Partial<Pick<SalesOrderLine, 'freeQtyBase' | 'barcode' | 'boxFactorSnapshot'>> & {
      parts: (Pick<SalesOrderLine['parts'][number], 'qty' | 'uomName' | 'unitPrice' | 'total'> &
        Partial<Pick<SalesOrderLine['parts'][number], 'qtyBase'>>)[];
    })[];
};

export interface DocumentCompany {
  name: string;
  tin: string | null;
  registerNo: string | null;
}

const ALIGN: Record<ReceiptAlign, string> = {
  LEFT: 'text-left',
  CENTER: 'text-center',
  RIGHT: 'text-right',
};
const SELF: Record<ReceiptAlign, string> = { LEFT: 'mr-auto', CENTER: 'mx-auto', RIGHT: 'ml-auto' };
const TEXT_SIZE: Record<ReceiptSize, string> = {
  SM: 'text-[0.9em]',
  MD: 'text-[1em]',
  LG: 'text-[1.3em]',
};
const BASE: Record<ReceiptSize, string> = {
  SM: 'text-[0.9em]',
  MD: 'text-[1em]',
  LG: 'text-[1.12em]',
};
const SPACE: Record<ReceiptSize, string> = { SM: 'h-2', MD: 'h-4', LG: 'h-8' };
const QR_SIZE: Record<ReceiptSize, string> = {
  SM: 'size-20 print:size-[20mm]',
  MD: 'size-28 print:size-[28mm]',
  LG: 'size-36 print:size-[36mm]',
};
const NUMERIC: readonly DocumentColumn[] = [
  'NO',
  'QTY',
  'BASE_QTY',
  'UNIT_PRICE',
  'TOTAL',
  'PICKED',
  'DELIVERED',
];

interface Context {
  kind: DocumentTemplateKind;
  /** Printed again from the prepared quantities (ADR-0313): the heading says so. */
  reprint?: boolean;
  /** The order's number as a barcode for the warehouse's door lock (ADR-0381). */
  doorCode?: boolean;
  /** Its facts may say how the order is paid. */
  showsPayment?: boolean;
  order: DocumentOrder;
  narrow: boolean;
  company: DocumentCompany;
  printedAt: number;
  warehouseName: (id: number) => string;
  values: Partial<Record<ReceiptTextVariable, string | null>>;
}

/**
 * A wholesale order's document drawn from its template's blocks (ADR-0143): the heading, the
 * order's facts, the lines with the chosen columns in their order (a pick list by warehouse), a
 * delivery note's totals, the signatures, and the admin's texts, logo, QR code, rules and spaces.
 * On A4 the lines are a table; on the 80 mm roll each line takes short rows; a delivery note is
 * drawn the 80 mm way on both papers. With no template the document prints as it did before
 * (ADR-0058).
 */
export function DocumentView(props: {
  kind: DocumentTemplateKind;
  reprint?: boolean;
  /**
   * Print the order's number as a barcode for the warehouse's door lock (ADR-0381): only when the
   * order stands on a transfer board's stage that makes the movement (owner 2026-12-22).
   */
  doorCode?: boolean;
  /**
   * False: a transfer board's order, which nobody pays for, names no payment method, whatever its
   * template says (owner 2026-12-28).
   */
  showsPayment?: boolean;
  order: DocumentOrder;
  layout: DocumentLayout | null;
  narrow: boolean;
  company: DocumentCompany;
  printedAt: number;
  warehouseName: (id: number) => string;
  /**
   * The order's e-Barimt receipt (owner 2026-12-14, ADR-0352): a sales document prints it with its
   * lottery and QR after the totals (at the end when the template has none). Undefined: not asked.
   */
  ebarimt?: OrderEbarimt | null;
}) {
  const { t } = useTranslation();
  const template = props.layout ?? defaultDocumentLayout(props.kind);
  const layout = props.kind === 'PICK_LIST' && props.narrow ? rollPickLayout(template) : template;
  const day = businessDate(new Date(props.printedAt));
  const printed = formatUbDateTime(props.printedAt);
  const context: Context = {
    ...props,
    // A delivery note keeps one look on every paper (owner 2026-12-12, «яг зурагт харагдаж
    // байгаачлан»): the 80 mm design — dashed heading, label/value facts, the bordered table with
    // the barcode and product over the quantity, price and amount — also fills an A4 sheet.
    narrow: props.narrow || props.kind === 'DELIVERY_NOTE',
    values: {
      number: props.order.number ?? t('sales.order.draftNo', { id: props.order.id }),
      date: printed.slice(0, 10),
      time: printed.slice(11, 16),
      customer: props.order.customerName,
      total:
        props.order.total === null
          ? null
          : t('pricing.money', { amount: formatMnt(props.order.total) }),
      cashier: props.order.createdByName ?? null,
      store: props.company.name,
    },
  };
  const blocks = layout.blocks.filter((block) => documentBlockShown(block, day));
  const receipt =
    props.kind === 'DELIVERY_NOTE' && props.ebarimt !== undefined ? (
      <OrderEbarimtSection ebarimt={props.ebarimt} />
    ) : null;
  const afterTotals = blocks.findIndex((block) => block.type === 'TOTALS');
  return (
    <div className={BASE[layout.size]}>
      {blocks.map((block, index) => (
        <Fragment key={index}>
          <BlockView block={block} context={context} />
          {index === afterTotals ? receipt : null}
        </Fragment>
      ))}
      {afterTotals < 0 ? receipt : null}
    </div>
  );
}

function BlockView({ block, context }: { block: DocumentBlock; context: Context }): ReactNode {
  const { t } = useTranslation();
  const { order, narrow } = context;
  switch (block.type) {
    case 'HEADING':
      return <Heading block={block} context={context} />;
    case 'ORDER_INFO':
      return <OrderInfo fields={block.fields} context={context} />;
    case 'LINES':
      return <Lines block={block} context={context} />;
    case 'TOTALS': {
      if (order.total === null) return null;
      const money = (value: string) => t('pricing.money', { amount: formatMnt(value) });
      const big = block.large ? 'text-[1.2em]' : null;
      return (
        <dl
          className={cn(
            'grid grid-cols-[1fr_auto] gap-x-3',
            narrow ? 'mt-2' : 'mt-3 ml-auto w-72 max-w-full',
          )}
        >
          {block.showSubtotal ? (
            <>
              <dt>{t('pricing.quote.columns.subtotal')}</dt>
              <dd className="text-right font-mono">{money(order.subtotal ?? '0')}</dd>
            </>
          ) : null}
          {block.showDiscount && !new Decimal(order.discountTotal ?? '0').isZero() ? (
            <>
              <dt>{t('pricing.quote.columns.discount')}</dt>
              <dd className="text-right font-mono">{money(order.discountTotal ?? '0')}</dd>
            </>
          ) : null}
          <dt className={cn('font-bold', big)}>{t('pricing.quote.columns.total')}</dt>
          <dd className={cn('text-right font-mono font-bold', big)}>{money(order.total)}</dd>
        </dl>
      );
    }
    case 'SIGNATURES':
      return narrow ? (
        <div className="mt-6 space-y-6">
          {block.labels.map((label, index) => (
            <p key={index}>{`${label}: ____________________`}</p>
          ))}
        </div>
      ) : (
        <div
          className="mt-10 grid gap-8 text-[0.85em]"
          style={{
            gridTemplateColumns: `repeat(${Math.min(block.labels.length, 4)}, minmax(0, 1fr))`,
          }}
        >
          {block.labels.map((label, index) => (
            <p key={index} className="border-t border-foreground/60 pt-1">
              {label}
            </p>
          ))}
        </div>
      );
    case 'TEXT':
      return (
        <p
          className={cn(
            'my-1 whitespace-pre-line',
            ALIGN[block.align],
            TEXT_SIZE[block.size],
            block.bold ? 'font-semibold' : null,
            block.inverse ? 'rounded-sm bg-foreground px-1.5 py-0.5 text-background' : null,
          )}
        >
          {fillReceiptText(block.text, context.values)}
        </p>
      );
    case 'LOGO':
      return (
        <img
          src={block.image}
          alt=""
          className={cn('my-1 block h-auto [image-rendering:pixelated]', SELF[block.align])}
          style={{ width: `${narrow ? block.width : Math.round(block.width / 2)}%` }}
        />
      );
    case 'QR':
      return (
        <figure className="my-2 text-center">
          <QrCode
            data={block.data}
            label={block.caption ?? block.data}
            className={QR_SIZE[block.size]}
          />
          {block.caption ? (
            <figcaption className="pt-1 text-[0.9em]">{block.caption}</figcaption>
          ) : null}
        </figure>
      );
    case 'DIVIDER':
      return (
        <hr
          className={cn(
            'my-2',
            block.rule === 'DASHED'
              ? 'border-t border-dashed border-foreground/60'
              : block.rule === 'SOLID'
                ? 'border-t border-foreground/60'
                : 'h-1 border-y border-foreground/60',
          )}
        />
      );
    case 'SPACE':
      return <div aria-hidden className={SPACE[block.size]} />;
  }
}

function Heading({
  block,
  context,
}: {
  block: Extract<DocumentBlock, { type: 'HEADING' }>;
  context: Context;
}) {
  const { t } = useTranslation();
  const { order, narrow, company, kind } = context;
  const title = block.title ?? t(`sales.printKinds.${kind}`);
  // The door lock's barcode (ADR-0381), only on a transfer board's movement stage (owner 2026-12-22).
  const doorCode = context.doorCode && !context.reprint ? order.number : null;
  const number = [
    order.number ?? t('sales.order.draftNo', { id: order.id }),
    ...(context.reprint ? [t('sales.print.reprintMark')] : []),
  ].join(' · ');
  const tin = block.showTin
    ? [
        company.tin ? t('sales.documentTemplates.tin', { tin: company.tin }) : null,
        company.registerNo
          ? t('sales.documentTemplates.registerNo', { number: company.registerNo })
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  if (narrow) {
    return (
      <header className={cn('border-b border-dashed border-foreground pb-2', ALIGN[block.align])}>
        {block.showCompany ? <h1 className="font-semibold">{company.name}</h1> : null}
        {tin ? <p>{tin}</p> : null}
        <h2 className="mt-1 text-[1.15em] font-bold">{`${title} · ${number}`}</h2>
        {block.showPrintedAt ? (
          <p>{t('sales.print.printedAt', { at: formatUbDateTime(context.printedAt) })}</p>
        ) : null}
        {doorCode ? <DocumentBarcode number={doorCode} className="mt-1 items-center" /> : null}
      </header>
    );
  }
  return (
    <header className={cn('mb-2 border-b border-border pb-2', ALIGN[block.align])}>
      <div
        className={cn(
          'flex items-baseline gap-4',
          block.align === 'CENTER' ? 'justify-center' : 'justify-between',
          block.align === 'RIGHT' ? 'flex-row-reverse' : null,
        )}
      >
        {block.showCompany ? <h1 className="text-[1.3em] font-semibold">{company.name}</h1> : null}
        {block.showPrintedAt ? (
          <span className="text-[0.85em] text-muted-foreground">
            {formatUbDateTime(context.printedAt)}
          </span>
        ) : null}
      </div>
      {tin ? <p className="text-[0.9em] text-muted-foreground">{tin}</p> : null}
      <h2 className="mt-1 text-[1.15em] font-semibold">{`${title} · ${number}`}</h2>
      {doorCode ? <DocumentBarcode number={doorCode} className="mt-1" /> : null}
    </header>
  );
}

function OrderInfo({
  fields,
  context,
}: {
  fields: Extract<DocumentBlock, { type: 'ORDER_INFO' }>['fields'];
  context: Context;
}) {
  const { t } = useTranslation();
  const { order, narrow, showsPayment = true } = context;
  const rows = [
    fields.customer
      ? { label: t('sales.order.customer'), value: `${order.customerName} · ${order.customerCode}` }
      : null,
    fields.fulfilment
      ? {
          label: t('sales.order.fulfilment'),
          value: `${t(`sales.fulfilments.${order.fulfilment}`)} · ${order.deliveryDate}`,
        }
      : null,
    fields.address && order.addressText
      ? { label: t('sales.order.address'), value: order.addressText }
      : null,
    fields.contact && (order.contactName || order.contactPhone)
      ? {
          label: t('sales.order.contactName'),
          value: [order.contactName, order.contactPhone].filter(Boolean).join(' · '),
        }
      : null,
    fields.payment && showsPayment
      ? {
          label: t('sales.order.paymentMethod'),
          value: t(`sales.paymentMethods.${order.paymentMethod}`),
        }
      : null,
    fields.createdBy && order.createdByName
      ? { label: t('sales.order.createdBy'), value: order.createdByName }
      : null,
    context.kind !== 'DELIVERY_NOTE' && fields.note && order.note
      ? { label: t('sales.order.note'), value: order.note }
      : null,
  ].filter((row): row is { label: string; value: string } => row !== null);
  if (rows.length === 0) return null;
  return (
    <dl
      className={cn(
        'grid grid-cols-[auto_1fr]',
        narrow ? 'mt-2 gap-x-2' : 'mt-1 mb-3 gap-x-4 gap-y-0.5',
      )}
    >
      {rows.map((row) => (
        <Fragment key={row.label}>
          <dt className={narrow ? undefined : 'text-muted-foreground'}>{row.label}</dt>
          <dd className={cn('min-w-0', narrow ? 'font-medium' : null)}>{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

type Line = DocumentOrder['lines'][number];
/** The lines: the chosen columns in their order; a pick list in sections per warehouse. */
function Lines({
  block,
  context,
}: {
  block: Extract<DocumentBlock, { type: 'LINES' }>;
  context: Context;
}) {
  const { t } = useTranslation();
  const { order, narrow, kind } = context;
  const columns = block.columns
    .filter((column) => column.on && !(BINS_SOON && column.key === 'BIN'))
    .map((column) => column.key);
  const qty = (value: string, unit: string) =>
    t('sales.order.qtyIn', { qty: plainDecimal(value), unit });
  const money = (value: string) => t('pricing.money', { amount: formatMnt(value) });
  const delivered = (line: Line) =>
    line.qtyDelivered !== null && !new Decimal(line.qtyDelivered).eq(line.qtyBase)
      ? qty(line.qtyDelivered, line.baseUnitName)
      : '';
  const cell = (key: DocumentColumn, line: Line, number: number): ReactNode => {
    switch (key) {
      case 'NO':
        return String(number);
      case 'SKU':
        return kind === 'DELIVERY_NOTE' ? line.barcode || '-' : line.productSku;
      case 'PRODUCT':
        return line.productName;
      case 'QTY':
        if (kind !== 'DELIVERY_NOTE') return qty(line.qty, line.unitName);
        return line.parts.length > 0
          ? deliveryParts(line).map((part, index) => (
              <span key={index} className="block">
                {deliveryQuantity(part.qty, part.uomName, line.boxFactorSnapshot)}
              </span>
            ))
          : deliveryQuantity(line.qtyBase, line.baseUnitName, line.boxFactorSnapshot);
      case 'BASE_QTY': {
        // The ordered quantity, reserved whole (ADR-0316); an N+M line says its split (ADR-0217).
        const split = bonusSplitOf(line);
        return split
          ? t('sales.order.qtyBonus', {
              qty: plainDecimal(line.qtyBase),
              unit: line.baseUnitName,
              main: plainDecimal(split.main),
              free: plainDecimal(split.free),
            })
          : qty(line.qtyBase, line.baseUnitName);
      }
      case 'BIN':
        return line.pickBinCode ?? '';
      case 'PICKED':
        return line.qtyPicked === null ? '☐ ______' : plainDecimal(line.qtyPicked);
      case 'UNIT_PRICE':
        return (kind === 'DELIVERY_NOTE' ? deliveryParts(line) : line.parts).map((part, index) => (
          <span key={index} className="block">
            {part.unitPrice === null ? '' : money(part.unitPrice)}
          </span>
        ));
      case 'TOTAL':
        if (kind === 'DELIVERY_NOTE' && line.parts.length > 0) {
          return deliveryParts(line).map((part, index) => (
            <span key={index} className="block">
              {part.total === null ? '' : money(part.total)}
            </span>
          ));
        }
        return line.total === null ? '' : money(line.total);
      case 'DELIVERED':
        return delivered(line);
    }
  };
  const header = (key: DocumentColumn) =>
    kind === 'DELIVERY_NOTE' && key === 'SKU'
      ? t('sales.deliveryPrint.barcode')
      : t(`sales.documentTemplates.columns.${key}`);
  const groups =
    kind === 'PICK_LIST' && block.byWarehouse
      ? [...new Set(order.lines.map((line) => line.warehouseId))].map((warehouseId) => {
          const lines = order.lines.filter((line) => line.warehouseId === warehouseId);
          return {
            key: String(warehouseId),
            title: `${context.warehouseName(warehouseId)} · ${t('sales.order.lineCount', {
              count: lines.length,
            })}`,
            lines,
          };
        })
      : [{ key: 'all', title: null, lines: order.lines }];

  if (narrow && kind === 'DELIVERY_NOTE') {
    const details = columns.filter(
      (key) => !['NO', 'SKU', 'PRODUCT', 'QTY', 'UNIT_PRICE', 'TOTAL'].includes(key),
    );
    const prices = columns.filter((key) => ['QTY', 'UNIT_PRICE', 'TOTAL'].includes(key));
    const border = 'border border-foreground px-1 py-0.5';
    return (
      <table className="mt-2 w-full table-fixed border-collapse text-left text-[0.95em] leading-tight">
        <thead>
          <tr>
            {columns.includes('SKU') ? (
              <th colSpan={2} className={cn(border, 'font-medium')}>
                {header('SKU')}
              </th>
            ) : null}
            <th colSpan={columns.includes('SKU') ? 4 : 6} className={cn(border, 'font-medium')}>
              {header('PRODUCT')}
            </th>
          </tr>
          <tr>
            {prices.map((key, index) => (
              <th
                key={key}
                colSpan={
                  index === prices.length - 1
                    ? 6 - Math.floor(6 / prices.length) * index
                    : Math.floor(6 / prices.length)
                }
                className={cn(border, 'text-right font-medium')}
              >
                {header(key)}
              </th>
            ))}
          </tr>
        </thead>
        {order.lines.map((line, index) => (
          <tbody key={line.id} className="break-inside-avoid">
            <tr>
              {columns.includes('SKU') ? (
                <td
                  colSpan={2}
                  className={cn(
                    border,
                    'font-mono text-[0.72em] tracking-tight',
                    (line.barcode?.length ?? 0) > 14 ? 'break-all' : 'whitespace-nowrap',
                  )}
                >
                  {cell('SKU', line, index + 1)}
                </td>
              ) : null}
              <td
                colSpan={columns.includes('SKU') ? 4 : 6}
                className={cn(border, 'break-words font-semibold')}
              >
                {columns.includes('NO') ? `${index + 1}. ` : ''}
                {line.productName}
              </td>
            </tr>
            {deliveryParts(line).map((part, at) => (
              <tr key={at}>
                {prices.map((key, position) => (
                  <td
                    key={key}
                    colSpan={
                      position === prices.length - 1
                        ? 6 - Math.floor(6 / prices.length) * position
                        : Math.floor(6 / prices.length)
                    }
                    className={cn(border, 'text-right tabular-nums')}
                  >
                    {key === 'QTY'
                      ? deliveryQuantity(part.qty, part.uomName, line.boxFactorSnapshot)
                      : key === 'UNIT_PRICE'
                        ? part.unitPrice === null
                          ? ''
                          : formatMnt(part.unitPrice)
                        : part.total === null
                          ? ''
                          : formatMnt(part.total)}
                  </td>
                ))}
              </tr>
            ))}
            {details.map((key) => {
              const value = cell(key, line, index + 1);
              return value ? (
                <tr key={key}>
                  <td colSpan={6} className={border}>
                    {`${header(key)}: `}
                    {value}
                  </td>
                </tr>
              ) : null;
            })}
          </tbody>
        ))}
      </table>
    );
  }

  if (narrow) {
    const rest = columns.filter((key) => key !== 'PRODUCT' && key !== 'NO');
    const plain = (key: DocumentColumn, line: Line, number: number): string => {
      const value = cell(key, line, number);
      return typeof value === 'string' ? value : '';
    };
    return (
      <>
        {groups.map((group) => (
          <section key={group.key} className="mt-2">
            {group.title ? (
              // The strip is torn apart and each warehouse takes its own part, so every part says
              // whose order it is (owner 2026-12-23): the store's name alone.
              <header className="break-inside-avoid border-y-2 border-foreground py-0.5 font-bold">
                <p className="text-[1.15em] break-words">{order.customerName}</p>
                <h3>{group.title}</h3>
              </header>
            ) : null}
            <ol>
              {group.lines.map((line, index) => (
                // A pick list's lines carry no rule between them (owner 2026-12-07).
                <li key={line.id} className="py-1">
                  <p className="font-semibold">
                    {columns.includes('NO') ? `${index + 1}. ` : ''}
                    {line.productName}
                  </p>
                  {rest.length > 0 ? (
                    <p className="flex flex-wrap justify-between gap-x-3">
                      {rest.map((key) => {
                        const value = plain(key, line, index + 1);
                        if (value === '') return null;
                        const shown =
                          key === 'SKU' || key === 'QTY' ? value : `${header(key)}: ${value}`;
                        return (
                          <span
                            key={key}
                            className={cn(
                              key === 'SKU' ? 'font-mono' : null,
                              key === 'QTY' ? 'font-semibold' : null,
                            )}
                          >
                            {shown}
                          </span>
                        );
                      })}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </>
    );
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.key} className="mb-3">
          {group.title ? <h3 className="mb-1 font-semibold">{group.title}</h3> : null}
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border">
                {columns.map((key) => (
                  <th
                    key={key}
                    className={cn(
                      'py-1 pr-2 font-medium',
                      NUMERIC.includes(key) ? 'text-right' : null,
                    )}
                  >
                    {header(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.lines.map((line, index) => (
                <tr key={line.id} className="border-b border-border/60 align-top">
                  {columns.map((key) => (
                    <td
                      key={key}
                      className={cn(
                        'py-1 pr-2',
                        NUMERIC.includes(key) ? 'text-right font-mono' : null,
                        key === 'SKU' || key === 'BIN' ? 'font-mono text-muted-foreground' : null,
                      )}
                    >
                      {cell(key, line, index + 1)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
