import { type KpiRatingOutcome, kpiRatingNeedsComment } from '@tugeel/shared/payroll';
import { useRouter } from 'expo-router';
import { Camera, ClipboardCheck } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { type RatingEntry, useMyRatings, useSaveRatings } from '../../../src/payroll/ratings-api';
import { periodText, ratingGroups, ratingKey } from '../../../src/payroll/ratings-logic';
import { MonthBar, OutcomeChips, RatingPhotos } from '../../../src/payroll/ratings-parts';
import { useToday } from '../../../src/api/community';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { ChoiceChip, CircleButton, PillButton } from '../../../src/ui/controls';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Card, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * «KPI-ийн үнэлгээ» (ADR-0385): the people whose KPI items this person rates, by day and week. A
 * good rating is one press («Үлдсэнийг Сайн» for the whole period); «Дунд» and «Муу» open the page
 * that asks why. Unrated ones first; the switch shows the given ones too.
 */
export default function KpiRatingsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const problemText = useProblemText();
  const latest = useToday().slice(0, 7);
  const [month, setMonth] = useState(latest);
  const [all, setAll] = useState(false);
  const ratings = useMyRatings(month);
  const save = useSaveRatings();
  const data = ratings.data;
  const groups = useMemo(() => ratingGroups(data?.entries ?? [], !all), [data, all]);

  const send = (entries: readonly RatingEntry[], outcome: KpiRatingOutcome) =>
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
  const openEntry = (entry: RatingEntry, outcome: KpiRatingOutcome | null) =>
    router.push({
      pathname: '/ratings/rate',
      params: { month, entry: ratingKey(entry), ...(outcome ? { outcome } : {}) },
    });
  const choose = (entry: RatingEntry, outcome: KpiRatingOutcome) => {
    if (entry.rating?.outcome === outcome) return;
    if (kpiRatingNeedsComment(outcome) || entry.rating?.comment) openEntry(entry, outcome);
    else send([entry], outcome);
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.kpiRatings')} onBack={() => router.back()}>
        <MonthBar month={month} latest={latest} onChange={setMonth} />
      </StoreHeader>
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={ratings.isRefetching}
            onRefresh={() => void ratings.refetch()}
          />
        }
      >
        {ratings.isPending ? (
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
                label={t('payroll.web.ratings.pending', { count: data.pending })}
                selected={!all}
                onPress={() => setAll(false)}
              />
              <ChoiceChip
                label={t('payroll.app.ratings.all')}
                selected={all}
                onPress={() => setAll(true)}
              />
            </View>
            {data.closed ? <Notice>{t('payroll.web.ratings.closed')}</Notice> : null}
            {groups.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck size={40} strokeWidth={1.5} color={colors.input} />}
                title={
                  data.entries.length === 0
                    ? t('payroll.web.ratings.empty')
                    : t('payroll.web.ratings.allDone')
                }
              />
            ) : null}
            {groups.map((group) => {
              const { key, values } = periodText(group.first);
              const waiting = data.closed ? [] : group.entries.filter((entry) => entry.due);
              return (
                <View key={group.key} style={styles.group}>
                  <SectionHeader>{group.first.itemName}</SectionHeader>
                  <Text style={type.secondary}>{t(key, values)}</Text>
                  {waiting.length > 1 ? (
                    <PillButton
                      title={t('payroll.web.ratings.allGood', { count: waiting.length })}
                      variant="soft"
                      disabled={save.isPending}
                      onPress={() => send(waiting, 'GOOD')}
                    />
                  ) : null}
                  {group.entries.map((entry) => (
                    <Card key={ratingKey(entry)}>
                      <View style={styles.entry}>
                        <View style={styles.head}>
                          <View style={styles.flex}>
                            <Text style={type.bodyStrong}>{entry.fullName}</Text>
                            <Text style={type.secondary}>{entry.position}</Text>
                          </View>
                          {entry.worked ? null : (
                            <Pill label={t('payroll.web.ratings.noPunch')} tone="neutral" />
                          )}
                          {data.closed ? null : (
                            <CircleButton
                              icon={<Camera size={20} strokeWidth={2} color={colors.primary} />}
                              label={`${entry.fullName}: ${t('payroll.app.ratings.more')}`}
                              style={styles.more}
                              onPress={() => openEntry(entry, null)}
                            />
                          )}
                        </View>
                        {data.closed ? null : (
                          <OutcomeChips
                            value={entry.rating?.outcome ?? null}
                            onChoose={(outcome) => choose(entry, outcome)}
                          />
                        )}
                        {entry.rating?.comment ? (
                          <Text style={type.body}>{entry.rating.comment}</Text>
                        ) : null}
                        {entry.rating ? <RatingPhotos photos={entry.rating.photos} /> : null}
                      </View>
                    </Card>
                  ))}
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  filters: { flexDirection: 'row', gap: spacing.sm },
  group: { gap: spacing.sm },
  entry: { gap: spacing.md },
  more: { backgroundColor: colors.accent },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
