import { useParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { EbarimtReceiptPrint } from '@/features/finance/ebarimt-receipt-print-page';
import { unwrap } from '@/lib/problem';

/**
 * The new VAT receipt of an office return (`/pos/office-returns/:id/receipt/print`, ADR-0417), on
 * the sheet of the wholesale receipts: the floor organiser prints it with the returns' right alone.
 */
export function OfficeReturnReceiptPrintPage() {
  const api = useApiClient();
  const id = Number.parseInt(useParams().id ?? '', 10);
  return (
    <EbarimtReceiptPrint
      queryKey={['pos-office-returns', 'receipt-print', id]}
      enabled={id > 0}
      ask={async () =>
        unwrap(
          await api.POST('/api/v1/pos/office-returns/{id}/receipt/print', {
            params: { path: { id } },
          }),
        )
      }
    />
  );
}
