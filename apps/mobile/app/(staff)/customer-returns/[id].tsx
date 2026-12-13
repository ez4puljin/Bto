import { Decimal } from '@tugeel/shared/money';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CircleCheck, PackageX } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  type CustomerReturn,
  type CustomerReturnLine,
  type CustomerReturnPart,
  useCustomerReturn,
  useCustomerReturnWrites,
} from '../../../src/api/customer-returns';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt, formatQty } from '../../../src/format/format';
import { CUSTOMER_RETURN_ENTER_RIGHT } from '../../../src/state/phase';
import { useSignedIn } from '../../../src/state/session';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet } from '../../../src/ui/sheet';
import { Notice, Pill, type Tone } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const K = 'inventory.customerReturns';
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

function returnTone(status: CustomerReturn['status']): Tone {
  return status === 'CONFIRMED'
    ? 'ok'
    : status === 'PENDING' || status === 'PARTIAL'
      ? 'warn'
      : 'neutral';
}

function partTone(status: CustomerReturnPart['status']): Tone {
  return status === 'CONFIRMED' ? 'ok' : status === 'PENDING' ? 'warn' : 'neutral';
}

type Asking =
  | { kind: 'cancel' }
  | { kind: 'confirm'; warehouseId: number }
  | { kind: 'notArrived'; warehouseId: number }
  | null;

/**
 * One warehouse return (ADR-0351), a card for each warehouse's part. A keeper is sent only their
 * own: they lower a line's quantity to what arrived and confirm (the goods are in that
 * warehouse's stock at once), or mark the part «Ирээгүй». The customer's receivable falls once,
 * when every part is closed. The accountant sees every part and cancels while nobody answered.
 */
