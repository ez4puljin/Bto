import { Boxes, ChevronDown, Copy, FileBarChart, ImageOff, Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { Decimal } from '@tugeel/shared/money';
import { useHasPermission } from '@/app/auth-context';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useProductLocations, useProductStock } from '@/features/inventory/api';
import { useWarehouseName } from '@/features/inventory/helpers';
import { ProductLocationCard } from '@/features/inventory/product-location-card';
import { ProductSuppliersCard } from '@/features/partners/product-suppliers-card';
import { useProductPrices } from '@/features/pricing/api';
import { ProductPricesCard } from '@/features/pricing/product-prices-card';
import { BINS_SOON, EBARIMT_PER_PRODUCT } from '@/lib/features';
import { formatMnt, formatQty, plainDecimal } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  type ProductDetail,
  useCatalogMutations,
  useCategories,
  useFreightClasses,
  useMoveSku,
  useProduct,
} from './api';
import { categoryPaths } from './category-tree';
import { EbarimtCard } from './ebarimt-card';
import { ImagesCard } from './images-card';
import { ProductForm } from './product-form';
import { ProductHistoryCard } from './product-history-card';
import { type ProductFormValues, productValues, updateBody } from './product-schema';
import { productStage } from './product-stage';
import { ProductStageBadge } from './product-stage-badge';
import { UnitsCard } from './units-card';

/**
 * One product (ADR-0042; relaid 2026-10-31, 2026-11-06, 2026-12-10): the header names it (code,
 * category, stage) with a pencil for the form and «Тайлан авах»; one overview card holds the photo,
 * the prices of one unit, its facts and where it stands now. The left column then holds the units
 * with their barcodes and the prices; the right column the location, the suppliers, the photos and
 * who changed what.
 */
