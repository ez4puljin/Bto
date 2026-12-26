import { Decimal } from '@tugeel/shared/money';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronRight, PackageOpen, ScanLine, TriangleAlert } from 'lucide-react-native';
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
import { type AppProblem, problemFrom } from '../../../../src/api/problem';
import {
  useDayLineWrites,
  useReceivingDay,
  useReceivingProducts,
} from '../../../../src/api/store-receivings';
import { useBarcodeLookup } from '../../../../src/api/transfers';
import { formatMnt, formatQty } from '../../../../src/format/format';
import { priceOf, qtyOf } from '../../../../src/receivings/tones';
import { useDebounced } from '../../../../src/state/use-debounced';
import { colors, radii, spacing, tabular, type } from '../../../../src/theme/tokens';
import { ScanSheet } from '../../../../src/transfers/scan-sheet';
import { PillButton, SearchField, Segmented } from '../../../../src/ui/controls';
import { Separator } from '../../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../../src/ui/kit';
import { Page } from '../../../../src/ui/layout';
import { Sheet, SheetClose, SheetHeader } from '../../../../src/ui/sheet';
import { Notice, Pill } from '../../../../src/ui/staff-kit';
import { StoreHeader } from '../../../../src/ui/store-header';
import { Text, TextInput } from '../../../../src/ui/text';
import { useToast } from '../../../../src/ui/toast';

/** A product being entered: its units, the one chosen, what is typed. */
interface Editing {
  productId: number;
  productName: string;
  units: { id: number; name: string }[];
  unitId: number;
  qty: string;
  price: string;
}

/**
 * One open day's receiving (ADR-0307 as amended 2026-12-09). The seller scans or searches a product,
 * types the quantity and the price and saves: the server puts it under the product's supplier, or
 * under «Нийлүүлэгч тодорхойгүй» when it has none. Below, the day's goods per supplier; a supplier
 * opens its lines, where a line can be moved to another supplier and the organizer matches it.
 */
