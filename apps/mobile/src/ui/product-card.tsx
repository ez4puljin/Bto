import { Decimal } from '@tugeel/shared/money';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { CardAdd, CardQty, DealBadge, NewBadge, StoreCardFrame } from './store-card-frame';
import type { RepProduct } from '../api/rep';
import type { CartLine } from '../cart/cart';
import { cardPriceOf } from '../customer/deals';
import { formatMnt, formatQty } from '../format/format';
import { cardPictures } from '../images/pictures';
import { type UnitWords, useUnitWords } from '../shop/unit-words';
import { baseUnitOf, knownUnit, packOf, type UnitLike } from '../shop/units';
import { colors } from '../theme/tokens';

/** «хайрцагт 6» (or «1 уут = 10 ш» without word forms); null without a pack. */
function packTextOf(
  units: readonly UnitLike[],
  words: (unit: UnitLike) => UnitWords,
  t: TFunction,
): string | null {
  const pack = packOf(units);
  const base = baseUnitOf(units);
  if (!pack || !base) return null;
  const packWords = words(pack);
  const n = formatQty(pack.factorToBase);
  return packWords.dative
    ? t('mobile.shop.packIn', { unit: packWords.dative, n })
    : t('mobile.shop.packOf', { unit: packWords.name, n, base: words(base).short });
}

/**
 * «Үлдэгдэл 73 · хайрцагт 6», «Үлдэгдэл дууссан» (also for a home warehouse the app does not
 * count), «Захиалах боломжгүй» (`text`); `count` is the
 * card's short form beside its cart («73 ш», «Дууссан», «Боломжгүй»): a card is narrow on a 360 dp
 * phone, and the pack has its own line there.
 */
export function useStockLine() {
  const { t } = useTranslation();
  const words = useUnitWords();
  return (
    product: RepProduct,
  ): { text: string; count: string; out: boolean; own: string | null } => {
    // A hall's seller sees two stocks (owner 2026-12-10): the home warehouse's and their own.
    const ownStock = product.ownStock ?? null;
    const baseUnit = baseUnitOf(product.units);
    const own =
      ownStock === null
        ? null
        : t('mobile.shop.cardOwn', {
            n: formatQty(ownStock),
            unit: baseUnit ? words(baseUnit).short : '',
          }).trim();
    const home = (count: string) => (own === null ? count : t('mobile.shop.cardHome', { count }));
    if (!product.sellable) {
      return {
        text: t('mobile.shop.notSellable'),
        count: t('mobile.shop.cardBlocked'),
        out: true,
        own,
      };
    }
    // A home warehouse the staff app does not count reads «Дууссан» (ADR-0173 #1).
    if (product.stockBlocked || new Decimal(product.available).lte(0)) {
      return {
        text: t('mobile.shop.outOfStock'),
        count: home(t('mobile.shop.cardOut')),
        out: true,
        own,
      };
    }
    const n = formatQty(product.available);
    const stock = t('mobile.shop.stock', { n });
    const base = baseUnitOf(product.units);
    const count = base ? t('mobile.shop.cardStock', { n, unit: words(base).short }) : stock;
    const pack = packTextOf(product.units, words, t);
    return { text: pack ? `${stock} · ${pack}` : stock, count: home(count), out: false, own };
  };
}

/** «29,100₮ / ш»: one base unit in whole packs, as the server prices it (either app's product). */
export function usePriceParts() {
  const { t } = useTranslation();
  const words = useUnitWords();
  return (product: {
    basePrice: string | null;
    units: readonly UnitLike[];
  }): { price: string; per: string } | null => {
    const base = baseUnitOf(product.units);
    if (product.basePrice === null || !base) return null;
    return {
      price: t('pricing.money', { amount: formatMnt(product.basePrice) }),
      per: t('mobile.shop.per', { unit: words(base).short }),
    };
  };
}

/**
 * A product of the rep's grid and rows, drawn as «Bto300»'s card (ADR-0100 on ADR-0068 #3): the
 * pictures, the badges (a program's label, «ШИНЭ»), the name, the code with the pack, the price per
 * base unit (a deal price with the regular one struck through beside it, as «Bto300»'s card; the
 * owner, 2026-10-23), the stock count (red when nothing is left or it cannot be ordered) and the
 * cart's quantity or the cart. The card opens the product; the cart adds one of its default unit,
 * the quantity opens the product to change it.
 */
export function ProductCard({
  product,
  server,
  line,
  locked,
  onOpen,
  onAdd,
  onEdit,
  width,
  pictureHeight,
}: {
  product: RepProduct;
  server: string;
  /** The product's line in the cart. */
  line: CartLine | undefined;
  /** A send is pending: the cart waits for its answer. */
  locked: boolean;
  onOpen: () => void;
  onAdd: () => void;
  /**
   * «Хялбар горим»: the quantity sheet of the list. With it a line in the cart reads as «120ш» and
   * the quantity opens the sheet; without it the quantity opens the product.
   */
  onEdit?: () => void;
  /** A row's card (164 on the home); a grid's fills its column. */
  width?: number;
  pictureHeight?: number;
}) {
  const { t } = useTranslation();
  const words = useUnitWords();
  const base = baseUnitOf(product.units);
  const price = cardPriceOf(product);
  const money = (amount: string) => t('pricing.money', { amount: formatMnt(amount) });
  const stock = useStockLine()(product);
  const pack = packTextOf(product.units, words, t);
  // «120ш», «20ха»: the quantity beside a very short unit (a unit the app has no word for keeps its name).
  const known = line ? knownUnit(line.uomCode) : null;
  const badge: string = line ? (known ? t(`mobile.units.${known}.badge`) : line.uomName) : '';
  return (
    <StoreCardFrame
      name={product.name}
      openLabel={t('mobile.shop.openProduct', { name: product.name })}
      pictures={cardPictures(product)}
      server={server}
      dim={stock.out}
      onOpen={onOpen}
      {...(width !== undefined ? { width } : {})}
      {...(pictureHeight !== undefined ? { pictureHeight } : {})}
      badges={
        <>
          {product.deal ? <DealBadge deal={product.deal} /> : null}
          {product.isNew ? <NewBadge /> : null}
        </>
      }
      line={pack ? `${product.sku} · ${pack}` : product.sku}
      price={
        price
          ? {
              price: money(price.price),
              per: base ? t('mobile.shop.per', { unit: words(base).short }) : null,
              old: price.old
                ? {
                    text: money(price.old),
                    label: t('mobile.customer.card.oldPrice', { price: money(price.old) }),
                  }
                : null,
            }
          : null
      }
      noPrice={t('mobile.shop.noPrice')}
      stock={{
        text: stock.count,
        sub: stock.own,
        dot: stock.out ? colors.destructive : colors.success,
        color: stock.out ? colors.destructive : colors.success,
      }}
      action={
        locked ? null : line ? (
          <CardQty
            text={onEdit ? `${line.qty}${badge}` : `${line.qty} ${words(line).short}`}
            label={t('mobile.shop.inCart', {
              name: product.name,
              qty: line.qty,
              unit: words(line).name,
            })}
            onPress={onEdit ?? onOpen}
          />
        ) : (
          <CardAdd name={product.name} onPress={onAdd} />
        )
      }
    />
  );
}
