import { Decimal } from '@tugeel/shared/money';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { useCompanyName } from '@/features/company/api';
import { formatMnt, formatQty } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type IssueDetail, useIssue } from './api';
import { parsePrice, startPrice } from './issue-helpers';
import { unnumberedTitle } from './next-step';

type Line = IssueDetail['lines'][number];

/** Typed prices stay on this computer per issue, so a second print shows them again. */
const storageKey = (id: number) => `bto.issuePrintPrices.${id}`;

function loadTyped(id: number): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(storageKey(id));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * A goods issue on paper with prices (`/inventory/issues/:id/print`, owner 2026-12-08): the
 * document's head, the lines with a unit price the person may type on the screen (it starts from
 * the price Bto knows) and the amounts, the total and the signatures. The typed prices are only
 * for this paper: they are kept in the browser, never on the issue or in the books.
 */
export function IssuePrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const issue = useIssue(id, id > 0);
  const number = issue.data
    ? (issue.data.number ?? unnumberedTitle(t, issue.data.status, issue.data.id))
    : '';
  return (
    <PrintFrame
      ready={issue.data !== undefined}
      error={issue.error}
      autoPrint={false}
      title={issue.data ? `${t('inventory.issues.print.title')} ${number}` : ''}
    >
      {() => (issue.data ? <IssueSheet detail={issue.data} number={number} /> : null)}
    </PrintFrame>
  );
}

function IssueSheet({ detail, number }: { detail: IssueDetail; number: string }) {
  const { t } = useTranslation();
  const companyName = useCompanyName();
  const [typed, setTyped] = useState<Record<string, string>>(() => loadTyped(detail.id));
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey(detail.id), JSON.stringify(typed));
    } catch {
      // a full or blocked storage only loses the typed prices on the next visit
    }
  }, [detail.id, typed]);

  const priceText = (line: Line) => typed[String(line.id)] ?? startPrice(detail, line);
  const amountOf = (line: Line) => {
    const price = parsePrice(priceText(line));
    return price ? price.times(line.enteredQty).toDecimalPlaces(2) : null;
  };
  const total = detail.lines.reduce(
    (sum, line) => sum.plus(amountOf(line) ?? new Decimal(0)),
    new Decimal(0),
  );
  const kind = t(`inventory.issues.recipientKinds.${detail.recipientKind}`);
  const none = t('common.none');
  const rows: [string, string][] = [
    [t('inventory.receipt.print.number'), number],
    [t('inventory.receipt.print.date'), detail.effectiveDate ?? detail.issuedOn],
    [t('inventory.issues.expenseType'), detail.expenseTypeName],
    [
      t('inventory.issues.recipient'),
      detail.recipientName ? `${kind} · ${detail.recipientName}` : kind,
    ],
    [
      t('inventory.receipt.print.warehouseName'),
      detail.warehouses.map((warehouse) => warehouse.warehouseName).join(', ') ||
        detail.warehouseName,
    ],
    [t('inventory.issues.note'), detail.note ?? none],
  ];
  const cell = 'border border-foreground/60 px-1.5 py-1';
  return (
    <article className="flex flex-col gap-4">
      <p className="text-[0.8125rem] text-muted-foreground print:hidden">
        {t('inventory.issues.print.priceHint')}
      </p>
      <header className="flex flex-col gap-2 border-b border-foreground pb-3">
        <p className="font-semibold">{companyName}</p>
        <h1 className="text-center text-lg font-bold">{t('inventory.issues.print.title')}</h1>
        {detail.status === 'POSTED' ? null : (
          <p className="text-center font-semibold tracking-widest">
            {t('inventory.issues.print.notPosted')}
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt className="text-muted-foreground print:text-foreground">{label}:</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </header>
      <table className="w-full border-collapse text-[0.75rem]">
        <thead>
          <tr className="text-left">
            <th className={cn(cell, 'text-right')}>{t('inventory.receipt.form.lineNo')}</th>
            <th className={cell}>{t('inventory.sku')}</th>
            <th className={cell}>{t('inventory.product')}</th>
            <th className={cell}>{t('inventory.unit')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.qty')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.issues.print.unitPrice')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.issues.print.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map((line, index) => {
            const text = priceText(line);
            const amount = amountOf(line);
            const bad = text !== '' && amount === null;
            return (
              <tr key={line.id}>
                <td className={cn(cell, 'text-right')}>{index + 1}</td>
                <td className={cn(cell, 'font-mono')}>{line.productSku}</td>
                <td className={cell}>{line.productName}</td>
                <td className={cell}>{line.unitName}</td>
                <td className={cn(cell, 'text-right font-mono')}>{formatQty(line.enteredQty)}</td>
                <td className={cn(cell, 'p-0 text-right')}>
                  <input
                    inputMode="decimal"
                    aria-label={t('inventory.issues.print.priceLabel', {
                      product: line.productName,
                    })}
                    aria-invalid={bad || undefined}
                    value={text}
                    onChange={(event) =>
                      setTyped((current) => ({
                        ...current,
                        [String(line.id)]: event.target.value,
                      }))
                    }
                    className={cn(
                      'h-full w-28 bg-transparent px-1.5 py-1 text-right font-mono outline-none focus:bg-accent touch:min-h-11 print:w-auto',
                      bad && 'text-destructive',
                    )}
                  />
                </td>
                <td className={cn(cell, 'text-right font-mono')}>
                  {amount ? formatMnt(amount.toString()) : ''}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td className={cn(cell, 'text-right')} colSpan={6}>
              {t('inventory.issues.print.total')}
            </td>
            <td className={cn(cell, 'text-right font-mono')}>{formatMnt(total.toString())}</td>
          </tr>
        </tfoot>
      </table>
      <footer className="mt-10 grid grid-cols-3 gap-6">
        {[
          t('inventory.issues.print.issuedBy'),
          t('inventory.receipt.print.receivedBy'),
          t('inventory.issues.print.keeper'),
        ].map((label) => (
          <div key={label} className="flex flex-col gap-1">
            <span>{label}:</span>
            <span className="mt-6 border-b border-foreground" />
            <span className="text-center text-xs">{t('inventory.receipt.print.signature')}</span>
          </div>
        ))}
      </footer>
    </article>
  );
}
