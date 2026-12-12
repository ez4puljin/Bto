import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { VOID_REVIEW_NOTE_MAX, type VoidReviewOutcome } from '@tugeel/shared/pos';
import { CheckCircle2, Send, Video } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../src/api/problem';
import { type ReviewVoid, useReviewVoid, useVoidReviews } from '../../src/api/pos-approvals';
import { ubDate, ubTime } from '../../src/dates/dates';
import { formatMnt, formatQty } from '../../src/format/format';
import { colors, spacing, type } from '../../src/theme/tokens';
import { ChoiceChip, PillButton, Segmented } from '../../src/ui/controls';
import { TextField } from '../../src/ui/field';
import { EmptyState, ProblemText, useProblemText } from '../../src/ui/kit';
import { Page } from '../../src/ui/layout';
import { Sheet, SheetClose, SheetHeader } from '../../src/ui/sheet';
import { Card, Pill } from '../../src/ui/staff-kit';
import { StoreHeader } from '../../src/ui/store-header';
import { SaleReviewsPanel } from '../../src/camera/sale-reviews';
import { Text } from '../../src/ui/text';
import { useToast } from '../../src/ui/toast';

type Tab = 'open' | 'done';
type Part = 'sales' | 'voids';

/**
 * «Касс засвар» (ADR-0270): the camera operator's list of the tills' corrections — a removed line,
 * a lowered quantity, a cancelled cart — with the goods, the day and the time, the cashier and who
 * approved it. They check each one against the cameras and mark it checked; a checked one names
 * the camera operator. Since ADR-0304 (owner 2026-12-08) «Шалгасан» opens a sheet: «Асуудал
 * илэрсэн» or «Асуудалгүй», a few words on what happened, then «Илгээх». Since ADR-0343 (owner
 * 2026-12-12) the menu is «Касс камер хяналт»: «Борлуулалт» first — yesterday's and today's till
 * sales to check against the cameras, with the day's quota — and these corrections under «Засвар».
 */
export default function VoidReviewsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [part, setPart] = useState<Part>('sales');
  const [tab, setTab] = useState<Tab>('open');
  const list = useVoidReviews(tab === 'done');
  const rows = list.data?.data ?? [];

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.voidReviews.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={part === 'voids' && list.isRefetching}
            onRefresh={() =>
              void (part === 'voids'
                ? list.refetch()
                : queryClient.invalidateQueries({ queryKey: ['pos', 'sale-reviews'] }))
            }
          />
        }
      >
        <Segmented<Part>
          label={t('mobile.voidReviews.title')}
          options={[
            { value: 'sales', label: t('mobile.voidReviews.sales') },
            { value: 'voids', label: t('mobile.voidReviews.voids') },
          ]}
          value={part}
          onChange={setPart}
        />
        {part === 'sales' ? (
          <SaleReviewsPanel />
        ) : (
          <>
            <Segmented<Tab>
              label={t('mobile.voidReviews.voids')}
              options={[
                { value: 'open', label: t('mobile.voidReviews.open') },
                { value: 'done', label: t('mobile.voidReviews.done') },
              ]}
              value={tab}
              onChange={setTab}
            />
            {list.isPending ? (
              <ActivityIndicator style={styles.loading} color={colors.primary} />
            ) : list.error ? (
              <View style={styles.failed}>
                <ProblemText problem={problemFrom(list.error)} />
                <PillButton
                  title={t('common.retry')}
                  variant="soft"
                  onPress={() => void list.refetch()}
                />
              </View>
            ) : rows.length === 0 ? (
              <EmptyState
                icon={<Video size={44} strokeWidth={1.5} color={colors.input} />}
                title={
                  tab === 'open'
                    ? t('mobile.voidReviews.emptyOpen')
                    : t('mobile.voidReviews.emptyDone')
                }
              />
            ) : (
              rows.map((entry) => <VoidCard key={entry.id} entry={entry} />)
            )}
          </>
        )}
      </ScrollView>
    </Page>
  );
}

