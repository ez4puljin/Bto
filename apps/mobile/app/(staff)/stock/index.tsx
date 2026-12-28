import { useRouter } from 'expo-router';
import { ChevronRight, PackageOpen } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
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
  type MovementDocType,
  type StockMovement,
  type StockRow,
  useLocationMovements,
  useLocationStock,
  useStockLocations,
} from '../../../src/api/stock';
import { formatCount, formatQty } from '../../../src/format/format';
import { useDebounced } from '../../../src/state/use-debounced';
import { ALL_LOCATIONS, holdersOf } from '../../../src/stock/locations';
import { MovementRow } from '../../../src/stock/movement-row';
import { boxesOf, DOC_CHIPS, type Period, PERIODS, periodRange } from '../../../src/stock/rules';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { HeaderSearch } from '../../../src/transfers/header-search';
import { ScanSheet } from '../../../src/transfers/scan-sheet';
import { ChoiceChip, PillButton, Segmented } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

type Tab = 'STOCK' | 'MOVES';

/**
 * «Үлдэгдэл» (owner 2026-12-10): a store seller's own location. «Үлдэгдэл» lists every product the
 * location holds with its quantity (a search finds any product, the empty ones too) and opens a
 * product's history; «Хөдөлгөөн» is the location's report of what came in and went out today,
 * over a week or a month, by document. Only the stores of the seller's own scope are offered;
 * the warehouse lead (`inventory.stock.all`, owner 2026-12-23) gets every warehouse and hall, and
 * «Бүгд» with where each product stands. No cost is shown. The camera reads a product's barcode
 * into the search (owner 2026-12-28), so the scanned product is the list.
 */
