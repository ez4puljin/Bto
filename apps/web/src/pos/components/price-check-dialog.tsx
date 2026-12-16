import { cleanBarcode } from '@tugeel/shared/gtin';
import { Decimal } from '@tugeel/shared/money';
import type { EdgeProductHit } from '@tugeel/shared/pos';
import { cn } from 'cn';
import { Printer, ScanBarcode } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatQty, formatTugrik } from '@/lib/money';
import { useDebounced } from '@/lib/use-debounced';
import { parseQty } from '../amounts';
import { edgeProblemOf } from '../edge-client';
import { typeDigits } from '../keys';
import { useKiosk } from '../kiosk-context';
import { useProblemText } from '../messages';
import { useProductSearch } from '../queries';
import { KioskAlert } from './layout';
import { usePrint } from './print-context';

/** A barcode scanned into the field: digits only, at least an EAN-8. */
const BARCODE_LIKE = /^\d{8,14}$/;

/**
 * «Үнэ шалгах (F8)» (ADR-0104): a customer asks what something costs — scan it or find it by name
 * and see the piece and wholesale prices, what a number of them costs, and print its label.
 * Nothing goes into the cart.
 */
export function PriceCheckDialog(props: {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent
        size="lg"
        className="gap-3"
        // A lookup: what was typed or scanned is nothing to lose, so closing never asks.
        guard={false}
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t('posKiosk.priceCheck.title')}</DialogTitle>
          <DialogDescription>{t('posKiosk.priceCheck.description')}</DialogDescription>
        </DialogHeader>
        {props.open ? <PriceCheckPanel /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PriceCheckPanel() {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const problemText = useProblemText();
  const [text, setText] = useState('');
  const [shown, setShown] = useState<EdgeProductHit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = useDebounced(shown ? '' : text.trim(), 250);
  const search = useProductSearch(q);
  const hits = q.length > 0 ? (search.data ?? []) : [];

  const lookUp = async (typed: string) => {
    const code = cleanBarcode(typed);
    setError(null);
    try {
      const hit = await client.barcode(code);
      setShown(hit.product);
      setText('');
    } catch (caught) {
      setError(
        edgeProblemOf(caught).code === 'NOT_FOUND'
          ? t('scan.notFound', { code })
          : problemText(caught),
      );
      setText('');
    }
  };

  return (
    // `min-w-0`: a long product name is cut in its row, it never widens the dialog's one column.
    <div className="min-w-0 space-y-3">
      <div className="relative">
        <ScanBarcode
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          autoFocus
          aria-label={t('posKiosk.search.label')}
          placeholder={t('posKiosk.search.placeholder')}
          autoComplete="off"
          spellCheck={false}
          className="h-12 pl-10 text-lg md:text-lg"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setShown(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const typed = text.trim();
            if (BARCODE_LIKE.test(cleanBarcode(typed))) void lookUp(typed);
            else if (hits[0]) setShown(hits[0]);
          }}
        />
      </div>
      {error ? <KioskAlert>{error}</KioskAlert> : null}
      {search.isError ? <KioskAlert>{problemText(search.error)}</KioskAlert> : null}
      {shown ? (
        <ProductPrices product={shown} />
      ) : (
        <ul
          aria-label={t('posKiosk.search.results')}
          className="max-h-[min(24rem,50svh)] space-y-1 overflow-y-auto"
        >
          {hits.map((product) => (
            <li key={product.productId}>
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-accent"
                onClick={() => setShown(product)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.9375rem] font-medium">
                    {product.name}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {product.sku}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[0.9375rem] font-semibold">
                  {product.units[0]?.price
                    ? formatTugrik(product.units[0].price)
                    : t('posKiosk.sale.unpriced')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {shown ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          onClick={() => {
            setShown(null);
            setText('');
          }}
        >
          {t('posKiosk.priceCheck.another')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * One product's price as a shopper asks it (owner 2026-12-06): the piece price, from how many the
 * wholesale price applies, and what a number of them costs; only the base unit (the box is not
 * asked). «Шошго хэвлэх» prints its price label on the till's printer.
 */
function ProductPrices({ product }: { product: EdgeProductHit }) {
  const { t } = useTranslation();
  const { printPriceLabel } = usePrint();
  const unit = product.units.find((entry) => entry.isBase) ?? product.units[0];
  const [qtyText, setQtyText] = useState('1');
  if (!unit) return null;
  const offer = unit.bulkOffer ?? null;
  const price = unit.price === null ? null : new Decimal(unit.price);
  // The bulk threshold counts base units, and this is the base unit: its quantity is the count.
  const from = offer ? new Decimal(offer.fromQtyBase) : null;
  const qty = parseQty(qtyText);
  const count = qty === null ? null : new Decimal(qty);
  const atBulk = Boolean(count && from && offer && count.gte(from));
  const each = atBulk && offer ? new Decimal(offer.bulkPrice) : price;
  const total = count && each ? count.times(each) : null;
  const saved = atBulk && count && price && each ? count.times(price.minus(each)) : null;
  const toBulk = !atBulk && count && from ? from.minus(count) : null;
  const uom = unit.uomName;
  return (
    <section
      aria-label={product.name}
      className="space-y-3 rounded-xl bg-card p-4 ring-1 ring-border"
    >
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg leading-snug font-semibold">{product.name}</h2>
          <p className="text-sm text-muted-foreground">
            {t('posKiosk.priceCheck.sku', { sku: product.sku })}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 shrink-0 gap-2"
          disabled={price === null}
          onClick={() =>
            printPriceLabel(
              {
                name: product.name,
                sku: product.sku,
                unit: uom,
                price: unit.price ?? '0',
                bulk: offer ? { qty: offer.fromQtyBase, price: offer.bulkPrice } : null,
                regularPrice: unit.regularPrice ?? null,
                percent: unit.discountPercent ?? null,
                bonus: unit.bonus ?? null,
              },
              new Date().toISOString(),
            )
          }
        >
          <Printer aria-hidden className="size-5" />
          {t('posKiosk.priceCheck.printLabel')}
        </Button>
      </header>

      <dl className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-canvas px-3 py-2">
          <dt className="text-[0.8125rem] font-medium text-muted-foreground">
            {t('posKiosk.priceCheck.retail', { uom })}
          </dt>
          <dd
            className={cn(
              'font-mono text-2xl font-semibold',
              price === null ? 'font-sans text-base text-warning' : null,
            )}
          >
            {unit.price === null ? t('posKiosk.sale.unpriced') : formatTugrik(unit.price)}
          </dd>
        </div>
        <div
          className={cn(
            'rounded-xl px-3 py-2',
            offer ? 'bg-success-soft text-success' : 'bg-canvas',
          )}
        >
          <dt className="text-[0.8125rem] font-medium">
            {offer
              ? t('posKiosk.priceCheck.bulkFrom', { qty: formatQty(offer.fromQtyBase), uom })
              : t('posKiosk.priceCheck.bulk')}
          </dt>
          <dd className={cn('font-mono font-semibold', offer ? 'text-2xl' : 'text-base')}>
            {offer ? formatTugrik(offer.bulkPrice) : t('posKiosk.priceCheck.noBulk')}
          </dd>
        </div>
      </dl>

      {price !== null ? (
        <div className="space-y-1.5 rounded-xl bg-canvas p-3">
          <div className="flex items-center gap-3">
            <label htmlFor="price-check-qty" className="text-[0.9375rem] font-medium">
              {t('posKiosk.priceCheck.qty', { uom })}
            </label>
            <Input
              id="price-check-qty"
              inputMode="decimal"
              autoComplete="off"
              className="h-11 w-28 text-right font-mono text-lg md:text-lg"
              value={qtyText}
              aria-invalid={qty === null}
              onChange={(event) => setQtyText(event.target.value.slice(0, 9))}
              onKeyDown={(event) => typeDigits(event, qtyText, setQtyText)}
            />
            <span className="ml-auto text-right">
              <span className="block text-[0.8125rem] text-muted-foreground">
                {t('posKiosk.priceCheck.total')}
              </span>
              <span data-testid="price-check-total" className="font-mono text-2xl font-semibold">
                {total ? formatTugrik(total.toFixed(2)) : '—'}
              </span>
            </span>
          </div>
          {count && each ? (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t(atBulk ? 'posKiosk.priceCheck.atBulk' : 'posKiosk.priceCheck.atRetail', {
                qty: formatQty(count.toFixed()),
                uom,
                price: formatTugrik(each.toFixed(2)),
              })}
              {saved && saved.gt(0)
                ? ` ${t('posKiosk.priceCheck.saved', { amount: formatTugrik(saved.toFixed(2)) })}`
                : ''}
            </p>
          ) : null}
          {toBulk && toBulk.gt(0) && offer ? (
            <p className="text-[0.8125rem] font-medium text-success">
              {t('posKiosk.priceCheck.toBulk', {
                qty: formatQty(toBulk.toFixed()),
                uom,
                price: formatTugrik(offer.bulkPrice),
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {unit.barcodes.length ? (
        <p className="font-mono text-xs text-muted-foreground">
          {`${t('posKiosk.priceCheck.barcodes')}: ${unit.barcodes.join(' · ')}`}
        </p>
      ) : null}
    </section>
  );
}
