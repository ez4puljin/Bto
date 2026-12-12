import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCompanyName } from '@/features/company/api';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { cn } from '@/lib/utils';
import { unnumberedTitle } from './next-step';
import { mergePrintedLines } from './supplier-return-print';
import { type SupplierReturnDetail, useSupplierReturn } from './supplier-returns-api';

const MAX_COPIES = 20;
/** The blank form has five rows; a shorter return keeps the rest empty, as on the paper form. */
const FORM_ROWS = 5;

/**
 * A supplier return on paper (`/inventory/supplier-returns/:id/print`, ADR-0328). On A4 it is the
 * standard «НХМаягт БМ3, Зарлагын баримт» (owner 2026-12-12): as many copies as asked, two side by
 * side, the next pair below, an odd one on the left; the same product, unit and price returned
 * from several locations is one line with the quantities summed. On the 80 mm roll it stays the
 * detailed sheet: every line with its location and who entered it.
 */
export function SupplierReturnPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const detail = useSupplierReturn(id);
  const [search, setSearch] = useSearchParams();
  const copies = parseCopies(search.get('copies'));
  const [copiesText, setCopiesText] = useState(String(copies));
  const copiesId = useId();
  const number = detail.data
    ? (detail.data.number ?? unnumberedTitle(t, detail.data.status, detail.data.id))
    : '';
  const setCopies = (value: string) => {
    setCopiesText(value);
    if (!/^\d+$/.test(value) || Number.parseInt(value, 10) < 1) return;
    setSearch(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('copies', String(parseCopies(value)));
        return params;
      },
      { replace: true },
    );
  };
  return (
    <PrintFrame
      ready={detail.data !== undefined}
      error={detail.error}
      title={detail.data ? `${t('inventory.supplierReturns.print.title')} ${number}` : ''}
      autoPrint={false}
      toolbar={
        <div className="flex items-center gap-2">
          <Label htmlFor={copiesId}>{t('inventory.supplierReturns.print.copies')}</Label>
          <Input
            id={copiesId}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_COPIES}
            className="w-20"
            value={copiesText}
            onChange={(event) => setCopies(event.target.value)}
          />
        </div>
      }
    >
      {(narrow) =>
        detail.data ? (
          narrow ? (
            <ReturnSheet detail={detail.data} number={number} />
          ) : (
            <div className="grid grid-cols-2 items-start gap-x-[8mm] gap-y-[8mm]">
              {Array.from({ length: copies }, (_, index) => (
                <Bm3Copy key={index} detail={detail.data} number={number} />
              ))}
            </div>
          )
        ) : null
      }
    </PrintFrame>
  );
}

/** The number of copies from the URL: 2 (the form's own pair) unless a whole number is given. */
function parseCopies(value: string | null): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 2;
  return Math.min(parsed, MAX_COPIES);
}

