import { Archive, ArchiveRestore } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type PurchaseOrderDetail, usePurchaseOrderMutations } from './api';

/**
 * «Архивлах» / «Архиваас гаргах» on an order (ADR-0118 #7; owner 2026-12-17: any order). Both ask
 * first in a small dialog, which also shows a refusal; archiving says that the order leaves the
 * list and stops counting as ordered. Shown to managers only (the caller checks the right).
 */
export function ArchiveOrderButton({ detail }: { detail: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  const mutations = usePurchaseOrderMutations();
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const archived = detail.archivedAt !== null;
  if (!archived && !detail.canArchive) return null;

  const confirm = () =>
    void action
      .run(async () => {
        await mutations.archive.mutateAsync({
          key: randomUuid(),
          id: detail.id,
          archived: !archived,
        });
        toast.success(
          t(archived ? 'procurement.detail.unarchived' : 'procurement.detail.archivedDone'),
        );
      })
      .then((done) => done && setAsking(false));

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          action.clear();
          setAsking(true);
        }}
      >
        {archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
        {t(archived ? 'procurement.detail.unarchive' : 'procurement.detail.archive')}
      </Button>
      <ConfirmDialog
        open={asking}
        variant="default"
        title={t(
          archived ? 'procurement.detail.unarchiveTitle' : 'procurement.detail.archiveTitle',
          { number: detail.number },
        )}
        description={
          archived
            ? t('procurement.detail.unarchiveDescription')
            : t('procurement.detail.archiveDescription')
        }
        confirmLabel={t(archived ? 'procurement.detail.unarchive' : 'procurement.detail.archive')}
        pending={mutations.archive.isPending}
        problem={action.problem}
        onConfirm={confirm}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
