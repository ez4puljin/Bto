import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { COUNT_SHARE_PERCENT, MAX_COUNT_SHARES, splitByPercent } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import {
  type StockCountShares,
  type StockCountUncounted,
  useStockCountSharePreview,
} from './counts-api';
import { equalPercents, newShareRow, type ShareRow, sharesValid } from './stock-count-helpers';
import { PartySearch } from './stock-count-settlement';

// ADR-0369: a count's difference borne by several employees, each by a typed percent. The shortage
// less the surplus at the selling price is split and taken from the chosen month's pay; the
// accounts are the default loss and gain, so nobody picks an account or a party here.

export function ShareFields(props: {
  countId: number;
  uncounted: StockCountUncounted;
  rows: readonly ShareRow[];
  onChange: (rows: ShareRow[]) => void;
  month: string;
  onMonth: (month: string) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const preview = useStockCountSharePreview(props.countId, props.uncounted, true);
  const { rows, onChange } = props;
  const total = rows.reduce((sum, row) => {
    const value = row.percent.trim();
    return COUNT_SHARE_PERCENT.test(value) ? sum.plus(value) : sum;
  }, new Decimal(0));
  const complete = sharesValid(rows);
  const net = preview.data?.net ?? null;
  const amounts =
    complete && net !== null
      ? splitByPercent(
          new Decimal(net).floor(),
          rows.map((row) => row.percent.trim()),
        )
      : null;
  const change = (key: number, patch: Partial<ShareRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const takenBy = (key: number) =>
    new Set(rows.filter((row) => row.key !== key).map((row) => row.userId));

  return (
    <div className="flex flex-col gap-3 text-sm">
      <ProblemAlert problem={problemFromError(preview.error)} />
      {preview.data ? (
        <dl className="grid grid-cols-3 gap-2 rounded-lg border border-border p-3">
          <div className="flex flex-col">
            <dt className="text-[0.8125rem] text-muted-foreground">
              {t('inventory.counts.shares.shortage')}
            </dt>
            <dd className="font-medium tabular-nums">{formatTugrik(preview.data.shortage)}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[0.8125rem] text-muted-foreground">
              {t('inventory.counts.shares.surplus')}
            </dt>
            <dd className="font-medium tabular-nums">{formatTugrik(preview.data.surplus)}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[0.8125rem] text-muted-foreground">
              {t('inventory.counts.shares.net')}
            </dt>
            <dd className="font-semibold tabular-nums">{formatTugrik(preview.data.net)}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-muted-foreground">{t('common.loading')}</p>
      )}
      {preview.data && preview.data.unpriced.length > 0 ? (
        <p className="text-destructive">
          {t('inventory.counts.shares.unpriced', {
            names: preview.data.unpriced
              .slice(0, 5)
              .map((product) => `${product.sku} ${product.name}`)
              .join(', '),
            count: preview.data.unpriced.length,
          })}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.counts.shares.employee')}</TableHead>
              <TableHead className="w-28">{t('inventory.counts.shares.percent')}</TableHead>
              <TableHead className="w-32 text-right">
                {t('inventory.counts.shares.amount')}
              </TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={row.key}>
                <TableCell className="min-w-56">
                  <PartySearch
                    id={`${ids}-user-${row.key}`}
                    kind="USER"
                    partyId={row.userId}
                    name={row.name}
                    onChange={(userId, name) => {
                      // An employee stands on one row only.
                      const twice = userId !== null && takenBy(row.key).has(userId);
                      change(row.key, { userId: twice ? null : userId, name: twice ? '' : name });
                    }}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-1">
                    <Input
                      inputMode="decimal"
                      aria-label={t('inventory.counts.shares.percentOf', { n: index + 1 })}
                      className="w-20 text-right tabular-nums"
                      value={row.percent}
                      onChange={(event) => change(row.key, { percent: event.target.value })}
                    />
                    <span className="text-muted-foreground">%</span>
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {amounts ? formatTugrik((amounts[index] ?? new Decimal(0)).toFixed(2)) : '—'}
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={rows.length === 1}
                    aria-label={t('inventory.counts.shares.remove', { n: index + 1 })}
                    onClick={() => onChange(rows.filter((one) => one.key !== row.key))}
                  >
                    <Trash2 />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={rows.length >= MAX_COUNT_SHARES}
          onClick={() => onChange([...rows, newShareRow()])}
        >
          <Plus />
          {t('inventory.counts.shares.add')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={rows.length < 2}
          onClick={() => {
            const percents = equalPercents(rows.length);
            onChange(rows.map((row, index) => ({ ...row, percent: percents[index] ?? '' })));
          }}
        >
          {t('inventory.counts.shares.equal')}
        </Button>
        <span
          className={cn(
            'ml-auto font-medium tabular-nums',
            total.eq(100) ? 'text-muted-foreground' : 'text-destructive',
          )}
        >
          {t('inventory.counts.shares.total', { percent: total.toString() })}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={`${ids}-month`} className="font-medium">
          {t('inventory.counts.payrollMonth')}
        </label>
        <Input
          id={`${ids}-month`}
          type="month"
          className="w-44"
          value={props.month}
          onChange={(event) => props.onMonth(event.target.value)}
        />
      </div>
      <span className="text-[0.8125rem] text-muted-foreground">
        {t('inventory.counts.shares.hint')}
      </span>
    </div>
  );
}

/** After approval: who bore how much, from which month's pay. */
export function SharesTable({ shares }: { shares: StockCountShares }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        {t('inventory.counts.shares.summary', {
          month: shares.month,
          shortage: formatTugrik(shares.shortage),
          surplus: formatTugrik(shares.surplus),
          net: formatTugrik(shares.net),
        })}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('inventory.counts.shares.employee')}</TableHead>
            <TableHead className="text-right">{t('inventory.counts.shares.percent')}</TableHead>
            <TableHead className="text-right">{t('inventory.counts.shares.amount')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shares.people.map((person) => (
            <TableRow key={person.userId}>
              <TableCell>{person.name}</TableCell>
              <TableCell className="text-right tabular-nums">{`${person.percent}%`}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatTugrik(person.amount)}
                {person.deducted ? (
                  // ADR-0372: a refresh lowered the share after the pay had taken it.
                  <div className="text-xs font-normal text-warning">
                    {t('inventory.counts.shares.deducted', {
                      amount: formatTugrik(person.deducted),
                      over: formatTugrik(
                        new Decimal(person.deducted).minus(person.amount).toFixed(2),
                      ),
                    })}
                  </div>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
