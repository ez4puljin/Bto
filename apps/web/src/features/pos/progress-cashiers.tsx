import { Decimal } from '@tugeel/shared/money';
import { Trophy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/list';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { SalesProgress, SalesProgressTill } from './progress-api';
import { shareOf, tillColor } from './progress-format';

/**
 * Who sold how much at each till over the period: the senior cashiers and the others ranked apart,
 * the most first (owner 2026-12-25), as «Кассчид» marks the seniors.
 */
export function CashierRanking({ view }: { view: SalesProgress }) {
  const { t } = useTranslation();
  const tills = view.tills
    .map((till, index) => ({ till, color: tillColor(index) }))
    .filter(({ till }) => till.cashiers.length > 0);
  return (
    <section aria-label={t('pos.progress.cashiers')} className="flex flex-col gap-3">
      <h2 className="px-1 text-lg font-semibold">{t('pos.progress.cashiers')}</h2>
      {tills.length === 0 ? (
        <Card>
          <EmptyState icon={Trophy} title={t('pos.progress.noSales')} />
        </Card>
      ) : null}
      <div className={cn('grid items-start gap-4', tills.length > 1 && 'lg:grid-cols-2')}>
        {tills.map(({ till, color }) => (
          <TillCard key={till.tillId} till={till} color={color} />
        ))}
      </div>
    </section>
  );
}

function TillCard({ till, color }: { till: SalesProgressTill; color: string }) {
  const { t } = useTranslation();
  const groups = [
    { key: 'seniors', rows: till.cashiers.filter((row) => row.senior) },
    { key: 'juniors', rows: till.cashiers.filter((row) => !row.senior) },
  ] as const;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: color }} />
          {till.name}
        </CardTitle>
        <CardDescription>
          {t('pos.progress.cashierCount', { count: till.cashiers.length })}
        </CardDescription>
        <CardAction className="font-mono text-lg font-semibold">
          {formatTugrik(till.net)}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {groups.map(({ key, rows }) =>
          rows.length === 0 ? null : (
            <Group
              key={key}
              title={t(`pos.progress.${key}`)}
              label={`${till.name}: ${t(`pos.progress.${key}`)}`}
              rows={rows}
              till={till}
              color={color}
            />
          ),
        )}
      </CardContent>
    </Card>
  );
}

function Group(props: {
  title: string;
  label: string;
  rows: SalesProgressTill['cashiers'];
  till: SalesProgressTill;
  color: string;
}) {
  const { t } = useTranslation();
  const total = props.rows.reduce((sum, row) => sum.plus(row.net), new Decimal(0));
  // One scale for the whole till, so the two groups' bars can be compared.
  const top = Decimal.max(0, ...props.till.cashiers.map((row) => row.net));
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 border-b pb-1.5">
        <h3 className="text-sm font-semibold">{props.title}</h3>
        <span className="font-mono text-sm text-muted-foreground">
          {formatTugrik(total.toFixed(2))}
        </span>
      </div>
      <ol aria-label={props.label} className="flex flex-col">
        {props.rows.map((row, index) => (
          <li key={row.userId} className="flex items-center gap-3 pt-3">
            <span
              className={cn(
                'grid size-7 shrink-0 place-items-center rounded-full font-mono text-sm font-semibold',
                index === 0 ? 'bg-warning-soft text-warning' : 'bg-fill text-muted-foreground',
              )}
            >
              {index === 0 && props.rows.length > 1 ? (
                <>
                  <Trophy aria-hidden className="size-4" />
                  <span className="sr-only">{index + 1}</span>
                </>
              ) : (
                index + 1
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="flex items-baseline justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{row.name}</span>
                  {row.mine ? <Badge variant="outline">{t('pos.progress.mine')}</Badge> : null}
                </span>
                <span className="shrink-0 font-mono text-sm font-semibold">
                  {formatTugrik(row.net)}
                  <span className="ml-2 inline-block w-12 text-right text-xs font-normal text-muted-foreground">
                    {shareOf(row.net, props.till.net)}
                  </span>
                </span>
              </span>
              <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-fill">
                <span
                  className="block h-full rounded-full"
                  style={{ width: shareOf(row.net, top) ?? 0, background: props.color }}
                />
              </span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
