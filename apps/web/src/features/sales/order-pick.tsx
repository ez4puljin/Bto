import { Decimal } from '@tugeel/shared/money';
import { PackageX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BINS_SOON } from '@/lib/features';
import { formatQty } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import type { SalesOrder, SalesOrderLine } from './api';
import { PickStatusBadge } from './order-badges';
import type { PickDrafts } from './pick-drafts';
import { PICK_TONES } from './pick-tones';
import { type PickPart, usePickers, useSalesMutations } from './pipelines-api';
import { usePickerSelf } from './use-picker-self';

/** Enter goes down to the next line's count, and from the last one to «Батлах» (ADR-0404). */
function toNextCount(field: HTMLElement) {
  const part = field.closest('[data-slot=list-card]');
  const counts = [...(part?.querySelectorAll<HTMLElement>('[data-pick-count]') ?? [])];
  const next = counts[counts.indexOf(field) + 1];
  if (next) next.focus();
  // Always in view (the part's header sticks): the lines stay where they are.
  else part?.querySelector<HTMLElement>('[data-pick-confirm]')?.focus({ preventScroll: true });
}

/** The picked count and shelf of one line, typed by the keeper confirming that warehouse's part. */
export function PickDraftCell({ line, drafts }: { line: SalesOrderLine; drafts: PickDrafts }) {
  const { t } = useTranslation();
  const draft = drafts.drafts[line.id];
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <Input
          data-pick-count
          aria-label={`${t('sales.pick.qty')}: ${line.productName}`}
          inputMode="decimal"
          className="w-20 text-right font-mono"
          value={draft?.qty ?? ''}
          onChange={(event) => drafts.set(line.id, { qty: event.target.value })}
          // The count stands filled in: what is typed takes its place.
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            toNextCount(event.currentTarget);
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label={`${t('sales.pick.outOfStock')}: ${line.productName}`}
          title={t('sales.pick.outOfStock')}
          onClick={() => drafts.set(line.id, { qty: '0' })}
        >
          <PackageX />
        </Button>
      </div>
      <PickDiff line={line} picked={draft?.qty ?? ''} />
      {BINS_SOON ? null : (
        <NativeSelect
          aria-label={`${t('sales.pick.bin')}: ${line.productName}`}
          value={draft?.binId ?? ''}
          onChange={(event) => drafts.set(line.id, { binId: event.target.value })}
        >
          <option value="">{t('sales.pick.chooseBin')}</option>
          {drafts.binsOf(line.id).map((bin) => (
            <option key={bin.id} value={bin.id}>
              {t('sales.pick.binOption', { code: bin.code, onHand: formatQty(bin.onHand) })}
            </option>
          ))}
        </NativeSelect>
      )}
    </div>
  );
}

/**
 * How the picked count differs from the ordered one, under the count (owner 2026-12-08: the
 * ordered quantity never changes, the picked one does, and the change shows beneath it).
 */
export function PickDiff({ line, picked }: { line: SalesOrderLine; picked: string | null }) {
  const { t } = useTranslation();
  let diff: Decimal;
  try {
    if (picked === null || picked.trim() === '') return null;
    diff = new Decimal(picked.trim()).minus(line.qtyBase);
  } catch {
    return null;
  }
  if (diff.isZero()) return null;
  const values = { qty: formatQty(diff.abs().toFixed()), unit: line.baseUnitName };
  return diff.gt(0) ? (
    <div className="text-xs font-medium text-warning">{t('sales.pick.diffMore', values)}</div>
  ) : (
    <div className="text-xs font-medium text-destructive">{t('sales.pick.diffLess', values)}</div>
  );
}

/**
 * A warehouse's part as the products table heads its lines (ADR-0126 #2, the owner's one tab):
 * its tone and status, the picker, and the actions — a keeper takes it, a lead hands it over or
 * opens it again, the picker confirms the counts typed in the rows below. A keeper confirms their
 * own warehouse's part without taking it first (ADR-0404).
 */
