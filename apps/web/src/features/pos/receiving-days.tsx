import { STORE_RECEIVING_BATCH_STATUSES } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { Archive, ArchiveRestore, CalendarPlus, PackageCheck, UserCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  RowAction,
  RowActions,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ColumnSpec } from '@/lib/column-layout';
import { ubTodayDate } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type StoreReceivingBatchStatus,
  useReceivingPriceReviews,
  useStoreReceivingBatches,
  useStoreReceivingBatchMutations,
  useStoreReceivingContext,
  useStoreReceivingStats,
} from './receivings-api';
import { HallsDialog } from './receiving-moves';
import { PriceReviewCell } from './receiving-price-review';
import { LeaderBadges } from './receiving-staff';
import { cleanPercent, leaders } from './receiving-work';

/** The status filter's last choice: the archive, which every other choice leaves out (ADR-0403). */
const ARCHIVE = 'ARCHIVED';

const isBatchStatus = (value: string | null): value is StoreReceivingBatchStatus =>
  STORE_RECEIVING_BATCH_STATUSES.some((entry) => entry === value);

const BATCH_BADGE: Record<StoreReceivingBatchStatus, 'default' | 'success' | 'outline'> = {
  OPEN: 'default',
  CLOSED: 'success',
  CANCELLED: 'outline',
};

export function BatchStatusBadge({ status }: { status: StoreReceivingBatchStatus }) {
  const { t } = useTranslation();
  return <Badge variant={BATCH_BADGE[status]}>{t(`pos.receivingDays.statuses.${status}`)}</Badge>;
}

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'date', kind: 'date', width: 8 },
  { key: 'place', kind: 'text', weight: 2, min: 10 },
  { key: 'note', kind: 'text', weight: 3, min: 10, drop: 1 },
  { key: 'suppliers', kind: 'count', width: 7 },
  { key: 'lines', kind: 'count', drop: 1 },
  { key: 'total', kind: 'money' },
  { key: 'review', kind: 'text', weight: 2, min: 11, drop: 2 },
  { key: 'status', kind: 'status', width: 8 },
  { key: 'actions', kind: 'actions', actions: 1 },
  { key: 'spacer', kind: 'spacer' },
  { key: 'chevron', kind: 'chevron' },
];

/**
 * «Өдрийн хүлээн авалт» (ADR-0307): the days the floor organizer opened, newest first; a day opens
 * its own page with the suppliers to match. `?new=1` opens the dialog that starts one.
 */
