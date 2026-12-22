import { type RosterShift, type SwapStatus, WORKFORCE_LIMITS } from '@tugeel/shared/hr';
import { ArrowLeftRight, ArrowRight, Check, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/form';
import { EmptyState, SegmentedControl } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type HrShiftSwap, useRosterMutations, useTeamSwaps } from './roster-api';
import { faceOf, useDayName, useFaceText } from './roster-helpers';

const SHOWN = ['OPEN', 'ALL'] as const;
const STATUS_VARIANT = {
  PENDING_PEER: 'outline',
  PENDING_MANAGER: 'warning',
  APPROVED: 'success',
  REJECTED: 'destructive',
  CANCELLED: 'outline',
} as const satisfies Record<SwapStatus, string>;

/** «Ээлж солих хүсэлт»: what the people one leads agreed between them, to approve or refuse. */
export function TeamSwapsDialog(props: { shifts: readonly RosterShift[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState<(typeof SHOWN)[number]>('OPEN');
  const swaps = useTeamSwaps(shown === 'OPEN');
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="lg" guard={false}>
        <DialogHeader>
          <DialogTitle>{t('hr.swaps.title')}</DialogTitle>
          <DialogDescription>{t('hr.swaps.description')}</DialogDescription>
        </DialogHeader>
        <SegmentedControl
          name={t('hr.swaps.shown')}
          options={SHOWN}
          value={shown}
          label={(value) => t(`hr.swaps.filters.${value}`)}
          onChange={setShown}
        />
        <ProblemAlert problem={problemFromError(swaps.error)} onRetry={swaps.refetch} />
        {swaps.data?.length === 0 ? (
          <EmptyState icon={ArrowLeftRight} title={t(`hr.swaps.empty.${shown}`)} />
        ) : (
          <ul className="flex flex-col divide-y">
            {(swaps.data ?? []).map((swap) => (
              <li key={swap.id} className="py-3 first:pt-0 last:pb-0">
                <SwapRow swap={swap} shifts={props.shifts} />
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SwapRow(props: { swap: HrShiftSwap; shifts: readonly RosterShift[] }) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const faceText = useFaceText(props.shifts);
  const mutations = useRosterMutations();
  const action = useAction();
  const [refusing, setRefusing] = useState(false);
  const [note, setNote] = useState('');
  const { swap } = props;
  const decide = async (approve: boolean) => {
    const ok = await action.run(() =>
      mutations.decideSwap.mutateAsync({
        id: swap.id,
        approve,
        note: approve ? null : note.trim() || null,
      }),
    );
    if (ok) toast.success(t(approve ? 'hr.swaps.approved' : 'hr.swaps.rejected'));
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">
          {t('hr.swaps.pair', { name: swap.fullName, peer: swap.peerName })}
        </span>
        <Badge variant={STATUS_VARIANT[swap.status]}>{t(`hr.swaps.statuses.${swap.status}`)}</Badge>
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          {formatUbMinute(swap.createdAt)}
        </span>
      </div>
      {swap.days.length === 0 ? (
        <p className="font-mono text-sm">
          {[swap.onDate, swap.peerDate].flatMap((date) => (date ? [dayName(date)] : [])).join(', ')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm">
          {swap.days.map((day) => {
            const own = faceText(faceOf(day.own, undefined));
            const peer = faceText(faceOf(day.peer, undefined));
            return (
              <li key={day.date} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="w-16 font-mono">{dayName(day.date)}</span>
                {(
                  [
                    [swap.fullName, own, peer],
                    [swap.peerName, peer, own],
                  ] as const
                ).map(([name, before, after]) => (
                  <span key={name} className="inline-flex items-center gap-1.5">
                    <span className="text-muted-foreground">{name}</span>
                    {before}
                    <ArrowRight aria-label={t('hr.swaps.becomes')} className="size-3.5" />
                    <span className="font-medium">{after}</span>
                  </span>
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {swap.note ? <p className="text-sm text-muted-foreground">{swap.note}</p> : null}
      {swap.decidedBy && swap.decidedAt ? (
        <p className="text-xs text-muted-foreground">
          {t('hr.requests.decidedBy', { name: swap.decidedBy, at: formatUbMinute(swap.decidedAt) })}
          {swap.decisionNote ? ` · ${swap.decisionNote}` : ''}
        </p>
      ) : null}
      <ProblemAlert problem={action.problem} />
      {swap.mayDecide ? (
        refusing ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-60 flex-1">
              <FormField label={t('hr.requests.decisionNote')} htmlFor={`swap-note-${swap.id}`}>
                <Input
                  id={`swap-note-${swap.id}`}
                  autoFocus
                  maxLength={WORKFORCE_LIMITS.maxDecisionNote}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </FormField>
            </div>
            <Button variant="outline" onClick={() => setRefusing(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              pending={mutations.decideSwap.isPending}
              onClick={() => void decide(false)}
            >
              {t('hr.requests.reject')}
            </Button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setRefusing(true)}>
              <X />
              {t('hr.requests.reject')}
            </Button>
            {swap.status === 'PENDING_MANAGER' ? (
              <Button
                size="sm"
                pending={mutations.decideSwap.isPending}
                onClick={() => void decide(true)}
              >
                <Check />
                {t('hr.requests.approve')}
              </Button>
            ) : null}
          </div>
        )
      ) : null}
    </div>
  );
}
