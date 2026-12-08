import { useRouter } from 'expo-router';
import {
  CalendarCheck,
  Camera,
  ChevronRight,
  PackageOpen,
  Plus,
  TriangleAlert,
  Undo2,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { problemFrom } from '../../../src/api/problem';
import {
  type StoreReceivingStatus,
  type StoreReceivingSummary,
  useOpenReceivingDays,
  useStoreReceivingContext,
  useStoreReceivingCounts,
  useStoreReceivings,
} from '../../../src/api/store-receivings';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt } from '../../../src/format/format';
import { receivingTone } from '../../../src/receivings/tones';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

const FILTERS = ['ALL', 'OPEN', 'SUBMITTED', 'APPROVED'] as const;
type Filter = (typeof FILTERS)[number];

/**
 * «Бараа хүлээн авалт» (ADR-0272): the supermarket's delivery notes, newest first, by status. The
 * seller starts a new one at the bottom; the floor organizer sees how many wait for review and a
 * seller how many came back to fix.
 */
export default function ReceivingsHomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const context = useStoreReceivingContext();
  const counts = useStoreReceivingCounts(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const status: StoreReceivingStatus | null = filter === 'ALL' ? null : filter;
  const list = useStoreReceivings(status);
  // The organizer's open days (ADR-0307): the sellers scan into these first.
  const days = useOpenReceivingDays();
  const openDays = days.data?.data ?? [];
  const rows = useMemo(() => (list.data?.pages ?? []).flatMap((page) => page.data), [list.data]);
  const stores = context.data?.storeWarehouses ?? [];
  const noStore = context.data !== undefined && stores.length === 0;
  const mayCreate = (context.data?.mayManage ?? false) || (context.data?.mayApprove ?? false);
  const waiting = counts.data?.submitted ?? 0;
  const returned = counts.data?.returned ?? 0;

  const renderRow = ({ item, index }: { item: StoreReceivingSummary; index: number }) => {
    const at = item.submittedAt ?? item.createdAt;
    return (
      <View
        style={[
          styles.cell,
          index === 0 && styles.firstCell,
          index === rows.length - 1 && styles.lastCell,
        ]}
      >
        {index > 0 ? <Separator /> : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push(`/receivings/${item.id}`)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.grow}>
            <View style={styles.rowTop}>
              <Text style={[type.rowStrong, styles.rowTitle]} numberOfLines={1}>
                {item.supplierName}
              </Text>
              <Pill
                label={t(`pos.receivings.statuses.${item.status}`)}
                tone={receivingTone(item.status)}
              />
            </View>
            <Text style={[type.secondary, tabular]} numberOfLines={1}>
              {[
                `${shortDate(ubDate(at))} ${ubTime(at)}`,
                t('mobile.receivings.lineCount', { n: item.lineCount }),
                `${formatMnt(item.totalAmount)}₮`,
                item.supplierDocNo,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <Text style={type.secondary} numberOfLines={1}>
              {[stores.length > 1 ? item.warehouseName : null, item.createdByName]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {item.status === 'OPEN' && item.returnNote ? (
              <Pill
                label={t('mobile.receivings.returnedNote', { reason: item.returnNote })}
                tone="warn"
                icon={Undo2}
                style={styles.badge}
              />
            ) : item.status === 'OPEN' && !item.hasPhoto ? (
              <Pill
                label={t('pos.receivings.noPhoto')}
                tone="neutral"
                icon={Camera}
                style={styles.badge}
              />
            ) : null}
          </View>
          <ChevronRight size={18} strokeWidth={2.4} color={colors.input} style={styles.chevron} />
        </Pressable>
      </View>
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.receivings.title')}
        subtitle={stores.length === 1 ? (stores[0]?.name ?? null) : null}
        onBack={() => router.back()}
      />
      {noStore ? (
        <View style={styles.center}>
          <EmptyState
            icon={<PackageOpen size={48} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.receivings.noStore')}
            hint={t('mobile.receivings.noStoreHint')}
          />
        </View>
      ) : context.error && !context.data ? (
        <View style={styles.center}>
          <ProblemText problem={problemFrom(context.error)} />
          <PillButton
            title={t('common.retry')}
            variant="soft"
            height={44}
            onPress={() => void context.refetch()}
          />
        </View>
      ) : (
        <>
          {waiting > 0 || returned > 0 ? (
            <View style={styles.notices}>
              {waiting > 0 ? (
                <Notice icon={TriangleAlert} tone="warn">
                  {t('mobile.receivings.waiting', { count: waiting })}
                </Notice>
              ) : null}
              {returned > 0 ? (
                <Notice icon={Undo2} tone="warn">
                  {t('mobile.receivings.returnedCount', { count: returned })}
                </Notice>
              ) : null}
            </View>
          ) : null}
          {openDays.length > 0 ? (
            <View style={styles.days}>
              <Text style={type.secondary}>{t('mobile.receivings.openDays')}</Text>
              {openDays.map((day) => (
                <Pressable
                  key={day.id}
                  accessibilityRole="button"
                  onPress={() => router.push(`/receivings/day/${day.id}`)}
                  style={({ pressed }) => [styles.day, pressed && styles.pressed]}
                >
                  <CalendarCheck size={22} strokeWidth={2} color={colors.primary} />
                  <View style={styles.grow}>
                    <Text style={type.rowStrong} numberOfLines={1}>
                      {[day.businessDate, day.warehouseName].join(' · ')}
                    </Text>
                    <Text style={[type.secondary, tabular]} numberOfLines={1}>
                      {[
                        day.note,
                        t('mobile.receivings.daySuppliers', {
                          matched: day.matchedCount,
                          total: day.supplierCount,
                        }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                  <ChevronRight size={18} strokeWidth={2.4} color={colors.input} />
                </Pressable>
              ))}
            </View>
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
            style={styles.chipRow}
          >
            {FILTERS.map((entry) => (
              <ChoiceChip
                key={entry}
                compact
                onWhite={false}
                label={t(`mobile.receivings.filters.${entry}`)}
                selected={filter === entry}
                onPress={() => setFilter(entry)}
              />
            ))}
          </ScrollView>
          <FlatList
            data={rows}
            keyExtractor={(row) => String(row.id)}
            renderItem={renderRow}
            style={styles.fill}
            contentContainerStyle={styles.list}
            onEndReachedThreshold={0.5}
            onEndReached={() => {
              if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
            }}
            refreshControl={
              <RefreshControl
                refreshing={list.isRefetching && !list.isFetchingNextPage}
                onRefresh={() => {
                  void context.refetch();
                  void counts.refetch();
                  void list.refetch();
                  void days.refetch();
                }}
              />
            }
            ListEmptyComponent={
              list.isLoading ? (
                <ActivityIndicator style={styles.loading} color={colors.primary} />
              ) : list.error ? (
                <ProblemText problem={problemFrom(list.error)} style={styles.problem} />
              ) : (
                <EmptyState
                  icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
                  title={t('mobile.receivings.empty')}
                  hint={t('mobile.receivings.emptyHint')}
                />
              )
            }
            ListFooterComponent={
              list.isFetchingNextPage ? (
                <ActivityIndicator style={styles.loading} color={colors.primary} />
              ) : null
            }
          />
          {mayCreate ? (
            <FooterBar>
              <PillButton
                title={t('mobile.receivings.newNote')}
                icon={<Plus size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
                style={styles.fill}
                disabled={stores.length === 0}
                onPress={() => router.push('/receivings/new')}
              />
            </FooterBar>
          ) : null}
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  center: { flex: 1, justifyContent: 'center', padding: spacing.lg, gap: spacing.md },
  notices: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  days: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  day: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  chipRow: { flexGrow: 0 },
  chips: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  firstCell: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  lastCell: { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: 64,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowTitle: { flex: 1, minWidth: 0 },
  badge: { marginTop: 2, alignSelf: 'flex-start' },
  chevron: { marginTop: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: spacing.md },
});