export function ReceivingDaysTab(props: { mayApprove: boolean }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const statusParam = params.get('dayStatus');
  const status = isBatchStatus(statusParam) ? statusParam : undefined;
  const archived = statusParam === ARCHIVE;
  const list = useStoreReceivingBatches(archived ? { archived } : status ? { status } : {});
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const matched = rows.filter((row) => row.matchedCount > 0);
  const reviews = useReceivingPriceReviews(
    matched.map((row) => row.id),
    matched.reduce((sum, row) => sum + row.matchedCount, 0),
  );
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const [halls, setHalls] = useState(false);
  const setArchived = (id: number, next: boolean) =>
    void action.run(async () => {
      await mutations.archive.mutateAsync({ id, archived: next });
      toast.success(t(`pos.receivingDays.archive.${next ? 'putToast' : 'backToast'}`));
    });
  const creating = params.get('new') === '1';

  return (
    <div>
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('pos.receivingDays.fields.status')}
          value={archived ? ARCHIVE : (status ?? '')}
          onChange={(event) => setParam('dayStatus', event.target.value)}
        >
          <option value="">{t('pos.receivingDays.allStatuses')}</option>
          {STORE_RECEIVING_BATCH_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`pos.receivingDays.statuses.${value}`)}
            </option>
          ))}
          <option value={ARCHIVE}>{t('pos.receivingDays.archive.filter')}</option>
        </NativeSelect>
        {props.mayApprove ? (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setHalls(true)}>
              <UserCheck />
              {t('pos.receivingDays.halls.open')}
            </Button>
            <Button onClick={() => setParam('new', '1')}>
              <CalendarPlus />
              {t('pos.receivingDays.newDay')}
            </Button>
          </div>
        ) : null}
      </FilterBar>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ProblemAlert problem={action.problem} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.receivingDays.fields.date')}</TableHead>
              <TableHead>{t('pos.receivingDays.fields.place')}</TableHead>
              <TableHead>{t('pos.receivingDays.fields.note')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.matched')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.lines')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.total')}</TableHead>
              <TableHead>{t('pos.receivingDays.review.column')}</TableHead>
              <TableHead>{t('pos.receivingDays.fields.status')}</TableHead>
              <TableHead />
              <SpacerHead />
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={11} /> : null}
            {rows.map((row) => {
              const href = `/pos/receivings/days/${row.id}`;
              return (
                <LinkRow key={row.id} to={href}>
                  <TableCell className="font-mono">
                    <Link to={href} className="font-medium underline-offset-4 hover:underline">
                      {row.businessDate}
                    </Link>
                  </TableCell>
                  <TruncateCell text={row.warehouseName}>{row.warehouseName}</TruncateCell>
                  <TruncateCell text={row.note ?? ''}>{row.note ?? ''}</TruncateCell>
                  <TableCell className="text-right font-mono">
                    {t('pos.receivingDays.matchedOf', {
                      matched: row.matchedCount,
                      total: row.supplierCount,
                    })}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.lineCount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(row.totalAmount)}
                  </TableCell>
                  <TableCell className="truncate">
                    <PriceReviewCell
                      notes={(reviews.data ?? []).filter((note) => note.batchId === row.id)}
                    />
                  </TableCell>
                  <TableCell>
                    <BatchStatusBadge status={row.status} />
                  </TableCell>
                  <RowActions>
                    {props.mayApprove && row.status !== 'OPEN' ? (
                      <RowAction
                        label={t(
                          `pos.receivingDays.archive.${row.archivedAt === null ? 'put' : 'back'}`,
                        )}
                        icon={row.archivedAt === null ? Archive : ArchiveRestore}
                        disabled={mutations.archive.isPending}
                        onClick={() => setArchived(row.id, row.archivedAt === null)}
                      />
                    ) : null}
                  </RowActions>
                  <SpacerCell />
                </LinkRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!list.isPending && rows.length === 0 ? (
          <EmptyState
            icon={PackageCheck}
            title={t(archived ? 'pos.receivingDays.archive.empty' : 'pos.receivingDays.empty')}
            action={
              archived ? null : (
                <p className="text-sm text-muted-foreground">{t('pos.receivingDays.emptyHint')}</p>
              )
            }
          />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
      <Dialog open={creating} onOpenChange={(open) => setParam('new', open ? '1' : null)}>
        {creating ? <NewDayDialog onClose={() => setParam('new', null)} /> : null}
      </Dialog>
      <Dialog open={halls} onOpenChange={setHalls}>
        {halls ? <HallsDialog onClose={() => setHalls(false)} /> : null}
      </Dialog>
    </div>
  );
}

/** The day, the supermarket place and a note; the day opens for the sellers at once. */
function NewDayDialog(props: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const context = useStoreReceivingContext();
  const stores = context.data?.storeWarehouses ?? [];
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const [date, setDate] = useState(ubTodayDate());
  const [storeId, setStoreId] = useState<number | null>(null);
  const [note, setNote] = useState('');
  // One key per dialog: a retry after a lost answer opens no second day.
  const [key] = useState(() => randomUuid());
  const chosen = storeId ?? stores[0]?.id ?? null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen === null) return;
    void action.run(async () => {
      const made = await mutations.create.mutateAsync({
        key,
        warehouseId: chosen,
        businessDate: date,
        note: note.trim() === '' ? null : note.trim(),
      });
      toast.success(t('pos.receivingDays.created'));
      void navigate(`/pos/receivings/days/${made.id}`);
    });
  };
  return (
    <DialogContent size="sm" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('pos.receivingDays.newDayTitle')}</DialogTitle>
        </DialogHeader>
        <ProblemAlert problem={action.problem} />
        <FormField label={t('pos.receivingDays.fields.date')} htmlFor="day-date">
          <Input
            id="day-date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </FormField>
        <FormField label={t('pos.receivingDays.fields.place')} htmlFor="day-place">
          <NativeSelect
            id="day-place"
            value={chosen === null ? '' : String(chosen)}
            onChange={(event) => setStoreId(Number.parseInt(event.target.value, 10))}
          >
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label={t('pos.receivingDays.fields.note')} htmlFor="day-note">
          <Textarea
            id="day-note"
            value={note}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <DialogFormFooter
          pending={mutations.create.isPending}
          disabled={chosen === null || date === ''}
          submitLabel={t('pos.receivingDays.newDay')}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };
const GRID = 'var(--border)';

/** A horizontal bar per person: the chart is geometry only, the numbers are in the table. */
function PeopleChart(props: {
  title: string;
  rows: readonly { name: string; value: number }[];
  color: string;
}) {
  const height = Math.max(120, props.rows.length * 32 + 40);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{props.title}</CardTitle>
      </CardHeader>
      <CardContent>
        <figure aria-label={props.title} className="m-0">
          <div aria-hidden style={{ height }} className="w-full">
            <ResponsiveContainer
              width="100%"
              height={height}
              initialDimension={{ width: 480, height }}
            >
              <BarChart data={[...props.rows]} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid horizontal={false} stroke={GRID} />
                <XAxis type="number" allowDecimals={false} tick={AXIS_TICK} />
                <YAxis type="category" dataKey="name" width={130} tick={AXIS_TICK} />
                <Tooltip cursor={{ fill: 'var(--accent)' }} />
                <Bar dataKey="value" fill={props.color} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      </CardContent>
    </Card>
  );
}

