import { countRefreshExpected } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { stockDocHref } from '@/features/reports/books/book-links';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type StockCountDetail,
  type StockCountHistoryEvent,
  type StockCountRefreshDoc,
  type StockCountRefreshPreview,
  type StockCountRefreshRecord,
  useStockCountHistory,
  useStockCountMutations,
  useStockCountRefreshPreview,
} from './counts-api';

// «Үлдэгдэл шинэчлэх» and the count's history (ADR-0372).

const NUM = 'text-right tabular-nums';

function docLabel(t: TFunction, docType: string, number: string | null) {
  return `${t(`reports.books.docTypes.${docType}`, { defaultValue: docType })} ${number ?? ''}`.trim();
}

function DocName({
  docType,
  docId,
  number,
}: {
  docType: string;
  docId: number;
  number: string | null;
}) {
  const { t } = useTranslation();
  const href = stockDocHref(docType, docId);
  const label = docLabel(t, docType, number);
  return href ? (
    <Link to={href} target="_blank" className="underline-offset-2 hover:underline">
      {label}
    </Link>
  ) : (
    <span>{label}</span>
  );
}

interface Planned {
  productId: number;
  name: string;
  sku: string;
  unitName: string;
  counted: string | null;
  expectedBefore: string;
  expectedAfter: string;
  differenceBefore: string | null;
  differenceAfter: string | null;
}

/** What the ticked documents do to each product, as the server will. */
function planOf(preview: StockCountRefreshPreview, chosen: ReadonlySet<string>): Planned[] {
  const taken = new Map<number, Decimal>();
  for (const doc of preview.docs) {
    if (!chosen.has(keyOf(doc))) continue;
    for (const item of doc.products) {
      taken.set(item.productId, (taken.get(item.productId) ?? new Decimal(0)).plus(item.qty));
    }
  }
  return preview.products.flatMap((product) => {
    const moved = taken.get(product.productId);
    if (!moved) return [];
    const after = countRefreshExpected(product.expectedQty, moved);
    if (after.eq(product.expectedQty)) return [];
    const counted = product.countedQty === null ? null : new Decimal(product.countedQty);
    return [
      {
        productId: product.productId,
        name: product.name,
        sku: product.sku,
        unitName: product.unitName,
        counted: product.countedQty,
        expectedBefore: product.expectedQty,
        expectedAfter: after.toFixed(),
        differenceBefore: product.differenceQty,
        differenceAfter: counted === null ? product.differenceQty : counted.minus(after).toFixed(),
      },
    ];
  });
}

const keyOf = (doc: Pick<StockCountRefreshDoc, 'docType' | 'docId'>) =>
  `${doc.docType}:${doc.docId}`;

function Change({ from, to }: { from: string | null; to: string | null }) {
  if (from === to || to === null) return <span>{from === null ? '' : formatQty(from)}</span>;
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground line-through">
        {from === null ? '' : formatQty(from)}
      </span>{' '}
      <span className="font-medium">{formatQty(to)}</span>
    </span>
  );
}

function ChangesTable({ rows, approved }: { rows: Planned[]; approved: boolean }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('inventory.counts.refresh.product')}</TableHead>
          <TableHead className={NUM}>{t('inventory.counts.counted')}</TableHead>
          <TableHead className={NUM}>{t('inventory.counts.refresh.system')}</TableHead>
          <TableHead className={NUM}>
            {approved ? t('inventory.counts.refresh.posted') : t('inventory.counts.difference')}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.productId}>
            <TableCell>
              <div className="font-medium">{row.name}</div>
              <div className="text-xs text-muted-foreground">
                {row.sku} · {row.unitName}
              </div>
            </TableCell>
            <TableCell className={NUM}>
              {row.counted === null ? '' : formatQty(row.counted)}
            </TableCell>
            <TableCell className={NUM}>
              <Change from={row.expectedBefore} to={row.expectedAfter} />
            </TableCell>
            <TableCell className={NUM}>
              <Change from={row.differenceBefore} to={row.differenceAfter} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** «Үлдэгдэл шинэчлэх»: tick the documents that belong before the count, see what moves, take them. */
