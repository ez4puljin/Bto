import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { mayAnswerChat } from '../../src/chat/staff-logic';
import { useStaffChatLive } from '../../src/chat/staff-chat';
import { CommunityPopupGate } from '../../src/community/popup-gate';
import { ThumbKeeper } from '../../src/images/thumb-keeper';
import { NoticePopupGate } from '../../src/notifications/popup-gate';
import { OfflineNote } from '../../src/outbox/offline-note';
import { KeptProvider } from '../../src/state/kept';
import { PunchQueueProvider } from '../../src/attendance/punch-queue';
import { CountQueueProvider } from '../../src/counts/count-queue';
import { OutboxProvider } from '../../src/state/outbox';
import { useLiveStock } from '../../src/state/live-stock';
import {
  isRep,
  mayConvert,
  mayCountStockProblems,
  mayRecordFacility,
  mayTakeCleaningPhotos,
  mayTakeShelfPhotos,
  mayCheckEquipment,
  mayLoad,
  mayMoveStages,
  mayPick,
  mayRequestTransfers,
  maySeeAllStock,
  mayStoreReceive,
  mayCustomerReturn,
  maySupplierReturn,
  mayReviewVoids,
  mayShowApprovalCode,
} from '../../src/state/phase';
import { useSignedIn } from '../../src/state/session';
import { ShopProvider } from '../../src/state/shop';
import { colors } from '../../src/theme/tokens';
import { ToastProvider } from '../../src/ui/toast';
import { UsageGate } from '../../src/usage/usage-gate';

/**
 * The staff app (ADR-0061, ADR-0068, in «Bto300»'s look since ADR-0100): everyone lands on «Нүүр»
 * with «Цэс» beside it (ADR-0174), and each screen opens over them. A guarded screen is out for
 * who lacks its right: a rep's order tabs and their pages, a keeper's «Бэлтгэл» (ADR-0132), a
 * seller's «Шилжүүлэг» (ADR-0116 #1). «Ирц» (ADR-0131) and «Хамт олон» (ADR-0146) are everyone's.
 */
