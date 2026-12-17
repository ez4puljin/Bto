import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Camera, Check, Keyboard, Minus, Plus, ScanBarcode, X } from 'lucide-react-native';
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
import { Decimal } from '@tugeel/shared/money';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import {
  type TransferCheckDetail,
  type TransferCheckLine,
  useTransferCheck,
  useTransferCheckMutations,
} from '../../../src/api/transfer-checks';
import { useBarcodeLookup } from '../../../src/api/transfers';
import { cleanQty } from '../../../src/expiry/rules';
import { formatQty } from '../../../src/format/format';
import { colors, radii, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { ScanSheet } from '../../../src/transfers/scan-sheet';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Separator } from '../../../src/ui/grouped';
import { ProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { ActionSheet, Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { Card, FooterBar, Notice, Pill, ProgressBar } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, type TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

type Editing = { line: TransferCheckLine; productId: number; name: string; qty: string };

/** A typed count that is a number and not more than was sent (owner 2026-12-17). */
function countOk(qty: string, sent: string): boolean {
  return QTY.test(qty) && !new Decimal(qty).gt(sent);
}
type Asking = 'submit' | 'confirm' | 'return' | null;

/**
 * One transfer order's part from one warehouse (ADR-0375). The seller scans each product with the
 * finger scanner (a Bluetooth keyboard to the phone: the box at the top keeps the focus, Enter ends
 * a code) or the camera: a scanned product is marked as arrived with what the warehouse sent; a
 * tap on the row types another number, «Ирээгүй» is 0. A product not on the order is added after a
 * question. Every count is saved at once. «Батлах» makes every line not scanned «ирээгүй»; a
 * difference then waits for the warehouse's keeper, who confirms it or sends it back.
 */
export default function TransferCheckScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const [orderText = '', warehouseText = ''] = (params.id ?? '').split('-');
  const orderId = Number.parseInt(orderText, 10);
  const warehouseId = Number.parseInt(warehouseText, 10);
  const check = useTransferCheck(orderId, warehouseId);
  const detail = check.data;

  return (
    <Page edges={[]}>
      <StoreHeader
        title={
          detail
            ? detail.customerName || detail.orderNumber || ''
            : t('mobile.transferChecks.title')
        }
        subtitle={
          detail
            ? `${detail.orderNumber ?? detail.orderId} · ${t('inventory.transferChecks.fromTo', {
                from: detail.warehouseName,
                to: detail.hallName,
              })}`
            : null
        }
        onBack={() => router.back()}
      />
      {check.isPending ? (
        <ActivityIndicator style={styles.loading} color={colors.primary} />
      ) : !detail ? (
        <ProblemText problem={problemFrom(check.error)} style={styles.problem} />
      ) : (
        <CheckBody
          detail={detail}
          refreshing={check.isRefetching}
          onRefresh={() => void check.refetch()}
        />
      )}
    </Page>
  );
}

function CheckBody({
  detail,
  refreshing,
  onRefresh,
}: {
  detail: TransferCheckDetail;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const lookup = useBarcodeLookup();
  const mutations = useTransferCheckMutations();
  const scanner = useRef<TextInput>(null);
  const [code, setCode] = useState('');
  const [keyboard, setKeyboard] = useState(false);
  const [camera, setCamera] = useState(false);
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [key, setKey] = useState(() => Crypto.randomUUID());
  const part = { orderId: detail.orderId, warehouseId: detail.warehouseId };
  const counting = detail.mayCount;

  const lines = useMemo(
    // Not scanned first, then the ones that differ, then the rest; each group by name.
    () => [...detail.lines].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'mn')),
    [detail.lines],
  );
  const counted = detail.lines.filter((line) => line.arrivedQty !== null).length;
  const unchecked = detail.lines.length - counted;

  const refocus = () => setTimeout(() => scanner.current?.focus(), 50);

  const save = async (productId: number, qty: string | null) => {
    setProblem(null);
    try {
      await mutations.counts.mutateAsync({ ...part, lines: [{ productId, qty }] });
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const onCode = async (raw: string) => {
    const value = raw.trim();
    setCode('');
    setCamera(false);
    if (value === '') return;
    setProblem(null);
    try {
      const found = await lookup(value);
      if (!found) {
        toast.show({ message: t('mobile.transferChecks.unknownBarcode', { code: value }) });
        return;
      }
      const line = detail.lines.find((entry) => entry.productId === found.product.id);
      if (!line) {
        // Owner 2026-12-17: say so, but no count; the keeper takes it back and brings the ordered one.
        toast.show({
          message: t('mobile.transferChecks.notOnOrder', { name: found.product.name }),
        });
        return;
      }
      setHighlighted(line.productId);
      if (line.arrivedQty === null) {
        await save(line.productId, line.sentQty);
        toast.show({
          message: t('mobile.transferChecks.marked', {
            name: line.name,
            qty: formatQty(line.sentQty),
            unit: line.unitName,
          }),
        });
      } else {
        // Scanned again: the number is already there, open it to change.
        setEditing({
          line,
          productId: line.productId,
          name: line.name,
          qty: line.arrivedQty,
        });
      }
    } catch (error) {
      setProblem(problemFrom(error));
    } finally {
      refocus();
    }
  };

  const run = async (action: () => Promise<unknown>, message: string) => {
    setProblem(null);
    try {
      await action();
      setKey(Crypto.randomUUID());
      setAsking(null);
      toast.show({ message });
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  return (
    <>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <Card style={styles.head}>
          <View style={styles.headTop}>
            <Pill
              label={t(`inventory.transferChecks.states.${detail.state}`)}
              tone={detail.state === 'DONE' ? 'ok' : detail.state === 'COUNTED' ? 'warn' : 'bad'}
            />
            <Text style={[type.rowStrong, tabular]}>
              {t('mobile.transferChecks.progress', { done: counted, total: detail.lines.length })}
            </Text>
          </View>
          {detail.lines.length > 0 ? <ProgressBar value={counted / detail.lines.length} /> : null}
          {detail.state === 'RETURNED' && detail.returnReason ? (
            <Notice tone="bad">
              {t('inventory.transferChecks.returnedBecause', { reason: detail.returnReason })}
            </Notice>
          ) : null}
          {detail.state === 'COUNTED' ? (
            <Text style={type.secondary}>
              {t('inventory.transferChecks.waitsToast', { name: detail.warehouseName })}
            </Text>
          ) : null}
        </Card>

        {counting ? (
          <View style={styles.scanRow}>
            <TextField
              inputRef={scanner}
              style={styles.fill}
              label={t('mobile.transferChecks.scanLabel')}
              icon={ScanBarcode}
              value={code}
              onChangeText={setCode}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              showSoftInputOnFocus={keyboard}
              blurOnSubmit={false}
              returnKeyType="done"
              placeholder={t('mobile.transferChecks.scanPlaceholder')}
              onSubmitEditing={() => void onCode(code)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('mobile.transferChecks.keyboard')}
              onPress={() => {
                setKeyboard((now) => !now);
                scanner.current?.blur();
                refocus();
              }}
              style={({ pressed }) => [styles.iconButton, pressed && styles.faded]}
            >
              <Keyboard size={22} color={keyboard ? colors.primary : colors.muted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('mobile.transferChecks.camera')}
              onPress={() => setCamera(true)}
              style={({ pressed }) => [styles.iconButton, pressed && styles.faded]}
            >
              <Camera size={22} color={colors.primary} />
            </Pressable>
          </View>
        ) : null}

        {problem ? <ProblemText problem={problem} /> : null}

        <SectionHeader>{t('inventory.transferChecks.linesTitle')}</SectionHeader>
        <View style={styles.group}>
          {lines.length === 0 ? (
            <Text style={[type.secondary, styles.empty]}>
              {t('inventory.transferChecks.noLines')}
            </Text>
          ) : null}
          {lines.map((line, index) => {
            const diff =
              line.arrivedQty === null ? null : new Decimal(line.arrivedQty).minus(line.sentQty);
            return (
              <View key={line.productId}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  disabled={!counting}
                  onPress={() =>
                    setEditing({
                      line,
                      productId: line.productId,
                      name: line.name,
                      qty: line.arrivedQty ?? line.sentQty,
                    })
                  }
                  style={({ pressed }) => [
                    styles.line,
                    diff !== null && diff.isNegative() && styles.lineShort,
                    diff !== null && diff.gt(0) && styles.lineOver,
                    highlighted === line.productId && styles.highlighted,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={[styles.mark, markStyle(line, diff)]}>
                    {diff === null ? null : diff.isZero() ? (
                      <Check size={16} strokeWidth={3} color={colors.primaryForeground} />
                    ) : line.arrivedQty !== null && new Decimal(line.arrivedQty).isZero() ? (
                      <X size={16} strokeWidth={3} color={colors.primaryForeground} />
                    ) : diff.isNegative() ? (
                      <Minus size={16} strokeWidth={3} color={colors.primaryForeground} />
                    ) : (
                      <Plus size={16} strokeWidth={3} color={colors.primaryForeground} />
                    )}
                  </View>
                  <View style={styles.grow}>
                    <Text style={type.rowStrong} numberOfLines={2}>
                      {line.name}
                    </Text>
                    <Text style={[type.secondary, tabular]} numberOfLines={2}>
                      {[
                        line.sku,
                        t('mobile.transferChecks.sentLine', {
                          qty: formatQty(line.sentQty),
                          unit: line.unitName,
                        }),
                      ]
                        .filter((part): part is string => part !== null)
                        .join(' · ')}
                    </Text>
                  </View>
                  <View style={styles.side}>
                    <Text
                      style={[
                        type.heading,
                        tabular,
                        diff !== null && !diff.isZero() && { color: colors.destructive },
                        line.arrivedQty === null && { color: colors.muted },
                      ]}
                    >
                      {line.arrivedQty === null ? '—' : formatQty(line.arrivedQty)}
                    </Text>
                    {diff !== null && !diff.isZero() ? (
                      <Text style={[type.secondary, tabular, { color: colors.destructive }]}>
                        {`${diff.gt(0) ? '+' : ''}${formatQty(diff.toFixed())}`}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              </View>
            );
          })}
        </View>
      </ScrollView>

      {counting || detail.mayConfirm ? (
        <FooterBar>
          {counting ? (
            <PillButton
              title={t('inventory.transferChecks.submit')}
              style={styles.fill}
              onPress={() => setAsking('submit')}
            />
          ) : null}
          {detail.mayConfirm ? (
            <>
              <PillButton
                title={t('inventory.transferChecks.return')}
                variant="soft"
                style={styles.fill}
                onPress={() => {
                  setNote('');
                  setAsking('return');
                }}
              />
              <PillButton
                title={t('inventory.transferChecks.confirm')}
                style={styles.fill}
                onPress={() => {
                  setNote(
                    t('inventory.transferChecks.defaultNote', {
                      number: detail.orderNumber ?? detail.orderId,
                    }),
                  );
                  setAsking('confirm');
                }}
              />
            </>
          ) : null}
        </FooterBar>
      ) : null}

      <ScanSheet
        visible={camera}
        hint={t('mobile.transferChecks.cameraHint')}
        onCode={(value) => void onCode(value)}
        onClose={() => {
          setCamera(false);
          refocus();
        }}
      />

      <Sheet
        visible={editing !== null}
        fit
        onClose={() => {
          setEditing(null);
          refocus();
        }}
        closeLabel={t('common.cancel')}
        header={
          <SheetHeader
            title={editing?.name ?? ''}
            left={
              <SheetClose
                label={t('common.cancel')}
                onPress={() => {
                  setEditing(null);
                  refocus();
                }}
              />
            }
          />
        }
      >
        {editing ? (
          <View style={styles.sheetBody}>
            <Text style={type.secondary}>
              {t('mobile.transferChecks.sentLine', {
                qty: formatQty(editing.line.sentQty),
                unit: editing.line.unitName,
              })}
            </Text>
            <TextField
              label={t('inventory.transferChecks.arrived')}
              value={editing.qty}
              onChangeText={(next) => setEditing({ ...editing, qty: cleanQty(next, true) })}
              error={
                QTY.test(editing.qty.trim()) && !countOk(editing.qty.trim(), editing.line.sentQty)
                  ? t('mobile.transferChecks.overSent', {
                      qty: formatQty(editing.line.sentQty),
                      unit: editing.line.unitName,
                    })
                  : null
              }
              keyboardType="decimal-pad"
              autoFocus
              selectTextOnFocus
              returnKeyType="done"
            />
            <View style={styles.sheetButtons}>
              <PillButton
                title={t('mobile.transferChecks.notArrived')}
                variant="soft"
                style={styles.fill}
                onPress={() => {
                  const productId = editing.productId;
                  setEditing(null);
                  void save(productId, '0').finally(refocus);
                }}
              />
              <PillButton
                title={t('common.save')}
                style={styles.fill}
                disabled={!countOk(editing.qty.trim(), editing.line.sentQty)}
                onPress={() => {
                  const { productId, qty } = editing;
                  setEditing(null);
                  void save(productId, qty.trim()).finally(refocus);
                }}
              />
            </View>
          </View>
        ) : null}
      </Sheet>

      <ActionSheet
        visible={asking === 'submit'}
        title={t('inventory.transferChecks.submitTitle')}
        message={
          unchecked > 0
            ? t('inventory.transferChecks.submitUnchecked', { n: unchecked })
            : t('inventory.transferChecks.submitHint')
        }
        actions={[
          {
            label: t('inventory.transferChecks.submit'),
            onPress: () =>
              void run(async () => {
                const result = await mutations.submit.mutateAsync({ ...part, key });
                return result;
              }, t('mobile.transferChecks.submitted')),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />

      <Sheet
        visible={asking === 'confirm' || asking === 'return'}
        fit
        onClose={() => setAsking(null)}
        closeLabel={t('common.cancel')}
        header={
          <SheetHeader
            title={
              asking === 'return'
                ? t('inventory.transferChecks.returnTitle')
                : t('inventory.transferChecks.confirmTitle')
            }
            left={<SheetClose label={t('common.cancel')} onPress={() => setAsking(null)} />}
          />
        }
      >
        <View style={styles.sheetBody}>
          <Text style={type.secondary}>
            {asking === 'return'
              ? t('inventory.transferChecks.returnHint')
              : t('inventory.transferChecks.confirmHint', { name: detail.warehouseName })}
          </Text>
          <TextField
            label={
              asking === 'return'
                ? t('inventory.transferChecks.reason')
                : t('inventory.transferChecks.note')
            }
            value={note}
            onChangeText={setNote}
            autoFocus
            multiline
          />
          {problem ? <ProblemText problem={problem} /> : null}
          <PillButton
            title={
              asking === 'return'
                ? t('inventory.transferChecks.return')
                : t('inventory.transferChecks.confirm')
            }
            disabled={note.trim() === '' || mutations.confirm.isPending}
            loading={mutations.confirm.isPending || mutations.returnCount.isPending}
            onPress={() =>
              void (asking === 'return'
                ? run(
                    () => mutations.returnCount.mutateAsync({ ...part, key, reason: note.trim() }),
                    t('inventory.transferChecks.returnedToast'),
                  )
                : run(
                    () => mutations.confirm.mutateAsync({ ...part, key, note: note.trim() }),
                    t('inventory.transferChecks.confirmedToast'),
                  ))
            }
          />
        </View>
      </Sheet>
    </>
  );
}

/** Not scanned first, then the ones that differ, then the matching ones. */
function rank(line: TransferCheckLine): number {
  if (line.arrivedQty === null) return 0;
  return new Decimal(line.arrivedQty).eq(line.sentQty) ? 2 : 1;
}

function markStyle(line: TransferCheckLine, diff: Decimal | null) {
  if (diff === null) return MARKS.unchecked;
  if (diff.isZero()) return MARKS.exact;
  if (line.arrivedQty !== null && new Decimal(line.arrivedQty).isZero()) return MARKS.none;
  return MARKS.off;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  faded: { opacity: 0.6 },
  loading: { marginTop: spacing.xl },
  problem: { margin: spacing.lg },
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl },
  head: { gap: spacing.sm, paddingVertical: 14 },
  headTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  scanRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  iconButton: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: radii.card,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  group: { backgroundColor: colors.card, borderRadius: radii.card, overflow: 'hidden' },
  empty: { padding: spacing.lg },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  lineShort: { backgroundColor: colors.destructiveSoft },
  lineOver: { backgroundColor: colors.warningSoft },
  highlighted: { backgroundColor: colors.secondary },
  pressed: { backgroundColor: colors.accent },
  mark: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  side: { alignItems: 'flex-end', gap: spacing.xs, maxWidth: '40%' },
  sheetBody: { padding: spacing.lg, gap: spacing.md },
  sheetButtons: { flexDirection: 'row', gap: spacing.sm },
});

const MARKS = StyleSheet.create({
  unchecked: { borderWidth: 2, borderColor: colors.fieldBorder },
  exact: { backgroundColor: colors.tint.green },
  off: { backgroundColor: colors.tint.orange },
  none: { backgroundColor: colors.tint.red },
});