export default function CustomerReturnScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { me } = useSignedIn();
  const id = Number.parseInt(String(useLocalSearchParams<{ id: string }>().id ?? ''), 10);
  const detail = useCustomerReturn(id);
  const writes = useCustomerReturnWrites();
  const [received, setReceived] = useState<Record<number, string>>({});
  const [asking, setAsking] = useState<Asking>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const writeKey = useRef(`crc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const data = detail.data;

  if (!data) {
    return (
      <Page edges={[]}>
        <StoreHeader title={t(`${K}.title`)} onBack={() => router.back()} />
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

  const open = data.status === 'PENDING' || data.status === 'PARTIAL';
  const mine = data.parts.some((part) => part.mayClose);
  const mayCancel =
    data.status === 'PENDING' && me.permissions.includes(CUSTOMER_RETURN_ENTER_RIGHT);
  const typedOf = (line: CustomerReturnLine) => {
    const typed = (received[line.id] ?? line.qty).trim();
    const qty = QTY.test(typed) ? new Decimal(typed) : null;
    return { line, typed, qty, valid: qty !== null && qty.lte(line.qty) };
  };
  const partsView = data.parts.map((part) => {
    const lines = data.lines
      .filter((line) => line.warehouseId === part.warehouseId)
      .map((line) => typedOf(line));
    return {
      part,
      lines,
      allValid: lines.every((entry) => entry.valid),
      anything: lines.some((entry) => entry.qty?.gt(0)),
    };
  });
  const asked =
    asking === null || asking.kind === 'cancel'
      ? undefined
      : partsView.find((entry) => entry.part.warehouseId === asking.warehouseId);

  const step = async () => {
    const which = asking;
    setAsking(null);
    setProblem(null);
    if (which === null) return;
    try {
      if (which.kind === 'cancel') {
        await writes.cancel.mutateAsync(id);
        toast.show({ message: t(`${K}.cancelled`) });
        return;
      }
      if (!asked) return;
      if (which.kind === 'confirm') {
        const after = await writes.confirm.mutateAsync({
          id,
          warehouseId: which.warehouseId,
          key: writeKey.current,
          lines: asked.lines.map((entry) => ({
            lineId: entry.line.id,
            qty: entry.qty?.toFixed() ?? '0',
          })),
        });
        toast.show({
          message: t(after.status === 'CONFIRMED' ? `${K}.closedAll` : `${K}.confirmed`),
        });
      } else {
        await writes.notArrived.mutateAsync({
          id,
          warehouseId: which.warehouseId,
          key: writeKey.current,
        });
        toast.show({ message: t(`${K}.markedNotArrived`) });
      }
      writeKey.current = `crc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setReceived({});
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };
  const busy = writes.confirm.isPending || writes.notArrived.isPending || writes.cancel.isPending;
  const stamp = (at: string | null, by: string | null) =>
    [by, at ? `${shortDate(ubDate(at))} ${ubTime(at)}` : null].filter(Boolean).join(' · ');

  return (
    <Page edges={[]}>
      <StoreHeader
        title={`${t(`${K}.one`)} ${data.orderNumber ?? data.invoiceNumber}`}
        subtitle={data.customerName}
        onBack={() => router.back()}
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
        <View style={styles.card}>
          <View style={styles.rowTop}>
            <Text style={[type.rowStrong, styles.grow]} numberOfLines={2}>
              {data.customerName}
            </Text>
            <Pill label={t(`${K}.status.${data.status}`)} tone={returnTone(data.status)} />
          </View>
          <Text style={[type.secondary, tabular]}>
            {[
              `${t(`${K}.saleDate`)}: ${data.saleDate}`,
              `${t(`${K}.amount`)}: ${formatMnt(data.amount)}₮`,
            ].join(' · ')}
          </Text>
          <Text style={type.secondary}>{`${t(`${K}.reason`)}: ${data.reason}`}</Text>
          <Text style={type.secondary}>
            {`${t(`${K}.maker`)}: ${stamp(data.createdAt, data.createdByName)}`}
          </Text>
        </View>
        {open ? (
          <Notice tone="info">{t(mine ? `${K}.confirmHint` : `${K}.waitingHint`)}</Notice>
        ) : null}
        <ProblemText problem={problem} />
        {partsView.map(({ part, lines, allValid, anything }) => (
          <View key={part.warehouseId} style={styles.group}>
            <View style={styles.partHead}>
              <View style={styles.grow}>
                <Text style={type.rowStrong}>{part.warehouseName}</Text>
                {part.closedAt ? (
                  <Text style={type.secondary}>{stamp(part.closedAt, part.closedByName)}</Text>
                ) : null}
              </View>
              <Pill label={t(`${K}.partStatus.${part.status}`)} tone={partTone(part.status)} />
            </View>
            {lines.map(({ line, typed, valid }) => (
              <View key={line.id}>
                <Separator />
                <View style={styles.line}>
                  <View style={styles.rowTop}>
                    <Text style={[type.row, styles.grow]} numberOfLines={2}>
                      {line.productName}
                    </Text>
                    {line.keeperError ? <Pill label={t(`${K}.keeperError`)} tone="bad" /> : null}
                  </View>
                  <Text style={[type.secondary, tabular]}>
                    {[
                      `${t(`${K}.recorded`)}: ${formatQty(line.qty)} ${line.uomName}`,
                      ...(part.mayClose || line.qtyReceived === null
                        ? []
                        : [`${t(`${K}.received`)}: ${formatQty(line.qtyReceived)}`]),
                      `${formatMnt(line.unitPrice)}₮`,
                    ].join(' · ')}
                  </Text>
                  {part.mayClose ? (
                    <View style={styles.receive}>
                      <Text style={[type.secondary, styles.grow]}>{t(`${K}.received`)}</Text>
                      <TextInput
                        value={typed}
                        onChangeText={(value) => setReceived({ ...received, [line.id]: value })}
                        keyboardType="decimal-pad"
                        selectTextOnFocus
                        accessibilityLabel={`${t(`${K}.received`)}: ${line.productName}`}
                        style={[type.row, tabular, styles.qty, !valid && styles.invalid]}
                      />
                    </View>
                  ) : null}
                </View>
              </View>
            ))}
            <Separator />
            <View style={styles.line}>
              <Text style={[type.rowStrong, tabular]}>
                {`${t(`${K}.amount`)}: ${formatMnt(part.amount)}₮`}
              </Text>
              {part.mayClose && !allValid ? (
                <Text style={styles.bad}>{t(`${K}.receivedTooMany`)}</Text>
              ) : null}
              {part.mayClose && allValid && !anything ? (
                <Text style={type.secondary}>{t(`${K}.nothingReceived`)}</Text>
              ) : null}
              {part.mayClose ? (
                <View style={styles.actions}>
                  <PillButton
                    title={t(`${K}.notArrived`)}
                    variant="soft"
                    icon={<PackageX size={18} strokeWidth={2.2} color={colors.primary} />}
                    style={styles.fill}
                    disabled={busy}
                    onPress={() => setAsking({ kind: 'notArrived', warehouseId: part.warehouseId })}
                  />
                  <PillButton
                    title={t(`${K}.confirm`)}
                    icon={
                      <CircleCheck size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                    }
                    style={styles.fill}
                    disabled={busy || !allValid || !anything}
                    loading={writes.confirm.isPending}
                    onPress={() => setAsking({ kind: 'confirm', warehouseId: part.warehouseId })}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ))}
        {mayCancel ? (
          <PillButton
            title={t(`${K}.cancel`)}
            variant="destructive"
            disabled={busy}
            onPress={() => setAsking({ kind: 'cancel' })}
          />
        ) : null}
      </ScrollView>

      <ActionSheet
        visible={asking?.kind === 'confirm'}
        title={t(`${K}.confirmTitle`)}
        message={t(`${K}.confirmAsk`, {
          warehouse: asked?.part.warehouseName ?? '',
          total: `${formatMnt(
            (asked?.lines ?? [])
              .reduce(
                (sum, entry) =>
                  sum.plus(
                    entry.qty === null
                      ? 0
                      : new Decimal(entry.line.amount)
                          .times(entry.qty)
                          .div(entry.line.qty)
                          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP),
                  ),
                new Decimal(0),
              )
              .toFixed(2),
          )}₮`,
        })}
        actions={[{ label: t(`${K}.confirm`), onPress: () => void step() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking?.kind === 'notArrived'}
        title={t(`${K}.notArrivedTitle`)}
        message={t(`${K}.notArrivedAsk`, { warehouse: asked?.part.warehouseName ?? '' })}
        actions={[{ label: t(`${K}.notArrived`), destructive: true, onPress: () => void step() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking?.kind === 'cancel'}
        title={t(`${K}.cancelTitle`)}
        message={t(`${K}.cancelAsk`)}
        actions={[{ label: t(`${K}.cancel`), destructive: true, onPress: () => void step() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  center: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  body: { padding: spacing.lg, gap: spacing.md },
  card: {
    padding: spacing.lg,
    gap: spacing.xs,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  group: { borderRadius: radii.card, backgroundColor: colors.card, overflow: 'hidden' },
  partHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.lg,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  line: { padding: spacing.lg, gap: spacing.xs },
  receive: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.xs },
  qty: {
    width: 120,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.fill,
    color: colors.foreground,
    textAlign: 'right',
  },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  invalid: { borderWidth: 1, borderColor: colors.destructive },
  bad: { ...type.secondary, color: colors.destructive },
});
