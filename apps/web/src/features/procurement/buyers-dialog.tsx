import { ArrowRight, UserMinus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type ProcurementBuyer,
  useBuyerMutations,
  useOrdererCandidates,
  useProcurementBuyers,
} from './api';

/**
 * «Захиалагч ажилтан» (ADR-0308): the staff who order from suppliers, the only names a supplier's
 * orderer is chosen from once the list has anyone. «Шилжүүлэх» gives every supplier of a leaving
 * orderer to another staff member at once; the new one joins the list, the old one leaves it.
 * A manager's dialog, opened from the order page.
 */
export function BuyersDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const buyers = useProcurementBuyers();
  const everyone = useOrdererCandidates(true, true);
  const mutations = useBuyerMutations();
  const action = useAction();
  const [adding, setAdding] = useState('');
  const [leaving, setLeaving] = useState<ProcurementBuyer | null>(null);
  const [heir, setHeir] = useState('');

  const listed = new Set((buyers.data ?? []).map((buyer) => buyer.userId));
  const addable = (everyone.data ?? []).filter((person) => !listed.has(person.id));
  const heirs = (everyone.data ?? []).filter((person) => person.id !== leaving?.userId);
  const busy =
    mutations.add.isPending || mutations.remove.isPending || mutations.handover.isPending;

  const add = () => {
    const userId = Number.parseInt(adding, 10);
    if (!Number.isInteger(userId)) return;
    void action.run(async () => {
      await mutations.add.mutateAsync(userId);
      setAdding('');
    });
  };
  const remove = (buyer: ProcurementBuyer) =>
    void action.run(async () => {
      await mutations.remove.mutateAsync(buyer.userId);
      toast.success(t('procurement.buyers.removed', { name: buyer.fullName }));
    });
  const handover = () => {
    const toUserId = Number.parseInt(heir, 10);
    if (!leaving || !Number.isInteger(toUserId)) return;
    const name = heirs.find((person) => person.id === toUserId)?.fullName ?? '';
    void action.run(async () => {
      const result = await mutations.handover.mutateAsync({
        key: randomUuid(),
        fromUserId: leaving.userId,
        toUserId,
      });
      toast.success(
        t('procurement.buyers.handedOver', {
          from: leaving.fullName,
          to: name,
          count: result.moved,
        }),
      );
      setLeaving(null);
      setHeir('');
    });
  };

  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('procurement.buyers.title')}</DialogTitle>
        <DialogDescription>{t('procurement.buyers.hint')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={action.problem} />

      {leaving ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-sm">
            {t('procurement.buyers.handoverText', {
              name: leaving.fullName,
              count: leaving.supplierCount,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{leaving.fullName}</span>
            <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
            <NativeSelect
              aria-label={t('procurement.buyers.heir')}
              className="min-w-48 flex-1"
              value={heir}
              onChange={(event) => setHeir(event.target.value)}
            >
              <option value="">{t('procurement.buyers.chooseHeir')}</option>
              {heirs.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.fullName}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLeaving(null)} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={handover}
              disabled={heir === ''}
              pending={mutations.handover.isPending}
            >
              {t('procurement.buyers.handoverConfirm', { count: leaving.supplierCount })}
            </Button>
          </div>
        </div>
      ) : null}

      {buyers.isLoading ? (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : (buyers.data ?? []).length === 0 ? (
        <EmptyState title={t('procurement.buyers.empty')} />
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {(buyers.data ?? []).map((buyer) => (
            <li key={buyer.userId} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{buyer.fullName}</span>
              {!buyer.canOrder ? (
                <Badge variant="warning">{t('procurement.buyers.noRight')}</Badge>
              ) : null}
              <span className="font-mono text-[0.8125rem] text-muted-foreground">
                {t('procurement.buyers.suppliers', { count: buyer.supplierCount })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || buyer.supplierCount === 0}
                onClick={() => {
                  action.clear();
                  setHeir('');
                  setLeaving(buyer);
                }}
              >
                <ArrowRight aria-hidden />
                {t('procurement.buyers.handover')}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('procurement.buyers.remove', { name: buyer.fullName })}
                disabled={busy}
                onClick={() => remove(buyer)}
              >
                <UserMinus aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label={t('procurement.buyers.add')}
          className="min-w-48 flex-1"
          value={adding}
          onChange={(event) => setAdding(event.target.value)}
        >
          <option value="">{t('procurement.buyers.choosePerson')}</option>
          {addable.map((person) => (
            <option key={person.id} value={person.id}>
              {person.fullName}
            </option>
          ))}
        </NativeSelect>
        <Button onClick={add} disabled={adding === ''} pending={mutations.add.isPending}>
          <UserPlus aria-hidden />
          {t('procurement.buyers.add')}
        </Button>
      </div>
      <p className="text-[0.8125rem] text-muted-foreground">
        {t('procurement.buyers.count', { count: listed.size })}
      </p>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t('common.close')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