export function PartGroupHeader({
  order,
  part,
  drafts,
  canPick,
}: {
  order: SalesOrder;
  part: PickPart;
  /** The drafts when the signed-in user confirms this part; null otherwise. */
  drafts: PickDrafts | null;
  canPick: boolean;
}) {
  const { t } = useTranslation();
  const self = usePickerSelf();
  const mutations = useSalesMutations();
  const action = useAction();
  const [assigning, setAssigning] = useState(false);
  const [key, setKey] = useState(randomUuid);
  const lines = order.lines.filter((line) => line.warehouseId === part.warehouseId);
  const canTake = canPick && part.status === 'OPEN' && self.writes(part.warehouseId);
  const missing = BINS_SOON ? 0 : lines.filter((line) => !drafts?.drafts[line.id]?.binId).length;
  const tone = PICK_TONES[part.status];
  const sending = mutations.takePart.isPending || mutations.pickPart.isPending;
  const run = (work: () => Promise<unknown>, done: string) =>
    void action.run(async () => {
      await work();
      toast.success(done);
    });
  // More than ordered is picked as it is (owner 2026-12-07, 2026-12-08): the ordered quantity
  // stays, the difference shows under the count and the sale bills what was picked.
  const confirm = () => {
    const place = { orderId: order.id, warehouseId: part.warehouseId };
    const counts = lines.map((line) => ({
      lineId: line.id,
      qty: drafts?.drafts[line.id]?.qty.trim() || '0',
      // 0: no shelf (a product with no stock has none); the server needs one only for a count.
      binId: Number.parseInt(drafts?.drafts[line.id]?.binId ?? '', 10) || 0,
    }));
    run(async () => {
      // Nobody's part becomes theirs first, as the server asks: the order says who prepared it.
      if (part.status === 'OPEN') await mutations.takePart.mutateAsync(place);
      await mutations.pickPart.mutateAsync({ ...place, key, lines: counts });
      // The next confirmation (after a reopen) is a new request.
      setKey(randomUuid());
    }, t('sales.pick.done'));
  };
  return (
    // Stays over its lines while they scroll: «Батлах» is in reach from the last of forty. The
    // offset is the panel's own padding, as at its foot.
    <div className="sticky -top-5 z-10 bg-card" data-part={part.status}>
      <div className={cn('border-b border-border px-4 py-2', tone.row)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={cn('size-2.5 shrink-0 rounded-full', tone.dot)} aria-hidden />
            <h3 className="text-sm font-semibold">{part.warehouseName}</h3>
            <PickStatusBadge part={part} />
            <span className="text-[0.8125rem] text-muted-foreground">
              {t('sales.pick.lineCount', { count: lines.length })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canTake ? (
              <Button
                type="button"
                size="sm"
                // «Батлах» beside it does both.
                variant={drafts === null ? 'default' : 'outline'}
                disabled={sending}
                onClick={() =>
                  run(
                    () =>
                      mutations.takePart.mutateAsync({
                        orderId: order.id,
                        warehouseId: part.warehouseId,
                      }),
                    t('sales.pick.taken'),
                  )
                }
              >
                {t('sales.pick.take')}
              </Button>
            ) : null}
            {self.lead && part.status !== 'DONE' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setAssigning((open) => !open)}
              >
                {t('sales.pick.assign')}
              </Button>
            ) : null}
            {self.lead && part.status === 'DONE' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutations.reopenPart.isPending}
                onClick={() =>
                  run(
                    () =>
                      mutations.reopenPart.mutateAsync({
                        orderId: order.id,
                        warehouseId: part.warehouseId,
                      }),
                    t('sales.pick.reopened'),
                  )
                }
              >
                {t('sales.pick.reopen')}
              </Button>
            ) : null}
            {drafts !== null ? (
              <Button
                type="button"
                size="sm"
                data-pick-confirm
                disabled={!drafts.ready || missing > 0 || sending}
                onClick={confirm}
              >
                {t('sales.pick.confirm')}
              </Button>
            ) : null}
          </div>
        </div>
        {assigning ? (
          <AssignRow
            part={part}
            onAssign={(userId) =>
              run(async () => {
                await mutations.assignPart.mutateAsync({
                  orderId: order.id,
                  warehouseId: part.warehouseId,
                  userId,
                });
                setAssigning(false);
              }, t('sales.pick.assigned'))
            }
          />
        ) : null}
        {drafts?.ready && missing > 0 ? (
          <p className="mt-1 text-[0.8125rem] text-warning">
            {t('sales.pick.missingBins', { count: missing })}
          </p>
        ) : null}
        <ProblemAlert problem={action.problem} />
      </div>
    </div>
  );
}

function AssignRow({ part, onAssign }: { part: PickPart; onAssign: (userId: number) => void }) {
  const { t } = useTranslation();
  const pickers = usePickers(part.warehouseId);
  const [userId, setUserId] = useState('');
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <NativeSelect
        aria-label={`${t('sales.pick.assignTo')}: ${part.warehouseName}`}
        className="w-64"
        value={userId}
        onChange={(event) => setUserId(event.target.value)}
      >
        <option value="">{t('sales.pick.choosePicker')}</option>
        {(pickers.data ?? []).map((user) => (
          <option key={user.id} value={user.id}>
            {user.fullName}
          </option>
        ))}
      </NativeSelect>
      <Button
        type="button"
        size="sm"
        disabled={!userId}
        onClick={() => onAssign(Number.parseInt(userId, 10))}
      >
        {t('sales.pick.assignConfirm')}
      </Button>
    </div>
  );
}
