import type { FacilityPhotoKind } from '@tugeel/shared';
import { businessDate } from '@tugeel/shared/time';
import { Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckboxGroup } from '@/components/checkbox-group';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DateInput } from '@/components/date-input';
import { EmptyState, ListCard } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { type MediaMonth, useMediaInRange, useMediaUsage, usePurgeMedia } from './api';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The table's columns: a kind and what it holds. */
const COLUMNS = [
  'SHELF_VIDEO',
  'SHELF_IMAGE',
  'REVIEW_IMAGE',
  'CLEANING_IMAGE',
  'EQUIPMENT_IMAGE',
] as const;
type Column = (typeof COLUMNS)[number];
const KINDS: FacilityPhotoKind[] = ['SHELF', 'REVIEW', 'CLEANING', 'EQUIPMENT'];

/** «12.4 MB», «1.25 GB»: the size as people say it. */
function sizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

interface MonthRow {
  month: string;
  cells: Partial<Record<Column, MediaMonth>>;
  count: number;
  bytes: number;
}

function byMonth(rows: readonly MediaMonth[]): MonthRow[] {
  const months = new Map<string, MonthRow>();
  for (const row of rows) {
    const month = months.get(row.month) ?? { month: row.month, cells: {}, count: 0, bytes: 0 };
    month.cells[`${row.kind}_${row.media}` as Column] = row;
    month.count += row.count;
    month.bytes += row.bytes;
    months.set(row.month, month);
  }
  return [...months.values()];
}

/**
 * «Зураг, бичлэгийн хэмжээ» (ADR-0312, owner 2026-12-09): what the sellers' counter videos, the
 * review's and the cleaners' photos weigh on the server by month, and the admin's cleanup of a
 * chosen span of days, which frees the disk at once and keeps the ratings.
 */
export function FacilityMediaPage() {
  const { t } = useTranslation();
  const usage = useMediaUsage();
  const purge = usePurgeMedia();
  const today = businessDate();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [kinds, setKinds] = useState<FacilityPhotoKind[]>(['SHELF', 'REVIEW']);
  const [confirming, setConfirming] = useState(false);
  const range = useMemo(
    () =>
      DAY.test(from) && DAY.test(to) && from <= to && kinds.length > 0 ? { from, to, kinds } : null,
    [from, to, kinds],
  );
  const found = useMediaInRange(range);
  const months = useMemo(() => byMonth(usage.data?.rows ?? []), [usage.data]);
  const cell = (row: MediaMonth | undefined) =>
    row ? t('facility.media.cell', { count: row.count, size: sizeText(row.bytes) }) : '';

  const clean = () => {
    if (!range) return;
    purge.mutate(range, {
      onSuccess: (freed) => {
        setConfirming(false);
        toast.success(
          t('facility.media.clean.done', { count: freed.count, size: sizeText(freed.bytes) }),
        );
      },
    });
  };

  return (
    <div className="grid gap-4">
      <PageHeader title={t('facility.media.title')} description={t('facility.media.description')} />
      <ProblemAlert problem={problemFromError(usage.error)} onRetry={usage.refetch} />
      <ListCard>
        {usage.isPending ? (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground">
            {t('common.loading')}
          </p>
        ) : months.length === 0 ? (
          <EmptyState title={t('facility.media.empty')} />
        ) : (
          <div className="overflow-auto [scrollbar-width:thin]">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead className="bg-card">
                <tr>
                  <th className="border-b px-4 py-2 text-left font-semibold">
                    {t('facility.media.month')}
                  </th>
                  {COLUMNS.map((column) => (
                    <th
                      key={column}
                      className="border-b px-3 py-2 text-right font-semibold whitespace-nowrap"
                    >
                      {t(`facility.media.kinds.${column}`)}
                    </th>
                  ))}
                  <th className="border-b px-4 py-2 text-right font-semibold">
                    {t('facility.media.total')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {months.map((month) => (
                  <tr key={month.month}>
                    <th scope="row" className="border-b px-4 py-2 text-left font-mono font-medium">
                      {month.month}
                    </th>
                    {COLUMNS.map((column) => (
                      <td
                        key={column}
                        className="border-b px-3 py-2 text-right whitespace-nowrap tabular-nums"
                      >
                        {cell(month.cells[column])}
                      </td>
                    ))}
                    <td className="border-b px-4 py-2 text-right font-semibold whitespace-nowrap tabular-nums">
                      {sizeText(month.bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={COLUMNS.length + 1} className="px-4 py-2 text-left">
                    {t('facility.media.totalNow')}
                  </th>
                  <td className="px-4 py-2 text-right font-semibold whitespace-nowrap tabular-nums">
                    {sizeText(usage.data?.bytes ?? 0)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </ListCard>

      <Card>
        <CardHeader>
          <CardTitle>{t('facility.media.clean.title')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <p className="text-sm text-muted-foreground">{t('facility.media.clean.hint')}</p>
          <div className="flex flex-wrap items-end gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="media-from">{t('facility.media.clean.from')}</Label>
              <DateInput id="media-from" value={from} max={to || today} onChange={setFrom} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="media-to">{t('facility.media.clean.to')}</Label>
              <DateInput
                id="media-to"
                value={to}
                max={today}
                {...(from ? { min: from } : {})}
                onChange={setTo}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>{t('facility.media.clean.what')}</Label>
            <CheckboxGroup
              name="media-kinds"
              value={kinds}
              onChange={setKinds}
              options={KINDS.map((kind) => ({
                value: kind,
                label: t(`facility.media.clean.options.${kind}`),
              }))}
            />
          </div>
          <ProblemAlert problem={problemFromError(found.error)} />
          {range && found.data ? (
            <p className="text-sm font-medium" aria-live="polite">
              {found.data.count === 0
                ? t('facility.media.clean.nothing')
                : t('facility.media.clean.found', {
                    count: found.data.count,
                    size: sizeText(found.data.bytes),
                  })}
            </p>
          ) : null}
          <div>
            <Button
              variant="destructive"
              disabled={!range || !found.data || found.data.count === 0}
              onClick={() => {
                purge.reset();
                setConfirming(true);
              }}
            >
              <Trash2 />
              {t('facility.media.clean.open')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirming}
        title={t('facility.media.clean.confirmTitle')}
        description={t('facility.media.clean.confirmText', {
          from,
          to,
          count: found.data?.count ?? 0,
          size: sizeText(found.data?.bytes ?? 0),
        })}
        confirmLabel={t('facility.media.clean.confirm')}
        pending={purge.isPending}
        problem={problemFromError(purge.error)}
        onConfirm={clean}
        onClose={() => setConfirming(false)}
      >
        <p className="text-sm text-muted-foreground">{t('facility.media.clean.backupNote')}</p>
      </ConfirmDialog>
    </div>
  );
}
