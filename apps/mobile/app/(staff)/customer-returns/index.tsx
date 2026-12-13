import { CUSTOMER_RETURN_FILTERS } from '@tugeel/shared/finance';
import { useRouter } from 'expo-router';
import { ChevronRight, PackageOpen, Plus } from 'lucide-react-native';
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
import {
  type CustomerReturn,
  type CustomerReturnFilter,
  useCustomerReturns,
} from '../../../src/api/customer-returns';
import { problemFrom } from '../../../src/api/problem';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt } from '../../../src/format/format';
import { CUSTOMER_RETURN_ENTER_RIGHT } from '../../../src/state/phase';
import { useSignedIn } from '../../../src/state/session';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar, Pill, type Tone } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

const K = 'inventory.customerReturns';

function returnTone(status: CustomerReturn['status']): Tone {
  return status === 'CONFIRMED'
    ? 'ok'
    : status === 'PENDING' || status === 'PARTIAL'
      ? 'warn'
      : 'neutral';
}

/**
 * «Агуулахын буцаалт» (ADR-0351): what still waits first. The accountant sees every return and
 * records a new one with «Буцаалт бүртгэх»; a keeper sees only the returns of their own
 * warehouses and opens one to confirm what arrived.
 */
export default function CustomerReturnsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { me } = useSignedIn();
  const mayEnter = me.permissions.includes(CUSTOMER_RETURN_ENTER_RIGHT);
  const [filter, setFilter] = useState<CustomerReturnFilter>('WAITING');
  const [keeperError, setKeeperError] = useState(false);
  const list = useCustomerReturns(filter, keeperError);
  const rows = useMemo(() => (list.data?.pages ?? []).flatMap((page) => page.data), [list.data]);

  const renderRow = ({ item, index }: { item: CustomerReturn; index: number }) => {
    const done = item.parts.filter((part) => part.status !== 'PENDING').length;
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
          onPress={() => router.push(`/customer-returns/${item.id}`)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.grow}>
            <View style={styles.rowTop}>
              <Text style={[type.rowStrong, styles.rowTitle]} numberOfLines={1}>
                {item.customerName}
              </Text>
              <Pill label={t(`${K}.status.${item.status}`)} tone={returnTone(item.status)} />
            </View>
            <Text style={[type.secondary, tabular]} numberOfLines={1}>
              {[
                item.orderNumber ?? item.invoiceNumber,
                t('mobile.receivings.lineCount', { n: item.lineCount }),
                `${formatMnt(item.amount)}₮`,
              ].join(' · ')}
            </Text>
            <Text style={type.secondary} numberOfLines={1}>
              {[
                `${shortDate(ubDate(item.createdAt))} ${ubTime(item.createdAt)}`,
                item.parts.map((part) => part.warehouseName).join(', '),
              ].join(' · ')}
            </Text>
            <View style={styles.pills}>
              {item.parts.length > 1 ? (
                <Pill
                  label={t(`${K}.partsProgress`, { done, all: item.parts.length })}
                  tone="neutral"
                />
              ) : null}
              {item.keeperErrorCount > 0 ? <Pill label={t(`${K}.keeperError`)} tone="bad" /> : null}
            </View>
          </View>
          <ChevronRight size={18} strokeWidth={2.4} color={colors.input} style={styles.chevron} />
        </Pressable>
      </View>
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t(`${K}.title`)} onBack={() => router.back()} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        style={styles.chipRow}
      >
        {CUSTOMER_RETURN_FILTERS.map((entry) => (
          <ChoiceChip
            key={entry}
            compact
            onWhite={false}
            label={t(`${K}.filters.${entry}`)}
            selected={filter === entry}
            onPress={() => setFilter(entry)}
          />
        ))}
        <ChoiceChip
          compact
          onWhite={false}
          label={t(`${K}.keeperError`)}
          selected={keeperError}
          onPress={() => setKeeperError(!keeperError)}
        />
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
            onRefresh={() => void list.refetch()}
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
              title={t(`${K}.empty`)}
            />
          )
        }
        ListFooterComponent={
          list.isFetchingNextPage ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : null
        }
      />
      {mayEnter ? (
        <FooterBar>
          <PillButton
            title={t(`${K}.create`)}
            icon={<Plus size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
            style={styles.fill}
            onPress={() => router.push('/customer-returns/new')}
          />
        </FooterBar>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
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
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chevron: { marginTop: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: spacing.md },
});
