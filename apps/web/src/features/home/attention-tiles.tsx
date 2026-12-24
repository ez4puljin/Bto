import type { Permission } from '@tugeel/shared/auth';
import type { TFunction } from 'i18next';
import { Check, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ATTENTION_TILES, type AttentionTile, type ModuleKey, navTrail } from '@/app/nav-items';
import { useExpiryAttention } from '@/features/expiry/api';
import { useFinanceAttention } from '@/features/finance/api';
import { usePhotoPunchesWaiting } from '@/features/hr/api';
import { useRatingsStatus } from '@/features/payroll/payroll-api';
import { usePosAttention } from '@/features/pos/api';
import { cn } from '@/lib/utils';
import { useInventoryAttention, usePricingAttention } from './api';

/** Opens on what waits only. */
const RATINGS_PATH = '/hr/payroll/ratings?due=1';
const RATINGS_TILE = {
  count: 'kpiRatings',
  label: 'payroll.web.ratings.attention',
  icon: Star,
} as const;

interface Shown {
  tile: Pick<AttentionTile, 'icon' | 'urgent'> & {
    count: AttentionTile['count'] | 'kpiRatings';
    label: AttentionTile['label'] | 'payroll.web.ratings.attention';
  };
  count: number;
  cap: number;
  to: string;
}

/**
 * «Анхаарах» (ADR-0047 #7): the work waiting for this person, one entry per count above zero, each
 * opening its list already filtered; `only` keeps the tiles of one module (its page, ADR-0114).
 * `settled` once every count it asked for has come back.
 */
function useAttention(permissions: readonly Permission[], only?: ModuleKey) {
  const tiles = ATTENTION_TILES.filter(
    (tile) =>
      permissions.includes(tile.permission) &&
      (only === undefined || navTrail(tile.to.split('?')[0]!)?.module.key === only),
  );
  const inventory = useInventoryAttention(
    tiles.some(
      (tile) =>
        tile.count !== 'productsWaitingForPrices' &&
        tile.count !== 'overdueReceivables' &&
        tile.count !== 'shiftsToHandOver' &&
        tile.count !== 'expiryExpired' &&
        tile.count !== 'expiryDueSoon' &&
        tile.count !== 'expirySoldOut' &&
        tile.count !== 'photoPunches',
    ),
  );
  const pricing = usePricingAttention(
    tiles.some((tile) => tile.count === 'productsWaitingForPrices'),
  );
  const finance = useFinanceAttention(tiles.some((tile) => tile.count === 'overdueReceivables'));
  const pos = usePosAttention(tiles.some((tile) => tile.count === 'shiftsToHandOver'));
  const expiry = useExpiryAttention(
    tiles.some(
      (tile) =>
        tile.count === 'expiryExpired' ||
        tile.count === 'expiryDueSoon' ||
        tile.count === 'expirySoldOut',
    ),
  );
  const photos = usePhotoPunchesWaiting(tiles.some((tile) => tile.count === 'photoPunches'));

  // «KPI-ийн үнэлгээ» (ADR-0385): no right names an evaluator, a KPI item does; the server knows.
  const asksRatings = only === undefined || navTrail('/hr/payroll/ratings')?.module.key === only;
  const ratings = useRatingsStatus(asksRatings);
  const pending = ratings.data?.pending ?? 0;

  const rows = tiles.flatMap((tile) => {
    const counted = countOf(
      tile,
      inventory.data,
      pricing.data,
      finance.data,
      pos.data,
      expiry.data,
      photos.data,
    );
    return counted && counted.count > 0 ? [{ tile, ...counted }] : [];
  });
  const shown: Shown[] =
    pending > 0
      ? [{ tile: RATINGS_TILE, count: pending, cap: 1000, to: RATINGS_PATH }, ...rows]
      : rows;
  // Every count it asked for has come back (a query it never asked for stays idle).
  const settled = [inventory, pricing, finance, pos, expiry, photos, ratings].every(
    (query) => query.isSuccess || (query.isPending && query.fetchStatus === 'idle'),
  );
  return { shown, settled };
}

/**
 * The attention counts as tiles, as many in a row as the column holds (ADR-0066); a module's page
 * shows its own. Nothing shows while the counts load, after an error, or when nothing waits.
 */
