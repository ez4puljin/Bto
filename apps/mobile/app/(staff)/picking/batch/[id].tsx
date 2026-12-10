import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Check, Layers, PackageOpen } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import {
  useBatchShelves,
  useConfirmBatch,
  usePickBatch,
  useTakeBatch,
} from '../../../../src/api/picking';
import { type AppProblem, problemFrom } from '../../../../src/api/problem';
import { formatQty } from '../../../../src/format/format';
import { LineCountBadge, PickStatusPill, ShelfPill } from '../../../../src/picking/pills';
import {
  BASE_UNIT_ID,
  type ConfirmLine,
  type Counts,
  lineCountState,
} from '../../../../src/picking/sections';
import type { BatchProduct } from '../../../../src/picking/types';
import { useSignedIn } from '../../../../src/state/session';
import { colors, radii, spacing, tabular, type } from '../../../../src/theme/tokens';
import { TransferKeypad } from '../../../../src/transfers/transfer-keypad';
import { PillButton } from '../../../../src/ui/controls';
import { Separator } from '../../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../../src/ui/kit';
import { Page } from '../../../../src/ui/layout';
import { Card, FooterBar, ProgressBar } from '../../../../src/ui/staff-kit';
import { StoreHeader } from '../../../../src/ui/store-header';
import { Text } from '../../../../src/ui/text';
import { useToast } from '../../../../src/ui/toast';

const DASH = '—';

interface Share {
  lineId: number;
  orderId: number;
  qtyBase: string;
  qtyApproved: string;
  qtyPicked: string | null;
  qtyPickedBefore?: string | null;
}

/**
 * «Ачилтаар бэлдэх» on the phone (ADR-0280): one warehouse's part of a batch — every order's goods
 * there at once. Each product is one card with the total to pick and, under it, each orderer's
 * share by number («1. А тасаг · Энхбаяр»), tapped to type the count (an uncounted share goes at
 * its reserved count). «Бэлдэж эхлэх» takes every order's part; «Батлах» picks them all in one
 * request, each into the order's own document.
 */