export function RefreshDialog({
  detail,
  onDone,
}: {
  detail: StockCountDetail;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const preview = useStockCountRefreshPreview(detail.id, true);
  const mutations = useStockCountMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const data = preview.data;
  const chosen = useMemo(
    () => picked ?? new Set(data?.docs.filter((doc) => doc.takenByDefault).map(keyOf) ?? []),
    [picked, data],
  );
  const rows = useMemo(() => (data ? planOf(data, chosen) : []), [data, chosen]);
  const toggle = (doc: StockCountRefreshDoc, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(keyOf(doc));
    else next.delete(keyOf(doc));
    setPicked(next);
  };
  const submit = () =>
    void action.run(async () => {
      if (!data) return;
      const result = await mutations.refresh.mutateAsync({
        id: detail.id,
        key,
        docs: data.docs
          .filter((doc) => chosen.has(keyOf(doc)))
          .map((doc) => ({
            docType: doc.docType,
            docId: doc.docId,
            throughLedgerId: doc.throughLedgerId,
          })),
      });
      toast.success(
        data.approved
          ? t('inventory.counts.refresh.donePosted', { count: result.products })
          : t('inventory.counts.refresh.done', { count: result.products }),
      );
      onDone();
    });

  const loadProblem = problemFromError(preview.error);
  return (
    <DialogContent closeLabel={t('common.close')} size="2xl">
      <DialogHeader>
        <DialogTitle>{t('inventory.counts.refresh.title')}</DialogTitle>
        <DialogDescription>
          {data?.balanceDate
            ? t(
                data.approved
                  ? 'inventory.counts.refresh.textDatedApproved'
                  : 'inventory.counts.refresh.textDated',
                { date: data.balanceDate },
              )
            : data?.approved
              ? t('inventory.counts.refresh.textApproved', { date: data.createdOn })
              : t('inventory.counts.refresh.text', { date: data?.createdOn ?? '' })}
        </DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={loadProblem ?? action.problem} />
      {!data ? (
        loadProblem ? null : (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        )
      ) : data.docs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {data.balanceDate
            ? t('inventory.counts.refresh.emptyDated', { date: data.balanceDate })
            : t('inventory.counts.refresh.empty')}
        </p>
      ) : (
        <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t('inventory.counts.refresh.docsHead')}</h3>
            <p className="text-xs text-muted-foreground">
              {data.balanceDate
                ? t('inventory.counts.refresh.docsHintDated', { date: data.balanceDate })
                : t('inventory.counts.refresh.docsHint')}
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={t('inventory.counts.refresh.all')}
                      checked={
                        chosen.size === 0
                          ? false
                          : data.docs.every((doc) => chosen.has(keyOf(doc)))
                            ? true
                            : 'indeterminate'
                      }
                      onCheckedChange={(value) =>
                        setPicked(new Set(value === true ? data.docs.map(keyOf) : []))
                      }
                    />
                  </TableHead>
                  <TableHead>{t('inventory.counts.refresh.doc')}</TableHead>
                  <TableHead>{t('inventory.counts.refresh.date')}</TableHead>
                  <TableHead className={NUM}>{t('inventory.counts.refresh.products')}</TableHead>
                  <TableHead className={NUM}>{t('inventory.counts.refresh.qty')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.docs.map((doc) => (
                  <TableRow key={keyOf(doc)}>
                    <TableCell>
                      <Checkbox
                        aria-label={docLabel(t, doc.docType, doc.number)}
                        checked={chosen.has(keyOf(doc))}
                        onCheckedChange={(value) => toggle(doc, value === true)}
                      />
                    </TableCell>
                    <TableCell>
                      <DocName docType={doc.docType} docId={doc.docId} number={doc.number} />
                    </TableCell>
                    <TableCell className="tabular-nums">
                      <div>{doc.day}</div>
                      <div className="text-xs text-muted-foreground">
                        {t('inventory.counts.refresh.postedAt', {
                          date: formatUbMinute(doc.postedAt),
                        })}
                      </div>
                    </TableCell>
                    <TableCell className={NUM}>{doc.products.length}</TableCell>
                    <TableCell className={NUM}>{formatQty(doc.qty)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">
              {t('inventory.counts.refresh.changesHead', { count: rows.length })}
            </h3>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('inventory.counts.refresh.noChanges')}
              </p>
            ) : (
              <ChangesTable rows={rows} approved={data.approved} />
            )}
          </section>
        </div>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button
          disabled={!data || chosen.size === 0 || mutations.refresh.isPending}
          onClick={submit}
        >
          {t('inventory.counts.refresh.confirm', { count: rows.length })}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function EventText({ event }: { event: StockCountHistoryEvent }) {
  const { t } = useTranslation();
  const product = event.productName ?? '';
  switch (event.kind) {
    case 'CREATED':
      return <>{t('inventory.counts.history.kinds.CREATED', { count: Number(event.to ?? 0) })}</>;
    case 'STATUS':
      return (
        <>
          {t('inventory.counts.history.kinds.STATUS', {
            from: event.from
              ? t(`inventory.docStatus.${event.from}`, { defaultValue: event.from })
              : '',
            to: event.to ? t(`inventory.docStatus.${event.to}`, { defaultValue: event.to }) : '',
          })}
        </>
      );
    case 'COUNTED':
      return (
        <>
          {t('inventory.counts.history.kinds.COUNTED', {
            product,
            from: event.from === null ? '—' : formatQty(event.from),
            to: event.to === null ? '—' : formatQty(event.to),
          })}
        </>
      );
    case 'REASON':
      return <>{t('inventory.counts.history.kinds.REASON', { product, text: event.to ?? '' })}</>;
    case 'LINE_SETTLEMENT':
      return <>{t('inventory.counts.history.kinds.LINE_SETTLEMENT', { product })}</>;
    case 'SENT_FOR':
      return <>{t('inventory.counts.history.kinds.SENT_FOR', { name: event.ref ?? '' })}</>;
    case 'BALANCE_DATE':
      return <>{t('inventory.counts.history.kinds.BALANCE_DATE', { date: event.to ?? '' })}</>;
    case 'POSTED_DATE':
      return (
        <>
          {t('inventory.counts.history.kinds.POSTED_DATE', {
            from: event.from ?? '',
            to: event.to ?? '',
          })}
        </>
      );
    case 'EARLIER_COUNT':
      return (
        <>
          {t('inventory.counts.history.kinds.EARLIER_COUNT', {
            number: event.ref ?? '',
            count: Number(event.to ?? 0),
          })}
        </>
      );
    case 'APPROVED':
      return <>{t('inventory.counts.history.kinds.APPROVED', { number: event.ref ?? '' })}</>;
    case 'REFRESHED':
      return <>{t('inventory.counts.history.kinds.REFRESHED', { count: Number(event.to ?? 0) })}</>;
    case 'ZEROED':
      return <>{t('inventory.counts.history.kinds.ZEROED', { count: Number(event.to ?? 0) })}</>;
    default:
      return <>{t(`inventory.counts.history.kinds.${event.kind}`)}</>;
  }
}

function RefreshRecord({ record }: { record: StockCountRefreshRecord }) {
  const { t } = useTranslation();
  const rows: Planned[] = record.lines.map((line) => ({
    productId: line.productId,
    name: line.name,
    sku: line.sku,
    unitName: line.unitName,
    counted: line.countedQty,
    expectedBefore: line.expectedBefore,
    expectedAfter: line.expectedAfter,
    differenceBefore: line.differenceBefore,
    differenceAfter: line.differenceAfter,
  }));
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{t('inventory.counts.refresh.title')}</span>
        <span className="text-muted-foreground tabular-nums">
          {formatUbMinute(record.createdAt)}
        </span>
        {record.createdByName ? (
          <span className="text-muted-foreground">{record.createdByName}</span>
        ) : null}
        <Badge variant={record.afterApproval ? 'warning' : 'secondary'}>
          {record.afterApproval
            ? t('inventory.counts.history.afterApproval')
            : t('inventory.counts.history.beforeApproval')}
        </Badge>
      </div>
      {record.docs.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('inventory.counts.history.docs')}{' '}
          {record.docs.map((doc, index) => (
            <span key={`${doc.docType}:${doc.docId}`}>
              {index > 0 ? ', ' : null}
              <DocName docType={doc.docType} docId={doc.docId} number={doc.number} /> (
              {formatQty(doc.qty)})
            </span>
          ))}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ChangesTable rows={rows} approved={record.afterApproval} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('inventory.counts.refresh.noChanges')}</p>
      )}
      {record.sharesBefore !== null && record.sharesAfter !== null ? (
        <p className="text-xs text-muted-foreground">
          {t('inventory.counts.history.shares', {
            from: formatTugrik(record.sharesBefore),
            to: formatTugrik(record.sharesAfter),
          })}
        </p>
      ) : null}
    </div>
  );
}

