import { useRouter } from 'expo-router';
import { ClipboardCheck } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { useReceivedRatings } from '../../../src/payroll/ratings-api';
import { periodText, ratingKey } from '../../../src/payroll/ratings-logic';
import { MonthBar, OutcomePill, RatingPhotos } from '../../../src/payroll/ratings-parts';
import { useToday } from '../../../src/api/community';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Card } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/** «Миний үнэлгээ» (ADR-0385): the ratings this person got in a month, with the reasons and photos. */
export default function ReceivedRatingsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const latest = useToday().slice(0, 7);
  const [month, setMonth] = useState(latest);
  const ratings = useReceivedRatings(month);
  const entries = ratings.data ?? [];
  return (
    <Page edges={[]}>
      <StoreHeader title={t('payroll.app.ratings.mine')} onBack={() => router.back()}>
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
        ) : ratings.error ? (
          <ProblemText problem={problemFrom(ratings.error)} />
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<ClipboardCheck size={40} strokeWidth={1.5} color={colors.input} />}
            title={t('payroll.app.ratings.none')}
          />
        ) : (
          entries.map((entry) => {
            const { key, values } = periodText(entry);
            return (
              <Card key={ratingKey(entry)}>
                <View style={styles.entry}>
                  <View style={styles.head}>
                    <View style={styles.flex}>
                      <Text style={type.bodyStrong}>{entry.itemName}</Text>
                      <Text style={type.secondary}>{t(key, values)}</Text>
                    </View>
                    {entry.rating ? <OutcomePill outcome={entry.rating.outcome} /> : null}
                  </View>
                  {entry.rating?.comment ? (
                    <Text style={type.body}>{entry.rating.comment}</Text>
                  ) : null}
                  {entry.rating ? <RatingPhotos photos={entry.rating.photos} /> : null}
                  {entry.rating?.ratedByName ? (
                    <Text style={type.secondary}>
                      {t('payroll.app.scoredBy', { name: entry.rating.ratedByName })}
                    </Text>
                  ) : null}
                </View>
              </Card>
            );
          })
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  entry: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
