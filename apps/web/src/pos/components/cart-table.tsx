import { Decimal } from '@tugeel/shared/money';
import { type EdgeQuotedLine, isOversizedQty } from '@tugeel/shared/pos';
import { bonusLabel } from '@tugeel/shared/pricing';
import { cn } from 'cn';
import { Minus, Plus, ScanBarcode, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { formatMnt, formatQty, formatTugrik } from '@/lib/money';
import { useScanGuard } from '@/lib/scan/use-wedge-scanner';
import { barcodeInQty, parseQty } from '../amounts';
import {
  type CartLine,
  type CartKey,
  cartKey,
  canDecrease,
  freeQty,
  paidEntryOf,
  shownQty,
} from '../cart';
import { keepFocus, typeDigits } from '../keys';

interface CartTableProps {
  lines: readonly CartLine[];
  /** The edge's latest prices by unit (possibly of the cart before the last change). */
  quoted: ReadonlyMap<CartKey, EdgeQuotedLine>;
  selected: CartKey | null;
  onSelect: (unitId: CartKey) => void;
  onStep: (unitId: CartKey, delta: 1 | -1) => void;
  onSetQty: (unitId: CartKey, qty: string) => void;
  onRemove: (unitId: CartKey) => void;
  /** A scan that lands in a quantity field. */
  onScan: (code: string) => void;
  /** A barcode the quantity field took as typed digits; the line keeps its quantity. */
  onQtyBarcode: (code: string) => void;
  /** Gives the focus back to the scan box after a quantity was typed. */
  onDone: () => void;
}

/**
 * The basket, one line per product so that as many as possible show (owner 2026-11-05), the newest
 * scan on top with its scan-order number (owner 2026-12-08): number,
 * code, name, quantity, unit price and line total. The − / + / remove buttons work the selected line from
 * the bar under the list; a line on the bulk price shows it against the supermarket price, and
 * from how many pieces it applies, above the threshold and below it (owner 2026-11-17).
 *
 * Below `xl` (a 1024px till, ADR-0201) the code gives its place to the name, which a line is read
 * for: of the cart's 656px the fixed columns take 32 + 80 + 136 + 112 and leave the name 296px
 * (216px beside the code: 19 letters, where a product's name has 25 at the median). The selected
 * line's bar still reads «name · code».
 *
 * A line of a product with an N+M (owner 2026-11-17) shows its free units under the name
 * («(10ш урамшуулал 2+1)»); when the till enters it by the paid quantity, the quantity box shows
 * and takes what the customer pays for and the unit price is per paid unit, the total unchanged.
 */
export function CartTable(props: CartTableProps) {
  const { t } = useTranslation();
  if (props.lines.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl bg-card p-8 text-center shadow-card ring-1 ring-black/[0.06]">
        <ScanBarcode aria-hidden className="size-14 text-muted-foreground/60" />
        <p className="text-lg font-semibold">{t('posKiosk.sale.empty')}</p>
        <p className="text-sm text-muted-foreground">{t('posKiosk.sale.emptyHint')}</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]">
      <div className="min-h-0 flex-1 overflow-auto [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]">
        <table
          className="w-full min-w-[36rem] table-fixed text-sm"
          aria-label={t('posKiosk.sale.cart')}
        >
          <thead className="sticky top-0 z-10 bg-card">
            <tr className="border-b border-border text-left text-xs font-medium text-muted-foreground">
              <th scope="col" className="h-8 w-8 pl-3 font-medium xl:w-10">
                {t('posKiosk.sale.columns.no')}
              </th>
              <th scope="col" className="hidden h-8 w-[4.5rem] px-2 font-medium xl:table-cell">
                {t('posKiosk.sale.columns.code')}
              </th>
              <th scope="col" className="h-8 px-2 font-medium">
                {t('posKiosk.sale.columns.name')}
              </th>
              {/* One line in the 80px column: the head needs 68px, so it keeps 4px a side. */}
              <th
                scope="col"
                className="h-8 w-20 px-1 text-center font-medium whitespace-nowrap xl:w-[14%]"
              >
                {t('posKiosk.sale.columns.qty')}
              </th>
              <th scope="col" className="h-8 w-34 px-2 text-right font-medium xl:w-[20%]">
                {t('posKiosk.sale.columns.price')}
              </th>
              <th scope="col" className="h-8 w-28 pr-3 pl-2 text-right font-medium xl:w-[18%]">
                {t('posKiosk.sale.columns.total')}
              </th>
            </tr>
          </thead>
          <tbody>
            {/* The newest scan on top, numbered in scan order: the first product is «1» at the
                bottom (owner 2026-12-08), and a product scanned again comes back on top as the
                newest (owner 2026-12-11). The cart, the sale and the receipt keep that order; only
                this list is read upside down. */}
            {props.lines
              .map((line, index) => ({ line, index }))
              .reverse()
              .map(({ line, index }) => (
                <CartRow
                  key={cartKey(line)}
                  onSelect={props.onSelect}
                  onSetQty={props.onSetQty}
                  onScan={props.onScan}
                  onQtyBarcode={props.onQtyBarcode}
                  onDone={props.onDone}
                  index={index}
                  line={line}
                  quoted={props.quoted.get(cartKey(line))}
                  selected={props.selected === cartKey(line)}
                />
              ))}
          </tbody>
        </table>
      </div>
      <LineActions
        line={props.lines.find((line) => cartKey(line) === props.selected)}
        quoted={props.selected === null ? undefined : props.quoted.get(props.selected)}
        onStep={props.onStep}
        onRemove={props.onRemove}
      />
    </div>
  );
}

