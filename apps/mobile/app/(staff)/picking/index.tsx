import { useRouter } from 'expo-router';
import {
  ChevronRight,
  Layers,
  PackageCheck,
  PackageOpen,
  PackageSearch,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBatchWork, usePickWork } from '../../../src/api/picking';
import { problemFrom } from '../../../src/api/problem';
import { promiseText, shortDate } from '../../../src/dates/dates';
import { initialsOf } from '../../../src/format/format';
import { HeaderSegments } from '../../../src/picking/header-segments';
import { PickStatusPill, UrgentPill } from '../../../src/picking/pills';
import { WORK_SECTIONS, type WorkSection, workGroups } from '../../../src/picking/sections';
import type { BatchWork, PickWork } from '../../../src/picking/types';
import { isRep } from '../../../src/state/phase';
import { useSignedIn } from '../../../src/state/session';
import { colors, fonts, radii, spacing, type } from '../../../src/theme/tokens';
import { ICON_INSET, IconTile, Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { FooterBar } from '../../../src/ui/staff-kit';
import type { VoiceAnswer } from '../../../src/api/voice';
import { useVoiceLoop } from '../../../src/voice/use-voice-loop';
import { VoiceBar } from '../../../src/voice/voice-bar';

/**
 * «Бэлтгэл» (ADR-0132): the keeper's parts from `GET /sales-picks`, in four lists — to take, mine,
 * others', done today — one shown at a time, chosen on the header's segmented control whose labels
 * carry the counts (it opens on the first list that has rows). Each row is the order's number and
 * the part's pill, the customer, the warehouse, «N бараа» and the delivery date; a tap opens the
 * part. An urgent one says so instead of its state, which the list it is in tells (ADR-0409).
 * Pull to refresh; the list re-reads every 15 s. Opened from «Нүүр» or «Цэс» (ADR-0174); a
 * rep has the initials to the profile.
 */
export default function PickingHomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { me } = useSignedIn();
  const rep = isRep(me);
  const work = usePickWork();
  const batchWork = useBatchWork();
  // «Ачилтаар бэлдэх» (ADR-0280): an order of a batch is picked with its batch, not alone.
  const singles = useMemo(
    () => (work.data ?? []).filter((row) => row.batchId === null || row.batchId === undefined),
    [work.data],
  );
  const sections = useMemo(() => workGroups(singles, me.id), [singles, me.id]);
  const batchesOf = (key: WorkSection): BatchWork[] =>
    (batchWork.data ?? []).filter((row) => batchSection(row) === key);
  const [chosen, setChosen] = useState<WorkSection | null>(null);
  // Until the keeper picks a list, the first one with rows shows.
  const firstBatch = WORK_SECTIONS.find((key) => batchesOf(key).length > 0);
  const shown = chosen ?? firstBatch ?? sections[0]?.key ?? 'take';
  const rows = sections.find((section) => section.key === shown)?.data ?? [];
  const batchRows = batchesOf(shown);
  const countOf = (key: WorkSection) =>
    (sections.find((section) => section.key === key)?.data.length ?? 0) + batchesOf(key).length;

  // Voice picking (ADR-0380): «<customer> захиалга» opens that part, and the talk goes on there.
  const voiceOptions = singles.filter((row) => row.status !== 'DONE');
  const voiceLoop = useVoiceLoop({
    screen: () => ({
      mode: 'ORDERS',
      orders: voiceOptions.slice(0, 100).map((row) => ({
        key: `${row.orderId}:${row.warehouseId}`,
        label: [
          row.orderNumber ?? t('mobile.picking.draftNo', { id: row.orderId }),
          row.customerName,
        ]
          .join(' ')
          .slice(0, 200),
      })),
    }),
    onAnswer: (answer: VoiceAnswer) => {
      if (answer.intent === 'OPEN_ORDER' && answer.orderKey) {
        const [orderId, warehouseId] = answer.orderKey.split(':');
        router.push(`/picking/${orderId}?warehouse=${warehouseId}&voice=1`);
        return { say: null, keepListening: false };
      }
      if (answer.intent === 'STOP') {
        return { say: t('mobile.picking.voice.stopped'), keepListening: false };
      }
      return { say: answer.say || null, keepListening: true };
    },
  });
  const startVoice = () =>
    void voiceLoop.start(
      voiceOptions.length > 0
        ? t('mobile.picking.voice.whichOrder')
        : t('mobile.picking.voice.noOrders'),
    );

  const renderRow = ({ item, index }: { item: PickWork; index: number }) => (
    <View
      style={[
        styles.cell,
        index === 0 && styles.firstCell,
        index === rows.length - 1 && styles.lastCell,
      ]}
    >
      {index > 0 ? <Separator inset={ICON_INSET} /> : null}
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push(`/picking/${item.orderId}?warehouse=${item.warehouseId}`)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        {item.status === 'DONE' ? (
          <IconTile color={colors.successSoft}>
            <PackageCheck size={20} strokeWidth={2} color={colors.success} />
          </IconTile>
        ) : item.status === 'PICKING' && item.pickerId === me.id ? (
          <IconTile color={colors.tint.orange}>
            <PackageOpen size={20} strokeWidth={2} color={colors.primaryForeground} />
          </IconTile>
        ) : (
          <IconTile color={colors.warningSoft}>
            <PackageOpen size={20} strokeWidth={2} color={colors.warning} />
          </IconTile>
        )}
        <View style={styles.grow}>
          <View style={styles.rowTop}>
            <Text style={[type.rowStrong, styles.rowTitle]} numberOfLines={1}>
              {item.orderNumber ?? t('mobile.picking.draftNo', { id: item.orderId })}
            </Text>
            {item.urgent && item.status !== 'DONE' ? (
              <UrgentPill />
            ) : (
              <PickStatusPill status={item.status} />
            )}
          </View>
          <Text style={type.row} numberOfLines={1}>
            {item.customerName}
          </Text>
          <Text style={type.secondary} numberOfLines={1}>
            {[
              item.warehouseName,
              t('mobile.picking.items', { n: item.lines }),
              item.promisedAt
                ? t('sales.priority.promisedAt', { at: promiseText(item.promisedAt) })
                : t('mobile.picking.deliver', { date: shortDate(item.deliveryDate) }),
              item.pickerName,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
        <ChevronRight size={18} strokeWidth={2.4} color={colors.input} style={styles.chevron} />
      </Pressable>
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.picking.title')}
        onBack={() => router.back()}
        right={
          rep ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('mobile.tabs.profile')}
              onPress={() => router.push('/profile')}
              hitSlop={7}
              style={({ pressed }) => [styles.avatar, pressed && styles.faded]}
            >
              <Text style={styles.avatarText}>{initialsOf(me.fullName)}</Text>
            </Pressable>
          ) : null
        }
      >
        <HeaderSegments
          label={t('mobile.picking.title')}
          options={WORK_SECTIONS.map((key) => ({
            value: key,
            label:
              countOf(key) > 0
                ? t('mobile.picking.tabCount', {
                    label: t(`mobile.picking.tabs.${key}`),
                    n: countOf(key),
                  })
                : t(`mobile.picking.tabs.${key}`),
          }))}
          value={shown}
          onChange={setChosen}
        />
      </StoreHeader>
      <FlatList<PickWork>
        data={rows}
        ListHeaderComponent={
          batchRows.length > 0 ? (
            <View style={styles.batches}>
              {batchRows.map((item, index) => (
                <View
                  key={`${item.batchId}:${item.warehouseId}`}
                  style={[
                    styles.cell,
                    index === 0 && styles.firstCell,
                    index === batchRows.length - 1 && styles.lastCell,
                  ]}
                >
                  {index > 0 ? <Separator inset={ICON_INSET} /> : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push(`/picking/batch/${item.batchId}?warehouse=${item.warehouseId}`)
                    }
                    style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                  >
                    <IconTile color={colors.tint.blue}>
                      <Layers size={20} strokeWidth={2} color={colors.primaryForeground} />
                    </IconTile>
                    <View style={styles.grow}>
                      <View style={styles.rowTop}>
                        <Text style={[type.rowStrong, styles.rowTitle]} numberOfLines={1}>
                          {t('mobile.picking.batch.row', { id: item.batchId })}
                        </Text>
                        {item.urgent && item.status !== 'DONE' ? (
                          <UrgentPill />
                        ) : (
                          <PickStatusPill status={item.status} />
                        )}
                      </View>
                      <Text style={type.secondary} numberOfLines={2}>
                        {[
                          item.warehouseName,
                          t('mobile.picking.batch.orders', { n: item.orders }),
                          t('mobile.picking.items', { n: item.products }),
                          item.pickerNames.join(', '),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </View>
                    <ChevronRight
                      size={18}
                      strokeWidth={2.4}
                      color={colors.input}
                      style={styles.chevron}
                    />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null
        }
        keyExtractor={(row) => `${row.orderId}:${row.warehouseId}`}
        contentContainerStyle={[
          styles.list,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.xs },
        ]}
        renderItem={renderRow}
        refreshing={work.isRefetching}
        onRefresh={() => {
          void work.refetch();
          void batchWork.refetch();
        }}
        ListEmptyComponent={
          batchRows.length > 0 ? null : work.isLoading ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : work.error ? (
            <ProblemText problem={problemFrom(work.error)} />
          ) : (
            <EmptyState
              icon={<PackageSearch size={44} strokeWidth={1.5} color={colors.input} />}
              title={t('mobile.picking.empty')}
              hint={t('mobile.picking.emptyHint')}
            />
          )
        }
      />
      {voiceOptions.length > 0 ? (
        <FooterBar column>
          <VoiceBar
            phase={voiceLoop.phase}
            heard={voiceLoop.heard}
            said={voiceLoop.said}
            problem={voiceLoop.problem}
            hint={t('mobile.picking.voice.homeHint')}
            onStart={startVoice}
            onStop={() => void voiceLoop.stop()}
            onSend={voiceLoop.sendNow}
          />
        </FooterBar>
      ) : null}
    </Page>
  );
}

/** A batch's list as a part's: to take, the caller's, others', done today. */
function batchSection(row: BatchWork): WorkSection {
  if (row.status === 'OPEN') return 'take';
  if (row.status === 'DONE') return 'done';
  return row.mine ? 'mine' : 'others';
}

const styles = StyleSheet.create({
  batches: { marginBottom: spacing.md },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  pressed: { backgroundColor: colors.accent },
  faded: { opacity: 0.7 },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.primaryForeground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...type.secondary, color: colors.primary, fontFamily: fonts.bold },
  list: { padding: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  firstCell: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  lastCell: { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: 68,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowTitle: { flex: 1, minWidth: 0 },
  chevron: { marginTop: spacing.sm },
  loading: { marginTop: spacing.xl },
});
