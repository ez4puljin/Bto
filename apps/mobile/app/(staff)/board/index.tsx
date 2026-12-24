import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { ArrowRight, SquareKanban } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  type Card,
  type EbarimtBuyer,
  type Stage,
  useBoardTree,
  useFindBuyer,
  useMoveCard,
  usePipeline,
  useStageCards,
} from '../../../src/api/board';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { asksOrganization, liveStages, nextStages } from '../../../src/board/next-stages';
import { shortDate } from '../../../src/dates/dates';
import { formatMnt } from '../../../src/format/format';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Group } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet, Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

interface Moving {
  card: Card;
  to: Stage;
}

/**
 * «Захиалгын шат» (owner 2026-12-10: «Маш хялбараар дараагийн шат гэж зөөдөг байх»): a board's
 * pipeline on the phone, one stage at a time — the stage chips with their counts, the stage's
 * cards, and on each card a button per stage it may step into next (two side by side for the VAT
 * stages, ADR-0302). A press asks once, then moves the card with the web board's own move; the
 * organisation's VAT stage asks for the register number first. Going back, cancelling, batches and
 * printing stay on the web board. Pull to refresh; re-read every 30 s.
 */
export default function BoardScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const tree = useBoardTree();
  const pipelines = useMemo(
    () =>
      (tree.data ?? []).flatMap((board) =>
        board.pipelines
          .filter((pipeline) => pipeline.archivedAt === null)
          .map((pipeline) => ({ id: pipeline.id, name: pipeline.name, board: board.name })),
      ),
    [tree.data],
  );
  const [pipelineId, setPipelineId] = useState<number | null>(null);
  const shownPipeline = pipelineId ?? pipelines[0]?.id ?? null;
  const pipeline = usePipeline(shownPipeline);
  const cards = useStageCards(shownPipeline);
  const stages = useMemo(
    () => liveStages(pipeline.data?.stages ?? []).filter((stage) => stage.canView !== false),
    [pipeline.data],
  );
  const countOf = (stageId: number) =>
    cards.data?.find((entry) => entry.stageId === stageId)?.count ?? 0;
  const [stageId, setStageId] = useState<number | null>(null);
  // A new pipeline opens on its first stage that holds cards.
  useEffect(() => {
    if (stageId !== null && stages.some((stage) => stage.id === stageId)) return;
    const first = stages.find((stage) =>
      (cards.data ?? []).some((entry) => entry.stageId === stage.id && entry.count > 0),
    );
    const chosen = first?.id ?? stages[0]?.id ?? null;
    if (chosen !== stageId) setStageId(chosen);
  }, [stages, cards.data, stageId]);

  const stageCards = cards.data?.find((entry) => entry.stageId === stageId)?.cards ?? [];
  const targets = stageId === null ? [] : nextStages(pipeline.data?.stages ?? [], stageId);

  const move = useMoveCard();
  const findBuyer = useFindBuyer();
  const [moving, setMoving] = useState<Moving | null>(null);
  const [key, setKey] = useState(() => Crypto.randomUUID());
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [buyerNo, setBuyerNo] = useState('');
  const [buyer, setBuyer] = useState<EbarimtBuyer | null>(null);
  const [buyerProblem, setBuyerProblem] = useState<AppProblem | null>(null);
  const organization = moving !== null && asksOrganization(moving.to);

  const numberOf = (card: Card) => card.number ?? `#${card.id}`;
  const close = () => {
    setMoving(null);
    setBuyerNo('');
    setBuyer(null);
    setBuyerProblem(null);
  };

  const run = async (target: Moving, ebarimtBuyerNo?: string) => {
    setProblem(null);
    try {
      const result = await move.mutateAsync({
        key,
        orderId: target.card.id,
        stageId: target.to.id,
        ...(stageId === null ? {} : { fromStageId: stageId }),
        ...(ebarimtBuyerNo ? { ebarimtBuyerNo } : {}),
      });
      close();
      const notes = [
        t('mobile.board.moved', { number: numberOf(target.card), stage: target.to.name }),
      ];
      const overdue = result.order.customerOverdue;
      if (target.to.action === 'CONFIRM' && overdue) {
        notes.push(t('mobile.board.overdue', { amount: formatMnt(overdue.amount) }));
      }
      if (result.print.length > 0 || (target.to.action === 'SALE' && target.to.ebarimt)) {
        notes.push(t('mobile.board.printOnWeb'));
      }
      toast.show({ message: notes.join(' ') });
    } catch (error) {
      close();
      setProblem(problemFrom(error));
      void cards.refetch();
    } finally {
      // The request reached the server (or may have): the next attempt is a new one.
      setKey(Crypto.randomUUID());
    }
  };

  const check = async () => {
    const no = buyerNo.trim();
    if (!no) return;
    setBuyer(null);
    setBuyerProblem(null);
    try {
      setBuyer(await findBuyer.mutateAsync(no));
    } catch (error) {
      setBuyerProblem(problemFrom(error));
    }
  };

  const cardRow = (card: Card) => (
    <View key={card.id} style={styles.card}>
      <View style={styles.cardTop}>
        <Text style={[type.rowStrong, styles.grow]} numberOfLines={1}>
          {card.customerName}
        </Text>
        {card.total !== null ? (
          <Text style={[type.rowStrong, tabular]}>{`${formatMnt(card.total)}₮`}</Text>
        ) : null}
      </View>
      <Text style={[type.secondary, tabular]} numberOfLines={1}>
        {[
          numberOf(card),
          t('mobile.board.items', { n: card.lineCount }),
          t('mobile.board.deliver', { date: shortDate(card.deliveryDate) }),
          card.createdByName,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      {card.batchId !== null ? (
        <View style={styles.pills}>
          <Pill label={t('mobile.board.inBatch')} tone="warn" />
        </View>
      ) : targets.length > 0 ? (
        <View style={styles.buttons}>
          {targets.map((to) => (
            <PillButton
              key={to.id}
              title={to.name}
              accessibilityLabel={t('mobile.board.moveTo', {
                number: numberOf(card),
                stage: to.name,
              })}
              variant="soft"
              height={44}
              icon={<ArrowRight size={18} strokeWidth={2.2} color={colors.secondaryForeground} />}
              style={styles.grow}
              disabled={move.isPending}
              onPress={() => {
                setProblem(null);
                setMoving({ card, to });
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );

  const loading = tree.isLoading || pipeline.isLoading || cards.isLoading;
  const failed = tree.error ?? pipeline.error ?? cards.error;
  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.board.title')} onBack={() => router.back()} />
      {pipelines.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsBar}
          contentContainerStyle={styles.chips}
        >
          {pipelines.map((entry) => (
            <Chip
              key={entry.id}
              label={entry.name}
              on={entry.id === shownPipeline}
              onPress={() => {
                setPipelineId(entry.id);
                setStageId(null);
              }}
            />
          ))}
        </ScrollView>
      ) : null}
      {stages.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsBar}
          contentContainerStyle={styles.chips}
        >
          {stages.map((stage) => (
            <Chip
              key={stage.id}
              label={`${stage.name} · ${countOf(stage.id)}`}
              on={stage.id === stageId}
              onPress={() => setStageId(stage.id)}
            />
          ))}
        </ScrollView>
      ) : null}
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={cards.isRefetching} onRefresh={() => void cards.refetch()} />
        }
      >
        <ProblemText problem={problem} />
        {loading ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : failed ? (
          <ProblemText problem={problemFrom(failed)} />
        ) : pipelines.length === 0 ? (
          <EmptyState
            icon={<SquareKanban size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.board.noBoards')}
          />
        ) : stageCards.length === 0 ? (
          <EmptyState
            icon={<SquareKanban size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.board.empty')}
          />
        ) : (
          <>
            {targets.length === 0 ? (
              <Text style={[type.secondary, styles.note]}>{t('mobile.board.noNext')}</Text>
            ) : null}
            <Group inset={0}>{stageCards.map(cardRow)}</Group>
          </>
        )}
      </ScrollView>
      <ActionSheet
        visible={moving !== null && !organization}
        title={
          moving
            ? t('mobile.board.confirmTitle', {
                number: numberOf(moving.card),
                stage: moving.to.name,
              })
            : ''
        }
        message={moving?.card.customerName ?? ''}
        actions={[
          {
            label: t('mobile.board.confirm'),
            onPress: () => {
              if (moving) void run(moving);
            },
          },
        ]}
        cancelLabel={t('mobile.board.cancel')}
        onCancel={close}
      />
      <Sheet
        visible={organization}
        onClose={close}
        closeLabel={t('common.close')}
        fit
        header={
          <SheetHeader
            title={t('mobile.board.orgTitle')}
            right={<SheetClose onPress={close} label={t('common.close')} />}
          />
        }
        footer={
          <View style={styles.sheetFooter}>
            <PillButton
              title={t('mobile.board.confirm')}
              disabled={buyer === null}
              loading={move.isPending}
              style={styles.grow}
              onPress={() => {
                if (moving && buyer) void run(moving, buyerNo.trim());
              }}
            />
          </View>
        }
      >
        <View style={styles.sheetBody}>
          <Text style={type.secondary}>
            {moving
              ? t('mobile.board.confirmTitle', {
                  number: numberOf(moving.card),
                  stage: moving.to.name,
                })
              : ''}
          </Text>
          <TextField
            label={t('mobile.board.regNo')}
            value={buyerNo}
            maxLength={20}
            autoCapitalize="characters"
            autoCorrect={false}
            onChangeText={(value) => {
              setBuyerNo(value);
              setBuyer(null);
              setBuyerProblem(null);
            }}
            onSubmitEditing={() => void check()}
          />
          <PillButton
            title={t('mobile.board.check')}
            variant="soft"
            height={44}
            disabled={!buyerNo.trim()}
            loading={findBuyer.isPending}
            onPress={() => void check()}
          />
          <ProblemText problem={buyerProblem} />
          {buyer ? (
            <Text style={type.rowStrong}>
              {t('mobile.board.found', { name: buyer.name, tin: buyer.tin })}
            </Text>
          ) : null}
        </View>
      </Sheet>
    </Page>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={[styles.chip, on && styles.chipOn]}
    >
      <Text style={[type.chip, on ? styles.chipTextOn : styles.chipText]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  list: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  note: { paddingHorizontal: spacing.xs },
  chipsBar: { flexGrow: 0 },
  chips: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.fieldBorder,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.foreground },
  chipTextOn: { color: colors.primaryForeground },
  card: {
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pills: { flexDirection: 'row', marginTop: spacing.xs },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  sheetBody: { padding: spacing.lg, gap: spacing.md },
  sheetFooter: { flexDirection: 'row', padding: spacing.lg },
});
