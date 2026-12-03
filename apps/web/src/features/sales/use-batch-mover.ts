import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePrintFormat } from '@/lib/print-format';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { useBatchMutations } from './batches-api';
import { batchPrintPath, openPrint, type SalesStage } from './pipelines-api';

/**
 * Moving a batch (ADR-0280): the request with its key; a CANCEL stage asks the reason first; then
 * the stage's documents of every order moved. A refusal names the order that stopped it.
 */
export function useBatchMover() {
  const { t } = useTranslation();
  const mutations = useBatchMutations();
  const action = useAction();
  const [format] = usePrintFormat();
  const [pending, setPending] = useState<{ id: number; stage: SalesStage } | null>(null);
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(randomUuid);
  const run = (id: number, stage: SalesStage, why?: string) =>
    void action.run(async () => {
      const result = await mutations.move.mutateAsync({ id, key, stageId: stage.id, reason: why });
      setKey(randomUuid());
      setPending(null);
      setReason('');
      toast.success(
        t('sales.batch.moved', { id, count: result.orderIds.length, stage: stage.name }),
      );
      for (const kind of result.print) {
        openPrint(batchPrintPath(kind, result.orderIds, format));
      }
    });
  return {
    pending,
    reason,
    setReason,
    problem: action.problem,
    busy: mutations.move.isPending,
    start(id: number, stage: SalesStage) {
      action.clear();
      if (stage.action === 'CANCEL') setPending({ id, stage });
      else run(id, stage);
    },
    confirm() {
      if (pending) run(pending.id, pending.stage, reason.trim());
    },
    cancel() {
      setPending(null);
      setReason('');
      action.clear();
    },
  };
}

export type BatchMover = ReturnType<typeof useBatchMover>;
