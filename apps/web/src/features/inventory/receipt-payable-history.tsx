import { Decimal } from '@tugeel/shared/money';
import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt } from '@/lib/money';
import type { ReceiptCosting } from './api';

/**
 * «Падааны дүнгийн өөрчлөлт» (owner 2026-12-28, ADR-0424): what the receipt came to at first and
 * after each correction that changed it. The party ledger shows only the last amount, so this is
 * where its corrections are read; a receipt whose amount never changed has no card.
 */
export function ReceiptPayableHistory({ steps }: { steps: ReceiptCosting['payableHistory'] }) {
  const { t } = useTranslation();
  if (steps.length < 2) return null;
  return (
    <Card role="region" aria-labelledby="payable-history-title">
      <CardHeader>
        <CardTitle id="payable-history-title" className="flex items-center gap-2">
          <History className="size-4" aria-hidden />
          {t('inventory.revision.payableTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('inventory.revision.payableHint')}
        </p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.revision.payableAt')}</TableHead>
              <TableHead>{t('inventory.revision.payableBy')}</TableHead>
              <TableHead className="text-right">{t('inventory.revision.payableChange')}</TableHead>
              <TableHead className="text-right">{t('inventory.revision.payableAmount')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {steps.map((step, index) => {
              const before = steps[index - 1];
              const change = before ? new Decimal(step.payable).minus(before.payable) : null;
              return (
                <TableRow key={step.version}>
                  <TableCell className="tabular-nums">
                    {formatUbDateTime(Date.parse(step.at))}
                  </TableCell>
                  <TableCell>{step.byName ?? t('common.none')}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {change === null
                      ? t('inventory.revision.payableFirst')
                      : `${change.gt(0) ? '+' : ''}${formatMnt(change.toFixed(2))}`}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatMnt(step.payable)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
