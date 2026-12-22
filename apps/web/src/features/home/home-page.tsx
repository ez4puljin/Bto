import { TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useCustomerAppAttention } from '@/features/customer-app/api';
import { InboxList } from '@/features/notifications/inbox';
import { formatUbToday } from '@/lib/dayjs';
import { formatCount } from '@/lib/money';
import { AttentionBoard } from './attention-tiles';

/**
 * «Нүүр» (ADR-0042, ADR-0114; the module tiles left on 2026-12-23, the top bar has them): today's
 * date, the greeting and one line; for people who set up the boards, a warning while the customer
 * app's orders have no stage to land on (ADR-0079 #5); then «Анхаарах», the work waiting for this
 * person as tiles (ADR-0047 #7), with «Мэдэгдэл», the newest lines of the bell, beside it from `lg`
 * and under it on an upright tablet. The shortcuts and the recent pages live in the Ctrl/⌘+K search.
 */
export function HomePage() {
  const { t } = useTranslation();
  const state = useAuthState();
  const permissions = useMemo(
    () => (state.status === 'authenticated' ? state.me.permissions : []),
    [state],
  );
  const fullName = state.status === 'authenticated' ? state.me.fullName : '';
  // Mongolian names put the given name last: «Агуулахын Дорж» is greeted as Дорж.
  const name = fullName.trim().split(/\s+/u).at(-1) ?? fullName;
  const greeting = t('home.greeting', { name });

  useEffect(() => {
    document.title = `${t('nav.home')} · ${t('app.name')}`;
  }, [t]);

  return (
    <div className="flex flex-col gap-5 pt-4">
      <div>
        <p className="text-[0.8125rem] text-muted-foreground">{formatUbToday()}</p>
        <h1 className="mt-0.5 text-[1.75rem] leading-tight font-semibold tracking-tight">
          {greeting}
        </h1>
        <p className="mt-1 text-[0.8125rem] text-muted-foreground">{t('home.subtitle')}</p>
      </div>
      <CustomerAppWarning enabled={permissions.includes('sales.boards.manage')} />
      <div className="grid items-start gap-x-6 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,26rem)]">
        <HomeSection id="home-attention" title={t('home.attention.title')}>
          <AttentionBoard permissions={permissions} />
        </HomeSection>
        <HomeSection id="home-inbox" title={t('shell.notifications')}>
          <div className="overflow-hidden rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]">
            <InboxList />
          </div>
        </HomeSection>
      </div>
    </div>
  );
}

function HomeSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h2 id={id} className="mb-2.5 text-[0.9375rem] font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * Stores use «Bto300» but no stage takes the CUSTOMER_APP channel (ADR-0079 #5): their orders are
 * refused until the boards' «Сувгийн тохиргоо» names a stage without an action. Only for people who
 * set up the boards; nothing while loading, after an error or when all is well.
 */
function CustomerAppWarning({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const attention = useCustomerAppAttention(enabled);
  const data = attention.data;
  if (!enabled || !data || data.activeAccounts === 0 || data.ordersOpen) return null;
  return (
    <Alert className="border-transparent bg-warning-soft shadow-none!">
      <TriangleAlert aria-hidden className="text-warning" />
      <AlertTitle className="text-warning">{t('home.customerApp.warning')}</AlertTitle>
      <AlertDescription className="flex flex-col gap-1 text-warning">
        <span>{t('home.customerApp.hint', { n: formatCount(data.activeAccounts) })}</span>
        <Link to="/sales/boards/settings" className="self-start font-medium">
          {t('home.customerApp.open')}
        </Link>
      </AlertDescription>
    </Alert>
  );
}
