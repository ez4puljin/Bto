import { type EdgeApproval, POS_LIMITS, VOID_REASONS, type VoidReason } from '@tugeel/shared/pos';
import { cn } from 'cn';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatQty } from '@/lib/money';
import { edgeProblemOf } from '../edge-client';
import { typeDigits } from '../keys';
import { useKiosk } from '../kiosk-context';
import { useProblemText } from '../messages';
import { useCachedSession, useSupervisors } from '../queries';
import { KioskAlert } from './layout';

/**
 * What a supervisor is asked to approve: a void (ADR-0104), a return, an e-Barimt step (ADR-0065),
 * a sale's coupons and partner vouchers (ADR-0110).
 */
export interface ApprovalRequest {
  kind: VoidReason | 'RETURN' | 'EBARIMT_ISSUED' | 'EBARIMT_RETRY' | 'EBARIMT_SEND' | 'VOUCHERS';
  items: { name: string; qty: string; uomName: string }[];
  /** Sends the approval; a refusal (a wrong PIN) stays in the dialog. */
  run: (approval: EdgeApproval) => Promise<void>;
}

const SHOWN_ITEMS = 4;

/**
 * A supervisor's approval at the till (ADR-0104): the supervisor picks their name and types the
 * six-digit PIN; the edge checks it offline like a sign-in (five wrong ones lock for a minute).
 */