export default function PickingBatchScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { server } = useSignedIn();
  const { id, warehouse } = useLocalSearchParams<{ id: string; warehouse: string }>();
  const batchId = Number.parseInt(id ?? '0', 10);
  const warehouseId = Number.parseInt(warehouse ?? '0', 10);
  const batch = usePickBatch(batchId);
  const part = batch.data?.warehouses.find((entry) => entry.warehouseId === warehouseId) ?? null;
  const canConfirm = part !== null && part.status !== 'DONE';
  const shelves = useBatchShelves(canConfirm ? batchId : null, warehouseId);
  const take = useTakeBatch();
  const confirm = useConfirmBatch();
  const [counts, setCounts] = useState<Counts>({});
  const [keypad, setKeypad] = useState<{ product: BatchProduct; share: Share } | null>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [key, setKey] = useState(() => Crypto.randomUUID());

  const orders = useMemo(
    () => new Map((batch.data?.orders ?? []).map((order) => [order.id, order])),
    [batch.data],
  );
  const numberOf = useMemo(
    () => new Map((part?.orderIds ?? []).map((orderId, index) => [orderId, index + 1])),
    [part],
  );
  const products = part?.products ?? [];
  const nameOf = (orderId: number) => {
    const order = orders.get(orderId);
    if (!order) return String(orderId);
    return order.createdByName
      ? t('mobile.picking.batch.orderer', {
          customer: order.customerName,
          author: order.createdByName,
        })
      : order.customerName;
  };
  const shelfOf = (productId: number) => {
    const info = shelves.data?.find((entry) => entry.productId === productId);
    if (!info) return null;
    return info.bins.find((bin) => bin.id === info.proposedBinId) ?? info.bins[0] ?? null;
  };
  // Only the shares not picked yet go to the server (a done order's part stays as it is).
  const open = products.flatMap((product) =>
    product.shares.filter((share) => share.qtyPicked === null).map((share) => ({ product, share })),
  );
  let uncounted = 0;
  let missingBins = 0;
  const lines: ConfirmLine[] = open.map(({ product, share }) => {
    const typed = counts[share.lineId];
    const before = share.qtyPickedBefore ?? null;
    if (typed === undefined && before === null) uncounted += 1;
    const bin = shelfOf(product.productId);
    if (!bin) missingBins += 1;
    return { lineId: share.lineId, qty: typed ?? before ?? share.qtyBase, binId: bin?.id ?? 0 };
  });
  const counted = products.filter((product) =>
    product.shares.every(
      (share) =>
        share.qtyPicked !== null ||
        (share.qtyPickedBefore ?? null) !== null ||
        counts[share.lineId] !== undefined,
    ),
  ).length;

  const takeBatch = async () => {
    setProblem(null);
    try {
      await take.mutateAsync({ batchId, warehouseId });
      toast.show({ message: t('mobile.picking.batch.taken') });
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };
  const confirmBatch = async () => {
    setProblem(null);
    try {
      await confirm.mutateAsync({ batchId, warehouseId, key, lines });
      setKey(Crypto.randomUUID());
      toast.show({ message: t('mobile.picking.batch.confirmed') });
      router.back();
    } catch (error) {
      setKey(Crypto.randomUUID());
      setProblem(problemFrom(error));
    }
  };

  const renderProduct = ({ item }: { item: BatchProduct }) => {
    const bin = shelfOf(item.productId);
    return (
      <Card style={styles.product}>
        <View style={styles.productTop}>
          <View style={styles.grow}>
            <Text style={type.rowStrong} numberOfLines={2}>
              {item.productName}
            </Text>
            <View style={styles.badges}>
              <Text style={type.secondary}>{item.productSku}</Text>
              {bin ? <ShelfPill label={bin.code} /> : null}
            </View>
          </View>
          <Text style={[type.title3, tabular]}>
            {t('mobile.picking.batch.total', {
              qty: formatQty(item.qtyBase),
              unit: item.baseUnitName,
            })}
          </Text>
        </View>
        {item.shares.map((share) => {
          const typed = counts[share.lineId];
          const picked = typed ?? share.qtyPicked ?? share.qtyPickedBefore;
          const state = lineCountState(
            {
              id: share.lineId,
              qtyBase: share.qtyBase,
              qtyPicked: share.qtyPicked,
              qtyPickedBefore: share.qtyPickedBefore,
            },
            counts,
          );
          const editable = canConfirm && share.qtyPicked === null;
          return (
            <View key={share.lineId}>
              <Separator />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('mobile.picking.batch.countLine', {
                  name: item.productName,
                  orderer: nameOf(share.orderId),
                })}
                disabled={!editable}
                onPress={() => setKeypad({ product: item, share })}
                style={({ pressed }) => [styles.share, pressed && styles.pressed]}
              >
                <View style={styles.grow}>
                  <Text style={type.row} numberOfLines={2}>
                    {t('mobile.picking.batch.share', {
                      index: numberOf.get(share.orderId) ?? '',
                      name: nameOf(share.orderId),
                    })}
                  </Text>
                  <View style={styles.badges}>
                    <Text style={type.secondary}>
                      {t('mobile.picking.part.ordered', {
                        qty: formatQty(share.qtyBase),
                        unit: item.baseUnitName,
                      })}
                    </Text>
                    <LineCountBadge state={state} baseUnit={item.baseUnitName} />
                  </View>
                </View>
                <Text style={[type.title3, tabular, styles.picked]}>
                  {picked !== null && picked !== undefined ? formatQty(picked) : DASH}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </Card>
    );
  };

  const title = t('mobile.picking.batch.title', { id: batchId });
  return (
    <Page edges={[]}>
      <StoreHeader
        title={title}
        subtitle={part ? part.warehouseName : null}
        onBack={() => router.back()}
        right={part ? <PickStatusPill status={part.status} /> : null}
      />
      {problem ? <ProblemText problem={problem} style={styles.problem} /> : null}
      <FlatList<BatchProduct>
        style={styles.fill}
        data={products}
        keyExtractor={(product) => String(product.productId)}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          part ? (
            <Card style={styles.summary}>
              <View style={styles.rowTop}>
                <Layers size={20} strokeWidth={2} color={colors.primary} />
                <Text style={[type.rowStrong, styles.grow]} numberOfLines={2}>
                  {part.status === 'DONE'
                    ? t('mobile.picking.batch.done')
                    : part.pickerNames.length > 0
                      ? t('mobile.picking.batch.preparedBy', { names: part.pickerNames.join(', ') })
                      : t('mobile.picking.batch.notStarted')}
                </Text>
                <Text style={[type.rowStrong, tabular, styles.link]}>
                  {t('mobile.picking.batch.progress', { done: counted, total: products.length })}
                </Text>
              </View>
              <ProgressBar value={products.length > 0 ? counted / products.length : 0} />
              {part.orderIds.map((orderId) => (
                <Text key={orderId} style={type.secondary} numberOfLines={2}>
                  {`${numberOf.get(orderId)}. ${nameOf(orderId)}${
                    orders.get(orderId)?.number ? ` · №${orders.get(orderId)?.number}` : ''
                  }`}
                </Text>
              ))}
            </Card>
          ) : null
        }
        ListFooterComponent={
          canConfirm && uncounted > 0 ? (
            <Text style={[type.secondary, styles.hint]}>
              {t('mobile.picking.batch.uncountedNote', { n: uncounted })}
            </Text>
          ) : null
        }
        renderItem={renderProduct}
        refreshing={batch.isRefetching}
        onRefresh={() => void batch.refetch()}
        ListEmptyComponent={
          batch.isLoading ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : batch.error ? (
            <ProblemText problem={problemFrom(batch.error)} />
          ) : (
            <EmptyState
              icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
              title={t('mobile.picking.batch.noLines')}
            />
          )
        }
      />
      {canConfirm ? (
        <FooterBar column>
          {shelves.data && missingBins > 0 ? (
            <Text style={[type.secondary, styles.center, styles.warning]}>
              {t('mobile.picking.batch.missingShelves', { n: missingBins })}
            </Text>
          ) : null}
          <View style={styles.buttons}>
            {part?.status === 'OPEN' ? (
              <PillButton
                title={t('mobile.picking.batch.take')}
                variant="soft"
                style={styles.button}
                loading={take.isPending}
                onPress={() => void takeBatch()}
              />
            ) : null}
            <PillButton
              title={t('mobile.picking.batch.confirm')}
              icon={<Check size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
              style={styles.button}
              disabled={!shelves.data || missingBins > 0 || lines.length === 0}
              loading={confirm.isPending}
              onPress={() => void confirmBatch()}
            />
          </View>
        </FooterBar>
      ) : null}
      {keypad ? (
        <TransferKeypad
          visible
          target={{
            name: keypad.product.productName,
            sku: keypad.product.productSku,
            thumbUrl: null,
            units: [
              {
                id: BASE_UNIT_ID,
                uomName: keypad.product.baseUnitName,
                factorToBase: '1',
                isBase: true,
                wholesale: null,
              },
            ],
          }}
          server={server}
          unitId={BASE_UNIT_ID}
          qty={counts[keypad.share.lineId] ?? ''}
          subtitle={() =>
            `${nameOf(keypad.share.orderId)} · ${t('mobile.picking.part.ordered', {
              qty: formatQty(keypad.share.qtyBase),
              unit: keypad.product.baseUnitName,
            })}`
          }
          extra={{
            label: t('mobile.picking.part.outOfStock'),
            onPress: () => {
              setCounts((current) => ({ ...current, [keypad.share.lineId]: '0' }));
              setKeypad(null);
            },
          }}
          onDone={(_unitId, qty) => {
            setCounts((current) => ({ ...current, [keypad.share.lineId]: qty || '0' }));
            setKeypad(null);
          }}
          onCancel={() => setKeypad(null)}
        />
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  center: { textAlign: 'center' },
  warning: { color: colors.warning },
  link: { color: colors.link },
  pressed: { backgroundColor: colors.accent },
  problem: { marginHorizontal: spacing.lg },
  list: { padding: spacing.lg, flexGrow: 1, gap: spacing.md },
  summary: { gap: spacing.sm, marginBottom: spacing.md, paddingVertical: 14 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  hint: { paddingHorizontal: spacing.xs, paddingTop: spacing.md },
  product: { gap: spacing.sm, paddingVertical: spacing.md, borderRadius: radii.card },
  productTop: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  share: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingVertical: spacing.sm,
  },
  picked: { minWidth: 28, textAlign: 'right' },
  loading: { marginTop: spacing.xl },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1 },
});