export default function StaffLayout() {
  const { me, server, session, offline } = useSignedIn();
  const rep = isRep(me);
  // The shop's live stock (ADR-0173 #4): only a rep has a shop, and only a rep may open the stream.
  useLiveStock(session, 'STAFF', rep);
  // «Харилцагчийн чат» (ADR-0224): one stream for a user with a chat right, beside the stock's.
  const chatter = mayAnswerChat(me);
  useStaffChatLive(session, chatter);
  const picker = mayPick(me);
  const seller = mayRequestTransfers(me);
  const driver = mayLoad(me);
  const boardMover = mayMoveStages(me);
  const specialist = mayCountStockProblems(me);
  const receiver = mayStoreReceive(me);
  const returner = maySupplierReturn(me);
  const customerReturner = mayCustomerReturn(me);
  const organiser = mayRecordFacility(me);
  const cleaner = mayTakeCleaningPhotos(me);
  const codeShower = mayShowApprovalCode(me);
  const camera = mayReviewVoids(me);
  const converter = mayConvert(me);
  const shelfSeller = mayTakeShelfPhotos(me);
  const equipmentChecker = mayCheckEquipment(me);
  return (
    // The rep's orders wait in the outbox (owner 2026-11-19): nothing locks the cart any more.
    <ShopProvider server={server} userId={me.id} keepsPending={false}>
      <OutboxProvider>
        {/* Punches and stocktake numbers kept on the phone without the server (ADR-0366). */}
        <PunchQueueProvider>
          <CountQueueProvider>
            {/* The data a rep's order needs without the server (ADR-0225 #2); a phone's disk only, so
            not in a browser (the iPhone's copy, ADR-0301). */}
            <KeptProvider enabled={rep && Platform.OS !== 'web'}>
              <ToastProvider>
                {/* White on the blue header (ADR-0100 on ADR-0095); the sign-in screens keep the dark one. */}
                <StatusBar style="light" />
                {rep ? <NoticePopupGate /> : null}
                {rep ? <ThumbKeeper /> : null}
                <CommunityPopupGate />
                {/* Which screens are used (ADR-0197): names and seconds, once a minute. */}
                <UsageGate
                  send={(events) =>
                    session.client.POST('/api/v1/usage/screens', { body: { app: 'staff', events } })
                  }
                />
                {/* «No connection» over every screen while the server does not answer; the screens
            below it get their safe area from the provider under the note (no double top). */}
                <View style={styles.column}>
                  {offline ? <OfflineNote rep={rep} /> : null}
                  <SafeAreaProvider style={styles.column}>
                    <Stack
                      screenOptions={{
                        headerShown: false,
                        contentStyle: { backgroundColor: colors.canvas },
                      }}
                    >
                      {/* «Нүүр» and «Цэс» (ADR-0174): first, so everyone lands on them. */}
                      <Stack.Screen name="(work)" />
                      {/* «ХТ захиалга»: the rep's order tabs. */}
                      <Stack.Protected guard={rep}>
                        <Stack.Screen name="(tabs)" />
                      </Stack.Protected>
                      {/* The rep's visits and collected money (ADR-0183). */}
                      <Stack.Protected guard={rep}>
                        <Stack.Screen name="visits/index" />
                      </Stack.Protected>
                      {/* The picking (ADR-0132). */}
                      <Stack.Protected guard={picker}>
                        <Stack.Screen name="picking/index" />
                        <Stack.Screen name="picking/[id]" />
                        <Stack.Screen name="picking/batch/[id]" />
                      </Stack.Protected>
                      {/* The driver's loading (ADR-0179). */}
                      <Stack.Protected guard={driver}>
                        <Stack.Screen name="loading/index" />
                      </Stack.Protected>
                      {/* «Захиалгын шат» (owner 2026-12-10): a board's card one stage on. */}
                      <Stack.Protected guard={boardMover}>
                        <Stack.Screen name="board/index" />
                      </Stack.Protected>
                      {/* The transfers (ADR-0116). */}
                      <Stack.Protected guard={rep || seller}>
                        <Stack.Screen name="transfers/index" />
                        <Stack.Screen name="transfers/new" />
                        <Stack.Screen name="transfers/[id]/index" />
                        <Stack.Screen name="transfers/[id]/receive" />
                      </Stack.Protected>
                      {/* «Үлдэгдэл» (owner 2026-12-10): the seller's own location. */}
                      <Stack.Protected guard={seller || maySeeAllStock(me)}>
                        <Stack.Screen name="stock/index" />
                        <Stack.Screen name="stock/[productId]" />
                      </Stack.Protected>
                      {/* «Харилцагчийн чат» (ADR-0224): who has `chat.answer` or `chat.answer_own`. */}
                      <Stack.Protected guard={receiver}>
                        <Stack.Screen name="receivings/index" />
                        <Stack.Screen name="receivings/new" />
                        <Stack.Screen name="receivings/[id]" />
                        <Stack.Screen name="receivings/day/[id]" />
                      </Stack.Protected>

                      {/* «Нийлүүлэгчийн буцаалт» (ADR-0328). */}
                      <Stack.Protected guard={returner}>
                        <Stack.Screen name="supplier-returns/index" />
                        <Stack.Screen name="supplier-returns/new" />
                        <Stack.Screen name="supplier-returns/[id]" />
                      </Stack.Protected>

                      {/* «Агуулахын буцаалт» (ADR-0351). */}
                      <Stack.Protected guard={customerReturner}>
                        <Stack.Screen name="customer-returns/index" />
                        <Stack.Screen name="customer-returns/new" />
                        <Stack.Screen name="customer-returns/[id]" />
                      </Stack.Protected>

                      <Stack.Protected guard={chatter}>
                        <Stack.Screen name="chats/index" />
                        <Stack.Screen name="chats/[id]" />
                      </Stack.Protected>
                      {/* «Асуудалтай бараа» (ADR-0230): who has `problems.count`. */}
                      <Stack.Protected guard={specialist}>
                        <Stack.Screen name="stock-problems/index" />
                        <Stack.Screen name="stock-problems/[id]" />
                      </Stack.Protected>
                      {/* «Орчны хяналт» (ADR-0271): the floor organiser's sheet; the cleaner's photos. */}
                      <Stack.Protected guard={organiser}>
                        <Stack.Screen name="facility/index" />
                        <Stack.Screen name="facility/photo/[id]" />
                        <Stack.Screen name="handover/index" />
                        <Stack.Screen name="handover/[sellerId]" />
                        <Stack.Screen name="equipment/index" />
                        <Stack.Screen name="equipment/[id]" />
                      </Stack.Protected>
                      {/* «Төхөөрөмжийн шалгалт» (ADR-0393): the camera operator's weekly sheet. */}
                      <Stack.Protected guard={equipmentChecker}>
                        <Stack.Screen name="equipment/mine" />
                      </Stack.Protected>
                      {/* «Лангууны зураг» (ADR-0273): the seller's evening photos and reviews. */}
                      <Stack.Protected guard={shelfSeller}>
                        <Stack.Screen name="shelf/index" />
                      </Stack.Protected>
                      {/* «Цэвэрлэгээний зураг»: the cleaner takes, the organiser rates and keeps the tasks. */}
                      <Stack.Protected guard={cleaner || organiser}>
                        <Stack.Screen name="cleaning/index" />
                      </Stack.Protected>
                      <Stack.Protected guard={organiser}>
                        <Stack.Screen name="cleaning/tasks" />
                      </Stack.Protected>
                      {/* ADR-0270: «Засварын код» and the camera operator's «Касс засвар». */}
                      <Stack.Protected guard={codeShower}>
                        <Stack.Screen name="approval-code" />
                      </Stack.Protected>
                      <Stack.Protected guard={camera}>
                        <Stack.Screen name="void-reviews" />
                      </Stack.Protected>
                      {/* «Хөрвүүлэлт» (ADR-0309): the hall's orders and their conversions. */}
                      <Stack.Protected guard={converter}>
                        <Stack.Screen name="conversions/index" />
                        <Stack.Screen name="conversions/new" />
                        <Stack.Screen name="conversions/[id]" />
                      </Stack.Protected>
                      {/* «KPI-ийн үнэлгээ» (ADR-0385): the server lists only one's own to rate. */}
                      <Stack.Screen name="ratings/index" />
                      <Stack.Screen name="ratings/rate" />
                      {/* «Борлуулалтын биелэлт» (ADR-0394): in the menu of who a sales plan concerns. */}
                      <Stack.Screen name="sales-progress/index" />
                      {/* «Ирц» (ADR-0131): everyone's. */}
                      <Stack.Screen name="attendance/index" />
                      <Stack.Screen name="attendance/history" />
                      {/* «Өөр хүний ирц» (ADR-0398): everyone may register a colleague, with a photo. */}
                      <Stack.Screen name="attendance/colleague" />
                      {/* «Цагийн хүсэлт» (ADR-0144): every staff member sends their own. */}
                      <Stack.Screen name="attendance/requests" />
                      {/* «Хугацаа илрүүлэлт» (ADR-0172, opened from «Цэс» since ADR-0174): every staff member records what is on the shelf. */}
                      <Stack.Screen name="expiry/index" />
                      <Stack.Screen name="expiry/new" />
                      <Stack.Screen name="expiry/[id]" />
                      <Stack.Screen name="counts/index" />
                      <Stack.Screen name="counts/[id]" />
                      {/* «Хамт олон» (ADR-0146): every staff member's. */}
                      <Stack.Screen name="community/index" />
                      <Stack.Screen name="community/messages" />
                      <Stack.Screen name="community/message/[id]" />
                      <Stack.Screen name="community/polls" />
                      <Stack.Screen name="community/poll/[id]" />
                      <Stack.Screen name="community/calendar" />
                      <Stack.Screen name="community/thanks" />
                      <Stack.Screen name="community/feedback" />
                      <Stack.Screen name="community/location" />
                      <Stack.Screen name="community/profile" />
                      {/* The profile without the rep's context: a seller's and any other staff member's. */}
                      <Stack.Screen name="me" />
                      {/* «Нууц үг солих»: everyone's own password (the route is `@Authenticated()`). */}
                      <Stack.Screen name="password" />
                      <Stack.Protected guard={rep}>
                        <Stack.Screen
                          name="product/[id]"
                          options={{ contentStyle: { backgroundColor: colors.card } }}
                        />
                        {/* «Нүүр»'s lists as in «Bto300» (ADR-0100 #9): a section, a category, every category. */}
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
                        <Stack.Screen name="profile" />
                        <Stack.Screen name="settings" />
                        <Stack.Screen name="profile-info" />
                        <Stack.Screen name="notifications" />
                        <Stack.Screen name="notice/[id]" />
                        <Stack.Screen name="map" />
                        <Stack.Screen name="store-orders/[id]" />
                        <Stack.Screen name="customers" options={{ presentation: 'modal' }} />
                        <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal' }} />
                        {/* The notice popup over whatever is open (ADR-0062 #3); the back button closes it. */}
                        <Stack.Screen
                          name="notice-popup"
                          options={{
                            presentation: 'transparentModal',
                            animation: 'fade',
                            contentStyle: { backgroundColor: 'transparent' },
                          }}
                        />
                      </Stack.Protected>
                    </Stack>
                  </SafeAreaProvider>
                </View>
              </ToastProvider>
            </KeptProvider>
          </CountQueueProvider>
        </PunchQueueProvider>
      </OutboxProvider>
    </ShopProvider>
  );
}

const styles = StyleSheet.create({ column: { flex: 1 } });