export function ProductPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const canManage = useHasPermission('catalog.products.manage');
  const product = useProduct(id);
  const categories = useCategories();
  const mutations = useCatalogMutations();
  const moveSku = useMoveSku(id);
  const [editing, setEditing] = useState(false);
  const paths = useMemo(() => categoryPaths(categories.data ?? []), [categories.data]);

  const loadProblem = problemFromError(product.error ?? categories.error);
  if (loadProblem) return <ProblemAlert problem={loadProblem} />;
  if (!product.data || !categories.data) {
    return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  }
  const detail = product.data;
  const categoryPath = paths.get(detail.categoryId);

  const save = async (values: ProductFormValues, close: () => void) => {
    try {
      await mutations.updateProduct.mutateAsync({ id, body: updateBody(values) });
      toast.success(t('catalog.product.saved'));
      close();
      return null;
    } catch (error) {
      return problemFromError(error);
    }
  };

  return (
    <div>
      <PageHeader
        title={detail.name}
        titleAction={
          canManage ? (
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              aria-label={`${t('common.edit')}: ${t('catalog.product.info')}`}
              title={t('common.edit')}
              onClick={() => setEditing(true)}
            >
              <Pencil />
            </Button>
          ) : null
        }
        meta={
          <>
            <span className="font-mono">{detail.sku}</span>
            {categoryPath ? (
              <span className="flex items-center gap-2">
                <span aria-hidden className="opacity-50">
                  {'·'}
                </span>
                {categoryPath}
              </span>
            ) : null}
            <ProductStageBadge product={detail} />
          </>
        }
        actions={
          <>
            <ReportMenu detail={detail} />
            <Button asChild>
              <Link to={`/inventory/stock/${detail.id}`}>
                <Boxes />
                {t('catalog.product.viewStock')}
              </Link>
            </Button>
          </>
        }
      />
      <ProductOverview detail={detail} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_26rem] xl:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          <UnitsCard product={detail} canManage={canManage} />
          <ProductPricesCard productId={detail.id} pending={productStage(detail) === 'PENDING'} />
          {EBARIMT_PER_PRODUCT ? <EbarimtCard product={detail} /> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <ProductLocationCard productId={detail.id} stockLink={false} />
          <ProductSuppliersCard productId={detail.id} />
          <ImagesCard product={detail} canManage={canManage} />
          {canManage ? (
            <ProductHistoryCard productId={detail.id} categoryPath={(value) => paths.get(value)} />
          ) : null}
        </div>
      </div>
      <Dialog open={editing} onOpenChange={setEditing}>
        {editing ? (
          <DialogContent closeLabel={t('common.close')} size="lg">
            <DialogHeader>
              <DialogTitle>{detail.name}</DialogTitle>
            </DialogHeader>
            <ProductForm
              defaultValues={productValues(detail)}
              categories={categories.data}
              submitLabel={t('common.save')}
              onCancel={() => setEditing(false)}
              suggestSku={moveSku}
              onSubmit={(values) => save(values, () => setEditing(false))}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/**
 * «Тайлан авах» (owner 2026-11-06): the kinds of report on this product. Each opens in a new tab
 * with the product already chosen in its prompt, where the reader sets the rest.
 */
function ReportMenu({ detail }: { detail: ProductDetail }) {
  const { t } = useTranslation();
  const canReports = useHasPermission('reports.view');
  const chosen = new URLSearchParams({
    pr: String(detail.id),
    prn: `${detail.sku} - ${detail.name}`,
  }).toString();
  const reports = [
    ...(canReports
      ? [
          { to: `/reports/stock-balance?${chosen}`, label: t('nav.reportsStockBalance') },
          { to: `/reports/stock-documents?${chosen}`, label: t('nav.reportsStockDocuments') },
          { to: `/reports/product-sales?${chosen}`, label: t('nav.reportsProductSales') },
        ]
      : []),
    { to: `/inventory/movements?product=${detail.id}`, label: t('nav.movements') },
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">
          <FileBarChart />
          {t('catalog.product.reports')}
          <ChevronDown aria-hidden className="size-4 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {reports.map((report) => (
          <DropdownMenuItem key={report.to} asChild>
            <Link to={report.to} target="_blank">
              {report.label}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The overview under the header (relaid 2026-12-10, owner «UI таалагдахгүй байна»): ONE card
 * instead of seven tiles. The main photo on the left; in the middle the three prices of one base
 * unit, large, and under them the product's facts in one quiet row (barcode with copy, unit, box,
 * weight, freight class, home warehouse); on the right where it stands now, with the total first. Below a till
 * PC's width the stock goes under the rest.
 */
function ProductOverview({ detail }: { detail: ProductDetail }) {
  const { t } = useTranslation();
  const stock = useProductStock(detail.id);
  const locations = useProductLocations(detail.id);
  const prices = useProductPrices(detail.id);
  const warehouseName = useWarehouseName();
  const base = detail.units.find((unit) => unit.isBase);
  const primary =
    detail.units.flatMap((unit) => unit.barcodes).find((barcode) => barcode.isPrimary) ??
    base?.barcodes[0] ??
    null;
  const photo = detail.images.find((image) => image.isPrimary) ?? detail.images[0] ?? null;
  const home = (locations.data ?? []).find((row) => row.isHome) ?? null;
  const freightClasses = useFreightClasses();
  const freightClass =
    (freightClasses.data?.data ?? []).find((row) => row.id === detail.freightClassId) ?? null;
  const box = detail.units.find((unit) => !unit.isBase && unit.uomCode === 'BOX');
  const unitName = stock.data?.product.baseUnitName ?? base?.uomName ?? '';
  const places = (stock.data?.warehouses ?? []).filter((row) => new Decimal(row.onHand).gt(0));
  const total = places.reduce((sum, row) => sum.plus(row.onHand), new Decimal(0));
  const priceBase = prices.data?.units.find((unit) => unit.isBase);
  const baseRow =
    prices.data?.table.find((row) => row.productUnitId === priceBase?.productUnitId) ?? null;
  const current = prices.data?.current ?? null;
  const bulkFrom = prices.data?.profile?.values?.retailBulkMinQty ?? null;
  const shelvesOf = (warehouseId: number) =>
    BINS_SOON
      ? []
      : (stock.data?.bins ?? [])
          .filter((bin) => bin.warehouseId === warehouseId)
          .map((bin) => bin.binCode);
  const copy = () => {
    if (!primary) return;
    void navigator.clipboard?.writeText(primary.code).then(
      () => toast.success(t('catalog.product.key.copied', { code: primary.code })),
      () => undefined,
    );
  };
  const perUnit = (amount: string) =>
    t('pricing.card.pricePerUnit', { amount: formatMnt(amount), unit: base?.uomName ?? '' });

  return (
    <section
      aria-label={t('catalog.product.info')}
      className="mb-4 grid gap-x-6 gap-y-4 rounded-xl bg-card p-4 shadow-card ring-1 ring-black/[0.06] md:grid-cols-[7.5rem_minmax(0,1fr)] xl:grid-cols-[8.5rem_minmax(0,1fr)_minmax(14rem,18rem)]"
    >
      <div className="aspect-square w-full overflow-hidden rounded-xl bg-fill ring-1 ring-black/[0.06] max-md:w-28">
        {photo?.url ? (
          <a href={photo.url} target="_blank" rel="noreferrer" className="block size-full">
            <img
              src={photo.thumbUrl ?? photo.url}
              alt={t('catalog.images.alt', { name: detail.name })}
              className="size-full object-contain"
            />
          </a>
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center text-xs text-muted-foreground">
            <ImageOff aria-hidden className="size-6 opacity-50" />
            {t('catalog.images.empty')}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col justify-between gap-4">
        {prices.isError ? null : baseRow ? (
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <Price label={t('pricing.card.columns.wholesale')} strong>
              {perUnit(baseRow.wholesale)}
            </Price>
            <Price label={t('pricing.card.columns.retail')}>{perUnit(baseRow.retail)}</Price>
            {baseRow.retailBulk ? (
              <Price
                label={
                  bulkFrom
                    ? t('pricing.card.columns.retailBulkFrom', {
                        qty: plainDecimal(bulkFrom),
                        unit: base?.uomName ?? '',
                      })
                    : t('pricing.card.columns.retailBulk')
                }
              >
                {perUnit(baseRow.retailBulk)}
              </Price>
            ) : null}
          </dl>
        ) : (
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <Price label={t('catalog.product.key.price')} strong>
              {current ? (
                perUnit(current.warehousePrice)
              ) : prices.isPending ? (
                <Muted>{t('common.loading')}</Muted>
              ) : (
                <Muted>{t('catalog.product.key.noPrice')}</Muted>
              )}
            </Price>
          </dl>
        )}
        <dl className="grid grid-cols-3 gap-x-6 gap-y-3 border-t border-border/80 pt-3 2xl:grid-cols-[repeat(6,auto)] xl:justify-start">
          <Fact label={t('catalog.product.key.barcode')}>
            {primary ? (
              <span className="flex items-center gap-1">
                <span className="truncate font-mono tabular-nums">{primary.code}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  aria-label={t('catalog.product.key.copy')}
                  title={t('catalog.product.key.copy')}
                  onClick={copy}
                >
                  <Copy />
                </Button>
              </span>
            ) : (
              <Muted>{t('catalog.units.noBarcodes')}</Muted>
            )}
          </Fact>
          <Fact label={t('catalog.product.baseUnit')}>
            {base?.uomName ?? <Muted>{t('common.none')}</Muted>}
          </Fact>
          <Fact label={t('catalog.product.boxFactor')}>
            {box ? (
              <span className="tabular-nums">
                {t('catalog.product.boxOf', {
                  factor: box.factorToBase,
                  unit: base?.uomName ?? '',
                })}
              </span>
            ) : (
              <Muted>{t('common.none')}</Muted>
            )}
          </Fact>
          <Fact label={t('catalog.product.key.weight')}>
            {detail.weightKg ? (
              <span className="tabular-nums">
                {t('catalog.product.kg', { kg: detail.weightKg })}
              </span>
            ) : (
              <Muted>{t('common.none')}</Muted>
            )}
          </Fact>
          <Fact label={t('catalog.product.key.freightClass')}>
            {freightClass ? (
              <span className="truncate">{freightClass.name}</span>
            ) : (
              <Muted>{t('common.none')}</Muted>
            )}
          </Fact>
          <Fact label={t('catalog.product.key.home')}>
            {home ? (
              <span className="truncate">{warehouseName(home.warehouseId)}</span>
            ) : (
              <Muted>{t('inventory.location.noHome')}</Muted>
            )}
          </Fact>
        </dl>
      </div>

      <section
        aria-label={t('catalog.product.key.onHandNow')}
        className="flex min-w-0 flex-col gap-2 rounded-xl bg-canvas px-3.5 py-3 md:col-span-2 xl:col-span-1"
      >
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[0.8125rem] text-muted-foreground">
            {t('catalog.product.key.onHandNow')}
          </span>
          {places.length > 0 ? (
            <span className="font-mono text-[1.25rem] font-semibold tabular-nums">
              {t('inventory.qtyWithUnit', { qty: formatQty(total.toString()), unit: unitName })}
            </span>
          ) : null}
        </div>
        {stock.isPending ? (
          <Muted>{t('common.loading')}</Muted>
        ) : places.length === 0 ? (
          <Muted>{t('catalog.product.key.noStock')}</Muted>
        ) : (
          <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto">
            {places.map((place) => {
              const shelves = shelvesOf(place.warehouseId);
              return (
                <li
                  key={place.warehouseId}
                  className="flex items-baseline justify-between gap-3 text-[0.875rem]"
                >
                  <span className="min-w-0 truncate text-muted-foreground">
                    {warehouseName(place.warehouseId)}
                    {shelves.length > 0 ? (
                      <span className="ml-1.5 font-mono text-xs">{shelves.join(', ')}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-mono font-medium tabular-nums">
                    {t('inventory.qtyWithUnit', { qty: formatQty(place.onHand), unit: unitName })}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}

function Price({
  label,
  strong = false,
  children,
}: {
  label: string;
  strong?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'font-mono font-semibold tabular-nums',
          strong
            ? 'text-[1.625rem] leading-tight'
            : 'text-[1.25rem] leading-tight text-foreground/85',
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[0.75rem] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="min-w-0 truncate text-[0.9375rem] font-medium">{children}</dd>
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <span className={cn('text-[0.9375rem] font-normal text-muted-foreground')}>{children}</span>
  );
}
