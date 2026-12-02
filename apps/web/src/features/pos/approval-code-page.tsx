import { POS_LIMITS } from '@tugeel/shared/pos';
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Card, CardContent } from '@/components/ui/card';
import { problemFromError } from '@/lib/problem';
import { useApprovalCode } from './api';

/**
 * «Засварын код» (ADR-0270): the head cashier's or the floor organizer's one-minute code. A
 * cashier types it at the till to remove a line, lower a quantity or cancel a cart; it changes
 * every minute, and once used the next one shows within two seconds.
 */
export function PosApprovalCodePage() {
  const { t } = useTranslation();
  const code = useApprovalCode();
  const left = useSecondsLeft(code.data?.expiresAt, code.data?.serverTime);
  const share = Math.max(0, Math.min(1, left / POS_LIMITS.approvalCodeSeconds));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('pos.approvalCode.title')}
        description={t('pos.approvalCode.description')}
      />
      <ProblemAlert problem={problemFromError(code.error)} onRetry={code.refetch} />
      <Card className="mx-auto w-full max-w-md">
        <CardContent className="flex flex-col items-center gap-5 py-8">
          <ShieldCheck aria-hidden className="size-10 text-primary" />
          <p
            className="font-mono text-6xl font-semibold tracking-[0.2em] tabular-nums"
            aria-live="polite"
          >
            {code.data ? `${code.data.code.slice(0, 3)} ${code.data.code.slice(3)}` : '··· ···'}
          </p>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear"
              style={{ width: `${share * 100}%` }}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {t('pos.approvalCode.secondsLeft', { count: left })}
          </p>
          <p className="text-center text-sm text-muted-foreground">{t('pos.approvalCode.hint')}</p>
        </CardContent>
      </Card>
    </div>
  );
}

/** Whole seconds until the code runs out, by the server's clock, ticking every second. */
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
