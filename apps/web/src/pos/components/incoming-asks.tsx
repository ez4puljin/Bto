import { useMutation, useQuery } from '@tanstack/react-query';
import type { EdgeApprovalAskView } from '@tugeel/shared/pos';
import { Check, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { formatQty } from '@/lib/money';
import { useCredentials, useKiosk } from '../kiosk-context';
import { useProblemText } from '../messages';

/** How often a senior cashier's till looks for the other tills' requests. */
const POLL_MS = 2000;
const SHOWN_ITEMS = 3;

/**
 * Owner 2026-12-08: the other tills' voids waiting for a senior cashier, in a corner of their own
 * till's screen; one press approves or declines while they keep ringing up their own sale. Not a
 * dialog: it never takes the scan box's focus, and it stays pressable over an open dialog.
 */
export function IncomingAsks(props: { onDone: () => void }) {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  const asks = useQuery({
    queryKey: ['kiosk', epoch, 'approval-asks'] as const,
    queryFn: ({ signal }) => client.pendingApprovalAsks(signal),
    refetchInterval: POLL_MS,
    staleTime: 0,
    retry: false,
  });
  const list = asks.data ?? [];
  if (list.length === 0) return null;
  return (
    <section
      aria-label={t('posKiosk.approval.incoming.region')}
      className="pointer-events-auto fixed right-4 bottom-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
    >
      {list.map((ask) => (
        <IncomingAsk
          key={ask.id}
          ask={ask}
          onDone={() => {
            void asks.refetch();
            props.onDone();
          }}
        />
      ))}
    </section>
  );
}

function IncomingAsk(props: { ask: EdgeApprovalAskView; onDone: () => void }) {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const problemText = useProblemText();
  const { ask } = props;
  const decide = useMutation({
    mutationFn: (approve: boolean) => client.decideApprovalAsk(ask.id, approve),
    onSettled: props.onDone,
  });
  return (
    <div className="space-y-2 rounded-xl bg-card p-3 shadow-lg ring-2 ring-warning">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck aria-hidden className="size-4 shrink-0 text-warning" />
        <span className="min-w-0 truncate">
          {t(`posKiosk.approval.titles.${ask.purpose}`)} ·{' '}
          {t('posKiosk.approval.incoming.title', { till: ask.tillCode, cashier: ask.cashierName })}
        </span>
      </p>
      <ul className="space-y-0.5 text-sm">
        {ask.items.slice(0, SHOWN_ITEMS).map((item, index) => (
          <li key={index} className="truncate">
            {t('posKiosk.approval.item', {
              name: item.name,
              qty: formatQty(item.qty),
              uom: item.uomName,
            })}
          </li>
        ))}
        {ask.items.length > SHOWN_ITEMS ? (
          <li className="text-muted-foreground">
            {t('posKiosk.approval.more', { count: ask.items.length - SHOWN_ITEMS })}
          </li>
        ) : null}
      </ul>
      {decide.isError ? (
        <p className="text-sm text-destructive">{problemText(decide.error)}</p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={decide.isPending}
          onClick={() => decide.mutate(false)}
        >
          <X />
          {t('posKiosk.approval.incoming.decline')}
        </Button>
        <Button
          type="button"
          className="h-11"
          disabled={decide.isPending}
          onClick={() => decide.mutate(true)}
        >
          <Check />
          {t('posKiosk.approval.incoming.approve')}
        </Button>
      </div>
    </div>
  );
}
