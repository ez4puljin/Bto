import { useLocalSearchParams, useRouter } from 'expo-router';
import { PackageOpen } from 'lucide-react-native';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { problemFrom } from '../../../src/api/problem';
import {
  type StockMovement,
  useLocationMovements,
  useStockLocations,
} from '../../../src/api/stock';
import { ALL_LOCATIONS } from '../../../src/stock/locations';
import { MovementRow } from '../../../src/stock/movement-row';
import { colors, radii, spacing } from '../../../src/theme/tokens';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { StoreHeader } from '../../../src/ui/store-header';

/**
 * One product at the seller's location (owner 2026-12-10): everything that moved it there, newest
 * first, each row with the balance it left. The store must be one of the seller's own; the
 * warehouse lead sees every location's, or all of them together with their names.
 */
export default function StockProductScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ productId: string; store: string; name?: string }>();
  const productId = Number.parseInt(params.productId, 10);
  const wanted = Number.parseInt(params.store, 10);
  const { all, locations, names } = useStockLocations();
  const everywhere = all && wanted === ALL_LOCATIONS;
  const store = everywhere
    ? { id: ALL_LOCATIONS, name: t('mobile.stock.allLocations') }
    : (locations?.find((one) => one.id === wanted) ?? null);

  const moves = useLocationMovements(
    store && Number.isInteger(productId)
      ? { ...(everywhere ? {} : { warehouseId: store.id }), productId }
      : null,
  );
  const movements = useMemo(
    () => (moves.data?.pages ?? []).flatMap((page) => page.data),
    [moves.data],
  );
  const outside = locations !== undefined && store === null;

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
        showProduct={false}
        location={everywhere ? names.get(item.warehouseId) : undefined}
      />
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader
        title={params.name || t('mobile.staffMenu.items.stock')}
        subtitle={store ? t('mobile.stock.historyOf', { store: store.name }) : null}
        onBack={() => router.back()}
      />
      {outside ? (
        <View style={styles.centered}>
          <EmptyState title={t('mobile.stock.noStore')} hint={t('mobile.stock.noStoreHint')} />
        </View>
      ) : (
        <FlatList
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
              onRefresh={() => void moves.refetch()}
            />
          }
          ListEmptyComponent={
            moves.isLoading || !store ? (
              <ActivityIndicator style={styles.loading} color={colors.primary} />
            ) : moves.error ? (
              <ProblemText problem={problemFrom(moves.error)} style={styles.problem} />
            ) : (
              <EmptyState
                icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
                title={t('inventory.movements.empty')}
              />
            )
          }
          ListFooterComponent={
            moves.isFetchingNextPage ? (
              <ActivityIndicator style={styles.loading} color={colors.primary} />
            ) : null
          }
        />
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  centered: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  fill: { flex: 1 },
  list: { padding: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  firstCell: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  lastCell: { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: spacing.md },
});