export function ApprovalDialog(props: {
  request: ApprovalRequest | null;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const { request } = props;
  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="md" onCloseAutoFocus={props.onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck aria-hidden className="size-5 text-primary" />
            {request ? t(`posKiosk.approval.titles.${request.kind}`) : null}
          </DialogTitle>
          <DialogDescription>
            {request && byCode(request)
              ? t('posKiosk.approval.codeDescription')
              : t('posKiosk.approval.description')}
          </DialogDescription>
        </DialogHeader>
        {request ? <ApprovalForm request={request} onCancel={props.onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** How often the asking till looks whether a senior cashier answered. */
const ASK_POLL_MS = 1500;

type AskState =
  | { kind: 'sending' }
  | { kind: 'waiting' }
  | { kind: 'declined'; name: string }
  | { kind: 'failed' };

/**
 * Owner 2026-12-08: the void is also sent to every senior cashier's till, where one press of
 * «Зөвшөөрөх» approves it — no code read out. The code stays usable while the till waits.
 */
function useSeniorAsk(request: ApprovalRequest, onError: (text: string) => void) {
  const { client } = useKiosk();
  const problemText = useProblemText();
  const [state, setState] = useState<AskState>({ kind: 'sending' });
  const [round, setRound] = useState(0);
  const done = useRef(false);
  const latest = useRef({ request, onError, problemText });
  latest.current = { request, onError, problemText };

  useEffect(() => {
    const { request } = latest.current;
    if (!(VOID_REASONS as readonly string[]).includes(request.kind)) return;
    let stopped = false;
    let id: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped || !id) return;
      try {
        const view = await client.approvalAsk(id);
        if (stopped) return;
        if (view.status === 'APPROVED' && !done.current) {
          done.current = true;
          try {
            await latest.current.request.run({ requestId: view.id });
          } catch (caught) {
            done.current = false;
            if (!stopped) {
              latest.current.onError(latest.current.problemText(caught));
              setState({ kind: 'failed' });
            }
          }
          return;
        }
        if (view.status === 'DECLINED') {
          setState({ kind: 'declined', name: view.approverName ?? '' });
          return;
        }
        if (view.status !== 'PENDING') {
          setState({ kind: 'failed' });
          return;
        }
      } catch {
        if (!stopped) setState({ kind: 'failed' });
        return;
      }
      timer = setTimeout(() => void poll(), ASK_POLL_MS);
    };
    setState({ kind: 'sending' });
    client
      .askApproval({ purpose: request.kind as VoidReason, items: request.items })
      .then((view) => {
        id = view.id;
        if (stopped) {
          void client.cancelApprovalAsk(view.id).catch(() => undefined);
          return;
        }
        setState({ kind: 'waiting' });
        timer = setTimeout(() => void poll(), ASK_POLL_MS);
      })
      .catch(() => {
        if (!stopped) setState({ kind: 'failed' });
      });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (id && !done.current) void client.cancelApprovalAsk(id).catch(() => undefined);
    };
    // A new round asks again; the request and the error text are read through refs.
  }, [client, round]);

  const again = useCallback(() => setRound((value) => value + 1), []);
  return { state, again };
}

function AskState({ ask }: { ask: ReturnType<typeof useSeniorAsk> }) {
  const { t } = useTranslation();
  const { state } = ask;
  if (state.kind === 'sending' || state.kind === 'waiting') {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
        {t('posKiosk.approval.askWaiting')}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>
        {state.kind === 'declined'
          ? t('posKiosk.approval.askDeclined', { name: state.name })
          : t('posKiosk.approval.askFailed')}
      </span>
      <Button type="button" variant="outline" className="h-11" onClick={ask.again}>
        {t('posKiosk.approval.askAgain')}
      </Button>
    </div>
  );
}

/** ADR-0270: taking goods off a cart is approved with the one-minute code, not a PIN. */
function byCode(request: ApprovalRequest): boolean {
  return (VOID_REASONS as readonly string[]).includes(request.kind);
}

export function ApprovalForm({
  request,
  onCancel,
}: {
  request: ApprovalRequest;
  onCancel: () => void;
}) {
  // A centre that does not answer leaves the supervisor's PIN (ADR-0270).
  const [offline, setOffline] = useState(false);
  if (byCode(request) && !offline) {
    return <CodeForm request={request} onCancel={onCancel} onOffline={() => setOffline(true)} />;
  }
  return <PinForm request={request} onCancel={onCancel} offline={offline} />;
}

/** The goods a void takes off, the first few. */
function ItemList({ request }: { request: ApprovalRequest }) {
  const { t } = useTranslation();
  return (
    <ul
      className={cn(
        'space-y-1 rounded-lg bg-muted px-3 py-2 text-[0.9375rem]',
        request.items.length === 0 && 'hidden',
      )}
    >
      {request.items.slice(0, SHOWN_ITEMS).map((item, index) => (
        <li key={index} className="truncate">
          {t('posKiosk.approval.item', {
            name: item.name,
            qty: formatQty(item.qty),
            uom: item.uomName,
          })}
        </li>
      ))}
      {request.items.length > SHOWN_ITEMS ? (
        <li className="text-muted-foreground">
          {t('posKiosk.approval.more', { count: request.items.length - SHOWN_ITEMS })}
        </li>
      ) : null}
    </ul>
  );
}

/**
 * ADR-0270: the code the head cashier or the floor organizer reads out from «Засварын код»; sent
 * as soon as its six digits are typed. A used or old code is refused and the next one is asked.
 */
function CodeForm({
  request,
  onCancel,
  onOffline,
}: {
  request: ApprovalRequest;
  onCancel: () => void;
  onOffline: () => void;
}) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const length = POS_LIMITS.approvalCodeLength;
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ask = useSeniorAsk(request, setError);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async (typed: string) => {
    if (typed.length !== length || pending) return;
    setPending(true);
    setError(null);
    try {
      await request.run({ code: typed });
    } catch (caught) {
      const problem = edgeProblemOf(caught);
      if (problem.code === 'POS_APPROVAL_CODE_OFFLINE') {
        onOffline();
        return;
      }
      setError(problemText(caught));
      setCode('');
      input.current?.focus();
    } finally {
      setPending(false);
    }
  };

  const change = (next: string) => {
    const digits = next.replace(/\D/g, '').slice(0, length);
    setCode(digits);
    if (digits.length === length) void submit(digits);
  };

  return (
    <form
      className="min-w-0 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(code);
      }}
    >
      <ItemList request={request} />
      <AskState ask={ask} />
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">{t('posKiosk.approval.code')}</span>
        <Input
          ref={input}
          inputMode="numeric"
          autoComplete="off"
          maxLength={length}
          disabled={pending}
          className="h-14 text-center font-mono text-3xl tracking-[0.5em] md:text-3xl"
          value={code}
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') return;
            typeDigits(event, code, change);
          }}
        />
      </label>
      {error ? <KioskAlert>{error}</KioskAlert> : null}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" className="h-11" disabled={code.length !== length || pending}>
          {t('posKiosk.approval.approve')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PinForm({
  request,
  onCancel,
  offline,
}: {
  request: ApprovalRequest;
  onCancel: () => void;
  offline: boolean;
}) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const supervisors = useSupervisors(true);
  const [chosen, setChosen] = useState<number | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pinInput = useRef<HTMLInputElement>(null);
  // Owner 2026-12-14: the signed-in senior cashier is the approver at hand, first and chosen.
  const signedIn = useCachedSession().data?.cashier.userId;
  const list = [...(supervisors.data ?? [])].sort(
    (a, b) => (b.userId === signedIn ? 1 : 0) - (a.userId === signedIn ? 1 : 0),
  );
  const only = list.length === 1 ? list[0] : undefined;
  const self = list.find((entry) => entry.userId === signedIn);
  const supervisorId = chosen ?? self?.userId ?? only?.userId ?? null;

  useEffect(() => {
    if (supervisorId !== null) pinInput.current?.focus();
  }, [supervisorId]);

  const submit = async () => {
    if (supervisorId === null || pin.length !== POS_LIMITS.pinLength || pending) return;
    setPending(true);
    setError(null);
    try {
      await request.run({ supervisorUserId: supervisorId, pin });
    } catch (caught) {
      setError(problemText(caught));
      setPin('');
      pinInput.current?.focus();
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      // `min-w-0`: a long item is cut with «…», it never widens the dialog's one column.
      className="min-w-0 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ItemList request={request} />
      {offline ? <KioskAlert>{t('posKiosk.approval.codeOffline')}</KioskAlert> : null}
      {supervisors.isError ? <KioskAlert>{problemText(supervisors.error)}</KioskAlert> : null}
      {supervisors.isSuccess && list.length === 0 ? (
        <KioskAlert>{t('posKiosk.approval.noSupervisors')}</KioskAlert>
      ) : null}
      {list.length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('posKiosk.approval.supervisor')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {list.map((supervisor) => (
              <Button
                key={supervisor.userId}
                type="button"
                variant={supervisorId === supervisor.userId ? 'default' : 'outline'}
                aria-pressed={supervisorId === supervisor.userId}
                className="h-11 justify-start truncate"
                onClick={() => setChosen(supervisor.userId)}
              >
                {supervisor.fullName}
              </Button>
            ))}
          </div>
        </fieldset>
      ) : only ? (
        <p className="text-sm">
          <span className="text-muted-foreground">{t('posKiosk.approval.supervisor')}: </span>
          <span className="font-medium">{only.fullName}</span>
        </p>
      ) : null}
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">{t('posKiosk.approval.pin')}</span>
        <Input
          ref={pinInput}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={POS_LIMITS.pinLength}
          disabled={supervisorId === null}
          className={cn('h-12 text-center font-mono text-2xl tracking-[0.5em] md:text-2xl')}
          value={pin}
          onChange={(event) =>
            setPin(event.target.value.replace(/\D/g, '').slice(0, POS_LIMITS.pinLength))
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter') return;
            typeDigits(event, pin, (next) => setPin(next.slice(0, POS_LIMITS.pinLength)));
          }}
        />
      </label>
      {error ? <KioskAlert>{error}</KioskAlert> : null}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          className="h-11"
          disabled={supervisorId === null || pin.length !== POS_LIMITS.pinLength || pending}
        >
          {t('posKiosk.approval.approve')}
        </Button>
      </DialogFooter>
    </form>
  );
}
