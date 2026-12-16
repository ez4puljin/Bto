import { useTranslation } from 'react-i18next';
import { ProblemAlert } from '@/components/problem-alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useCreditNote } from './api';
import { FactChips, PanelSection, RecordSheet } from './panel';

/**
 * «Буцаалт» of a customer's statement, opened over it (ADR-0364): the goods that came back with
 * their money, the sale they came back from and the document that took them (a till's return or
 * a «Супермаркетын буцаалт» number, kept as the credit note's reason).
 */
export function CreditNotePanel({
  creditNoteId,
  onClose,
}: {
  creditNoteId: number | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const note = useCreditNote(creditNoteId);
  const detail = note.data;
  return (
    <RecordSheet
      open={creditNoteId !== null}
      onClose={onClose}
      title={detail ? t('finance.creditNote.panelTitle', { number: detail.number }) : ''}
      description={detail ? `${detail.customerName} · ${detail.customerCode}` : ''}
    >
      <ProblemAlert problem={problemFromError(note.error)} onRetry={note.refetch} />
      {detail ? (
        <>
          <FactChips
            facts={[
              { label: t('finance.fields.date'), value: detail.noteDate },
              { label: t('finance.creditNote.source'), value: detail.reason },
              { label: t('finance.creditNote.invoice'), value: detail.invoiceNumber },
              { label: t('finance.creditNote.total'), value: formatTugrik(detail.total) },
            ]}
          />
          <PanelSection title={t('finance.creditNote.lines')}>
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('finance.fields.product')}</TableHead>
                    <TableHead className="text-right">{t('finance.fields.qty')}</TableHead>
                    <TableHead>{t('finance.fields.unit')}</TableHead>
                    <TableHead className="text-right">{t('finance.fields.unitPrice')}</TableHead>
                    <TableHead className="text-right">{t('finance.fields.total')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>
                        <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                        {line.productName}
                      </TableCell>
                      <TableCell className="text-right font-mono">{formatQty(line.qty)}</TableCell>
                      <TableCell>{line.uomName}</TableCell>
                      <TableCell className="text-right font-mono">
                        {formatTugrik(line.unitPrice)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatTugrik(line.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </PanelSection>
        </>
      ) : null}
    </RecordSheet>
  );
}