/** The selected line's buttons, 44px as every button a cashier presses (ADR-0113). */
function LineActions(props: {
  line: CartLine | undefined;
  quoted: EdgeQuotedLine | undefined;
  onStep: (unitId: CartKey, delta: 1 | -1) => void;
  onRemove: (unitId: CartKey) => void;
}) {
  const { t } = useTranslation();
  const { line } = props;
  const label = line ? labelOf(line, t('expiry.commerce.variant')) : '';
  return (
    <div
      role="group"
      aria-label={t('posKiosk.sale.lineActions')}
      className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5"
    >
      <p className="min-w-0 flex-1 truncate text-sm font-medium" title={line?.name}>
        {line ? (
          `${line.name} · ${line.sku}`
        ) : (
          <span className="text-muted-foreground">{t('posKiosk.sale.noLineSelected')}</span>
        )}
      </p>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
        className="size-11"
        aria-label={t('posKiosk.sale.decrease', { name: label })}
        title={t('posKiosk.sale.decrease', { name: label })}
        disabled={!line || !canDecrease(shownQty(line.qty, paidEntryOf(props.quoted)))}
        onMouseDown={keepFocus}
        onClick={() => line && props.onStep(cartKey(line), -1)}
      >
        <Minus />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
        className="size-11"
        aria-label={t('posKiosk.sale.increase', { name: label })}
        title={t('posKiosk.sale.increase', { name: label })}
        disabled={!line}
        onMouseDown={keepFocus}
        onClick={() => line && props.onStep(cartKey(line), 1)}
      >
        <Plus />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className="size-11 text-muted-foreground hover:text-destructive"
        aria-label={t('posKiosk.sale.remove', { name: label })}
        title={t('posKiosk.sale.remove', { name: label })}
        disabled={!line}
        onMouseDown={keepFocus}
        onClick={() => line && props.onRemove(cartKey(line))}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function labelOf(line: CartLine, variant: string): string {
  return `${line.name} (${line.uomName})${line.expiryBarcode ? ` · ${variant}` : ''}`;
}

function CartRow(
  props: Pick<CartTableProps, 'onSelect' | 'onSetQty' | 'onScan' | 'onQtyBarcode' | 'onDone'> & {
    index: number;
    line: CartLine;
    quoted: EdgeQuotedLine | undefined;
    selected: boolean;
  },
) {
  const { t } = useTranslation();
  const { line, quoted } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const row = useRef<HTMLTableRowElement>(null);
  const taken = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const selectAll = useRef(false);
  const guard = useScanGuard(props.onScan, { letters: true });
  const label = labelOf(line, t('expiry.commerce.variant'));
  // An answer for another quantity (the cart changed since) shows dimmed until the next one.
  const current = quoted !== undefined && new Decimal(quoted.qty).eq(line.qty);
  const expiryParts = current && quoted.priced ? quoted.expiryParts : undefined;
  const discount = quoted?.discount && new Decimal(quoted.discount).gt(0) ? quoted.discount : null;
  const bulk = quoted?.priced ? (quoted.bulk ?? null) : null;
  // From how many base units the bulk price applies (owner 2026-11-17); an older edge sends none.
  const offer = quoted?.priced ? (quoted.bulkOffer ?? null) : null;
  const from = offer ? { qty: formatQty(offer.fromQtyBase), uom: offer.baseUom } : null;
  // The N+M (owner 2026-11-17): a paid-entry line counts its own free units at once; another
  // line takes them from the edge's answer for its quantity.
  const bonus = line.expiryBarcode ? null : (quoted?.bonus ?? null);
  const entry = paidEntryOf(quoted);
  const shown = shownQty(line.qty, entry);
  const free = entry ? freeQty(line.qty, entry) : current && bonus ? bonus.freeQty : '0';
  const deal = bonus ? bonusLabel(new Decimal(bonus.n), new Decimal(bonus.m)) : null;
  const paidPrice =
    entry && bonus && quoted?.total && new Decimal(bonus.paidQty).gt(0)
      ? new Decimal(quoted.total).div(bonus.paidQty).toDecimalPlaces(2).toFixed(2)
      : null;
  // What the N+M took off is the free units', shown as such, not as a discount.
  const shownDiscount =
    discount && bonus
      ? new Decimal(discount).minus(bonus.freeAmount)
      : discount
        ? new Decimal(discount)
        : null;
  const lineDiscount = shownDiscount?.gt(0) ? shownDiscount.toFixed(2) : null;

  useEffect(() => {
    if (props.selected) row.current?.scrollIntoView?.({ block: 'nearest' });
  }, [props.selected]);

  // The box shows «1,200» and edits «1200»: the changed text drops the browser's selection, and the
  // new quantity would be typed after the old one.
  useLayoutEffect(() => {
    if (draft === null || !selectAll.current) return;
    selectAll.current = false;
    field.current?.select();
  }, [draft]);

  const commit = () => {
    // Enter moves the focus away, whose blur would take the same text a second time.
    if (draft === null || taken.current) return;
    taken.current = true;
    const barcode = draft === shown ? null : barcodeInQty(draft, shown);
    if (barcode !== null) {
      setDraft(null);
      props.onQtyBarcode(barcode);
      return;
    }
    const qty = parseQty(draft);
    if (qty !== null && qty !== shown) props.onSetQty(cartKey(line), qty);
    setDraft(null);
  };

  return (
    <tr
      ref={row}
      aria-selected={props.selected}
      data-state={props.selected ? 'selected' : undefined}
      onClick={() => props.onSelect(cartKey(line))}
      className={cn(
        'border-b border-border/80 transition-colors last:border-0',
        props.selected
          ? 'bg-secondary shadow-[inset_4px_0_0_var(--primary)]'
          : 'hover:bg-accent/70',
        quoted && !quoted.priced ? 'bg-warning-soft' : null,
      )}
    >
      <td className="h-9 pl-3 font-mono text-xs text-muted-foreground">{props.index + 1}</td>
      <td
        className="hidden truncate px-2 font-mono text-xs text-muted-foreground xl:table-cell"
        title={line.sku}
      >
        {line.sku}
      </td>
      <td className="px-2">
        <div className="flex min-w-0 items-center gap-1.5" title={line.name}>
          <span className="min-w-0 truncate font-medium">{line.name}</span>
          <span className="shrink-0 rounded-full bg-fill px-1.5 text-xs font-medium">
            {line.uomName}
          </span>
        </div>
        {expiryParts?.map((part, i) => (
          <div
            key={i}
            className={cn(
              'text-xs font-medium',
              part.clearance ? 'text-warning' : 'text-muted-foreground',
            )}
          >
            {part.clearance ? t('expiry.commerce.variant') : t('expiry.commerce.regularPrice')} ·{' '}
            {formatQty(part.qty)} {part.uomName}
            {part.bonus && new Decimal(part.bonus.freeQty).gt(0)
              ? ' · ' +
                t('posKiosk.sale.bonusFree', {
                  free: formatQty(part.bonus.freeQty),
                  uom: part.uomName,
                  deal: bonusLabel(new Decimal(part.bonus.n), new Decimal(part.bonus.m)),
                })
              : null}
          </div>
        ))}
        {line.expiryBarcode ? (
          <span className="block text-xs font-medium text-warning">
            {t('expiry.commerce.variant')}
          </span>
        ) : null}
        {deal && new Decimal(free).gt(0) ? (
          <span className="block truncate text-xs leading-3.5 font-medium text-success">
            {t('posKiosk.sale.bonusFree', { free: formatQty(free), uom: line.uomName, deal })}
          </span>
        ) : null}
      </td>
      <td className="px-2">
        <input
          ref={field}
          aria-label={t('posKiosk.sale.qtyFor', { name: label })}
          inputMode="decimal"
          autoComplete="off"
          className="mx-auto block h-7 w-full max-w-20 rounded-md border border-input bg-background px-1 text-center font-mono text-sm font-semibold outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:text-destructive"
          aria-invalid={isOversizedQty(line.qty) || undefined}
          value={draft ?? formatQty(shown)}
          onFocus={(event) => {
            taken.current = false;
            selectAll.current = true;
            setDraft(shown);
            props.onSelect(cartKey(line));
            event.currentTarget.select();
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            const value = draft ?? shown;
            guard(event, value, (restored) => setDraft(restored));
            if (event.defaultPrevented) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
              props.onDone();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(null);
              props.onDone();
            } else {
              typeDigits(event, value, setDraft);
            }
          }}
        />
      </td>
      <td
        className={cn(
          'px-2 text-right font-mono whitespace-nowrap',
          current ? null : 'text-muted-foreground',
        )}
      >
        {quoted === undefined ? (
          <span aria-hidden>{'…'}</span>
        ) : expiryParts ? (
          expiryParts.map((part, i) => (
            <span key={i} className={cn('block text-sm', part.clearance && 'text-warning')}>
              {part.unitPrice !== null ? formatTugrik(part.unitPrice) : '…'}
            </span>
          ))
        ) : bulk ? (
          <>
            <span className="block text-xs leading-3.5 text-muted-foreground">
              <span className="font-sans">{t('posKiosk.sale.priceRetail')}</span>{' '}
              <s>{formatTugrik(bulk.retailPrice)}</s>
            </span>
            <span className="block text-[0.8125rem] leading-4 font-semibold text-success">
              <span className="font-sans">{t('posKiosk.sale.priceBulk')}</span>{' '}
              {formatTugrik(bulk.bulkPrice)}
            </span>
            {from ? (
              <span className="block font-sans text-[0.6875rem] leading-3.5 text-muted-foreground">
                {t('posKiosk.sale.bulkFrom', from)}
              </span>
            ) : null}
          </>
        ) : quoted.priced && quoted.unitPrice !== null ? (
          <>
            {formatTugrik(paidPrice ?? quoted.unitPrice)}
            {offer && from ? (
              // May take two lines in the till's 136px column: «6 ш-ээс бөөний» over the price.
              <span className="block font-sans text-[0.6875rem] leading-3.5 whitespace-normal text-muted-foreground">
                {t('posKiosk.sale.bulkOffer', {
                  ...from,
                  price: formatTugrik(offer.bulkPrice),
                })}
              </span>
            ) : null}
          </>
        ) : (
          <span className="font-sans font-semibold text-warning">
            {t('posKiosk.sale.unpriced')}
          </span>
        )}
      </td>
      <td
        className={cn(
          'pr-3 pl-2 text-right font-mono font-semibold whitespace-nowrap',
          current ? null : 'text-muted-foreground',
        )}
      >
        {quoted === undefined ? (
          <span aria-hidden>{'…'}</span>
        ) : quoted.priced && quoted.total !== null ? (
          <>
            {formatTugrik(quoted.total)}
            {lineDiscount ? (
              // Kept to the cell's right edge with the amount always whole: a line wider than the
              // column and 12px of the gap beside it loses the start of its word. It used to run
              // past the cart's edge, cut, and made the list scroll sideways. 12px only from
              // `xl`, where the column holds the word and the amount.
              <span className="-ml-3 flex justify-end overflow-hidden text-[0.6875rem] leading-3.5 font-medium text-success xl:text-xs">
                {t('posKiosk.sale.lineDiscount', { amount: formatMnt(lineDiscount) })}
              </span>
            ) : null}
          </>
        ) : (
          <span className="font-sans text-warning">{t('posKiosk.sale.unpriced')}</span>
        )}
      </td>
    </tr>
  );
}
