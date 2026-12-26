import { Award, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbMinute, formatUbTime } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { cleanPercent, CLEANEST_MIN_LINES, leaders } from './receiving-work';
import { type StoreReceivingDayStaff, useStoreReceivingDayWork } from './receivings-api';

/** The two names above a work table. */
export function LeaderBadges(props: {
  most: { name: string; count: number } | null;
  cleanest: { name: string; percent: string } | null;
}) {
  const { t } = useTranslation();
  if (props.most === null && props.cleanest === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.most ? (
        <Badge variant="secondary">
          <Award />
          {t('pos.receivingDays.staff.mostLines', props.most)}
        </Badge>
      ) : null}
      {props.cleanest ? (
        <Badge
          variant="success"
          title={t('pos.receivingDays.staff.cleanestHint', { min: CLEANEST_MIN_LINES })}
        >
          <ShieldCheck />
          {t('pos.receivingDays.staff.cleanest', props.cleanest)}
        </Badge>
      ) : null}
    </div>
  );
}

/** One seller of the day: what they took in, and once some of it is matched, what was fixed. */
function StaffCard(props: { row: StoreReceivingDayStaff; onFixes: () => void }) {
  const { t } = useTranslation();
  const { row } = props;
  const percent = cleanPercent(row.linesMatched, row.qtyErrorsMatched);
  const fixed = row.qtyErrors + row.removed + row.priceFixes;
  const results: [string, string][] = [
    [t('pos.receivingDays.staff.matched'), formatCount(row.linesMatched)],
    [t('pos.receivingDays.staff.errors'), formatCount(row.qtyErrors)],
  ];
  if (percent !== null) {
    results.push([
      t('pos.receivingDays.staff.clean'),
      t('pos.receivingDays.staff.percent', { value: percent }),
    ]);
  }
  if (row.removed > 0) {
    results.push([t('pos.receivingDays.staff.removed'), formatCount(row.removed)]);
  }
  if (row.priceFixes > 0) {
    results.push([t('pos.receivingDays.staff.priceFixes'), formatCount(row.priceFixes)]);
  }
  return (
    <li className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium" title={row.name}>
          {row.name}
        </span>
        <span className="shrink-0 font-mono font-semibold">{formatTugrik(row.amount)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 text-[0.8125rem] text-muted-foreground">
        <span>
          {t('pos.receivingDays.staff.summary', {
            lines: formatCount(row.lines),
            qty: formatQty(row.qtyBase),
          })}
        </span>
        {row.firstAt && row.lastAt ? (
          <span className="font-mono">
            {t('pos.receivingDays.staff.timeRange', {
              from: formatUbTime(row.firstAt),
              to: formatUbTime(row.lastAt),
            })}
          </span>
        ) : null}
      </div>
      {row.linesMatched > 0 || fixed > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2 text-[0.8125rem]">
          {results.map(([label, value]) => (
            <span key={label}>
              <span className="text-muted-foreground">{label}</span>{' '}
              <span className="font-mono font-medium">{value}</span>
            </span>
          ))}
          {fixed > 0 ? (
            <Button
              variant="link"
              size="sm"
              className="ml-auto h-auto p-0"
              aria-label={t('pos.receivingDays.staff.showFixes', { name: row.name })}
              onClick={props.onFixes}
            >
              {t('pos.receivingDays.staff.fixesOpen')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * «Худалдагчаар» (owner 2026-12-13): inside a day, for the floor organizer, each seller's lines
 * (matched or not), base quantity and amount, and how many of them the organizer had to fix: an
 * error is a line whose quantity was changed against the delivery note; removed lines and changed
 * prices are shown apart. A person's number of fixes opens the fixes themselves.
 */
export function DayStaffSection(props: { batchId: number }) {
  const { t } = useTranslation();
  const work = useStoreReceivingDayWork(props.batchId, true);
  const [showing, setShowing] = useState<StoreReceivingDayStaff | null>(null);
  const staff = work.data?.staff ?? [];
  const { most, cleanest } = leaders(
    staff,
    (row) => row.lines,
    (row) => row.linesMatched,
    (row) => row.qtyErrorsMatched,
  );
  const fixes = (work.data?.corrections ?? []).filter((fix) => fix.userId === showing?.userId);
  if (work.data && staff.length === 0) return null;
  const anyMatched = staff.some((row) => row.linesMatched > 0);
  return (
    <section className="@container flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t('pos.receivingDays.staff.title')}</h2>
        <LeaderBadges
          most={most ? { name: most.name, count: most.lines } : null}
          cleanest={
            cleanest
              ? {
                  name: cleanest.name,
                  percent: cleanPercent(cleanest.linesMatched, cleanest.qtyErrorsMatched) ?? '',
                }
              : null
          }
        />
      </div>
      <ProblemAlert problem={problemFromError(work.error)} onRetry={work.refetch} />
      <ul className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
        {staff.map((row) => (
          <StaffCard key={row.userId} row={row} onFixes={() => setShowing(row)} />
        ))}
      </ul>
      {anyMatched ? (
        <p className="text-xs text-muted-foreground">{t('pos.receivingDays.staff.hint')}</p>
      ) : null}
      <Dialog open={showing !== null} onOpenChange={(open) => !open && setShowing(null)}>
        {showing ? (
          <DialogContent size="lg" closeLabel={t('common.close')}>
            <DialogHeader>
              <DialogTitle>
                {t('pos.receivingDays.staff.fixesTitle', { name: showing.name })}
              </DialogTitle>
            </DialogHeader>
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-full">{t('pos.receivingDays.staff.product')}</TableHead>
                    <TableHead>{t('pos.receivingDays.staff.supplier')}</TableHead>
                    <TableHead>{t('pos.receivingDays.staff.qtyFix')}</TableHead>
                    <TableHead>{t('pos.receivingDays.staff.priceFix')}</TableHead>
                    <TableHead>{t('pos.receivingDays.staff.by')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {fixes.map((fix) => (
                    <TableRow key={fix.id}>
                      <TableCell className="min-w-48 whitespace-normal">
                        <span className="font-mono text-muted-foreground">{fix.productSku}</span>{' '}
                        {fix.productName}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{fix.supplierName}</TableCell>
                      <TableCell className="whitespace-nowrap font-mono">
                        {fix.afterQty === null ? (
                          <Badge variant="outline">{t('pos.receivingDays.staff.removedFix')}</Badge>
                        ) : Number(fix.afterQty) !== Number(fix.beforeQty) ? (
                          <span className="font-semibold text-warning">
                            {t('pos.receivingDays.staff.qtyChange', {
                              before: formatQty(fix.beforeQty),
                              after: formatQty(fix.afterQty),
                            })}
                          </span>
                        ) : (
                          formatQty(fix.beforeQty)
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono">
                        {fix.afterUnitPrice !== null &&
                        Number(fix.afterUnitPrice) !== Number(fix.beforeUnitPrice)
                          ? t('pos.receivingDays.staff.qtyChange', {
                              before: formatTugrik(fix.beforeUnitPrice),
                              after: formatTugrik(fix.afterUnitPrice),
                            })
                          : formatTugrik(fix.beforeUnitPrice)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {[fix.correctedByName, formatUbMinute(fix.at)].filter(Boolean).join(' · ')}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}