function VoidCard({ entry }: { entry: ReviewVoid }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const checked = entry.reviewedAt !== null;
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.when}>{`${ubDate(entry.voidedAt)} ${ubTime(entry.voidedAt)}`}</Text>
        <Pill
          label={t(`mobile.voidReviews.reasons.${entry.reason}`)}
          tone={entry.reason === 'CART_CANCELLED' ? 'bad' : 'warn'}
        />
      </View>
      <Text style={styles.meta}>
        {t('mobile.voidReviews.where', {
          till: entry.tillCode,
          cashier: entry.cashierName ?? '—',
        })}
      </Text>
      <Text style={styles.meta}>
        {t('mobile.voidReviews.approvedBy', { name: entry.approvedByName ?? '—' })}
      </Text>
      <View style={styles.lines}>
        {entry.lines.map((line) => (
          <View key={line.lineNo} style={styles.line}>
            <Text style={styles.lineName} numberOfLines={2}>
              {line.productName}
            </Text>
            <Text style={styles.lineQty}>
              {t('mobile.voidReviews.qty', { qty: formatQty(line.qty), uom: line.uomName })}
            </Text>
            <Text style={styles.lineTotal}>{formatMnt(line.total)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.foot}>
        <Text style={styles.total}>{formatMnt(entry.total)}</Text>
        {checked ? (
          <View style={styles.checked}>
            <CheckCircle2 size={18} color={colors.success} />
            <Text style={styles.checkedText}>
              {t('mobile.voidReviews.checkedBy', {
                name: entry.reviewedByName ?? '—',
                at: entry.reviewedAt
                  ? `${ubDate(entry.reviewedAt)} ${ubTime(entry.reviewedAt)}`
                  : '',
              })}
            </Text>
          </View>
        ) : (
          <PillButton
            title={t('mobile.voidReviews.check')}
            height={40}
            onPress={() => setOpen(true)}
          />
        )}
      </View>
      {checked && entry.reviewOutcome ? (
        <View style={styles.result}>
          <Pill
            label={t(`mobile.voidReviews.outcomes.${entry.reviewOutcome}`)}
            tone={entry.reviewOutcome === 'ISSUE' ? 'bad' : 'ok'}
          />
          {entry.reviewNote ? <Text style={styles.note}>{entry.reviewNote}</Text> : null}
        </View>
      ) : null}
      {checked ? null : <ReviewSheet id={entry.id} visible={open} onClose={() => setOpen(false)} />}
    </Card>
  );
}

/** ADR-0304: what the camera operator found, a few words on it, and «Илгээх». */
function ReviewSheet(props: { id: number; visible: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const problemText = useProblemText();
  const review = useReviewVoid();
  const [outcome, setOutcome] = useState<VoidReviewOutcome | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!outcome) return;
    if (note.trim().length === 0) {
      setError(t('mobile.voidReviews.noteRequired'));
      return;
    }
    setError(null);
    try {
      await review.mutateAsync({ id: props.id, body: { outcome, note: note.trim() } });
      toast.show({ message: t('mobile.voidReviews.sent') });
      props.onClose();
    } catch (failure) {
      setError(problemText(problemFrom(failure)));
    }
  };

  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      closeLabel={t('mobile.voidReviews.close')}
      fit
      header={
        <SheetHeader
          title={t('mobile.voidReviews.reviewTitle')}
          right={<SheetClose label={t('mobile.voidReviews.close')} onPress={props.onClose} />}
        />
      }
      footer={
        <PillButton
          title={t('mobile.voidReviews.send')}
          icon={<Send size={18} strokeWidth={2.2} color={colors.primaryForeground} />}
          disabled={!outcome || note.trim().length === 0}
          loading={review.isPending}
          onPress={() => void submit()}
        />
      }
    >
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={type.label}>{t('mobile.voidReviews.outcome')}</Text>
        <View style={styles.chips}>
          {(['ISSUE', 'OK'] as const).map((value) => (
            <ChoiceChip
              key={value}
              label={t(`mobile.voidReviews.outcomes.${value}`)}
              selected={outcome === value}
              onWhite
              onPress={() => {
                setOutcome(value);
                setError(null);
              }}
            />
          ))}
        </View>
        <TextField
          label={t('mobile.voidReviews.note')}
          placeholder={t('mobile.voidReviews.notePlaceholder')}
          value={note}
          onChangeText={(text) => {
            setNote(text);
            setError(null);
          }}
          maxLength={VOID_REVIEW_NOTE_MAX}
          multiline
        />
        {error ? <Text style={[type.body, styles.error]}>{error}</Text> : null}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  card: { gap: spacing.sm },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  when: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  meta: { fontSize: 14, color: colors.muted },
  lines: { gap: spacing.xs, paddingVertical: spacing.xs },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineName: { flex: 1, fontSize: 15, color: colors.foreground },
  lineQty: { fontSize: 15, color: colors.label2 },
  lineTotal: { fontSize: 15, color: colors.foreground, minWidth: 72, textAlign: 'right' },
  foot: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  total: { fontSize: 17, fontWeight: '700', color: colors.foreground },
  checked: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 1 },
  checkedText: { fontSize: 14, color: colors.success, flexShrink: 1 },
  result: { gap: spacing.xs, alignItems: 'flex-start' },
  note: { fontSize: 15, color: colors.foreground },
  form: { padding: spacing.lg, gap: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  error: { color: colors.destructive },
});
