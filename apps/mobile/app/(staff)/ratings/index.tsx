import { type KpiRatingOutcome, kpiRatingNeedsComment } from '@tugeel/shared/payroll';
import { useRouter } from 'expo-router';
import { CheckCheck, ClipboardCheck, MessageSquareText } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToday } from '../../../src/api/community';
import { problemFrom } from '../../../src/api/problem';
import { mayRateEveryone } from '../../../src/payroll/logic';
import {
  type RatingEntry,
  useRatingsMonth,
  useRatingsStatus,
  useSaveRatings,
} from '../../../src/payroll/ratings-api';
import {
  mayRate,
  type RatingGroup,
  ratingKey,
  ratingPeriods,
  ratingProgress,
  type RatingsScope,
  searchedRatings,
} from '../../../src/payroll/ratings-logic';
import {
  MonthBar,
  OutcomeChoices,
  OutcomePill,
  RatingPhotos,
  usePeriodTitle,
} from '../../../src/payroll/ratings-parts';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton, SearchField, Segmented } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet } from '../../../src/ui/sheet';
import { Card, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const SCOPES: readonly RatingsScope[] = ['MINE', 'ALL'];
/** How many days and weeks are drawn at first: a phone does not build a whole month at once. */
const PERIODS_AT_ONCE = 6;
/** With this many people a name is quicker typed than found. */
const SEARCH_FROM = 8;

/**
 * «KPI-ийн үнэлгээ» (ADR-0385): the people whose KPI items this person rates, by day and week; HR
 * turns to everyone's and rates in an evaluator's place. A good rating is one press («Бүгд Сайн»
 * for an item's whole list, asked once more); «Дунд» and «Муу» open the page that asks why. What
 * was just rated stays on the list until it is left, so a wrong press is put right on the spot.
 */
export default function KpiRatingsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const problemText = useProblemText();
  const titleOf = usePeriodTitle();
  const { me } = useSignedIn();
  const latest = useToday().slice(0, 7);
  const status = useRatingsStatus();
  const everyone = mayRateEveryone(me);
  const evaluator = status.data?.evaluator ?? false;
  const [month, setMonth] = useState(latest);
  const [chosenScope, setChosenScope] = useState<RatingsScope | null>(null);
  // HR who rates nobody of their own starts at everyone's.
  const scope: RatingsScope = !everyone ? 'MINE' : (chosenScope ?? (evaluator ? 'MINE' : 'ALL'));
  const [given, setGiven] = useState(false);
  const [search, setSearch] = useState('');
  const [periodsShown, setPeriodsShown] = useState(PERIODS_AT_ONCE);
  const [justRated, setJustRated] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<readonly RatingEntry[]>([]);
  const [asking, setAsking] = useState(false);
  const ratings = useRatingsMonth(month, scope);
  const save = useSaveRatings();
  const data = ratings.data;

  const toRate = useMemo(
    () => (data?.entries ?? []).filter((entry) => entry.due && mayRate(me, entry)).length,
    [data, me],
  );
  const people = useMemo(
    () => new Set((data?.entries ?? []).map((entry) => entry.userId)).size,
    [data],
  );
  const periods = useMemo(
    () =>
      ratingPeriods(
        searchedRatings(data?.entries ?? [], search).filter(
          (entry) => given || (entry.due && mayRate(me, entry)) || justRated.has(ratingKey(entry)),
        ),
      ),
    [data, search, given, justRated, me],
  );
  const drawn = periods.slice(0, periodsShown);
  const progress = useMemo(() => ratingProgress(data?.entries ?? []), [data]);

  /** Another list: what was just rated leaves it, and it starts from its newest days. */
  const startOver = () => {
    setJustRated(new Set());
    setPeriodsShown(PERIODS_AT_ONCE);
  };
  const send = (entries: readonly RatingEntry[], outcome: KpiRatingOutcome) => {
    setJustRated((keys) => new Set([...keys, ...entries.map(ratingKey)]));
    save.mutate(
      entries.map((entry) => ({
        userId: entry.userId,
        itemKey: entry.itemKey,
        date: entry.date,
        outcome,
        comment: null,
      })),
      {
        onSuccess: () =>
          toast.show({ message: t('payroll.web.ratings.saved', { count: entries.length }) }),
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };
  const openEntry = (entry: RatingEntry, outcome: KpiRatingOutcome | null) => {
    setJustRated((keys) => new Set([...keys, ratingKey(entry)]));
    router.push({
      pathname: '/ratings/rate',
      params: { month, scope, entry: ratingKey(entry), ...(outcome ? { outcome } : {}) },
    });
  };
  const choose = (entry: RatingEntry, outcome: KpiRatingOutcome) => {
    if (entry.rating?.outcome === outcome) return;
    // A reason to write, or one already written that a single press would drop: the entry's page.
    if (kpiRatingNeedsComment(outcome) || entry.rating?.comment) openEntry(entry, outcome);
    else send([entry], outcome);
  };
  const waitingOf = (group: RatingGroup) =>
    data?.closed ? [] : group.entries.filter((entry) => entry.due && mayRate(me, entry));

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.kpiRatings')} onBack={() => router.back()}>
        <MonthBar
          month={month}
          latest={latest}
          onChange={(next) => {
            setMonth(next);
            startOver();
          }}
        />
      </StoreHeader>
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={ratings.isRefetching && !save.isPending}
            onRefresh={() => {
              startOver();
              void ratings.refetch();
            }}
          />
        }
      >
        {everyone && evaluator ? (
          <Segmented
            label={t('payroll.web.ratings.scope')}
            options={SCOPES.map((value) => ({
              value,
              label: t(`payroll.web.ratings.scopes.${value}`),
            }))}
            value={scope}
            onChange={(next) => {
              setChosenScope(next);
              startOver();
            }}
          />
        ) : null}
        {ratings.isPending || (everyone && status.isPending) ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : ratings.error || !data ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(ratings.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void ratings.refetch()}
            />
          </View>
        ) : (
          <>
            <View style={styles.filters}>
              <ChoiceChip
                label={t('payroll.web.ratings.pending', { count: data.closed ? 0 : toRate })}
                selected={!given}
                onPress={() => {
                  setGiven(false);
                  startOver();
                }}
                hitSlop={CHIP_ROOM}
              />
              <ChoiceChip
                label={t('payroll.app.ratings.all')}
                selected={given}
                onPress={() => {
                  setGiven(true);
                  startOver();
                }}
                hitSlop={CHIP_ROOM}
              />
            </View>
            {people >= SEARCH_FROM ? (
              <SearchField
                accessibilityLabel={t('payroll.app.ratings.search')}
                placeholder={t('payroll.app.ratings.search')}
                value={search}
                onChangeText={setSearch}
              />
            ) : null}
            {data.closed ? <Notice>{t('payroll.web.ratings.closed')}</Notice> : null}
            {drawn.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck size={40} strokeWidth={1.5} color={colors.input} />}
                title={
                  search.trim() !== ''
                    ? t('common.noMatches')
                    : data.entries.length === 0
                      ? t('payroll.web.ratings.empty')
                      : t('payroll.web.ratings.allDone')
                }
              />
            ) : null}
            {drawn.map((period) => (
              <View key={period.key} style={styles.period}>
                <Text accessibilityRole="header" style={[type.sectionTitle, styles.day]}>
                  {titleOf(period.first)}
                </Text>
                {period.groups.map((group) => {
                  const waiting = waitingOf(group);
                  const done = progress.get(group.key);
                  return (
                    <Card key={group.key} flush>
                      <View style={styles.item}>
                        <View style={styles.flex}>
                          <Text style={type.bodyStrong}>{group.first.itemName}</Text>
                          {/* Nobody is due before somebody comes to work that day. */}
                          {done && done.total > 0 ? (
                            <Text style={[type.secondary, tabular]}>
                              {t('payroll.app.ratings.progress', done)}
                            </Text>
                          ) : null}
                        </View>
                        {waiting.length > 1 ? (
                          <PillButton
                            title={t('payroll.app.ratings.allGood')}
                            icon={<CheckCheck size={18} strokeWidth={2.2} color={colors.link} />}
                            variant="soft"
                            height={TOUCH}
                            style={styles.allGood}
                            disabled={save.isPending}
                            onPress={() => {
                              setAsked(waiting);
                              setAsking(true);
                            }}
                          />
                        ) : null}
                      </View>
                      {group.entries.map((entry) => (
                        <View key={ratingKey(entry)}>
                          <Separator inset={0} />
                          <Person
                            entry={entry}
                            closed={data.closed}
                            showEvaluator={scope === 'ALL'}
                            onChoose={(outcome) => choose(entry, outcome)}
                            onOpen={() => openEntry(entry, null)}
                          />
                        </View>
                      ))}
                    </Card>
                  );
                })}
              </View>
            ))}
            {periods.length > drawn.length ? (
              <PillButton
                title={t('payroll.app.ratings.earlier', { count: periods.length - drawn.length })}
                variant="white"
                onPress={() => setPeriodsShown((count) => count + PERIODS_AT_ONCE)}
              />
            ) : data.kpiFrom && data.kpiFrom.slice(0, 7) >= data.month ? (
              <Text style={[type.secondary, styles.start]}>
                {t('payroll.web.ratings.startsOn', { date: data.kpiFrom.replaceAll('-', '.') })}
              </Text>
            ) : null}
          </>
        )}
      </ScrollView>
      <ActionSheet
        visible={asking}
        title={t('payroll.app.ratings.allGoodTitle', { count: asked.length })}
        message={[
          asked[0]?.itemName,
          asked.map((entry) => entry.fullName).join(', '),
          t('payroll.app.ratings.allGoodHint'),
        ]
          .filter(Boolean)
          .join('\n')}
        actions={[
          {
            label: t('payroll.app.ratings.allGoodConfirm'),
            onPress: () => {
              setAsking(false);
              send(asked, 'GOOD');
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(false)}
      />
    </Page>
  );
}

/** One person's line of an item: the name, the four buttons, then what was written and pictured. */
function Person({
  entry,
  closed,
  showEvaluator,
  onChoose,
  onOpen,
}: {
  entry: RatingEntry;
  closed: boolean;
  showEvaluator: boolean;
  onChoose: (outcome: KpiRatingOutcome) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { me } = useSignedIn();
  const { rating } = entry;
  const open = !closed && mayRate(me, entry);
  const about = [
    entry.position,
    showEvaluator && entry.evaluatorUserId !== me.id
      ? entry.evaluatorName
        ? t('payroll.web.ratings.evaluator', { name: entry.evaluatorName })
        : t('payroll.web.ratings.noEvaluator')
      : null,
  ].filter(Boolean);
  return (
    <View style={styles.person}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text style={type.rowStrong}>{entry.fullName}</Text>
          <Text style={type.secondary}>{about.join(' · ')}</Text>
          {entry.worked ? null : (
            <Pill label={t('payroll.web.ratings.noPunch')} tone="neutral" style={styles.noPunch} />
          )}
        </View>
        {open ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('payroll.web.ratings.openFor', { name: entry.fullName })}
            onPress={onOpen}
            style={({ pressed }) => [styles.more, pressed && styles.morePressed]}
          >
            <MessageSquareText size={20} strokeWidth={2} color={colors.primary} />
          </Pressable>
        ) : rating ? (
          <OutcomePill outcome={rating.outcome} />
        ) : null}
      </View>
      {open ? (
        <OutcomeChoices
          value={rating?.outcome ?? null}
          label={`${entry.fullName}: ${entry.itemName}`}
          onChoose={onChoose}
        />
      ) : entry.userId === me.id && !closed ? (
        <Text style={type.secondary}>{t('payroll.app.ratings.self')}</Text>
      ) : null}
      {rating?.comment ? <Text style={type.body}>{rating.comment}</Text> : null}
      {rating ? <RatingPhotos photos={rating.photos} /> : null}
    </View>
  );
}

const CHIP_ROOM = { top: 6, bottom: 6 };

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  filters: { flexDirection: 'row', gap: spacing.sm },
  period: { gap: spacing.sm, marginTop: spacing.xs },
  day: { paddingHorizontal: spacing.xs },
  start: { textAlign: 'center' },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 2,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    minHeight: 60,
  },
  allGood: { paddingHorizontal: spacing.md, gap: 6 },
  person: { gap: spacing.sm, paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  noPunch: { marginTop: spacing.xs },
  more: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -6,
    backgroundColor: colors.secondary,
  },
  morePressed: { backgroundColor: colors.fill },
});
