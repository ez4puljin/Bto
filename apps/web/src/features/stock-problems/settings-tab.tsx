import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ListCard, ListTable, SkeletonRows } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { problemFromError } from '@/lib/problem';
import { type StockProblemSettings, useStockProblemSettings } from './api';
import { SettingsDialog } from './problem-dialogs';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'warehouse', kind: 'text', weight: 1 },
  { key: 'customer', kind: 'text', weight: 1 },
  { key: 'expenseType', kind: 'text', weight: 1 },
  { key: 'actions', kind: 'actions', actions: 1 },
];

/**
 * «Тохиргоо»: every warehouse in one table with the customer and the account its shortages are
 * written to (ADR-0230); «Засах» changes one row, and may copy it to every other warehouse.
 */
export function SettingsTab(props: { canManage: boolean }) {
  const { t } = useTranslation();
  const settings = useStockProblemSettings();
  const rows = settings.data ?? [];
  const [editing, setEditing] = useState<StockProblemSettings | null>(null);
  const notSet = <span className="text-warning">{t('stockProblems.page.zero.notSet')}</span>;
  return (
    <>
      <p className="text-sm text-muted-foreground">{t('stockProblems.page.settingsDialog.text')}</p>
      <ProblemAlert problem={problemFromError(settings.error)} onRetry={settings.refetch} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('stockProblems.page.settingsDialog.warehouse')}</TableHead>
              <TableHead>{t('stockProblems.page.settingsDialog.customer')}</TableHead>
              <TableHead>{t('stockProblems.page.settingsDialog.expenseType')}</TableHead>
              <TableHead>
                <span className="sr-only">{t('stockProblems.page.columns.actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.isPending ? <SkeletonRows columns={4} /> : null}
            {rows.map((row) => (
              <TableRow key={row.warehouseId}>
                <TableCell className="font-medium">{row.warehouseName}</TableCell>
                <TableCell>{row.customerName ?? notSet}</TableCell>
                <TableCell>{row.expenseTypeName ?? notSet}</TableCell>
                <TableCell className="text-right">
                  {props.canManage ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('stockProblems.page.settingsDialog.edit', {
                        name: row.warehouseName,
                      })}
                      onClick={() => setEditing(row)}
                    >
                      <Pencil />
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!settings.isPending && rows.length === 0 ? (
          <EmptyState title={t('stockProblems.page.noWarehouses')} />
        ) : null}
      </ListCard>
      {props.canManage ? (
        <Dialog open={editing !== null} onOpenChange={(open) => (open ? null : setEditing(null))}>
          {editing ? (
            <SettingsDialog
              key={editing.warehouseId}
              setting={editing}
              others={rows.filter((row) => row.warehouseId !== editing.warehouseId)}
              onDone={() => setEditing(null)}
            />
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
