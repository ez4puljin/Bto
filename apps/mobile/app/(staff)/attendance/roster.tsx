import { addDays } from '@tugeel/shared/time';
import { ROSTER_LIMITS } from '@tugeel/shared/hr';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeftRight, CalendarClock, Send } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useToday } from '../../../src/api/community';
import { problemFrom } from '../../../src/api/problem';
import {
  type RosterCell,
  type RosterColleague,
  type ShiftSwap,
  useAnswerSwap,
  useCancelSwap,
  useColleagues,
  useMyRoster,
  useMySwaps,
  useSendSwap,
} from '../../../src/api/roster';
import { faceOf, shownMonths, swappable } from '../../../src/attendance/roster';
import {
  BeforeAfter,
  SwapCard,
  useDayName,
  useShiftText,
} from '../../../src/attendance/roster-parts';
import { monthOf } from '../../../src/dates/dates';
import { monthParts } from '../../../src/payroll/logic';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { MonthCalendar } from '../../../src/ui/calendar';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Group, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { FootNote, Page, SectionHeader } from '../../../src/ui/layout';
import { Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { PAGE, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const RECENT_SWAPS = 5;

/**
 * «Миний ээлж» (ADR-0391): the shifts the leader typed for this person from today on. A press on a
 * working day asks a colleague to swap it; a colleague's request waits on top until it is answered,
 * and the leader's approval changes both rosters.
 */
export default function RosterScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const { me } = useSignedIn();
  const clock = useToday();
  const today = useLocalSearchParams<{ today?: string }>().today ?? clock;
  const dayName = useDayName();
  const shiftText = useShiftText();
  const roster = useMyRoster(today);
  const swaps = useMySwaps();
  const answer = useAnswerSwap();
  const cancel = useCancelSwap();
  const [asking, setAsking] = useState<RosterCell | null>(null);
  const [open, setOpen] = useState(false);
  const months = useMemo(() => shownMonths(roster.data?.days ?? []), [roster.data]);
  const asked = (swaps.data ?? []).filter((swap) => swap.mayAnswer);
  const others = (swaps.data ?? []).filter((swap) => !swap.mayAnswer).slice(0, RECENT_SWAPS);

  const reply = (swap: ShiftSwap, agree: boolean) =>
    answer.mutate(
      { id: swap.id, agree },
      {
        onSuccess: () =>
          toast.show({ message: t(agree ? 'mobile.roster.agreed' : 'mobile.roster.refused') }),
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  const takeBack = (swap: ShiftSwap) =>
    cancel.mutate(swap.id, {
      onSuccess: () => toast.show({ message: t('mobile.requests.cancelled') }),
      onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
    });
  const refresh = () => {
    void roster.refetch();
    void swaps.refetch();
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.roster')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={roster.isRefetching} onRefresh={refresh} />}
      >
        {asked.length > 0 ? (
          <>
            <SectionHeader style={styles.section}>{t('mobile.roster.asked')}</SectionHeader>
            {asked.map((swap) => (
              <SwapCard key={swap.id} swap={swap}>
                <View style={styles.buttons}>
                  <PillButton
                    title={t('hr.requests.reject')}
                    variant="soft"
                    height={44}
                    style={styles.flex}
                    disabled={answer.isPending}
                    onPress={() => reply(swap, false)}
                  />
                  <PillButton
                    title={t('hr.requests.approve')}
                    height={44}
                    style={styles.flex}
                    disabled={answer.isPending}
                    onPress={() => reply(swap, true)}
                  />
                </View>
              </SwapCard>
            ))}
          </>
        ) : null}

        {roster.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : roster.error || !roster.data ? (
          <ProblemText problem={problemFrom(roster.error)} style={styles.problem} />
        ) : months.length === 0 ? (
          <EmptyState
            icon={<CalendarClock size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('mobile.roster.empty')}
            hint={t('mobile.roster.emptyHint')}
          />
        ) : (
          <>
            {months.map(({ month, days }) => (
              <View key={month} style={styles.month}>
                <SectionHeader style={styles.section}>
                  {t('mobile.calendar.month', monthParts(month))}
                </SectionHeader>
                <Group>
                  {days.map((day) => {
                    const works = faceOf(day).kind === 'SHIFT';
                    const mayAsk = works && roster.data.canSwap;
                    return (
                      <Row
                        key={day.date}
                        title={dayName(day.date)}
                        titleStyle={[tabular, !works && styles.muted]}
                        right={
                          <View style={styles.right}>
                            {day.date === today ? (
                              <Pill label={t('mobile.attendance.today')} tone="info" />
                            ) : null}
                            <Text
                              style={[
                                works ? type.rowStrong : type.row,
                                tabular,
                                !works && styles.muted,
                              ]}
                            >
                              {shiftText(day)}
                            </Text>
                          </View>
                        }
                        accessibilityLabel={`${dayName(day.date)}: ${shiftText(day)}`}
                        chevron={mayAsk}
                        {...(mayAsk
                          ? {
                              onPress: () => {
                                setAsking(day);
                                setOpen(true);
                              },
                            }
                          : {})}
                      />
                    );
                  })}
                </Group>
              </View>
            ))}
            {roster.data.canSwap ? <FootNote>{t('mobile.roster.swapHint')}</FootNote> : null}
          </>
        )}

        {others.length > 0 ? (
          <>
            <SectionHeader style={styles.section}>{t('hr.swaps.title')}</SectionHeader>
            {others.map((swap) => (
              <SwapCard key={swap.id} swap={swap}>
                {swap.mayCancel ? (
                  <PillButton
                    title={t('mobile.requests.cancel')}
                    variant="destructive"
                    height={36}
                    style={styles.cancel}
                    disabled={cancel.isPending}
                    onPress={() => takeBack(swap)}
                  />
                ) : null}
              </SwapCard>
            ))}
          </>
        ) : null}
      </ScrollView>
      {asking ? (
        <SwapSheet
          key={asking.date}
          visible={open}
          own={asking}
          today={today}
          name={me.fullName}
          myDays={roster.data?.days ?? []}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Page>
  );
}

/** Who takes the day, whether another day is worked back, and what changes for both. */
function SwapSheet(props: {
  visible: boolean;
  own: RosterCell;
  today: string;
  name: string;
  myDays: readonly RosterCell[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const problemText = useProblemText();
  const dayName = useDayName();
  const shiftText = useShiftText();
  const { own } = props;
  const colleagues = useColleagues(props.visible ? own.date : null);
  const send = useSendSwap();
  const [key, setKey] = useState(() => Crypto.randomUUID());
  const [peerId, setPeerId] = useState<number | null>(null);
  const [back, setBack] = useState(false);
  const [backDate, setBackDate] = useState<string | null>(null);
  const [month, setMonth] = useState(monthOf(own.date));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const backDay = useColleagues(back ? backDate : null);
  const peer = colleagues.data?.find((one) => one.userId === peerId) ?? null;
  const mine = props.myDays.find((day) => day.date === backDate) ?? null;
  const theirs = backDay.data?.find((one) => one.userId === peerId)?.day ?? null;
  const lastDay = props.myDays.at(-1)?.date ?? own.date;
  // The other day is only worth swapping when the two work differently on it.
  const pointless = back && mine !== null && theirs !== null && !swappable(mine, theirs);
  const ready = peer !== null && (!back || (mine !== null && theirs !== null && !pointless));

  const submit = async () => {
    if (!peer) return;
    setError(null);
    try {
      await send.mutateAsync({
        key,
        body: {
          peerUserId: peer.userId,
          onDate: own.date,
          peerDate: back ? backDate : null,
          note: note.trim() || null,
        },
      });
      toast.show({ message: t('mobile.roster.sent', { name: peer.fullName }) });
      setKey(Crypto.randomUUID());
      setPeerId(null);
      setBack(false);
      setBackDate(null);
      setNote('');
      props.onClose();
    } catch (failure) {
      setError(problemText(problemFrom(failure)));
    }
  };
  const changes = (
    person: RosterColleague,
    date: string,
    before: RosterCell,
    after: RosterCell,
  ) => (
    <View style={styles.change} key={date}>
      <Text style={[type.label, tabular]}>{dayName(date)}</Text>
      <BeforeAfter name={props.name} before={shiftText(before)} after={shiftText(after)} />
      <BeforeAfter name={person.fullName} before={shiftText(after)} after={shiftText(before)} />
    </View>
  );

  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      closeLabel={t('mobile.requests.close')}
      header={
        <SheetHeader
          title={t('mobile.roster.swapTitle')}
          right={<SheetClose label={t('mobile.requests.close')} onPress={props.onClose} />}
        />
      }
      footer={
        <PillButton
          title={t('mobile.requests.new')}
          icon={<Send size={18} strokeWidth={2.2} color={colors.primaryForeground} />}
          disabled={!ready}
          loading={send.isPending}
          onPress={() => void submit()}
        />
      }
    >
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={[type.rowStrong, tabular]}>{`${dayName(own.date)}, ${shiftText(own)}`}</Text>
        <Text style={type.label}>{t('mobile.roster.withWhom')}</Text>
        {colleagues.isPending ? <ActivityIndicator color={colors.primary} /> : null}
        {colleagues.error ? <ProblemText problem={problemFrom(colleagues.error)} /> : null}
        {colleagues.data?.length === 0 ? (
          <Text style={type.secondary}>{t('mobile.roster.nobody')}</Text>
        ) : null}
        {colleagues.data && colleagues.data.length > 0 ? (
          <Group>
            {colleagues.data.map((one) => (
              <Row
                key={one.userId}
                title={one.fullName}
                subtitle={one.position}
                value={shiftText(one.day)}
                checked={one.userId === peerId}
                role="radio"
                disabled={!swappable(own, one.day)}
                onPress={() => {
                  setPeerId(one.userId);
                  setError(null);
                }}
              />
            ))}
          </Group>
        ) : null}
        {peer ? (
          <>
            <View style={styles.chips}>
              <ChoiceChip
                label={t('mobile.roster.sameDay')}
                selected={!back}
                onWhite
                onPress={() => setBack(false)}
              />
              <ChoiceChip
                label={t('mobile.roster.otherDay')}
                icon={<ArrowLeftRight size={16} strokeWidth={2.2} color={colors.primary} />}
                selected={back}
                onWhite
                onPress={() => setBack(true)}
              />
            </View>
            {back ? (
              <>
                <Text style={type.secondary}>{t('mobile.roster.otherDayHint')}</Text>
                <MonthCalendar
                  month={month}
                  onMonth={setMonth}
                  today={props.today}
                  value={backDate}
                  min={props.today}
                  max={
                    lastDay < addDays(props.today, ROSTER_LIMITS.maxFutureDays) ? lastDay : own.date
                  }
                  onPick={(date) => {
                    setError(null);
                    if (date !== own.date) setBackDate(date);
                  }}
                />
              </>
            ) : null}
            <Text style={type.label}>{t('mobile.roster.result')}</Text>
            {changes(peer, own.date, own, peer.day)}
            {back && backDate && mine && theirs ? changes(peer, backDate, mine, theirs) : null}
            {pointless ? (
              <Text style={[type.body, styles.error]}>{t('mobile.roster.sameShift')}</Text>
            ) : null}
            <TextField
              label={t('mobile.requests.note')}
              value={note}
              onChangeText={setNote}
              maxLength={ROSTER_LIMITS.maxNote}
              multiline
            />
          </>
        ) : null}
        {error ? <Text style={[type.body, styles.error]}>{error}</Text> : null}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: PAGE.padding, gap: PAGE.gap, flexGrow: 1 },
  section: { marginTop: 0, marginBottom: -spacing.sm },
  month: { gap: PAGE.gap },
  right: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  muted: { color: colors.muted },
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
  cancel: { alignSelf: 'flex-start', paddingHorizontal: spacing.lg },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: 0 },
  form: { padding: spacing.lg, gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  change: { gap: spacing.xs },
  error: { color: colors.destructive },
});