export default function StockScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { all, locations, names, today, error, refetch } = useStockLocations();
  const stores = useMemo(
    () =>
      all && locations
        ? [{ id: ALL_LOCATIONS, name: t('mobile.stock.allLocations') }, ...locations]
        : (locations ?? []),
    [all, locations, t],
  );
  const [storeId, setStoreId] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>('STOCK');
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 350);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>('TODAY');
  const [docType, setDocType] = useState<MovementDocType | null>(null);

  // The first store once the context is there; a store that left the scope is dropped.
  useEffect(() => {
    if (stores.length === 0) return;
    if (storeId === null || !stores.some((store) => store.id === storeId)) {
      setStoreId(stores[0]?.id ?? null);
    }
  }, [stores, storeId]);

  const stock = useLocationStock(tab === 'STOCK' ? storeId : null, q);
  const rows = useMemo(() => (stock.data?.pages ?? []).flatMap((page) => page.data), [stock.data]);
  const total = stock.data?.pages[0]?.total ?? null;
  // Until a scanned code is answered the list before it is not shown: its first row would be read
  // as the scanned product.
  const looking =
    scanned !== null && scanned === text && (q !== scanned || stock.isPlaceholderData);

  const moves = useLocationMovements(
    tab === 'MOVES' && storeId !== null && today !== null
      ? {
          ...(storeId === ALL_LOCATIONS ? {} : { warehouseId: storeId }),
          ...periodRange(period, today),
          ...(docType ? { docType } : {}),
        }
      : null,
  );
  const movements = useMemo(
    () => (moves.data?.pages ?? []).flatMap((page) => page.data),
    [moves.data],
  );

  const noStore = locations !== undefined && stores.length === 0;
  const storeName = stores.find((store) => store.id === storeId)?.name ?? null;

  const renderStock = ({ item, index }: { item: StockRow; index: number }) => {
    const boxes = boxesOf(item.onHand, item.boxFactor);
    const everywhere = storeId === ALL_LOCATIONS;
    const reserved = everywhere ? '0' : (item.warehouses[0]?.reserved ?? '0');
    const holders = everywhere ? holdersOf(item.warehouses, names) : [];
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
          onPress={() =>
            router.push(
              `/stock/${item.product.id}?store=${storeId ?? 0}&name=${encodeURIComponent(item.product.name)}`,
            )
          }
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.grow}>
            <Text style={type.rowStrong} numberOfLines={2}>
              {item.product.name}
            </Text>
            <Text style={[type.secondary, tabular]} numberOfLines={1}>
              {[
                item.product.sku,
                boxes ? t('mobile.stock.boxes', { boxes: boxes.boxes, rest: boxes.rest }) : null,
                Number.parseFloat(reserved) > 0
                  ? t('mobile.stock.reserved', { qty: formatQty(reserved) })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {holders.length > 0 ? (
              <Text style={[type.secondary, tabular]}>
                {holders.map((one) => `${one.name} ${formatQty(one.onHand)}`).join(' · ')}
              </Text>
            ) : null}
          </View>
          <View style={styles.right}>
            <Text
              style={[type.rowStrong, tabular, Number.parseFloat(item.onHand) <= 0 && styles.none]}
            >
              {formatQty(item.onHand)}
            </Text>
            <Text style={type.secondary}>{item.product.baseUnitName}</Text>
          </View>
          <ChevronRight size={18} strokeWidth={2.4} color={colors.input} />
        </Pressable>
      </View>
    );
  };

  const renderMove = ({ item, index }: { item: StockMovement; index: number }) => (
    <View
      style={[
        styles.cell,
        index === 0 && styles.firstCell,
        index === movements.length - 1 && styles.lastCell,
      ]}
    >
      {index > 0 ? <Separator /> : null}
      <MovementRow
        movement={item}
        showProduct
        location={storeId === ALL_LOCATIONS ? names.get(item.warehouseId) : undefined}
      />
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.staffMenu.items.stock')}
        subtitle={
          all || stores.length === 1
            ? [
                storeName,
                total !== null && tab === 'STOCK' && !q
                  ? t('mobile.stock.count', { n: formatCount(total) })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : null
        }
        onBack={() => router.back()}
      >
        {!all && stores.length > 1 ? (
          <View style={styles.stores}>
            <Segmented
              options={stores.map((store) => ({ value: String(store.id), label: store.name }))}
              value={storeId === null ? null : String(storeId)}
              onChange={(value) => setStoreId(Number.parseInt(value, 10))}
              label={t('mobile.transfers.home.store')}
            />
          </View>
        ) : null}
        {!noStore && tab === 'STOCK' ? (
          <HeaderSearch
            value={text}
            onChangeText={setText}
            placeholder={t('mobile.stock.search')}
            accessibilityLabel={t('mobile.stock.search')}
            onClear={() => setText('')}
            onScan={() => setScanning(true)}
            scanLabel={t('mobile.stock.scan')}
          />
        ) : null}
      </StoreHeader>

      {noStore ? (
        <View style={styles.centered}>
          <EmptyState
            icon={<PackageOpen size={48} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.stock.noStore')}
            hint={t('mobile.stock.noStoreHint')}
          />
        </View>
      ) : error && (locations === undefined || today === null) ? (
        <View style={styles.centered}>
          <ProblemText problem={problemFrom(error)} />
          <PillButton title={t('common.retry')} variant="soft" height={44} onPress={refetch} />
        </View>
      ) : (
        <>
          {all ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chips}
              style={styles.chipRow}
            >
              {stores.map((store) => (
                <ChoiceChip
                  key={store.id}
                  compact
                  onWhite={false}
                  label={store.name}
                  selected={storeId === store.id}
                  onPress={() => setStoreId(store.id)}
                />
              ))}
            </ScrollView>
          ) : null}
          <View style={styles.tabs}>
            <Segmented
              options={[
                { value: 'STOCK' as const, label: t('mobile.stock.tabs.STOCK') },
                { value: 'MOVES' as const, label: t('mobile.stock.tabs.MOVES') },
              ]}
              value={tab}
              onChange={setTab}
            />
          </View>
          {tab === 'STOCK' ? (
            <FlatList
              key="stock"
              data={looking ? [] : rows}
              keyExtractor={(row) => String(row.product.id)}
              renderItem={renderStock}
              style={styles.fill}
              contentContainerStyle={styles.list}
              keyboardShouldPersistTaps="handled"
              onEndReachedThreshold={0.5}
              onEndReached={() => {
                if (!looking && stock.hasNextPage && !stock.isFetchingNextPage)
                  void stock.fetchNextPage();
              }}
              refreshControl={
                <RefreshControl
                  refreshing={stock.isRefetching && !stock.isFetchingNextPage}
                  onRefresh={() => {
                    refetch();
                    void stock.refetch();
                  }}
                />
              }
              ListEmptyComponent={
                looking || stock.isLoading || storeId === null ? (
                  <ActivityIndicator style={styles.loading} color={colors.primary} />
                ) : stock.error ? (
                  <ProblemText problem={problemFrom(stock.error)} style={styles.problem} />
                ) : (
                  <EmptyState
                    icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
                    title={q ? t('mobile.stock.noResults') : t('mobile.stock.empty')}
                  />
                )
              }
              ListFooterComponent={
                stock.isFetchingNextPage ? (
                  <ActivityIndicator style={styles.loading} color={colors.primary} />
                ) : null
              }
            />
          ) : (
            <>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}
                style={styles.chipRow}
              >
                {PERIODS.map((entry) => (
                  <ChoiceChip
                    key={entry}
                    compact
                    onWhite={false}
                    label={t(`mobile.stock.periods.${entry}`)}
                    selected={period === entry}
                    onPress={() => setPeriod(entry)}
                  />
                ))}
              </ScrollView>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsTight}
                style={styles.chipRow}
              >
                <ChoiceChip
                  compact
                  onWhite={false}
                  label={t('inventory.movements.allDocTypes')}
                  selected={docType === null}
                  onPress={() => setDocType(null)}
                />
                {DOC_CHIPS.map((entry) => (
                  <ChoiceChip
                    key={entry}
                    compact
                    onWhite={false}
                    label={t(`inventory.movements.docTypes.${entry}`)}
                    selected={docType === entry}
                    onPress={() => setDocType(entry)}
                  />
                ))}
              </ScrollView>
              <FlatList
                key="moves"
                data={movements}
                keyExtractor={(row) => String(row.id)}
                renderItem={renderMove}
                style={styles.fill}
                contentContainerStyle={styles.list}
                onEndReachedThreshold={0.5}
                onEndReached={() => {
                  if (moves.hasNextPage && !moves.isFetchingNextPage) void moves.fetchNextPage();
                }}
                refreshControl={
                  <RefreshControl
                    refreshing={moves.isRefetching && !moves.isFetchingNextPage}
                    onRefresh={() => {
                      refetch();
                      void moves.refetch();
                    }}
                  />
                }
                ListEmptyComponent={
                  moves.isLoading || storeId === null || today === null ? (
                    <ActivityIndicator style={styles.loading} color={colors.primary} />
                  ) : moves.error ? (
                    <ProblemText problem={problemFrom(moves.error)} style={styles.problem} />
                  ) : (
                    <EmptyState
                      icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
                      title={t('inventory.movements.empty')}
                      hint={t('mobile.stock.movesEmptyHint')}
                    />
                  )
                }
                ListFooterComponent={
                  moves.isFetchingNextPage ? (
                    <ActivityIndicator style={styles.loading} color={colors.primary} />
                  ) : null
                }
              />
            </>
          )}
        </>
      )}
      <ScanSheet
        visible={scanning}
        hint={t('mobile.stock.scanHint')}
        onCode={(code) => {
          setScanning(false);
          setScanned(code);
          setText(code);
        }}
        onClose={() => setScanning(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0, gap: 2 },
  right: { alignItems: 'flex-end' },
  none: { color: colors.muted },
  stores: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  centered: { flex: 1, justifyContent: 'center', padding: spacing.lg, gap: spacing.md },
  tabs: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  fill: { flex: 1 },
  chipRow: { flexGrow: 0 },
  chips: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  chipsTight: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  list: { padding: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  firstCell: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  lastCell: { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: spacing.md },
});
