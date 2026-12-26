import { Decimal, toMoney } from '@tugeel/shared/money';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { NativeSelect } from '@/components/native-select';
import { PrintFrame } from '@/components/print-frame';
import { useOrganisation } from '@/features/company/api';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import { type PayrollLine, type PayrollRunDetail, useRun } from './payroll-api';
import { money, percent } from './payroll-helpers';
import { CELL, HEAD_CELL, INK } from './print-classes';
import { FactBand, PaySheet } from './print-sheet';

const sum = (values: readonly string[]): string =>
  toMoney(values.reduce((total, value) => total.plus(value), new Decimal(0))).toString();
const isZero = (value: string): boolean => new Decimal(value).isZero();

/**
 * A month's pay on paper by position (owner 2026-12-22, `/hr/payroll/runs/:id/print?position=`):
 * one A4 across per position, a row per person with every KPI's amount, the deductions with their
 * explanations and what is paid out.
 */
export function PayrollRunPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const run = useRun(id);
  const org = useOrganisation();
  const chosen = search.get('position');
  const groups = useMemo(() => {
    const byPosition = new Map<string, PayrollLine[]>();
    for (const line of run.data?.lines ?? []) {
      const name = line.position ?? '';
      byPosition.set(name, [...(byPosition.get(name) ?? []), line]);
    }
    return [...byPosition].sort(([a], [b]) => a.localeCompare(b, 'mn'));
  }, [run.data]);
  const data = run.data;
  return (
    <PrintFrame
      landscape
      ready={data !== undefined && org.ready}
      error={run.error}
      title={
        data
          ? data.turn
            ? t('payroll.web.turns.fileName', {
                name: data.turn.fullName,
                from: data.turn.from,
                to: data.turn.to,
              })
            : t('payroll.web.run.fileName', { month: data.month })
          : ''
      }
      toolbar={
        data?.turn ? null : (
          <NativeSelect
            aria-label={t('payroll.web.print.position')}
            className="w-64"
            value={chosen ?? '*'}
            onChange={(event) =>
              setParam('position', event.target.value === '*' ? null : event.target.value)
            }
          >
            <option value="*">{t('payroll.web.print.allPositions')}</option>
            {groups.map(([name]) => (
              <option key={name} value={name}>
                {name || t('payroll.web.print.noPosition')}
              </option>
            ))}
          </NativeSelect>
        )
      }
    >
      {() =>
        data
          ? groups
              .filter(([name]) => chosen === null || name === chosen)
              .map(([name, lines]) => (
                <RunSheet
                  key={name}
                  run={data}
                  name={name || t('payroll.web.print.noPosition')}
                  lines={lines}
                />
              ))
          : null
      }
    </PrintFrame>
  );
}

interface Column {
  key: string;
  label: string;
  value: (line: PayrollLine) => string;
  /** Left out when nobody has it. */
  optional?: boolean;
  strong?: boolean;
}

