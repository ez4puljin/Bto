import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { useBatchSheetData } from './batch-sheet-data';
import { BatchSheets } from './batch-sheets';
import { useReportPickListsPrinted } from './pipelines-api';

/** A batch's picking sheets as a page (ADR-0280): one per warehouse, `?warehouseId=` for one. */
export function BatchSheetPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const [search] = useSearchParams();
  const only = Number.parseInt(search.get('warehouseId') ?? '', 10);
  const data = useBatchSheetData(Number.isFinite(id) ? id : null, only > 0 ? only : null);
  const printedAt = Date.now();
  const reportPrinted = useReportPickListsPrinted();
  return (
    <PrintFrame
      ready={data.ready}
      error={data.error}
      title={t('sales.batch.sheet.printTitle', { id })}
      onPrint={() => void reportPrinted(data.orderIds)}
    >
      {(narrow) => <BatchSheets data={data} narrow={narrow} printedAt={printedAt} />}
    </PrintFrame>
  );
}