export default function ReceivingDayScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const day = useReceivingDay(Number.isFinite(id) ? id : null);
  const { scan } = useDayLineWrites();
  const lookup = useBarcodeLookup();
  const data = day.data;
  const open = data?.status === 'OPEN';
  const suppliers = (data?.suppliers ?? []).filter(
    (row) => row.status !== 'CANCELLED' && (row.lineCount > 0 || row.status !== 'OPEN'),
  );
  const unassigned = suppliers.find((row) => row.supplierId === null && row.status === 'OPEN');

  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 350);
  const products = useReceivingProducts(open ? q : '');
  const [scanning, setScanning] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [lineProblem, setLineProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);

  /** The sheet for a product, filled from what the day already holds for it. */
  const openProduct = (
    productId: number,
    productName: string,
    units: { id: number; name: string }[],
    unitId: number,
  ) => {
    const saved = data?.lines.find((line) => line.productId === productId) ?? null;
    const allUnits =
      saved && !units.some((unit) => unit.id === saved.productUnitId)
        ? [...units, { id: saved.productUnitId, name: saved.unitName }]
        : units;
    setLineProblem(null);
    setEditing({
      productId,
      productName,
      units: allUnits,
      unitId: saved?.productUnitId ?? unitId,
      qty: saved ? formatQty(saved.enteredQty) : '',
      price: saved ? new Decimal(saved.unitPrice).toFixed() : '',
    });
  };

  const onCode = async (code: string) => {
    setScanning(false);
    try {
      const found = await lookup(code);
      if (!found) {
        toast.show({ message: t('mobile.receivings.unknownBarcode') });
        return;
      }
      openProduct(
        found.product.id,
        found.product.name,
        [{ id: found.unit.id, name: found.unit.uomName }],
        found.unit.id,
      );
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const save = async () => {
    if (!editing) return;
    const qty = qtyOf(editing.qty);
    if (qty === null) return setLineProblem(t('mobile.receivings.badQty'));
    const price = priceOf(editing.price);
    if (price === null) return setLineProblem(t('mobile.receivings.badPrice'));
    try {
      // One line per product: the server replaces it, its unit included, where it already is.
      const went = await scan.mutateAsync({
        dayId: id,
        body: { productUnitId: editing.unitId, qty, unitPrice: price },
      });
      setEditing(null);
      setText('');
      toast.show({
        message:
          went.supplierId === null
            ? t('mobile.receivings.savedUnassigned')
            : t('mobile.receivings.savedTo', { supplier: went.supplierName }),
      });
    } catch (error) {
      setEditing(null);
      setProblem(problemFrom(error));
    }
  };

  const amount = useMemo(() => {
    if (!editing) return null;
    const qty = qtyOf(editing.qty);
    const price = priceOf(editing.price);
    return qty && price ? new Decimal(qty).times(price).toFixed(2) : null;
  }, [editing]);

  const searchResults = open && q.length >= 2 ? (products.data ?? []) : [];

  return (
    <Page edges={[]}>
      <StoreHeader
        title={data ? data.businessDate : t('mobile.receivings.title')}
        subtitle={data ? [data.warehouseName, data.note].filter(Boolean).join(' · ') : null}
        onBack={() => router.back()}
      />
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={day.isRefetching} onRefresh={() => void day.refetch()} />
        }
      >
        <ProblemText problem={problem} />
        {open ? (
          <View style={styles.searchRow}>
            <SearchField
              value={text}
              onChangeText={setText}
              placeholder={t('mobile.receivings.searchProduct')}
              accessibilityLabel={t('mobile.receivings.searchProduct')}
              style={styles.fill}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('mobile.receivings.scan')}
              onPress={() => setScanning(true)}
              style={({ pressed }) => [styles.scan, pressed && styles.pressedScan]}
            >
              <ScanLine size={22} strokeWidth={2.2} color={colors.primaryForeground} />
            </Pressable>
          </View>
        ) : null}
        {searchResults.length > 0 ? (
          <View style={styles.card}>
            {searchResults.map((product, index) => (
              <View key={product.id}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    const units = product.units.map((unit) => ({
                      id: unit.id,
                      name: unit.uomName,
                    }));
                    const first = product.units.find((unit) => unit.isBase) ?? product.units[0];
                    if (first) openProduct(product.id, product.name, units, first.id);
                  }}
                  style={({ pressed }) => [styles.result, pressed && styles.pressed]}
                >
                  <Text style={type.row} numberOfLines={2}>
                    {product.name}
                  </Text>
                  <Text style={type.secondary}>{product.sku}</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : open && q.length >= 2 && !products.isFetching ? (
          <Text style={[type.secondary, styles.centerText]}>
            {t('mobile.receivings.noProduct')}
          </Text>
        ) : null}

        {unassigned ? (
          <Notice icon={TriangleAlert} tone="warn">
            {t('mobile.receivings.unassignedCount', { n: unassigned.lineCount })}
          </Notice>
        ) : null}

        {day.isLoading ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : day.error ? (
          <ProblemText problem={problemFrom(day.error)} />
        ) : suppliers.length === 0 ? (
          <EmptyState
            icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('pos.receivingDays.noSuppliers')}
            hint={open ? t('mobile.receivings.dayScanHint') : undefined}
          />
        ) : (
          <View style={styles.list}>
            {suppliers.map((item, index) => (
              <View key={item.receivingId}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push(`/receivings/${item.receivingId}`)}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <View style={styles.grow}>
                    <View style={styles.rowTop}>
                      <Text style={[type.rowStrong, styles.grow]} numberOfLines={1}>
                        {item.supplierId === null
                          ? t('mobile.receivings.unassigned')
                          : item.supplierName}
                      </Text>
                      <Pill
                        label={t(`pos.receivingDays.supplierStatuses.${item.status}`)}
                        tone={item.status === 'APPROVED' ? 'ok' : 'warn'}
                      />
                    </View>
                    <Text style={[type.secondary, tabular]} numberOfLines={1}>
                      {[
                        // A supplier with several delivery notes in the day (ADR-0403).
                        item.noteNo === null
                          ? null
                          : t('pos.receivingDays.notes.nth', { no: item.noteNo }),
                        item.supplierDocNo ? `№${item.supplierDocNo}` : null,
                        t('mobile.receivings.lineCount', { n: item.lineCount }),
                        `${formatMnt(item.totalAmount)}₮`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                    {item.enteredByNames.length > 0 ? (
                      <Text style={type.secondary} numberOfLines={1}>
                        {item.enteredByNames.join(', ')}
                      </Text>
                    ) : null}
                  </View>
                  <ChevronRight size={18} strokeWidth={2.4} color={colors.input} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <ScanSheet
        visible={scanning}
        hint={t('mobile.receivings.scanHint')}
        onCode={(code) => void onCode(code)}
        onClose={() => setScanning(false)}
      />

      <Sheet
        visible={editing !== null}
        onClose={() => setEditing(null)}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={editing?.productName ?? ''}
            right={<SheetClose onPress={() => setEditing(null)} label={t('common.close')} />}
          />
        }
        footer={
          <PillButton
            title={t('mobile.receivings.save')}
            loading={scan.isPending}
            onPress={() => void save()}
          />
        }
      >
        {editing ? (
          <View style={styles.sheetBody}>
            {editing.units.length > 1 ? (
              <Segmented
                options={editing.units.map((unit) => ({
                  value: String(unit.id),
                  label: unit.name,
                }))}
                value={String(editing.unitId)}
                onChange={(value) => setEditing({ ...editing, unitId: Number.parseInt(value, 10) })}
                label={t('mobile.receivings.unit')}
              />
            ) : (
              <Text style={type.secondary}>
                {`${t('mobile.receivings.unit')}: ${editing.units[0]?.name ?? ''}`}
              </Text>
            )}
            <Text style={type.secondary}>{t('mobile.receivings.qty')}</Text>
            <TextInput
              value={editing.qty}
              onChangeText={(qty) => setEditing({ ...editing, qty })}
              keyboardType="decimal-pad"
              autoFocus
              selectTextOnFocus
              accessibilityLabel={t('mobile.receivings.qty')}
              style={[type.heading, tabular, styles.input]}
            />
            <Text style={type.secondary}>{t('mobile.receivings.price')}</Text>
            <TextInput
              value={editing.price}
              onChangeText={(price) => setEditing({ ...editing, price })}
              keyboardType="decimal-pad"
              selectTextOnFocus
              accessibilityLabel={t('mobile.receivings.price')}
              style={[type.heading, tabular, styles.input]}
            />
            {amount ? (
              <Text style={[type.rowStrong, tabular]}>
                {t('mobile.receivings.lineAmount', { amount: formatMnt(amount) })}
              </Text>
            ) : null}
            {lineProblem ? <Text style={styles.bad}>{lineProblem}</Text> : null}
          </View>
        ) : null}
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  centerText: { textAlign: 'center' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.card,
    overflow: 'hidden',
    padding: spacing.md,
    gap: spacing.sm,
  },
  list: { backgroundColor: colors.card, borderRadius: radii.card, overflow: 'hidden' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  scan: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  pressedScan: { backgroundColor: colors.primaryPressed },
  result: { paddingVertical: spacing.sm, gap: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
  sheetBody: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md, gap: spacing.sm },
  input: {
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.fill,
    color: colors.foreground,
  },
  bad: { ...type.secondary, color: colors.destructive },
});