function RunSheet(props: { run: PayrollRunDetail; name: string; lines: readonly PayrollLine[] }) {
  const { t } = useTranslation();
  const org = useOrganisation();
  const { run, lines } = props;
  // Everybody's items in the order of the position's sheet; two people may hold different ones.
  const items = [
    ...new Map(
      lines.flatMap((line) => line.items.map((item) => [item.key, item.name] as const)),
    ).entries(),
  ].map(([key, name]) => ({ key, name }));
  const before: Column[] = [
    {
      key: 'base',
      label: t('payroll.web.print.columns.base'),
      value: (line) => sum([line.baseSalary, line.attendanceCut]),
    },
    {
      key: 'cut',
      label: t('payroll.web.print.columns.cut'),
      value: (line) => line.attendanceCut,
      optional: true,
    },
  ];
  const after: Column[] = [
    {
      key: 'kpi',
      label: t('payroll.web.print.columns.kpiTotal'),
      value: (line) => line.kpiTotal,
      strong: true,
    },
    {
      key: 'bonus',
      label: t('payroll.web.print.columns.bonus'),
      value: (line) => line.taxableAdditions,
      optional: true,
    },
    {
      key: 'gross',
      label: t('payroll.web.print.columns.gross'),
      value: (line) => line.gross,
      strong: true,
    },
    { key: 'si', label: t('payroll.web.print.columns.si'), value: (line) => line.employeeSi },
    { key: 'pit', label: t('payroll.web.print.columns.pit'), value: (line) => line.pit },
    {
      key: 'advance',
      label: t('payroll.web.print.columns.advance'),
      value: (line) => line.advance,
      optional: true,
    },
    {
      key: 'addition',
      label: t('payroll.web.print.columns.addition'),
      value: (line) => line.otherAdditions,
      optional: true,
    },
    {
      key: 'deductions',
      label: t('payroll.web.print.columns.deductions'),
      value: (line) => line.deductions,
      optional: true,
    },
    {
      key: 'net',
      label: t('payroll.web.print.columns.net'),
      value: (line) => line.net,
      strong: true,
    },
  ];
  const kept = (column: Column) =>
    !column.optional || lines.some((line) => !isZero(column.value(line)));
  const left = before.filter(kept);
  const right = after.filter(kept);
  const total = (column: Column) => money(sum(lines.map(column.value)));
  const of = (pick: (line: PayrollLine) => string) => `${money(sum(lines.map(pick)))}₮`;
  const number = cn(CELL, 'text-right whitespace-nowrap tabular-nums');
  const head = cn(HEAD_CELL, 'text-right');
  const foot = cn(INK, 'border-y border-foreground bg-muted/50 font-semibold');
  return (
    <PaySheet
      title={
        run.turn
          ? t('payroll.web.turns.printTitle', { name: run.turn.fullName })
          : t('payroll.web.print.runTitle', { name: props.name, month: run.month })
      }
      subtitle={[
        t(run.turn ? 'payroll.web.turns.printSubtitle' : 'payroll.web.print.runSubtitle'),
        t(`payroll.web.print.statuses.${run.status}`),
      ].join(' · ')}
      signatures={[
        { role: t('payroll.web.print.prepared') },
        { role: t('payroll.web.print.checked'), name: org.accountantName },
      ]}
    >
      <FactBand
        facts={[
          ...(run.turn
            ? [
                {
                  label: t('payroll.web.turns.turn'),
                  value: t('payroll.web.turns.range', { from: run.turn.from, to: run.turn.to }),
                },
                { label: t('payroll.web.turns.days'), value: String(run.turn.days) },
              ]
            : [
                { label: t('payroll.web.print.facts.month'), value: run.month },
                { label: t('payroll.web.print.facts.people'), value: String(lines.length) },
              ]),
          { label: t('payroll.web.print.facts.kpi'), value: of((line) => line.kpiTotal) },
          { label: t('payroll.web.print.facts.gross'), value: of((line) => line.gross) },
          {
            label: t('payroll.web.print.facts.deductions'),
            value: of((line) => sum([line.deductions, line.attendanceCut])),
          },
          { label: t('payroll.web.print.facts.net'), value: of((line) => line.net) },
        ]}
      />
      <div className="overflow-x-auto print:overflow-visible">
        <table
          className={cn(
            'mt-3 w-full [&_td]:px-1 [&_th]:px-1',
            left.length + items.length + right.length > 11 ? 'text-[0.625rem]' : 'text-[0.6875rem]',
          )}
        >
          <thead>
            <tr>
              <th className={HEAD_CELL}>{t('payroll.web.print.no')}</th>
              <th className={HEAD_CELL}>{t('payroll.web.print.columns.employee')}</th>
              {left.map((column) => (
                <th key={column.key} className={head}>
                  {column.label}
                </th>
              ))}
              {items.map((item, index) => (
                <th key={item.key} className={head} title={item.name}>
                  {t('payroll.web.print.kpiNo', { index: index + 1 })}
                </th>
              ))}
              {right.map((column) => (
                <th key={column.key} className={head}>
                  {column.label}
                </th>
              ))}
              <th className={cn(HEAD_CELL, 'min-w-[18mm]')}>
                {t('payroll.web.print.columns.signature')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={line.id} className="break-inside-avoid">
                <td className={CELL}>{index + 1}</td>
                <td className={cn(CELL, 'font-semibold')}>{line.fullName}</td>
                {left.map((column) => (
                  <td key={column.key} className={number}>
                    {money(column.value(line))}
                  </td>
                ))}
                {items.map(({ key }) => (
                  <KpiCell
                    key={key}
                    className={number}
                    item={line.items.find((item) => item.key === key)}
                  />
                ))}
                {right.map((column) => (
                  <td key={column.key} className={cn(number, column.strong && 'font-semibold')}>
                    {money(column.value(line))}
                  </td>
                ))}
                <td className={CELL} />
              </tr>
            ))}
            <tr className={cn('break-inside-avoid', run.turn && 'hidden')}>
              <td className={cn(CELL, foot)} />
              <td className={cn(CELL, foot)}>{t('payroll.web.print.sum')}</td>
              {left.map((column) => (
                <td key={column.key} className={cn(number, foot)}>
                  {total(column)}
                </td>
              ))}
              {items.map(({ key }) => (
                <td key={key} className={cn(number, foot)}>
                  {money(
                    sum(
                      lines.flatMap((line) =>
                        line.items.filter((item) => item.key === key).map((item) => item.earned),
                      ),
                    ),
                  )}
                </td>
              ))}
              {right.map((column) => (
                <td key={column.key} className={cn(number, foot)}>
                  {total(column)}
                </td>
              ))}
              <td className={cn(CELL, foot)} />
            </tr>
          </tbody>
        </table>
      </div>
      <div className="mt-3 grid grid-cols-[2fr_3fr] gap-8">
        {items.length > 0 ? (
          <section className="break-inside-avoid">
            <h2 className="mb-1 font-semibold">{t('payroll.web.print.legend')}</h2>
            <ol className="flex flex-col gap-0.5">
              {items.map((item, index) => (
                <li key={item.key}>
                  {t('payroll.web.print.kpiLegend', { index: index + 1, name: item.name })}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        <Explanations
          lines={lines}
          none={t(run.turn ? 'payroll.web.turns.noNotes' : 'payroll.web.print.noNotes')}
        />
      </div>
    </PaySheet>
  );
}

function KpiCell(props: { item: PayrollLine['items'][number] | undefined; className: string }) {
  const { t } = useTranslation();
  const { item } = props;
  return (
    <td className={props.className}>
      {item ? (
        <>
          <span className="block">{money(item.earned)}</span>
          <span className="block text-[0.5625rem] text-muted-foreground print:text-foreground">
            {item.scorePercent === null
              ? t('payroll.web.print.notScored')
              : percent(item.scorePercent)}
          </span>
        </>
      ) : null}
    </td>
  );
}

/** Each deduction and bonus with the reason somebody gave it. */
function Explanations({ lines, none }: { lines: readonly PayrollLine[]; none: string }) {
  const { t } = useTranslation();
  const rows = lines.flatMap((line) => [
    ...line.adjustments.map((row) => ({
      key: `a${row.id}`,
      who: line.fullName,
      what:
        row.kind === 'ADDITION' && row.taxable
          ? t('payroll.web.line.bonus')
          : t(`payroll.web.line.kinds.${row.kind}`),
      why: row.name,
      amount: row.amount,
    })),
    ...(
      [
        ['deductionsCount', line.deductionsCount],
        ['deductionsExpiry', line.deductionsExpiry],
      ] as const
    )
      .filter(([, amount]) => !isZero(amount))
      .map(([key, amount]) => ({
        key: `${key}${line.id}`,
        who: line.fullName,
        what: t('payroll.web.line.kinds.DEDUCTION'),
        why: t(`payroll.web.line.${key}`),
        amount,
      })),
  ]);
  return (
    <section>
      <h2 className="mb-1 font-semibold">{t('payroll.web.print.notes')}</h2>
      {rows.length === 0 ? (
        <p>{none}</p>
      ) : (
        <table className="w-full">
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="break-inside-avoid">
                <td className={cn(CELL, 'pl-0 whitespace-nowrap')}>{row.who}</td>
                <td className={cn(CELL, 'whitespace-nowrap')}>{row.what}</td>
                <td className={cn(CELL, 'w-full break-words')}>{row.why}</td>
                <td className={cn(CELL, 'text-right whitespace-nowrap tabular-nums')}>
                  {`${money(row.amount)}₮`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
