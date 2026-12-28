import { businessDate } from '@tugeel/shared/time';
import { ExternalLink, PackageCheck } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Fact, FoldCard } from '@/components/fold-card';
import { EmptyState, FilterBar, ListCard, SearchField } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { type AwaitedReceipt, useAwaitedReceipts } from './api';
import { useWarehouseOptions } from './helpers';
import { AwaitedLines, ExpectedDay } from './receipt-arrivals';
import { WarehouseSelect } from './shared';

const PLACES = ['WHOLESALE', 'STORE'] as const;

const matches = (receipt: AwaitedReceipt, q: string): boolean =>
  [
    receipt.supplierName,
    receipt.number ?? '',
    receipt.note ?? '',
    ...receipt.lines.flatMap((line) => [line.productName, line.productSku, line.barcode ?? '']),
  ].some((text) => text.toLowerCase().includes(q));

/**
 * «Агуулах → Ирэх бараа» (ADR-0421, owner 2026-12-28): the goods taken onto a receipt before they
 * came, a card per receipt, the due ones first and open. Each is confirmed here or put off.
 */
export function ArrivalsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim().toLowerCase());
  const warehouse = Number.parseInt(params.get('warehouseId') ?? '', 10);
  const warehouseId = Number.isNaN(warehouse) ? undefined : warehouse;
  const warehouses = useWarehouseOptions(PLACES);
  const awaited = useAwaitedReceipts(warehouseId);
  const today = businessDate();
  const shown = (awaited.data ?? []).filter((receipt) => q === '' || matches(receipt, q));
  const groups = [
    {
      key: 'due' as const,
      receipts: shown.filter((receipt) => receipt.expectedOn <= today),
    },
    {
      key: 'later' as const,
      receipts: shown.filter((receipt) => receipt.expectedOn > today),
    },
  ].filter((group) => group.receipts.length > 0);

  return (
    <div>
      <PageHeader
        title={t('inventory.arrivals.title')}
        description={t('inventory.arrivals.description')}
      />
      <FilterBar>
        <SearchField
          aria-label={t('common.search')}
          placeholder={t('inventory.arrivals.search')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setParam('q', event.target.value.trim());
          }}
        />
        <WarehouseSelect
          variant="filter"
          options={warehouses.options}
          value={warehouseId}
          emptyLabel={t('inventory.allWarehouses')}
          onChange={(id) => setParam('warehouseId', id === undefined ? '' : String(id))}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(awaited.error)} onRetry={awaited.refetch} />
      {awaited.isPending ? (
        <div aria-hidden className="h-24 animate-pulse rounded-xl bg-card shadow-card" />
      ) : null}
      {awaited.data && shown.length === 0 ? (
        <ListCard>
          <EmptyState icon={PackageCheck} title={t('inventory.arrivals.empty')} />
        </ListCard>
      ) : null}
      <div className="flex flex-col gap-5">
        {groups.map((group) => (
          <section key={group.key} aria-labelledby={`arrivals-${group.key}`}>
            <h2 id={`arrivals-${group.key}`} className="mb-2 text-[0.9375rem] font-semibold">
              {t(`inventory.arrivals.${group.key}`, { count: group.receipts.length })}
            </h2>
            <div className="flex flex-col gap-3">
              {group.receipts.map((receipt) => (
                <ArrivalCard
                  key={receipt.receiptId}
                  receipt={receipt}
                  startsOpen={group.key === 'due'}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function ArrivalCard({ receipt, startsOpen }: { receipt: AwaitedReceipt; startsOpen: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(startsOpen);
  const number = receipt.number ?? t('inventory.pendingNo', { id: receipt.receiptId });
  const facts = (
    <>
      <Fact label={t('inventory.receipt.arrival.expectedOn')}>
        <ExpectedDay date={receipt.expectedOn} />
      </Fact>
      <Fact label={t('inventory.lines')}>{receipt.lines.length}</Fact>
      {receipt.note ? <Fact label={t('inventory.receipts.noteColumn')}>{receipt.note}</Fact> : null}
      {receipt.createdByName ? (
        <Fact label={t('inventory.receipts.createdBy')}>{receipt.createdByName}</Fact>
      ) : null}
    </>
  );
  return (
    <FoldCard
      title={receipt.supplierName}
      summary={facts}
      open={open}
      onOpenChange={setOpen}
      actions={
        <Button asChild variant="link" size="sm" className="font-mono">
          <Link to={`/inventory/receipts/${receipt.receiptId}`}>
            {number}
            <ExternalLink />
          </Link>
        </Button>
      }
    >
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem]">{facts}</dl>
      <AwaitedLines receiptId={receipt.receiptId} lines={receipt.lines} />
    </FoldCard>
  );
}
