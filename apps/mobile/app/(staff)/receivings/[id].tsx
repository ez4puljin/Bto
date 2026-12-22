import { STORE_RECEIVING_DELETE_REASONS, type StoreReceivingDeleteReason } from '@tugeel/shared';
import { Decimal } from '@tugeel/shared/money';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Camera,
  CircleCheck,
  Ellipsis,
  ScanLine,
  Tags,
  TriangleAlert,
  Undo2,
} from 'lucide-react-native';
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
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import {
  type StoreReceivingLine,
  useReceivingProducts,
  useStoreReceiving,
  useStoreReceivingContext,
  useStoreReceivingWrites,
} from '../../../src/api/store-receivings';
import { useBarcodeLookup } from '../../../src/api/transfers';
import { shortDate } from '../../../src/dates/dates';
import { formatMnt, formatQty } from '../../../src/format/format';
import { takeNotePhoto, useNotePhotoSource } from '../../../src/receivings/photo';
import { priceOf, qtyOf } from '../../../src/receivings/tones';
import { useDebounced } from '../../../src/state/use-debounced';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ScanSheet } from '../../../src/transfers/scan-sheet';
import { PillButton, SearchField, Segmented } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet, Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { FooterBar, Notice, Pill } from '../../../src/ui/staff-kit';
import { HeaderIconButton, StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/** A product being put on the note: its units, the one chosen, what is typed. */
interface Editing {
  productName: string;
  units: { id: number; name: string }[];
  unitId: number;
  qty: string;
  price: string;
  /** The line it replaces, for «Хасах». */
  lineId: number | null;
  previous: StoreReceivingLine['previous'];
}

/**
 * One delivery note (ADR-0272). While it is OPEN the seller scans or searches the products and
 * types each one's quantity and price, takes the note's photo and sends it for review; the floor
 * organizer, while it is SUBMITTED, may still fix it, then approves it (a goods receipt into the
 * store) or returns it with what to fix. The previous price and «Үнэ өөрчлөгдсөн» show to those
 * who may see prices.
 */
export default function ReceivingScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const context = useStoreReceivingContext();
  const receiving = useStoreReceiving(id);
  const writes = useStoreReceivingWrites();
  const lookup = useBarcodeLookup();
  const data = receiving.data;
  const mayManage = context.data?.mayManage ?? false;
  const mayApprove = context.data?.mayApprove ?? false;
  const editable =
    data !== undefined &&
    ((data.status === 'OPEN' && (mayManage || mayApprove)) ||
      (data.status === 'SUBMITTED' && mayApprove));
  /** A supplier of the day's receiving (ADR-0307): no photo, no sending; the organizer matches. */
  const inDay = data?.batchId != null;

  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 350);
  const products = useReceivingProducts(editable ? q : '');
  const [scanning, setScanning] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [lineProblem, setLineProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [asking, setAsking] = useState<'approve' | 'cancel' | 'actions' | null>(null);
  const [returning, setReturning] = useState(false);
  /** A seller's line the organizer deletes: the reason is asked first (ADR-0392). */
  const [deleting, setDeleting] = useState<StoreReceivingLine | null>(null);
  const [reason, setReason] = useState('');
  const photo = useNotePhotoSource(id, data?.hasPhoto ?? false, data?.updatedAt ?? '');

  /** The line sheet for a product: its saved line when there is one, else empty. */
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
      productName,
      units: allUnits,
      unitId: saved?.productUnitId ?? unitId,
      qty: saved ? formatQty(saved.enteredQty) : '',
      price: saved ? new Decimal(saved.unitPrice).toFixed() : '',
      lineId: saved?.id ?? null,
      previous: saved?.previous ?? null,
    });
  };

  const openLine = (line: StoreReceivingLine) => {
    if (!editable) return;
    openProduct(
      line.productId,
      line.productName,
      [{ id: line.productUnitId, name: line.unitName }],
      line.productUnitId,
    );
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

  const saveLine = async () => {
    if (!editing) return;
    const qty = qtyOf(editing.qty);
    if (qty === null) return setLineProblem(t('mobile.receivings.badQty'));
    const price = priceOf(editing.price);
    if (price === null) return setLineProblem(t('mobile.receivings.badPrice'));
    try {
      // A product changed to another unit: its old line goes first (one line per product).
      const old =
        editing.lineId !== null ? data?.lines.find((line) => line.id === editing.lineId) : null;
      if (old && old.productUnitId !== editing.unitId) {
        // The seller's unit was wrong: a correction like a changed quantity (ADR-0392).
        await writes.deleteLine.mutateAsync({
          id,
          lineId: old.id,
          ...(old.deletionAsksReason ? { reason: 'SELLER_ERROR' as const } : {}),
        });
      }
      await writes.putLine.mutateAsync({
        id,
        body: { productUnitId: editing.unitId, qty, unitPrice: price },
      });
      setEditing(null);
      setText('');
    } catch (error) {
      setLineProblem(null);
      setEditing(null);
      setProblem(problemFrom(error));
    }
  };

  const removeLine = async (lineId: number, reason?: StoreReceivingDeleteReason) => {
    try {
      await writes.deleteLine.mutateAsync({ id, lineId, ...(reason ? { reason } : {}) });
    } catch (error) {
      setProblem(problemFrom(error));
    } finally {
      setEditing(null);
      setDeleting(null);
    }
  };

  const askRemove = () => {
    const line = data?.lines.find((one) => one.id === editing?.lineId);
    if (!line) return;
    if (line.deletionAsksReason) {
      setEditing(null);
      setDeleting(line);
    } else {
      void removeLine(line.id);
    }
  };

  const takePhoto = async () => {
    setPhotoBusy(true);
    setProblem(null);
    try {
      const taken = await takeNotePhoto();
      if (taken === 'denied') {
        toast.show({ message: t('mobile.receivings.photoDenied') });
        return;
      }
      if (taken === 'cancelled') return;
      const fileId = await writes.uploadPhoto(taken.uri);
      await writes.update.mutateAsync({ id, body: { notePhotoFileId: fileId } });
      toast.show({ message: t('mobile.receivings.photoSaved') });
    } catch (error) {
      setProblem(problemFrom(error));
    } finally {
      setPhotoBusy(false);
    }
  };

  const step = async (which: 'submit' | 'approve' | 'cancel') => {
    setAsking(null);
    setProblem(null);
    try {
      const done = await writes.step.mutateAsync({ id, step: which });
      if (which === 'submit') {
        toast.show({ message: t('mobile.receivings.submitted') });
        router.back();
      } else if (which === 'approve') {
        toast.show({
          message: t(inDay ? 'pos.receivingDays.matchedToast' : 'pos.receivings.approved', {
            number: done.receiptNumber ?? '',
          }),
        });
      } else {
        toast.show({ message: t('pos.receivings.cancelled') });
      }
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const sendBack = async () => {
    if (reason.trim() === '') return;
    try {
      await writes.returnToSeller.mutateAsync({ id, reason: reason.trim() });
      setReturning(false);
      setReason('');
      toast.show({ message: t('pos.receivings.returned') });
      router.back();
    } catch (error) {
      setReturning(false);
      setProblem(problemFrom(error));
    }
  };

  const again = () => {
    if (!data || data.supplierId === null) return;
    router.push(
      `/receivings/new?supplier=${data.supplierId}&name=${encodeURIComponent(data.supplierName)}&store=${data.warehouseId}`,
    );
  };

  const amount = useMemo(() => {
    if (!editing) return null;
    const qty = qtyOf(editing.qty);
    const price = priceOf(editing.price);
    return qty && price ? new Decimal(qty).times(price).toFixed(2) : null;
  }, [editing]);

  const actions = [
    ...(data && (data.status === 'OPEN' || data.status === 'SUBMITTED') && (mayManage || mayApprove)
      ? [
          {
            label: t('pos.receivings.cancel'),
            destructive: true,
            onPress: () => setAsking('cancel'),
          },
        ]
      : []),
    ...((mayManage || mayApprove) && !inDay
      ? [{ label: t('mobile.receivings.again'), onPress: () => (setAsking(null), again()) }]
      : []),
  ];

  if (!data) {
    return (
      <Page edges={[]}>
        <StoreHeader title={t('mobile.receivings.title')} onBack={() => router.back()} />
        <View style={styles.center}>
          {receiving.error ? (
            <ProblemText problem={problemFrom(receiving.error)} />
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
        </View>
      </Page>
    );
  }

  const searchResults = editable && q.length >= 2 ? (products.data ?? []) : [];

  return (
    <Page edges={[]}>
      <StoreHeader
        title={data.supplierId === null ? t('mobile.receivings.unassigned') : data.supplierName}
        subtitle={[
          t(`pos.receivings.statuses.${data.status}`),
          data.supplierDocNo,
          data.warehouseName,
        ]
          .filter(Boolean)
          .join(' · ')}
        onBack={() => router.back()}
        right={
          actions.length > 0 ? (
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
            refreshing={receiving.isRefetching}
            onRefresh={() => void receiving.refetch()}
          />
        }
      >
        {data.status === 'OPEN' && data.returnNote ? (
          <Notice icon={Undo2} tone="warn">
            {t('mobile.receivings.returnedNote', { reason: data.returnNote })}
          </Notice>
        ) : null}
        {data.status === 'SUBMITTED' && !mayApprove ? (
          <Notice icon={TriangleAlert} tone="info">
            {t('mobile.receivings.waitingReview')}
          </Notice>
        ) : null}
        {data.status === 'APPROVED' && data.receiptNumber ? (
          <Notice icon={CircleCheck} tone="ok">
            {t('mobile.receivings.receiptMade', { number: data.receiptNumber })}
          </Notice>
        ) : null}
        {context.data?.maySeePrices && data.priceChangedCount > 0 ? (
          <Notice icon={Tags} tone="warn">
            {t('pos.receivings.priceChangedCount', { count: data.priceChangedCount })}
          </Notice>
        ) : null}
        <ProblemText problem={problem} />

        {inDay && data.status === 'OPEN' && data.supplierId === null ? (
          <Notice icon={TriangleAlert} tone="warn">
            {t('mobile.receivings.unassignedHint')}
          </Notice>
        ) : null}
        {data.batchId != null && data.status === 'OPEN' && !mayApprove ? (
          <Notice icon={TriangleAlert} tone="info">
            {t('mobile.receivings.dayHint')}
          </Notice>
        ) : null}
        {/* The delivery note's photo: taken last, required before sending (not in a day). */}
        {data.batchId != null ? null : (
          <View style={styles.card}>
            {photo ? <Image source={photo} style={styles.photo} contentFit="contain" /> : null}
            {editable ? (
              <PillButton
                title={data.hasPhoto ? t('mobile.receivings.retake') : t('mobile.receivings.photo')}
                variant={data.hasPhoto ? 'soft' : 'primary'}
                icon={
                  <Camera
                    size={20}
                    strokeWidth={2.2}
                    color={data.hasPhoto ? colors.secondaryForeground : colors.primaryForeground}
                  />
                }
                loading={photoBusy}
                height={44}
                onPress={() => void takePhoto()}
              />
            ) : !data.hasPhoto ? (
              <Text style={type.secondary}>{t('pos.receivings.noPhoto')}</Text>
            ) : null}
          </View>
        )}

        {editable ? (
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
        ) : editable && q.length >= 2 && !products.isFetching ? (
          <Text style={[type.secondary, styles.centerText]}>
            {t('mobile.receivings.noProduct')}
          </Text>
        ) : null}

        {data.lines.length === 0 ? (
          <EmptyState
            title={t('mobile.receivings.noLines')}
            hint={editable ? t('mobile.receivings.noLinesHint') : undefined}
          />
        ) : (
          <View style={styles.card}>
            {data.lines.map((line, index) => (
              <View key={line.id}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  disabled={!editable}
                  onPress={() => openLine(line)}
                  style={({ pressed }) => [styles.line, pressed && styles.pressed]}
                >
                  <Text style={type.rowStrong} numberOfLines={2}>
                    {line.productName}
                  </Text>
                  <View style={styles.lineRow}>
                    <Text style={[type.secondary, tabular, styles.fill]}>
                      {`${formatQty(line.enteredQty)} ${line.unitName} × ${formatMnt(line.unitPrice)}₮`}
                    </Text>
                    <Text style={[type.rowStrong, tabular]}>{`${formatMnt(line.amount)}₮`}</Text>
                  </View>
                  {line.previous ? (
                    <View style={styles.lineRow}>
                      <Text style={[type.secondary, tabular, styles.fill]}>
                        {t('mobile.receivings.previous', {
                          price: formatMnt(line.previous.unitPrice),
                          date: shortDate(line.previous.date),
                        })}
                      </Text>
                      {line.priceChanged ? (
                        <Pill label={t('mobile.receivings.priceChanged')} tone="warn" icon={Tags} />
                      ) : null}
                    </View>
                  ) : null}
                </Pressable>
              </View>
            ))}
            <Separator inset={0} />
            <View style={[styles.lineRow, styles.total]}>
              <Text style={[type.rowStrong, styles.fill]}>{t('mobile.receivings.total')}</Text>
              <Text style={[type.rowStrong, tabular]}>{`${formatMnt(data.totalAmount)}₮`}</Text>
            </View>
          </View>
        )}
      </ScrollView>

      {data.batchId != null && data.status === 'OPEN' && mayApprove && data.supplierId !== null ? (
        <FooterBar>
          <PillButton
            title={t('pos.receivingDays.match')}
            style={styles.fill}
            disabled={data.lines.length === 0}
            loading={writes.step.isPending}
            onPress={() => setAsking('approve')}
          />
        </FooterBar>
      ) : data.batchId != null && data.status === 'OPEN' && editable ? (
        <FooterBar>
          <PillButton
            title={t('mobile.receivings.dayDone')}
            style={styles.fill}
            onPress={() => router.back()}
          />
        </FooterBar>
      ) : data.batchId != null ? null : data.status === 'OPEN' && editable ? (
        <FooterBar>
          <PillButton
            title={t('mobile.receivings.submit')}
            style={styles.fill}
            disabled={data.lines.length === 0}
            loading={writes.step.isPending}
            onPress={() => void step('submit')}
          />
        </FooterBar>
      ) : data.status === 'SUBMITTED' && mayApprove ? (
        <FooterBar>
          <PillButton
            title={t('pos.receivings.return')}
            variant="soft"
            style={styles.fill}
            onPress={() => setReturning(true)}
          />
          <PillButton
            title={t('pos.receivings.approve')}
            style={styles.fill}
            loading={writes.step.isPending}
            onPress={() => setAsking('approve')}
          />
        </FooterBar>
      ) : data.status === 'APPROVED' && (mayManage || mayApprove) ? (
        <FooterBar>
          <PillButton
            title={t('mobile.receivings.again')}
            variant="soft"
            style={styles.fill}
            onPress={again}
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
          <View style={styles.sheetButtons}>
            {inDay && data.status === 'OPEN' && editing?.lineId != null ? (
              <PillButton
                title={t('mobile.receivings.moveLine')}
                variant="soft"
                style={styles.fill}
                onPress={() => {
                  const lineId = editing.lineId;
                  setEditing(null);
                  router.push(`/receivings/new?day=${data.batchId}&moveLine=${lineId}`);
                }}
              />
            ) : null}
            {editing?.lineId !== null && editing?.lineId !== undefined ? (
              <PillButton
                title={t('mobile.receivings.remove')}
                variant="destructive"
                style={styles.fill}
                loading={writes.deleteLine.isPending && !writes.putLine.isPending}
                onPress={askRemove}
              />
            ) : null}
            <PillButton
              title={t('mobile.receivings.save')}
              style={styles.fill}
              loading={writes.putLine.isPending}
              onPress={() => void saveLine()}
            />
          </View>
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
            {editing.previous ? (
              <Text style={[type.secondary, tabular]}>
                {t('mobile.receivings.previous', {
                  price: formatMnt(editing.previous.unitPrice),
                  date: shortDate(editing.previous.date),
                })}
              </Text>
            ) : null}
            {amount ? (
              <Text style={[type.rowStrong, tabular]}>
                {t('mobile.receivings.lineAmount', { amount: formatMnt(amount) })}
              </Text>
            ) : null}
            {lineProblem ? <Text style={styles.bad}>{lineProblem}</Text> : null}
          </View>
        ) : null}
      </Sheet>

      <Sheet
        visible={returning}
        onClose={() => setReturning(false)}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={t('pos.receivings.returnTitle')}
            right={<SheetClose onPress={() => setReturning(false)} label={t('common.close')} />}
          />
        }
        footer={
          <PillButton
            title={t('pos.receivings.return')}
            disabled={reason.trim() === ''}
            loading={writes.returnToSeller.isPending}
            onPress={() => void sendBack()}
          />
        }
      >
        <View style={styles.sheetBody}>
          <Text style={type.secondary}>{t('pos.receivings.returnHint')}</Text>
          <TextInput
            value={reason}
            onChangeText={setReason}
            multiline
            maxLength={500}
            autoFocus
            placeholder={t('mobile.receivings.reasonPlaceholder')}
            placeholderTextColor={colors.placeholder}
            accessibilityLabel={t('pos.receivings.returnReason')}
            style={[type.row, styles.input, styles.reason]}
          />
        </View>
      </Sheet>

      <ActionSheet
        visible={asking === 'approve'}
        title={
          inDay
            ? t('pos.receivingDays.matchTitle', { supplier: data.supplierName })
            : t('pos.receivings.approveTitle')
        }
        message={
          inDay
            ? t('pos.receivingDays.matchHint', {
                amount: `${formatMnt(data.totalAmount)}₮`,
                qty: formatQty(data.totalQtyBase),
              })
            : t('pos.receivings.approveHint')
        }
        actions={[
          {
            label: inDay ? t('pos.receivingDays.match') : t('pos.receivings.approve'),
            onPress: () => void step('approve'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={deleting !== null}
        title={t('pos.receivings.deleteReason.title')}
        message={t('pos.receivings.deleteReason.hint', {
          product: deleting?.productName ?? '',
          name: deleting?.enteredByName ?? '',
        })}
        actions={STORE_RECEIVING_DELETE_REASONS.map((one) => ({
          label: t(`pos.receivings.deleteReason.${one}`),
          onPress: () => {
            if (deleting) void removeLine(deleting.id, one);
          },
        }))}
        cancelLabel={t('common.cancel')}
        onCancel={() => setDeleting(null)}
      />
      <ActionSheet
        visible={asking === 'cancel'}
        title={t('pos.receivings.cancelTitle')}
        message={t('pos.receivings.cancelHint')}
        actions={[
          {
            label: t('pos.receivings.cancel'),
            destructive: true,
            onPress: () => void step('cancel'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking === 'actions'}
        title={t('mobile.receivings.actions')}
        actions={actions}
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
  photo: { width: '100%', height: 220, borderRadius: radii.card, backgroundColor: colors.fill },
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
  reason: { minHeight: 110, paddingTop: spacing.md, textAlignVertical: 'top' },
  bad: { ...type.secondary, color: colors.destructive },
});
