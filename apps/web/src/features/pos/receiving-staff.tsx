import { Award, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListCard } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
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
  return (
    <section className="mt-6 flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('pos.receivingDays.staff.title')}</h2>
      <p className="text-sm text-muted-foreground">{t('pos.receivingDays.staff.hint')}</p>
      <ProblemAlert problem={problemFromError(work.error)} onRetry={work.refetch} />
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
      <ListCard scroll>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-full">{t('pos.receivingDays.staff.person')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.lines')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.qty')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.amount')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.matched')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.errors')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.clean')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.staff.removed')}</TableHead>
              <TableHead className="text-right">
                {t('pos.receivingDays.staff.priceFixes')}
              </TableHead>
              <TableHead>{t('pos.receivingDays.staff.time')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {staff.map((row) => {
              const percent = cleanPercent(row.linesMatched, row.qtyErrorsMatched);
              const fixed = row.qtyErrors + row.removed + row.priceFixes;
              return (
                <TableRow key={row.userId}>
                  <TableCell className="min-w-40 whitespace-normal font-medium">
                    {row.name}
                  </TableCell>
                  <TableCell className="text-right font-mono">{formatCount(row.lines)}</TableCell>
                  <TableCell className="text-right font-mono">{formatQty(row.qtyBase)}</TableCell>
                  <TableCell className="text-right font-mono">{formatTugrik(row.amount)}</TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.linesMatched)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {fixed > 0 ? (
                      <button
                        type="button"
                        className={
                          row.qtyErrors > 0
                            ? 'font-semibold text-warning underline underline-offset-2'
                            : 'text-link underline underline-offset-2'
                        }
                        aria-label={t('pos.receivingDays.staff.showFixes', { name: row.name })}
                        onClick={() => setShowing(row)}
                      >
                        {formatCount(row.qtyErrors)}
                      </button>
                    ) : (
                      formatCount(0)
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {percent === null
                      ? ''
                      : t('pos.receivingDays.staff.percent', { value: percent })}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.removed > 0 ? formatCount(row.removed) : ''}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.priceFixes > 0 ? formatCount(row.priceFixes) : ''}
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono">
                    {row.firstAt && row.lastAt
                      ? t('pos.receivingDays.staff.timeRange', {
                          from: formatUbTime(row.firstAt),
                          to: formatUbTime(row.lastAt),
                        })
                      : ''}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </ListCard>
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
