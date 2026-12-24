import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useStoreMe } from '../../src/api/customer';
import { unwrap } from '../../src/api/problem';
import { useCustomerChatLive } from '../../src/chat/customer-chat';
import { OrdersHeldScreen } from '../../src/customer/orders-held';
import { ServerAwayBar } from '../../src/customer/server-away';
import {
  STORE_SUMMARY_KEY,
  useStoreNotificationSummary,
} from '../../src/api/customer-notifications';
import { ThumbKeeperFor } from '../../src/images/thumb-keeper';
import { PopupGate } from '../../src/notifications/popup-gate';
import { useLiveStock } from '../../src/state/live-stock';
import { useCustomer } from '../../src/state/session';
import { ShopProvider, useShop } from '../../src/state/shop';
import { colors } from '../../src/theme/tokens';
import { ToastProvider } from '../../src/ui/toast';
import { UsageGate } from '../../src/usage/usage-gate';

/** Screens the launch notice never covers: the camera, the checkout, a new password. */
const BUSY_PATHS = new Set(['/scan', '/checkout', '/password', '/notice-popup']);

/** The launch notice of «Bto300» (ADR-0079 #8) over the store's summary. */
function StorePopupGate() {
  const { pending } = useShop();
  const { data, isFetching } = useStoreNotificationSummary();
  return (
    <PopupGate
      notices={data?.notices}
      fetching={isFetching}
      pending={pending !== null}
      summaryKey={STORE_SUMMARY_KEY}
      busyPaths={BUSY_PATHS}
    />
  );
}

/**
 * «Bto300», the stores' app (ADR-0079, the boards «Bto300 дэлгэц»): the tabs and the screens opened
 * from them. The cart and the pending send are kept on the phone per server and app account.
 */
export default function CustomerLayout() {
  const { session, server, accountId, me } = useCustomer();
  // The shop's live stock (ADR-0173 #4): words, or numbers when the office shows them.
  useLiveStock(session, 'CUSTOMER');
  // The store's chat (ADR-0224): new messages and the unread badge, while the app is in front.
  useCustomerChatLive(session);
  // The month's settlement hold (ADR-0377): asked again every two minutes and whenever the app
  // comes back to the front, so a store the office reopened sees its shop without signing in again.
  const store = useStoreMe({ refetchInterval: 120_000 });
  const { refetch } = store;
  useEffect(() => {
    const listener = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refetch();
    });
    return () => listener.remove();
  }, [refetch]);
  const held = (store.data ?? me.store).ordersHeld === true;
  if (held) {
    return (
      <ToastProvider>
        <StatusBar style="light" />
        <OrdersHeldScreen onCheck={async () => (await refetch()).data?.ordersHeld === true} />
      </ToastProvider>
    );
  }
  return (
    <ShopProvider server={server} userId={accountId}>
      <ToastProvider>
        {/* White on «Bto300»'s blue header (ADR-0095); the sign-in screens keep the dark one. */}
        <StatusBar style="light" />
        <StorePopupGate />
        {/* Which screens are used (ADR-0197): names and seconds, once a minute. */}
        <UsageGate
          send={(events) =>
            session.client.POST('/api/v1/customer-app/usage/screens', {
              body: { app: 'customer', events },
            })
          }
        />
        <ThumbKeeperFor
          server={server}
          urlsOf={async () => unwrap(await session.client.GET('/api/v1/customer-app/thumbs')).urls}
        />
        <Stack
          screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.canvas } }}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="product/[id]"
            options={{ contentStyle: { backgroundColor: colors.card } }}
          />
          {/* «Нүүр»'s lists (ADR-0092): a section's products, a category, every category. */}
          <Stack.Screen
            name="section/[key]"
            options={{ contentStyle: { backgroundColor: colors.card } }}
          />
          <Stack.Screen
            name="category/[id]"
            options={{ contentStyle: { backgroundColor: colors.card } }}
          />
          <Stack.Screen
            name="categories"
            options={{ contentStyle: { backgroundColor: colors.card } }}
          />
          <Stack.Screen name="checkout" />
          <Stack.Screen name="order/[id]" />
          <Stack.Screen name="invoice/[id]" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="chat" />
          <Stack.Screen name="notice/[id]" />
          <Stack.Screen name="profile" />
          <Stack.Screen name="password" />
          <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal' }} />
          {/* The launch notice over whatever is open (ADR-0062 #3); the back button closes it. */}
          <Stack.Screen
            name="notice-popup"
            options={{
              presentation: 'transparentModal',
              animation: 'fade',
              contentStyle: { backgroundColor: 'transparent' },
            }}
          />
        </Stack>
        <ServerAwayBar />
      </ToastProvider>
    </ShopProvider>
  );
}