/** One copy of «НХМаягт БМ3, Зарлагын баримт», half an A4 wide. */
function Bm3Copy({ detail, number }: { detail: SupplierReturnDetail; number: string }) {
  const { t } = useTranslation();
  const companyName = useCompanyName();
  const lines = mergePrintedLines(detail.lines);
  const blanks = Math.max(0, FORM_ROWS - lines.length);
  const date = (
    detail.postedAt ? formatUbDateTime(Date.parse(detail.postedAt)).slice(0, 10) : detail.issuedOn
  ).replaceAll('-', '/');
  const cell = 'border border-foreground/70 px-1 py-1 align-middle';
  const head =
    'border border-foreground/70 bg-muted px-1 py-1 text-center font-normal leading-tight print:bg-transparent';
  const k = 'inventory.supplierReturns.print.bm3';
  const signLine = '......................................../................................/';
  return (
    <article className="flex break-inside-avoid flex-col gap-2 text-[0.68rem] leading-snug">
      <div className="flex justify-between gap-2">
        <span>{t(`${k}.form`)}</span>
        <span className="max-w-[60%] text-[0.62rem]">{t(`${k}.order`)}</span>
      </div>
      <p className="border-b border-foreground pb-0.5">
        <span className="font-semibold">{t(`${k}.organisation`)}:</span> {companyName}
      </p>
      <h1 className="text-center text-sm font-bold">
        {t(`${k}.title`)}
        <span className="ml-1 text-[0.68rem] font-normal">{t(`${k}.number`, { number })}</span>
      </h1>
      {detail.status === 'POSTED' ? null : (
        <p className="text-center font-semibold tracking-widest">
          {t('inventory.issues.print.notPosted')}
        </p>
      )}
      <p>
        <span className="font-semibold">{t(`${k}.date`)}:</span> {date}
      </p>
      <p>
        <span className="font-semibold">{t(`${k}.to`)}:</span> {detail.supplierName}
      </p>
      <p>
        <span className="font-semibold">{t(`${k}.purpose`)}:</span> {detail.note ?? ''}
      </p>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th className={cn(head, 'w-[40%]')}>{t(`${k}.item`)}</th>
            <th className={head}>{t(`${k}.unit`)}</th>
            <th className={head}>{t(`${k}.qty`)}</th>
            <th className={head}>{t(`${k}.unitPrice`)}</th>
            <th className={head}>{t(`${k}.amount`)}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key}>
              <td className={cell}>
                <span className="font-mono">{line.productSku}</span> {line.productName}
              </td>
              <td className={cn(cell, 'text-center')}>{line.unitName}</td>
              <td className={cn(cell, 'text-right font-mono')}>{formatQty(line.qty)}</td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.unitPrice === null ? '' : formatMnt(line.unitPrice)}
              </td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.amount === null ? '' : formatMnt(line.amount)}
              </td>
            </tr>
          ))}
          {Array.from({ length: blanks }, (_, index) => (
            <tr key={`blank-${index}`} className="h-[7mm]">
              <td className={cell} />
              <td className={cell} />
              <td className={cell} />
              <td className={cell} />
              <td className={cell} />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="h-[7mm]">
            <td className={cell}>{t(`${k}.total`)}:</td>
            <td className={cell}>{t(`${k}.cross`)}</td>
            <td className={cell}>{t(`${k}.cross`)}</td>
            <td className={cell}>{t(`${k}.cross`)}</td>
            <td className={cn(cell, 'text-right font-mono font-semibold')}>
              {formatMnt(detail.total)}
            </td>
          </tr>
        </tfoot>
      </table>
      {[t(`${k}.received`), t(`${k}.handedOver`)].map((label) => (
        <div key={label} className="mt-1 flex flex-col">
          <span>{label}:</span>
          <span className="overflow-hidden whitespace-nowrap">{signLine}</span>
        </div>
      ))}
    </article>
  );
}

function ReturnSheet({ detail, number }: { detail: SupplierReturnDetail; number: string }) {
  const { t } = useTranslation();
  const companyName = useCompanyName();
  const rows: [string, string][] = [
    [t('inventory.receipt.print.number'), number],
    [t('inventory.supplierReturns.createdOn'), detail.issuedOn],
    [
      t('inventory.supplierReturns.approvedOn'),
      detail.postedAt ? formatUbDateTime(Date.parse(detail.postedAt)) : t('common.none'),
    ],
    [t('inventory.supplierReturns.supplier'), detail.supplierName],
    [t('inventory.supplierReturns.account'), t('inventory.supplierReturns.accountValue')],
    [t('inventory.supplierReturns.note'), detail.note ?? t('common.none')],
  ];
  const cell = 'border border-foreground/60 px-1.5 py-1';
  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-col gap-2 border-b border-foreground pb-3">
        <p className="font-semibold">{companyName}</p>
        <h1 className="text-center text-lg font-bold">
          {t('inventory.supplierReturns.print.title')}
        </h1>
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
            <th className={cell}>{t('inventory.supplierReturns.location')}</th>
            <th className={cell}>{t('inventory.unit')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.qty')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.supplierReturns.unitPrice')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.supplierReturns.amount')}</th>
            <th className={cell}>{t('inventory.supplierReturns.enteredBy')}</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map((line, index) => (
            <tr key={line.id}>
              <td className={cn(cell, 'text-right')}>{index + 1}</td>
              <td className={cn(cell, 'font-mono')}>{line.productSku}</td>
              <td className={cell}>{line.productName}</td>
              <td className={cell}>{line.warehouseName}</td>
              <td className={cell}>{line.unitName}</td>
              <td className={cn(cell, 'text-right font-mono')}>{formatQty(line.enteredQty)}</td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.unitPrice === null ? '' : formatMnt(line.unitPrice)}
              </td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.amount === null ? '' : formatMnt(line.amount)}
              </td>
              <td className={cell}>{line.createdByName ?? ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td className={cn(cell, 'text-right')} colSpan={7}>
              {t('inventory.supplierReturns.total')}
            </td>
            <td className={cn(cell, 'text-right font-mono')}>{formatMnt(detail.total)}</td>
            <td className={cell} />
          </tr>
        </tfoot>
      </table>
      <footer className="mt-10 grid grid-cols-2 gap-10">
        {[
          t('inventory.supplierReturns.print.handedOver'),
          t('inventory.supplierReturns.print.received'),
        ].map((label) => (
          <div key={label} className="flex flex-col gap-1">
            <span className="font-medium">{label}:</span>
            <span className="mt-6 border-b border-foreground" />
            <span className="text-center text-xs">{t('inventory.receipt.print.signature')}</span>
            <span className="mt-4 border-b border-foreground" />
            <span className="text-center text-xs">{t('inventory.supplierReturns.print.date')}</span>
          </div>
        ))}
      </footer>
    </article>
  );
}
