import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import type { TransferCorrectionHistory } from './transfer-corrections-api';

/** Who corrected what and why, newest first. */
export function CorrectionHistoryList(props: {
  rows: readonly TransferCorrectionHistory[];
  /** Calls the correction's order into the window (the latest corrections' list). */
  onOpen?: (number: string) => void;
}) {
  const { t } = useTranslation();
  const { onOpen } = props;
  return (
    <ul className="flex flex-col gap-3">
      {props.rows.map((row) => (
        <li
          key={row.id}
          className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-mono font-semibold">{row.transferNumber}</span>
            {row.returnNumber !== null ? (
              <Badge variant="warning" className="font-mono">
                {t('transferCorrections.returnDoc', { number: row.returnNumber })}
              </Badge>
            ) : null}
            {row.extraNumber !== null ? (
              <Badge variant="success" className="font-mono">
                {t('transferCorrections.extraDoc', { number: row.extraNumber })}
              </Badge>
            ) : null}
            <span className="grow" />
            <span className="text-[0.8125rem] text-muted-foreground">
              {[formatUbMinute(row.createdAt), row.createdByName].filter(Boolean).join(' · ')}
            </span>
            {onOpen && row.orderNumber !== null ? (
              <Button variant="outline" size="sm" onClick={() => onOpen(row.orderNumber ?? '')}>
                <Search />
                {row.orderNumber}
              </Button>
            ) : null}
          </div>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{row.note}</p>
          <ul className="flex flex-col gap-1 text-sm">
            {row.lines.map((line) => (
              <li key={line.productId} className="flex flex-wrap items-baseline gap-x-2">
                <span>{line.name}</span>
                <span className="font-mono text-xs text-muted-foreground">{line.sku}</span>
                <span className="grow" />
                <span className="font-mono whitespace-nowrap">
                  {t('transferCorrections.change', {
                    before: formatQty(line.qtyBefore),
                    after: formatQty(line.qtyAfter),
                    unit: line.unitName,
                  })}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
