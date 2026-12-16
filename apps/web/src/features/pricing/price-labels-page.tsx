import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PriceLabelCard } from '@/components/price-label-card';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { formatCount } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import {
  LABEL_SHEET_SPECS,
  LABEL_SHEETS,
  type LabelSheet,
  labelPages,
  parseLabelIds,
  parseLabelSheet,
  saveLabelSheet,
  savedLabelSheet,
  savedLabelTill,
  saveLabelTill,
  storedLabelIds,
} from './price-labels';

/** The tills the caller prints labels for (a till's cashier, or every till with the label right). */
function useLabelTills() {
  const api = useApiClient();
  return useQuery({
    queryKey: ['price-labels', 'tills'],
    queryFn: async () => unwrap(await api.GET('/api/v1/price-labels/tills')),
    retry: false,
  });
}

/** The products at the till's prices today, as its «Үнэ шалгах» shows them (owner 2026-12-12). */
function useLabelSheet(productIds: readonly number[], tillId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['price-labels', 'sheet', productIds, tillId],
    enabled: productIds.length > 0 && tillId !== null,
    queryFn: async () =>
      unwrap(
        await api.POST('/api/v1/price-labels/sheet', {
          body: { tillId: tillId ?? 0, productIds: [...productIds] },
        }),
      ),
  });
}

/**
 * Supermarket price labels of the ticked or scanned products for paper, without the shell
 * (ADR-0182): at one till's prices today — the price its «Үнэ шалгах» shows — in the till's own
 * label design (owner 2026-12-12). The sheet and the till are remembered on this computer.
 */
export function PriceLabelsPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const ids = useMemo(() => {
    const inAddress = parseLabelIds(search.get('ids'));
    return inAddress.length > 0 ? inAddress : storedLabelIds(search.get('set'));
  }, [search]);
  const [sheet, setSheet] = useState<LabelSheet>(
    () => parseLabelSheet(search.get('sheet')) ?? savedLabelSheet(),
  );
  const tills = useLabelTills();
  const tillParam = Number.parseInt(search.get('tillId') ?? '', 10);
  const wanted = Number.isSafeInteger(tillParam) && tillParam > 0 ? tillParam : savedLabelTill();
  const till = tills.data?.find((row) => row.id === wanted) ?? tills.data?.[0] ?? null;
  const labels = useLabelSheet(ids, till?.id ?? null);
  const spec = LABEL_SHEET_SPECS[sheet];
  const pages = useMemo(
    () => labelPages(labels.data?.labels ?? [], spec.perPage),
    [labels.data, spec.perPage],
  );
  const title = t('pricing.labels.title');
  useEffect(() => {
    document.title = title;
  }, [title]);
  const setParam = (key: string, value: string) =>
    setSearch(
      (current) => {
        const params = new URLSearchParams(current);
        params.set(key, value);
        return params;
      },
      { replace: true },
    );
  const choose = (next: LabelSheet) => {
    setSheet(next);
    saveLabelSheet(next);
    setParam('sheet', next);
  };
  const count = labels.data?.labels.length ?? 0;
  const missing = labels.data?.missing.length ?? 0;
  const noTill = tills.isError || (tills.data !== undefined && tills.data.length === 0);
  const roll = spec.height === null;
  return (
    <div className="p-6 text-foreground print:p-0">
      <style>{spec.page}</style>
      <div className="mx-auto mb-4 flex max-w-4xl flex-wrap items-center gap-2 print:hidden">
        <NativeSelect
          aria-label={t('pricing.labels.till')}
          className="w-auto min-w-48"
          value={till ? String(till.id) : ''}
          disabled={!tills.data?.length}
          onChange={(event) => {
            const value = event.target.value;
            saveLabelTill(Number.parseInt(value, 10));
            setParam('tillId', value);
          }}
        >
          {(tills.data ?? []).map((row) => (
            <option key={row.id} value={row.id}>
              {row.storeName
                ? `${row.code} · ${row.name} · ${row.storeName}`
                : `${row.code} · ${row.name}`}
            </option>
          ))}
        </NativeSelect>
        <SegmentedControl
          options={LABEL_SHEETS}
          value={sheet}
          label={(value) => t(`pricing.labels.sheets.${value}`)}
          onChange={choose}
          name={t('pricing.labels.sheet')}
        />
        <Button disabled={count === 0} onClick={() => window.print()}>
          {t('common.print')}
        </Button>
        <Button variant="outline" onClick={() => window.close()}>
          {t('common.close')}
        </Button>
        <span className="text-[0.8125rem] text-muted-foreground">
          {t('pricing.labels.count', { count: formatCount(count) })}
        </span>
      </div>
      <div className="mx-auto mb-4 max-w-4xl space-y-2 print:hidden">
        {noTill ? (
          <p className="text-sm text-warning">{t('pricing.labels.noTill')}</p>
        ) : (
          <ProblemAlert problem={problemFromError(labels.error)} />
        )}
        {ids.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('pricing.labels.empty')}</p>
        ) : null}
        {missing > 0 ? (
          <p className="text-sm text-warning">
            {t('pricing.labels.missingAtTill', { count: formatCount(missing) })}
          </p>
        ) : null}
        <p className="text-[0.8125rem] text-muted-foreground">
          {t(roll ? 'pricing.labels.hintRoll80' : 'pricing.labels.hint')}
        </p>
        {till ? (
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('pricing.labels.tillHint', { till: `${till.code} · ${till.name}` })}
          </p>
        ) : null}
      </div>
      {pages.map((page, pageIndex) => (
        <div
          key={page[0]?.productId ?? pageIndex}
          data-testid="label-page"
          className="mx-auto mb-4 grid content-start bg-background shadow-card print:mb-0 print:shadow-none"
          style={{
            width: `${spec.width * spec.columns}mm`,
            gridTemplateColumns: `repeat(${spec.columns}, ${spec.width}mm)`,
            ...(spec.height === null
              ? { rowGap: `${spec.inset * 2}mm` }
              : { gridAutoRows: `${spec.height}mm` }),
            breakAfter: pageIndex === pages.length - 1 ? 'auto' : 'page',
          }}
        >
          {page.map((label) => (
            <div
              key={label.productId}
              className="flex min-h-0"
              style={{
                padding: roll ? 0 : `${spec.inset}mm`,
                fontSize: `${spec.fontPt}pt`,
                breakInside: 'avoid',
              }}
            >
              <PriceLabelCard
                className={roll ? undefined : 'h-full'}
                label={{
                  name: label.name,
                  sku: label.code,
                  unit: label.unit,
                  price: String(label.price),
                  bulk:
                    label.bulkQty !== null && label.bulkPrice !== null
                      ? { qty: String(label.bulkQty), price: String(label.bulkPrice) }
                      : null,
                  // Absent from an api older than the page (a deploy in progress): no offer.
                  regularPrice: label.regularPrice ? String(label.regularPrice) : null,
                  percent: label.discountPercent ? String(label.discountPercent) : null,
                  bonus:
                    label.bonusBuy && label.bonusFree
                      ? { n: String(label.bonusBuy), m: String(label.bonusFree) }
                      : null,
                  date: labels.data?.date ?? '',
                }}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