/** Everything recorded on the count, newest first; a refresh shows each product before and after. */
export function HistoryDialog({
  detail,
  onDone,
}: {
  detail: StockCountDetail;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const history = useStockCountHistory(detail.id, true);
  const records = new Map(
    (history.data?.refreshes ?? []).map((record) => [String(record.id), record]),
  );
  return (
    <DialogContent closeLabel={t('common.close')} size="xl">
      <DialogHeader>
        <DialogTitle>{t('inventory.counts.history.title')}</DialogTitle>
        <DialogDescription>{t('inventory.counts.history.description')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={problemFromError(history.error)} />
      {!history.data ? (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : history.data.events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('inventory.counts.history.empty')}</p>
      ) : (
        <ol className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto">
          {history.data.events.map((event) => {
            const record =
              (event.kind === 'REFRESHED' || event.kind === 'ZEROED') && event.ref
                ? records.get(event.ref)
                : undefined;
            return (
              <li key={event.id} className="flex flex-col gap-2 border-b pb-3 last:border-b-0">
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                  <span className="text-muted-foreground tabular-nums">
                    {formatUbMinute(event.occurredAt)}
                  </span>
                  {event.actorName ? <span className="font-medium">{event.actorName}</span> : null}
                  <span>
                    <EventText event={event} />
                  </span>
                </div>
                {record ? <RefreshRecord record={record} /> : null}
              </li>
            );
          })}
        </ol>
      )}
      <DialogFooter>
        <Button onClick={onDone}>{t('common.close')}</Button>
      </DialogFooter>
    </DialogContent>
  );
}
