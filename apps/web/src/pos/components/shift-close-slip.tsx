import { Decimal } from '@tugeel/shared/money';
import { denominationTotal, handoverAmount } from '@tugeel/shared/pos';
import dayjs from 'dayjs';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BUSINESS_TZ } from '@/lib/dayjs';
import { formatCount, formatMnt } from '@/lib/money';
import { type ShiftClosePrint, transfersOf } from '../shift-close';

const timeOf = (iso: string) => dayjs(iso).tz(BUSINESS_TZ).format('YYYY-MM-DD HH:mm');

function Row(props: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div
      className={
        props.strong ? 'flex justify-between gap-2 font-semibold' : 'flex justify-between gap-2'
      }
    >
      <span className="min-w-0">{props.label}</span>
      <span className="shrink-0 text-right">{props.value}</span>
    </div>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-0.5 border-t border-dashed border-input pt-2">
      <p className="font-semibold">{props.title}</p>
      {props.children}
    </section>
  );
}

/**
 * The shift's closing slip on the 80 mm paper (owner 2026-12-04): the till, the shift and the
 * cashier; the sales with their count and the credit sales' count; every payment type's money;
 * the cash expected, counted by banknote, kept and handed over; the transfers to hand on with the
 * account and the description; and the lines for both signatures.
 */
export function ShiftCloseSlip({ data, printedAt }: { data: ShiftClosePrint; printedAt: string }) {
  const { t } = useTranslation();
  const { summary } = data;
  const notes = data.counts.filter((row) => row.count > 0);
  const transfers = transfersOf(data);
  const money = (value: string | null | undefined) => formatMnt(value ?? '0');
  return (
    <article
      aria-label={t('posKiosk.shiftClose.slip.label')}
      className="w-full space-y-2 bg-background px-1 py-2 font-mono text-[0.6875rem] leading-relaxed text-foreground"
    >
      <header className="space-y-0.5 pb-1 text-center">
        <p className="font-sans text-[0.9375rem] font-semibold">
          {t('posKiosk.shiftClose.slip.title')}
        </p>
        <p>{t('posKiosk.shiftClose.slip.till', { till: data.tillName })}</p>
        <p>{t('posKiosk.shiftClose.slip.shift', { number: summary.number })}</p>
        <p>{t('posKiosk.shiftClose.slip.cashier', { name: summary.cashierName })}</p>
        <p>{t('posKiosk.shiftClose.slip.opened', { time: timeOf(summary.openedAt) })}</p>
        {summary.closedAt ? (
          <p>{t('posKiosk.shiftClose.slip.closed', { time: timeOf(summary.closedAt) })}</p>
        ) : null}
        <p>{t('posKiosk.shiftClose.slip.printed', { time: timeOf(printedAt) })}</p>
      </header>
      <Section title={t('posKiosk.shiftClose.slip.sales')}>
        <Row
          label={t('posKiosk.shiftClose.slip.salesCount')}
          value={t('posKiosk.shiftClose.slip.count', { count: summary.salesCount })}
        />
        <Row
          label={t('posKiosk.shiftClose.slip.creditCount')}
          value={t('posKiosk.shiftClose.slip.count', { count: summary.creditCount ?? 0 })}
        />
        <Row label={t('posKiosk.shiftClose.slip.creditSales')} value={money(summary.creditSales)} />
        <Row strong label={t('posKiosk.shiftClose.slip.total')} value={money(summary.total)} />
        <Row label={t('posKiosk.shiftClose.slip.vat')} value={money(summary.vatTotal)} />
        {summary.returnsCount ? (
          <Row
            label={t('posKiosk.shiftClose.slip.returns', { count: summary.returnsCount })}
            value={`-${money(summary.cashRefunds)}`}
          />
        ) : null}
      </Section>
      {summary.payments?.length ? (
        <Section title={t('posKiosk.shiftClose.slip.payments')}>
          {summary.payments.map((payment) => (
            <Row
              key={`${payment.paymentTypeId ?? payment.kind}:${payment.name}`}
              label={payment.name}
              value={money(payment.net)}
            />
          ))}
        </Section>
      ) : null}
      <Section title={t('posKiosk.shiftClose.slip.cash')}>
        <Row label={t('pos.fields.openingFloat')} value={money(summary.openingFloat)} />
        <Row label={t('pos.fields.expectedCash')} value={money(summary.expectedCash)} />
        {summary.countedCash !== null ? (
          <Row label={t('pos.fields.countedCash')} value={money(summary.countedCash)} />
        ) : null}
        {summary.variance !== null ? (
          <Row label={t('posKiosk.shiftClose.slip.variance')} value={money(summary.variance)} />
        ) : null}
        {summary.floatKept !== null ? (
          <Row label={t('pos.fields.floatKept')} value={money(summary.floatKept)} />
        ) : null}
        {summary.countedCash !== null && summary.floatKept !== null ? (
          <Row
            strong
            label={t('posKiosk.z.handover')}
            value={money(handoverAmount(summary.countedCash, summary.floatKept).toFixed(2))}
          />
        ) : null}
      </Section>
      {notes.length ? (
        <Section title={t('posKiosk.shiftClose.slip.notes')}>
          {notes.map((row) => (
            <Row
              key={row.note}
              label={t('posKiosk.shiftClose.slip.note', {
                note: formatCount(row.note),
                count: row.count,
              })}
              value={money(new Decimal(row.note).times(row.count).toFixed(2))}
            />
          ))}
          <Row
            strong
            label={t('posKiosk.shiftClose.slip.notesTotal')}
            value={money(denominationTotal(notes).toFixed(2))}
          />
        </Section>
      ) : null}
      {transfers.length ? (
        <Section title={t('posKiosk.shiftClose.slip.transfers')}>
          {transfers.map((transfer) => (
            <div key={transfer.name} className="pb-1">
              <p className="font-semibold">
                {t('posKiosk.shiftClose.slip.transfer', {
                  name: transfer.name,
                  amount: money(transfer.amount),
                })}
              </p>
              {transfer.handover ? (
                <>
                  <p>
                    {t('posKiosk.shiftClose.slip.transferTo', {
                      bank: transfer.handover.bank,
                      account: transfer.handover.account,
                    })}
                  </p>
                  {transfer.handover.holder ? (
                    <p>
                      {t('posKiosk.shiftClose.slip.transferHolder', {
                        holder: transfer.handover.holder,
                      })}
                    </p>
                  ) : null}
                  <p>
                    {t('posKiosk.shiftClose.slip.transferReference', {
                      reference: transfer.reference,
                    })}
                  </p>
                </>
              ) : null}
            </div>
          ))}
        </Section>
      ) : null}
      {data.note ? (
        <p className="border-t border-dashed border-input pt-2">
          {t('posKiosk.shiftClose.slip.remark', { note: data.note })}
        </p>
      ) : null}
      <footer className="space-y-4 border-t border-dashed border-input pt-3">
        <div>
          <p>{t('posKiosk.shiftClose.slip.handedBy', { name: summary.cashierName })}</p>
          <p>{t('posKiosk.shiftClose.slip.sign')}</p>
        </div>
        <div>
          <p>{t('posKiosk.shiftClose.slip.receivedBy')}</p>
          <p>{t('posKiosk.shiftClose.slip.sign')}</p>
        </div>
      </footer>
    </article>
  );
}