/**
 * «Гүйцэтгэл» (ADR-0307): this month's matched goods per person, and whose entries the floor
 * organizer corrected, from the kept daily numbers a later KPI system will read.
 */
export function ReceivingWorkTab() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(ubTodayDate().slice(0, 7));
  const stats = useStoreReceivingStats(month, month.length === 7);
  const staff = stats.data?.staff ?? [];
  const sellers = staff.filter((row) => row.linesMatched > 0 || row.corrections > 0);
  const corrected = [...sellers]
    .filter((row) => row.corrections > 0)
    .sort((a, b) => b.corrections - a.corrections);
  const { most, cleanest } = leaders(
    sellers,
    (row) => row.linesMatched,
    (row) => row.linesMatched,
    (row) => row.qtyErrors,
  );
  return (
    <div className="flex flex-col gap-4">
      <FilterBar>
        <Input
          type="month"
          aria-label={t('pos.receivingDays.work.month')}
          className="w-44"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        />
      </FilterBar>
      <p className="text-sm text-muted-foreground">{t('pos.receivingDays.work.hint')}</p>
      <ProblemAlert problem={problemFromError(stats.error)} onRetry={stats.refetch} />
      {stats.data && staff.length === 0 ? (
        <EmptyState icon={PackageCheck} title={t('pos.receivingDays.work.empty')} />
      ) : null}
      <LeaderBadges
        most={most ? { name: most.name, count: most.linesMatched } : null}
        cleanest={
          cleanest
            ? {
                name: cleanest.name,
                percent: cleanPercent(cleanest.linesMatched, cleanest.qtyErrors) ?? '',
              }
            : null
        }
      />
      {sellers.length > 0 ? (
        <div className="grid gap-4 @container [grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr))]">
          <PeopleChart
            title={t('pos.receivingDays.work.linesChart')}
            color="var(--primary)"
            rows={sellers.map((row) => ({ name: row.name, value: row.linesMatched }))}
          />
          <PeopleChart
            title={t('pos.receivingDays.work.correctionsChart')}
            color="var(--warning)"
            rows={corrected.map((row) => ({ name: row.name, value: row.corrections }))}
          />
        </div>
      ) : null}
      {staff.length > 0 ? (
        <ListCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-full">{t('pos.receivingDays.work.person')}</TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.linesMatched')}
                </TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.qtyMatched')}
                </TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.amountMatched')}
                </TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.qtyErrors')}
                </TableHead>
                <TableHead className="text-right">{t('pos.receivingDays.work.clean')}</TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.linesCorrected')}
                </TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.corrections')}
                </TableHead>
                <TableHead className="text-right">
                  {t('pos.receivingDays.work.suppliersMatched')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {staff.map((row) => (
                <TableRow key={row.userId}>
                  <TableCell>{row.name}</TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.linesMatched)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(row.qtyMatched)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(row.amountMatched)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.qtyErrors)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {cleanPercent(row.linesMatched, row.qtyErrors) === null
                      ? ''
                      : t('pos.receivingDays.staff.percent', {
                          value: cleanPercent(row.linesMatched, row.qtyErrors),
                        })}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.linesCorrected)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.corrections)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.suppliersMatched)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ListCard>
      ) : null}
      {stats.data && stats.data.days.length > 0 ? (
        <DaysChart
          title={t('pos.receivingDays.work.daysChart')}
          days={stats.data.days.map((day) => ({
            date: day.date.slice(5),
            value: day.linesMatched,
            amount: new Decimal(day.amountMatched).toNumber(),
          }))}
        />
      ) : null}
    </div>
  );
}

function DaysChart(props: {
  title: string;
  days: readonly { date: string; value: number; amount: number }[];
}) {
  const height = 220;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{props.title}</CardTitle>
      </CardHeader>
      <CardContent>
        <figure aria-label={props.title} className="m-0">
          <div aria-hidden style={{ height }} className="w-full">
            <ResponsiveContainer
              width="100%"
              height={height}
              initialDimension={{ width: 640, height }}
            >
              <BarChart data={[...props.days]}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="date" tick={AXIS_TICK} />
                <YAxis allowDecimals={false} tick={AXIS_TICK} width={40} />
                <Tooltip cursor={{ fill: 'var(--accent)' }} />
                <Bar dataKey="value" fill="var(--primary)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      </CardContent>
    </Card>
  );
}
