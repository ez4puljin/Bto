import { Decimal } from '@tugeel/shared/money';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CircleCheck, Ellipsis, MapPin, ScanLine } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { useReceivingProducts } from '../../../src/api/store-receivings';
import {
  type SupplierReturnLine,
  useSupplierReturn,
  useSupplierReturnContext,
  useSupplierReturnPrice,
  useSupplierReturnWrites,
} from '../../../src/api/supplier-returns';
import { useBarcodeLookup } from '../../../src/api/transfers';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt, formatQty } from '../../../src/format/format';
import { useSignedIn } from '../../../src/state/session';
import { useDebounced } from '../../../src/state/use-debounced';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ScanSheet } from '../../../src/transfers/scan-sheet';
import { PillButton, SearchField, Segmented } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet, Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { FooterBar, Notice } from '../../../src/ui/staff-kit';
import { HeaderIconButton, StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const PRICE = /^\d{1,12}(\.\d{1,2})?$/;

/** A product being added: its units and the one chosen, what is typed. */
interface Adding {
  productName: string;
  units: { id: number; name: string }[];
  unitId: number;
  qty: string;
}

/** A line opened: the approver changes its quantity and price; its maker may take it away. */
interface Editing {
  line: SupplierReturnLine;
  qty: string;
  price: string;
}

/**
 * One supplier return (ADR-0328). While it is being recorded anyone who opens it scans or searches
 * goods and types the quantity; the unit price comes from the supplier's last receipt and the
 * line's amount shows before «Нэмэх»; the goods leave from the person's own location. Each line
 * says who entered it and when. The accountant and the floor organiser change a line's quantity
 * and price and approve the return.
 */
export default function SupplierReturnScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { me } = useSignedIn();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const context = useSupplierReturnContext();
  const detail = useSupplierReturn(id);
  const writes = useSupplierReturnWrites();
  const lookup = useBarcodeLookup();
  const data = detail.data;
  const mayApprove = context.data?.mayApprove ?? false;
  const locationId = context.data?.locationId ?? null;
  const location = context.data?.locations.find((row) => row.id === locationId)?.name ?? null;
  const open = data?.status === 'DRAFT';
  const mayAdd = open && locationId !== null;

  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 350);
  const products = useReceivingProducts(mayAdd ? q : '');
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sheetProblem, setSheetProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [asking, setAsking] = useState<'approve' | 'cancel' | 'actions' | null>(null);
  const approveKey = useRef(`sra-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const price = useSupplierReturnPrice(id, adding?.unitId ?? null);
  const unitPrice = price.data?.unitPrice ?? null;

  const addAmount = useMemo(() => {
    if (!adding || unitPrice === null || !QTY.test(adding.qty.trim())) return null;
    return new Decimal(unitPrice).times(adding.qty.trim()).toDecimalPlaces(2).toFixed(2);
  }, [adding, unitPrice]);

  const mayCancel =
    data !== undefined &&
    (mayApprove ||
      (data.createdById === me.id && data.lines.every((line) => line.createdById === me.id)));

  const startAdding = (
    productName: string,
    units: { id: number; name: string }[],
    unitId: number,
  ) => {
    setSheetProblem(null);
    setAdding({ productName, units, unitId, qty: '' });
  };

  const onCode = async (code: string) => {
    setScanning(false);
    try {
      const found = await lookup(code);
      if (!found) {
        toast.show({ message: t('mobile.receivings.unknownBarcode') });
        return;
      }
      startAdding(
        found.product.name,
        [{ id: found.unit.id, name: found.unit.uomName }],
        found.unit.id,
      );
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const add = async () => {
    if (!adding) return;
    const qty = adding.qty.trim().replace(',', '.');
    if (!QTY.test(qty) || new Decimal(qty).isZero()) {
      setSheetProblem(t('mobile.receivings.badQty'));
      return;
    }
    try {
      await writes.addLine.mutateAsync({ id, productUnitId: adding.unitId, enteredQty: qty });
      toast.show({
        message: t('inventory.supplierReturns.added', { product: adding.productName }),
      });
      setAdding(null);
      setText('');
    } catch (error) {
      setAdding(null);
      setProblem(problemFrom(error));
    }
  };

  const openLine = (line: SupplierReturnLine) => {
    if (!open || (!mayApprove && line.createdById !== me.id)) return;
    setSheetProblem(null);
    setEditing({ line, qty: line.enteredQty, price: line.unitPrice ?? '' });
  };

  const saveLine = async () => {
    if (!editing) return;
    const qty = editing.qty.trim().replace(',', '.');
    const priceText = editing.price.trim().replace(',', '.');
    if (!QTY.test(qty) || new Decimal(qty).isZero()) {
      setSheetProblem(t('mobile.receivings.badQty'));
      return;
    }
    if (priceText !== '' && !PRICE.test(priceText)) {
      setSheetProblem(t('mobile.receivings.badPrice'));
      return;
    }
    try {
      await writes.updateLine.mutateAsync({
        lineId: editing.line.id,
        enteredQty: qty,
        ...(mayApprove ? { unitPrice: priceText === '' ? null : priceText } : {}),
      });
      setEditing(null);
    } catch (error) {
      setEditing(null);
      setProblem(problemFrom(error));
    }
  };

  const removeLine = async () => {
    if (!editing) return;
    try {
      await writes.removeLine.mutateAsync(editing.line.id);
      setEditing(null);
    } catch (error) {
      setEditing(null);
      setProblem(problemFrom(error));
    }
  };

  const step = async (which: 'approve' | 'cancel') => {
    setAsking(null);
    setProblem(null);
    try {
      if (which === 'approve') {
        await writes.approve.mutateAsync({ id, key: approveKey.current });
        toast.show({ message: t('inventory.supplierReturns.approved') });
      } else {
        await writes.cancel.mutateAsync(id);
        toast.show({ message: t('inventory.supplierReturns.cancelled') });
        router.back();
      }
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  if (!data) {
    return (
      <Page edges={[]}>
        <StoreHeader title={t('inventory.supplierReturns.title')} onBack={() => router.back()} />
        <View style={styles.center}>
          {detail.error ? (
            <ProblemText problem={problemFrom(detail.error)} />
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
        </View>
      </Page>
    );
  }

  const results = mayAdd && q.length >= 2 ? (products.data ?? []) : [];

  return (
    <Page edges={[]}>
      <StoreHeader
        title={data.supplierName}
        subtitle={[
          data.status === 'DRAFT'
            ? t('inventory.supplierReturns.recording')
            : t(`inventory.docStatus.${data.status}`),
          data.number,
          data.issuedOn,
        ]
          .filter(Boolean)
          .join(' · ')}
        onBack={() => router.back()}
        right={
          open && mayCancel ? (
            <HeaderIconButton
              icon={<Ellipsis size={22} strokeWidth={2.2} color={colors.primaryForeground} />}
              label={t('mobile.receivings.actions')}
              onPress={() => setAsking('actions')}
            />
          ) : null
        }
      />
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={detail.isRefetching}
            onRefresh={() => void detail.refetch()}
          />
        }
      >
        {data.status === 'POSTED' ? (
          <Notice icon={CircleCheck} tone="ok">
            {[data.number, data.postedByName].filter(Boolean).join(' · ')}
          </Notice>
        ) : null}
        {open && location ? (
          <Notice icon={MapPin} tone="info">
            {t('inventory.supplierReturns.addFrom', { name: location })}
          </Notice>
        ) : open ? (
          <Notice icon={MapPin} tone="warn">
            {t('inventory.supplierReturns.noLocation')}
          </Notice>
        ) : null}
        {data.note ? (
          <Text style={type.secondary}>
            {`${t('inventory.supplierReturns.note')}: ${data.note}`}
          </Text>
        ) : null}
        <ProblemText problem={problem} />

        {mayAdd ? (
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
        {results.length > 0 ? (
          <View style={styles.card}>
            {results.map((product, index) => (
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
                    if (first) startAdding(product.name, units, first.id);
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
        ) : mayAdd && q.length >= 2 && !products.isFetching ? (
          <Text style={[type.secondary, styles.centerText]}>
            {t('mobile.receivings.noProduct')}
          </Text>
        ) : null}

        {data.lines.length === 0 ? (
          <EmptyState title={t('inventory.supplierReturns.noLines')} />
        ) : (
          <View style={styles.card}>
            {data.lines.map((line, index) => (
              <View key={line.id}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  disabled={!open || (!mayApprove && line.createdById !== me.id)}
                  onPress={() => openLine(line)}
                  style={({ pressed }) => [styles.line, pressed && styles.pressed]}
                >
                  <Text style={type.rowStrong} numberOfLines={2}>
                    {line.productName}
                  </Text>
                  <View style={styles.lineRow}>
                    <Text style={[type.secondary, tabular, styles.fill]}>
                      {`${formatQty(line.enteredQty)} ${line.unitName} × ${
                        line.unitPrice === null ? '—' : `${formatMnt(line.unitPrice)}₮`
                      }`}
                    </Text>
                    <Text style={[type.rowStrong, tabular]}>
                      {line.amount === null ? '' : `${formatMnt(line.amount)}₮`}
                    </Text>
                  </View>
                  {line.lastReceiptPrice ? (
                    <Text style={type.secondary} numberOfLines={1}>
                      {t('inventory.supplierReturns.lastPrice', {
                        price: formatMnt(line.lastReceiptPrice),
                      })}
                    </Text>
                  ) : null}
                  <Text style={type.secondary} numberOfLines={1}>
                    {[
                      line.warehouseName,
                      line.createdByName,
                      `${shortDate(ubDate(line.createdAt))} ${ubTime(line.createdAt)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </Pressable>
              </View>
            ))}
            <Separator inset={0} />
            <View style={[styles.lineRow, styles.total]}>
              <Text style={[type.rowStrong, styles.fill]}>
                {t('inventory.supplierReturns.total')}
              </Text>
              <Text style={[type.rowStrong, tabular]}>{`${formatMnt(data.total)}₮`}</Text>
            </View>
          </View>
        )}
      </ScrollView>

      {open && mayApprove ? (
        <FooterBar>
          <PillButton
            title={t('inventory.supplierReturns.approve')}
            style={styles.fill}
            disabled={data.lines.length === 0}
            loading={writes.approve.isPending}
            onPress={() => setAsking('approve')}
          />
        </FooterBar>
      ) : null}

      <ScanSheet
        visible={scanning}
        hint={t('mobile.receivings.scanHint')}
        onCode={(code) => void onCode(code)}
        onClose={() => setScanning(false)}
      />

      <Sheet
        visible={adding !== null}
        onClose={() => setAdding(null)}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={adding?.productName ?? ''}
            right={<SheetClose onPress={() => setAdding(null)} label={t('common.close')} />}
          />
        }
        footer={
          <PillButton
            title={t('inventory.add')}
            loading={writes.addLine.isPending}
            onPress={() => void add()}
          />
        }
      >
        {adding ? (
          <View style={styles.sheetBody}>
            {adding.units.length > 1 ? (
              <Segmented
                options={adding.units.map((unit) => ({ value: String(unit.id), label: unit.name }))}
                value={String(adding.unitId)}
                onChange={(value) => setAdding({ ...adding, unitId: Number.parseInt(value, 10) })}
                label={t('mobile.receivings.unit')}
              />
            ) : (
              <Text style={type.secondary}>
                {`${t('mobile.receivings.unit')}: ${adding.units[0]?.name ?? ''}`}
              </Text>
            )}
            <Text style={type.secondary}>{t('mobile.receivings.qty')}</Text>
            <TextInput
              value={adding.qty}
              onChangeText={(qty) => setAdding({ ...adding, qty })}
              keyboardType="decimal-pad"
              autoFocus
              selectTextOnFocus
              accessibilityLabel={t('mobile.receivings.qty')}
              style={[type.heading, tabular, styles.input]}
            />
            <Text style={[type.row, tabular]}>
              {`${t('inventory.supplierReturns.unitPrice')}: ${
                price.isFetching
                  ? '…'
                  : unitPrice === null
                    ? t('inventory.supplierReturns.noPrice')
                    : `${formatMnt(unitPrice)}₮`
              }`}
            </Text>
            {addAmount ? (
              <Text style={[type.rowStrong, tabular]}>
                {t('mobile.receivings.lineAmount', { amount: formatMnt(addAmount) })}
              </Text>
            ) : null}
            {sheetProblem ? <Text style={styles.bad}>{sheetProblem}</Text> : null}
          </View>
        ) : null}
      </Sheet>

      <Sheet
        visible={editing !== null}
        onClose={() => setEditing(null)}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={editing?.line.productName ?? ''}
            right={<SheetClose onPress={() => setEditing(null)} label={t('common.close')} />}
          />
        }
        footer={
          <View style={styles.sheetButtons}>
            <PillButton
              title={t('mobile.receivings.remove')}
              variant="destructive"
              style={styles.fill}
              loading={writes.removeLine.isPending}
              onPress={() => void removeLine()}
            />
            <PillButton
              title={t('mobile.receivings.save')}
              style={styles.fill}
              loading={writes.updateLine.isPending}
              onPress={() => void saveLine()}
            />
          </View>
        }
      >
        {editing ? (
          <View style={styles.sheetBody}>
            <Text style={type.secondary}>
              {[
                editing.line.warehouseName,
                editing.line.createdByName,
                editing.line.lastReceiptPrice
                  ? t('inventory.supplierReturns.lastPrice', {
                      price: formatMnt(editing.line.lastReceiptPrice),
                    })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <Text style={type.secondary}>
              {`${t('mobile.receivings.qty')} (${editing.line.unitName})`}
            </Text>
            <TextInput
              value={editing.qty}
              onChangeText={(qty) => setEditing({ ...editing, qty })}
              keyboardType="decimal-pad"
              selectTextOnFocus
              accessibilityLabel={t('mobile.receivings.qty')}
              style={[type.heading, tabular, styles.input]}
            />
            {mayApprove ? (
              <>
                <Text style={type.secondary}>{t('inventory.supplierReturns.unitPrice')}</Text>
                <TextInput
                  value={editing.price}
                  onChangeText={(value) => setEditing({ ...editing, price: value })}
                  keyboardType="decimal-pad"
                  selectTextOnFocus
                  accessibilityLabel={t('inventory.supplierReturns.unitPrice')}
                  style={[type.heading, tabular, styles.input]}
                />
              </>
            ) : null}
            {sheetProblem ? <Text style={styles.bad}>{sheetProblem}</Text> : null}
          </View>
        ) : null}
      </Sheet>

      <ActionSheet
        visible={asking === 'approve'}
        title={t('inventory.supplierReturns.approveTitle')}
        message={t('inventory.supplierReturns.approveHint', {
          supplier: data.supplierName,
          total: formatMnt(data.total),
        })}
        actions={[
          {
            label: t('inventory.supplierReturns.approve'),
            onPress: () => void step('approve'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking === 'actions'}
        title={t('mobile.receivings.actions')}
        actions={[
          {
            label: t('inventory.supplierReturns.cancel'),
            destructive: true,
            onPress: () => setAsking('cancel'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking === 'cancel'}
        title={t('inventory.supplierReturns.cancelTitle')}
        actions={[
          {
            label: t('inventory.supplierReturns.cancel'),
            destructive: true,
            onPress: () => void step('cancel'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  centerText: { textAlign: 'center' },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.card,
    overflow: 'hidden',
    padding: spacing.md,
    gap: spacing.sm,
  },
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
  line: { paddingVertical: spacing.sm, gap: spacing.xs },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  total: { paddingTop: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  sheetBody: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md, gap: spacing.sm },
  sheetButtons: { flexDirection: 'row', gap: spacing.sm },
  input: {
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.fill,
    color: colors.foreground,
  },
  bad: { ...type.secondary, color: colors.destructive },
});
