import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EdgeSession, EdgeShiftSummary } from '@tugeel/shared/pos';
import dayjs from 'dayjs';
import { useCallback, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { BUSINESS_TZ } from '@/lib/dayjs';
import { i18n } from '@/lib/i18n';
import { type Cart, useCart } from './cart';
import { ErrorScreen, LoadingScreen } from './components/layout';
import { PrintProvider } from './components/receipt-print';
import { KioskContext, type KioskServices, useCredentials, useKiosk } from './kiosk-context';
import { useProblemText } from './messages';
import { useLinkState, useSession } from './queries';
import { AddressOpen } from './screens/address-open';
import { LinkScreen } from './screens/link-screen';
import { LoginScreen } from './screens/login-screen';
import { SaleScreen } from './screens/sale-screen';
import type { ShiftClosePrint } from './shift-close';
import { ShiftCloseScreen, ShiftSummaryScreen } from './screens/shift-close-screen';
import { ShiftOpenScreen } from './screens/shift-open-screen';
import { StartAdopt, TillChooser } from './screens/till-chooser';

/**
 * The cashier's till screen (`pos.html`, ADR-0067): its own full-window app beside the admin,
 * talking only to the store's edge. Pairing → cashier PIN → shift → sales → close.
 */
export function KioskApp(props: { services: KioskServices; queryClient: QueryClient }) {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={props.queryClient}>
        <KioskContext.Provider value={props.services}>
          <PrintProvider>
            <KioskRoot />
          </PrintProvider>
        </KioskContext.Provider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

function KioskRoot() {
  const { client, credentials, addressTill } = useKiosk();
  const { deviceToken, sessionToken } = useCredentials();
  // The cart outlives an expired session: the same cashier signs in again and goes on.
  const cart = useCart();
  const { clear } = cart;
  const signOut = useCallback(() => {
    // The call takes the session token with it before the kiosk forgets the token.
    const logout = client.logout();
    clear();
    credentials.signedOut();
    void logout.catch(() => undefined);
  }, [clear, client, credentials]);

  // ADR-0136: a new edge is linked first; one whose token the centre refused, before pairing.
  // Not waited for: the screens below show at once, this one replaces them when the edge says so.
  const link = useLinkState();
  if (link.data && (!link.data.linked || (link.data.rejected && !deviceToken))) {
    return <LinkScreen state={link.data} />;
  }
  // ADR-0138: the start page (`…:7400`) lists the POS; a token kept there moves to its POS.
  if (!addressTill) {
    return deviceToken ? (
      <StartAdopt deviceToken={deviceToken} />
    ) : (
      <TillChooser onPaired={clear} />
    );
  }
  if (!deviceToken) return <AddressOpen tillCode={addressTill} onOpened={clear} />;
  if (!sessionToken) return <LoginScreen onNewCashier={clear} />;
  return <SessionGate cart={cart} onSignOut={signOut} />;
}

/** The business day a shift was opened on, in Ulaanbaatar. */
function shiftDayOf(shift: EdgeShiftSummary): string {
  return dayjs(shift.openedAt).tz(BUSINESS_TZ).format('YYYY-MM-DD');
}

function SessionGate(props: { cart: Cart; onSignOut: () => void }) {
  const session = useSession();
  const problemText = useProblemText();
  const [view, setView] = useState<'sale' | 'close'>('sale');
  const [closed, setClosed] = useState<{
    session: EdgeSession;
    summary: EdgeShiftSummary;
    print: ShiftClosePrint;
  } | null>(null);

  if (closed) {
    return (
      <ShiftSummaryScreen
        session={closed.session}
        summary={closed.summary}
        print={closed.print}
        onSignOut={props.onSignOut}
      />
    );
  }
  if (session.isPending) return <LoadingScreen />;
  if (session.isError) {
    return (
      <ErrorScreen message={problemText(session.error)} onRetry={() => void session.refetch()} />
    );
  }
  const current = session.data;
  const shift = current.shift?.status === 'OPEN' ? current.shift : null;
  if (!shift) return <ShiftOpenScreen session={current} onSignOut={props.onSignOut} />;
  // Owner 2026-12-10 (ADR-0331): a close counts one till's one day. A shift left open from an
  // earlier day is closed before today's first sale; a cart still being paid is finished first.
  const staleDay = shiftDayOf(shift) < current.businessDate ? shiftDayOf(shift) : null;
  if (view === 'close' || (staleDay !== null && props.cart.lines.length === 0)) {
    return (
      <ShiftCloseScreen
        session={current}
        shift={shift}
        staleDay={staleDay}
        cartCount={props.cart.lines.length}
        onCancel={() => setView('sale')}
        onClosed={(summary, print) => setClosed({ session: current, summary, print })}
      />
    );
  }
  return (
    <SaleScreen
      session={current}
      cart={props.cart}
      onCloseShift={() => setView('close')}
      onSignOut={props.onSignOut}
    />
  );
}
