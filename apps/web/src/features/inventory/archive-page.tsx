import { Archive, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState, ListCard, SkeletonRows } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useDeleteConfirm } from '@/lib/use-delete-confirm';
import { type ArchivedDocument, useArchive, useInventoryMutations } from './api';

const COLUMNS = 8;

/**
 * «Архив» (ADR-0362): the documents deleted from their ledgers. Each has already left the stock and
 * the books; deleting it here removes what is kept of it for good.
 */
export function ArchivePage() {
  const { t } = useTranslation();
  const archive = useArchive();
  const { deleteArchived } = useInventoryMutations();
  const confirm = useDeleteConfirm<ArchivedDocument>(async (id) => {
    await deleteArchived.mutateAsync(id);
    toast.success(t('inventory.archive.deleted'));
  });
  const rows = archive.data ?? [];
  return (
    <>
      <PageHeader title={t('inventory.archive.title')} description={t('inventory.archive.hint')} />
      {archive.isError ? <ProblemAlert problem={problemFromError(archive.error)} /> : null}
      <ListCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.archive.kind')}</TableHead>
              <TableHead>{t('inventory.archive.number')}</TableHead>
              <TableHead>{t('inventory.archive.date')}</TableHead>
              <TableHead>{t('inventory.archive.party')}</TableHead>
              <TableHead className="text-right">{t('inventory.archive.amount')}</TableHead>
              <TableHead>{t('inventory.archive.reason')}</TableHead>
              <TableHead>{t('inventory.archive.by')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {archive.isPending ? <SkeletonRows columns={COLUMNS} /> : null}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  {t(`inventory.archive.kinds.${row.kind}`, { defaultValue: row.kind })}
                </TableCell>
                <TableCell className="font-medium">{row.number ?? '—'}</TableCell>
                <TableCell>{row.docDate ?? '—'}</TableCell>
                <TableCell>{row.party ?? '—'}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.amount === null ? '—' : formatTugrik(row.amount)}
                </TableCell>
                <TableCell>{row.reason}</TableCell>
                <TableCell>
                  {row.archivedBy ?? '—'}
                  <span className="block text-xs text-muted-foreground">
                    {formatUbDateTime(Date.parse(row.archivedAt))}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('inventory.archive.remove', { number: row.number ?? row.id })}
                    onClick={() => confirm.ask(row)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!archive.isPending && rows.length === 0 ? (
          <EmptyState icon={Archive} title={t('inventory.archive.empty')} />
        ) : null}
      </ListCard>
      <ConfirmDialog
        open={confirm.target !== null}
        title={t('inventory.archive.confirmTitle', {
          number: confirm.target?.number ?? confirm.target?.id ?? '',
        })}
        description={t('inventory.archive.confirmHint')}
        confirmLabel={t('inventory.archive.confirm')}
        pending={confirm.pending}
        problem={confirm.problem}
        onConfirm={confirm.confirm}
        onClose={confirm.close}
      />
    </>
  );
}
