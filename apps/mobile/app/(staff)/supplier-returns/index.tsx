import { useRouter } from 'expo-router';
import { Check, ChevronRight, MapPin, PackageOpen, Plus, Settings } from 'lucide-react-native';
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
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import {
  type SupplierReturnFilter,
  type SupplierReturnSummary,
  useSupplierReturnContext,
  useSupplierReturns,
  useSupplierReturnWrites,
} from '../../../src/api/supplier-returns';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt } from '../../../src/format/format';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { FooterBar, Notice, Pill, type Tone } from '../../../src/ui/staff-kit';
import { HeaderIconButton, StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const FILTERS: readonly SupplierReturnFilter[] = ['OPEN', 'POSTED', 'ALL'];

function returnTone(status: SupplierReturnSummary['status']): Tone {
  return status === 'POSTED' ? 'ok' : status === 'CANCELLED' ? 'neutral' : 'warn';
}

/**
 * «Нийлүүлэгчийн буцаалт» (ADR-0328): the returns being recorded first; any of them can be opened
 * and added to, each person's goods leaving from the location set under «Тохиргоо» (the gear).
 * «Буцаалт үүсгэх» starts a new one for a supplier.
 */
export default function SupplierReturnsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const context = useSupplierReturnContext();
  const writes = useSupplierReturnWrites();
  const [filter, setFilter] = useState<SupplierReturnFilter>('OPEN');
  const [settings, setSettings] = useState(false);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const list = useSupplierReturns(filter);
  const rows = useMemo(() => (list.data?.pages ?? []).flatMap((page) => page.data), [list.data]);
  const locations = context.data?.locations ?? [];
  const locationId = context.data?.locationId ?? null;
  const location = locations.find((row) => row.id === locationId)?.name ?? null;

  const choose = async (warehouseId: number) => {
    setProblem(null);
    try {
      await writes.setLocation.mutateAsync(warehouseId);
      setSettings(false);
      toast.show({ message: t('inventory.supplierReturns.locationSaved') });
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const renderRow = ({ item, index }: { item: SupplierReturnSummary; index: number }) => (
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
        onPress={() => router.push(`/supplier-returns/${item.id}`)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.grow}>
          <View style={styles.rowTop}>
            <Text style={[type.rowStrong, styles.rowTitle]} numberOfLines={1}>
              {item.supplierName}
            </Text>
            <Pill
              label={
                item.status === 'DRAFT'
                  ? t('inventory.supplierReturns.recording')
                  : t(`inventory.docStatus.${item.status}`)
              }
              tone={returnTone(item.status)}
            />
          </View>
          <Text style={[type.secondary, tabular]} numberOfLines={1}>
            {[
              `${shortDate(ubDate(item.createdAt))} ${ubTime(item.createdAt)}`,
              t('mobile.receivings.lineCount', { n: item.lineCount }),
              `${formatMnt(item.total)}₮`,
              item.number,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <Text style={type.secondary} numberOfLines={1}>
            {[item.warehouseName, item.createdByName].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <ChevronRight size={18} strokeWidth={2.4} color={colors.input} style={styles.chevron} />
      </Pressable>
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('inventory.supplierReturns.title')}
        subtitle={location}
        onBack={() => router.back()}
        right={
          <HeaderIconButton
            icon={<Settings size={22} strokeWidth={2.2} color={colors.primaryForeground} />}
            label={t('inventory.supplierReturns.settings')}
            onPress={() => setSettings(true)}
          />
        }
      />
      {context.data && locationId === null ? (
        <View style={styles.notices}>
          <Notice icon={MapPin} tone="warn">
            {t('inventory.supplierReturns.noLocation')}
          </Notice>
        </View>
      ) : null}
      {context.error && !context.data ? (
        <View style={styles.notices}>
          <ProblemText problem={problemFrom(context.error)} />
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
            label={t(`inventory.supplierReturns.filters.${entry}`)}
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
              void list.refetch();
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
              title={t('inventory.supplierReturns.empty')}
            />
          )
        }
        ListFooterComponent={
          list.isFetchingNextPage ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : null
        }
      />
      <FooterBar>
        <PillButton
          title={t('inventory.supplierReturns.create')}
          icon={<Plus size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
          style={styles.fill}
          onPress={() =>
            locationId === null ? setSettings(true) : router.push('/supplier-returns/new')
          }
        />
      </FooterBar>

      <Sheet
        visible={settings}
        onClose={() => setSettings(false)}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={t('inventory.supplierReturns.settings')}
            right={<SheetClose onPress={() => setSettings(false)} label={t('common.close')} />}
          />
        }
      >
        <View style={styles.sheetBody}>
          <Text style={type.secondary}>{t('inventory.supplierReturns.locationHint')}</Text>
          <ProblemText problem={problem} />
          {locations.length === 0 ? (
            <Text style={type.secondary}>{t('inventory.supplierReturns.noLocations')}</Text>
          ) : (
            <View style={styles.card}>
              {locations.map((row, index) => (
                <View key={row.id}>
                  {index > 0 ? <Separator /> : null}
                  <Pressable
                    accessibilityRole="button"
                    disabled={writes.setLocation.isPending}
                    onPress={() => void choose(row.id)}
                    style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
                  >
                    <Text style={[type.row, styles.grow]}>{row.name}</Text>
                    {row.id === locationId ? (
                      <Check size={20} strokeWidth={2.4} color={colors.primary} />
                    ) : null}
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  notices: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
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
  chevron: { marginTop: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: spacing.md },
  sheetBody: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md },
  card: { backgroundColor: colors.fill, borderRadius: radii.card, overflow: 'hidden' },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.lg,
  },
});