export function AttentionTiles({
  permissions,
  only,
}: {
  permissions: readonly Permission[];
  only?: ModuleKey;
}) {
  const { t } = useTranslation();
  const { shown } = useAttention(permissions, only);
  if (shown.length === 0) return null;

  return (
    <section aria-labelledby="home-attention">
      <h2 id="home-attention" className="mb-2.5 text-[0.9375rem] font-semibold tracking-tight">
        {t('home.attention.title')}
      </h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]">
        {shown.map(({ tile, count, cap, to }) => {
          const text = countText(t, count, cap);
          const label = t(tile.label);
          return (
            <Link
              key={tile.count}
              to={to}
              aria-label={`${label}: ${text}`}
              className="flex items-center gap-3 rounded-xl bg-card px-3.5 py-3 shadow-card ring-1 ring-black/[0.06] transition-[box-shadow,transform] hover:shadow-popover active:scale-[0.98]"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-warning-soft text-warning">
                <tile.icon aria-hidden className="size-5" />
              </span>
              <span className="min-w-0">
                <span className="block font-mono text-xl leading-none font-semibold">{text}</span>
                <span className="mt-1 block text-[0.8125rem] leading-snug text-muted-foreground">
                  {label}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/**
 * The home page's «Анхаарах» (ADR-0114): one tile per waiting count — the module it belongs to, the
 * count, what waits — as many in a row as the column holds, what is already late first and in red;
 * or a calm line once every count says nothing waits (nothing while loading or after an error).
 */
export function AttentionBoard({ permissions }: { permissions: readonly Permission[] }) {
  const { t } = useTranslation();
  const { shown, settled } = useAttention(permissions);
  if (shown.length === 0) {
    return !settled ? null : (
      <div className="flex flex-col items-center gap-3 rounded-xl bg-card px-4 py-12 text-center text-sm text-muted-foreground shadow-card ring-1 ring-black/[0.06]">
        <span className="grid size-11 place-items-center rounded-full bg-success-soft text-success">
          <Check aria-hidden className="size-5" />
        </span>
        {t('home.nothingWaiting')}
      </div>
    );
  }
  const ordered = [
    ...shown.filter(({ tile }) => tile.urgent),
    ...shown.filter(({ tile }) => !tile.urgent),
  ];
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
      {ordered.map(({ tile, count, cap, to }) => {
        const text = countText(t, count, cap);
        const label = t(tile.label);
        const module = navTrail(to.split('?')[0]!)?.module;
        return (
          <li key={tile.count}>
            <Link
              to={to}
              aria-label={`${label}: ${text}`}
              className="flex h-full flex-col rounded-xl bg-card p-4 shadow-card ring-1 ring-black/[0.06] transition-[box-shadow,transform] duration-200 ease-apple hover:-translate-y-0.5 hover:shadow-popover active:scale-[0.98]"
            >
              <span className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
                <span
                  className={cn(
                    'grid size-8 shrink-0 place-items-center rounded-lg',
                    tile.urgent
                      ? 'bg-danger-soft text-destructive'
                      : 'bg-warning-soft text-warning',
                  )}
                >
                  <tile.icon aria-hidden className="size-4" />
                </span>
                {module ? <span className="min-w-0 truncate">{t(module.label)}</span> : null}
              </span>
              <span
                className={cn(
                  'mt-3 font-mono text-[1.75rem] leading-none font-semibold tracking-tight',
                  tile.urgent && 'text-destructive',
                )}
              >
                {text}
              </span>
              <span className="mt-1.5 text-sm leading-snug font-medium">{label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function countText(t: TFunction, count: number, cap: number) {
  return count >= cap ? t('home.attention.more', { count: cap - 1 }) : String(count);
}

/** A tile's count, its cap and where it leads; null while its endpoint has no answer. */
function countOf(
  tile: AttentionTile,
  inventory: ReturnType<typeof useInventoryAttention>['data'],
  pricing: ReturnType<typeof usePricingAttention>['data'],
  finance: ReturnType<typeof useFinanceAttention>['data'],
  pos: ReturnType<typeof usePosAttention>['data'],
  expiry: ReturnType<typeof useExpiryAttention>['data'],
  photos: ReturnType<typeof usePhotoPunchesWaiting>['data'],
): { count: number; cap: number; to: string } | null {
  if (tile.count === 'photoPunches') {
    return photos ? { count: photos.waiting, cap: 100, to: tile.to } : null;
  }
  if (tile.count === 'expiryExpired') {
    return expiry ? { count: expiry.expired, cap: expiry.cap, to: tile.to } : null;
  }
  if (tile.count === 'expiryDueSoon') {
    return expiry ? { count: expiry.dueSoon, cap: expiry.cap, to: tile.to } : null;
  }
  if (tile.count === 'expirySoldOut') {
    return expiry ? { count: expiry.soldOut, cap: expiry.cap, to: tile.to } : null;
  }
  if (tile.count === 'shiftsToHandOver') {
    return pos ? { count: pos.shiftsToHandOver, cap: 1000, to: tile.to } : null;
  }
  if (tile.count === 'overdueReceivables') {
    // Customers, not invoices: the list opens on them (ADR-0060 #11); no cap on the server.
    return finance ? { count: finance.overdueCustomers, cap: 1000, to: tile.to } : null;
  }
  if (tile.count === 'productsWaitingForPrices') {
    return pricing
      ? { count: pricing.productsWaitingForPrices, cap: pricing.cap, to: tile.to }
      : null;
  }
  if (!inventory) return null;
  if (tile.count === 'lowStock') {
    const { count, warehouseId } = inventory.lowStock;
    return {
      count,
      cap: inventory.cap,
      to: warehouseId === null ? tile.to : `${tile.to}?warehouseId=${warehouseId}`,
    };
  }
  return { count: inventory[tile.count], cap: inventory.cap, to: tile.to };
}
