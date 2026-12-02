import { useRouter } from 'expo-router';
import { CheckCircle2, Video } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../src/api/problem';
import { type ReviewVoid, useReviewVoid, useVoidReviews } from '../../src/api/pos-approvals';
import { ubDate, ubTime } from '../../src/dates/dates';
import { formatMnt, formatQty } from '../../src/format/format';
import { colors, spacing } from '../../src/theme/tokens';
import { PillButton, Segmented } from '../../src/ui/controls';
import { EmptyState, ProblemText } from '../../src/ui/kit';
import { Page } from '../../src/ui/layout';
import { Card, Pill } from '../../src/ui/staff-kit';
import { StoreHeader } from '../../src/ui/store-header';
import { Text } from '../../src/ui/text';

type Tab = 'open' | 'done';

/**
 * «Касс засвар» (ADR-0270): the camera operator's list of the tills' corrections — a removed line,
 * a lowered quantity, a cancelled cart — with the goods, the day and the time, the cashier and who
 * approved it. They check each one against the cameras and mark it checked; a checked one names
 * the camera operator.
 */
export default function VoidReviewsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>('open');
  const list = useVoidReviews(tab === 'done');
  const rows = list.data?.data ?? [];

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.voidReviews.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />
        }
      >
        <Segmented<Tab>
          label={t('mobile.voidReviews.title')}
          options={[
            { value: 'open', label: t('mobile.voidReviews.open') },
            { value: 'done', label: t('mobile.voidReviews.done') },
          ]}
          value={tab}
          onChange={setTab}
        />
        {list.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : list.error ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(list.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void list.refetch()}
            />
          </View>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Video size={44} strokeWidth={1.5} color={colors.input} />}
            title={
              tab === 'open' ? t('mobile.voidReviews.emptyOpen') : t('mobile.voidReviews.emptyDone')
            }
          />
        ) : (
          rows.map((entry) => <VoidCard key={entry.id} entry={entry} />)
        )}
      </ScrollView>
    </Page>
  );
}

function VoidCard({ entry }: { entry: ReviewVoid }) {
  const { t } = useTranslation();
  const review = useReviewVoid();
  const checked = entry.reviewedAt !== null;
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.when}>{`${ubDate(entry.voidedAt)} ${ubTime(entry.voidedAt)}`}</Text>
        <Pill
          label={t(`mobile.voidReviews.reasons.${entry.reason}`)}
          tone={entry.reason === 'CART_CANCELLED' ? 'bad' : 'warn'}
        />
      </View>
      <Text style={styles.meta}>
        {t('mobile.voidReviews.where', {
          till: entry.tillCode,
          cashier: entry.cashierName ?? '—',
        })}
      </Text>
      <Text style={styles.meta}>
        {t('mobile.voidReviews.approvedBy', { name: entry.approvedByName ?? '—' })}
      </Text>
      <View style={styles.lines}>
        {entry.lines.map((line) => (
          <View key={line.lineNo} style={styles.line}>
            <Text style={styles.lineName} numberOfLines={2}>
              {line.productName}
            </Text>
            <Text style={styles.lineQty}>
              {t('mobile.voidReviews.qty', { qty: formatQty(line.qty), uom: line.uomName })}
            </Text>
            <Text style={styles.lineTotal}>{formatMnt(line.total)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.foot}>
        <Text style={styles.total}>{formatMnt(entry.total)}</Text>
        {checked ? (
          <View style={styles.checked}>
            <CheckCircle2 size={18} color={colors.success} />
            <Text style={styles.checkedText}>
              {t('mobile.voidReviews.checkedBy', {
                name: entry.reviewedByName ?? '—',
                at: entry.reviewedAt
                  ? `${ubDate(entry.reviewedAt)} ${ubTime(entry.reviewedAt)}`
                  : '',
              })}
            </Text>
          </View>
        ) : (
          <PillButton
            title={t('mobile.voidReviews.check')}
            height={40}
            loading={review.isPending}
            onPress={() => review.mutate(entry.id)}
          />
        )}
      </View>
      {review.error ? <ProblemText problem={problemFrom(review.error)} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  card: { gap: spacing.sm },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  when: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  meta: { fontSize: 14, color: colors.muted },
  lines: { gap: spacing.xs, paddingVertical: spacing.xs },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineName: { flex: 1, fontSize: 15, color: colors.foreground },
  lineQty: { fontSize: 15, color: colors.label2 },
  lineTotal: { fontSize: 15, color: colors.foreground, minWidth: 72, textAlign: 'right' },
  foot: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  total: { fontSize: 17, fontWeight: '700', color: colors.foreground },
  checked: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 1 },
  checkedText: { fontSize: 14, color: colors.success, flexShrink: 1 },
});
