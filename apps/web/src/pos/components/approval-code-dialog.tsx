import { POS_LIMITS } from '@tugeel/shared/pos';
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useProblemText } from '../messages';
import { useApprovalCode } from '../queries';
import { KioskAlert } from './layout';

/**
 * «Засварын код» on the till's own menu (ADR-0294): a senior cashier's one-minute code (ADR-0270),
 * issued by the centre through the store's edge. It changes every minute, and once a till has used
 * it the next one shows within two seconds.
 */
export function ApprovalCodeDialog(props: {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="sm" onCloseAutoFocus={props.onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('posKiosk.approvalCode.title')}</DialogTitle>
          <DialogDescription>{t('posKiosk.approvalCode.description')}</DialogDescription>
        </DialogHeader>
        {props.open ? <ApprovalCodePanel /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ApprovalCodePanel() {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const code = useApprovalCode(true);
  const left = useSecondsLeft(code.data?.expiresAt, code.data?.serverTime);
  const share = Math.max(0, Math.min(1, left / POS_LIMITS.approvalCodeSeconds));
  return (
    <div className="flex flex-col items-center gap-5 py-2">
      {code.error ? <KioskAlert className="w-full">{problemText(code.error)}</KioskAlert> : null}
      <ShieldCheck aria-hidden className="size-10 text-primary" />
      <p
        className="font-mono text-6xl font-semibold tracking-[0.2em] tabular-nums"
        aria-live="polite"
      >
        {code.data && !code.error
          ? `${code.data.code.slice(0, 3)} ${code.data.code.slice(3)}`
          : '··· ···'}
      </p>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear"
          style={{ width: `${share * 100}%` }}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        {t('posKiosk.approvalCode.secondsLeft', { count: left })}
      </p>
      <p className="text-center text-sm text-muted-foreground">{t('posKiosk.approvalCode.hint')}</p>
    </div>
  );
}

/** Whole seconds until the code runs out, by the centre's clock, ticking every second. */
function useSecondsLeft(expiresAt?: string, serverTime?: string): number {
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0);
  useEffect(() => {
    if (serverTime) setSkew(Date.parse(serverTime) - Date.now());
  }, [serverTime]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - (now + skew)) / 1000));
}
