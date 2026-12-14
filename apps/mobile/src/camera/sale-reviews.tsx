import { Decimal } from '@tugeel/shared/money';
import { VOID_REVIEW_NOTE_MAX, type VoidReviewOutcome } from '@tugeel/shared/pos';
import { CheckCircle2, Receipt, Send } from 'lucide-react-native';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import {
  type SaleReviewDay,
  type SaleReviewDetail,
  type SaleReviewFilter,
  type SaleReviewOverview,
  type SaleReviewRow,
  useReviewSale,
  useSaleReview,
  useSaleReviewOverview,
  useSaleReviews,
} from '../api/pos-approvals';
import { problemFrom } from '../api/problem';
import { ubDate, ubTime } from '../dates/dates';
import { formatMnt, formatQty } from '../format/format';
import { colors, spacing, type } from '../theme/tokens';
import { ChoiceChip, MenuChip, PillButton, Segmented } from '../ui/controls';
import { TextField } from '../ui/field';
import { EmptyState, ProblemText, useProblemText } from '../ui/kit';
import { ActionSheet, Sheet, SheetClose, SheetHeader } from '../ui/sheet';
import { Card, Pill, ProgressBar } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { useToast } from '../ui/toast';

type Status = 'OPEN' | 'DONE' | 'ISSUE' | 'ALL';
type Band = 'ALL' | 'HIGH' | 'LOW';
type Sort = 'AMOUNT' | 'TIME';
type Picker = 'till' | 'cashier' | 'band' | 'status' | 'sort' | null;

/**
 * «Касс камер хяналт» → «Борлуулалт» (ADR-0343, owner 2026-12-12): yesterday's or today's till
 * sales, filtered by till, cashier, amount and checked or not, the largest first or the newest;
 * the day's quota of high- and low-amount receipts checked; a sale opens with its goods, payments
 * and time, and «Шалгасан» asks what was found and a few words.
 */
export function SaleReviewsPanel() {
  const { t } = useTranslation();
  const [day, setDay] = useState<SaleReviewDay>('TODAY');
  const [tillId, setTillId] = useState<number | null>(null);
  const [cashierId, setCashierId] = useState<number | null>(null);
  const [band, setBand] = useState<Band>('ALL');
  const [status, setStatus] = useState<Status>('OPEN');
  const [sort, setSort] = useState<Sort>('AMOUNT');
  const [picker, setPicker] = useState<Picker>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const overview = useSaleReviewOverview(day);
  const filter: SaleReviewFilter = {
    day,
    sort,
    ...(tillId ? { tillId } : {}),
    ...(cashierId ? { cashierUserId: cashierId } : {}),
    ...(band === 'ALL' ? {} : { band }),
    ...(status === 'OPEN' ? { reviewed: 'false' as const } : {}),
    ...(status === 'DONE' ? { reviewed: 'true' as const } : {}),
    ...(status === 'ISSUE' ? { outcome: 'ISSUE' as const } : {}),
  };
  const list = useSaleReviews(filter);
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const tills = overview.data?.tills ?? [];
  const cashiers = overview.data?.cashiers ?? [];
  const tillName = tills.find((till) => till.id === tillId)?.code;
  const cashierName = cashiers.find((cashier) => cashier.id === cashierId)?.name;
  const close = () => setPicker(null);

  const changeDay = (next: SaleReviewDay) => {
    setDay(next);
    setTillId(null);
    setCashierId(null);
  };

  return (
    <View style={styles.panel}>
      <Segmented<SaleReviewDay>
        label={t('mobile.saleReviews.day')}
        options={[
          { value: 'TODAY', label: t('mobile.saleReviews.today') },
          { value: 'YESTERDAY', label: t('mobile.saleReviews.yesterday') },
        ]}
        value={day}
        onChange={changeDay}
      />
      {overview.data ? <QuotaCard overview={overview.data} /> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={styles.filters}>
          <MenuChip
            chevron
            label={tillName ?? t('mobile.saleReviews.allTills')}
            onPress={() => setPicker('till')}
          />
          <MenuChip
            chevron
            label={cashierName ?? t('mobile.saleReviews.allCashiers')}
            onPress={() => setPicker('cashier')}
          />
          <MenuChip
            chevron
            label={t(`mobile.saleReviews.bands.${band}`)}
            onPress={() => setPicker('band')}
          />
          <MenuChip
            chevron
            label={t(`mobile.saleReviews.statuses.${status}`)}
            onPress={() => setPicker('status')}
          />
          <MenuChip
            chevron
            label={t(`mobile.saleReviews.sorts.${sort}`)}
            onPress={() => setPicker('sort')}
          />
        </View>
      </ScrollView>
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
          icon={<Receipt size={44} strokeWidth={1.5} color={colors.input} />}
          title={t('mobile.saleReviews.empty')}
        />
      ) : (
        <>
          {rows.map((row) => (
            <SaleCard key={row.id} row={row} onPress={() => setOpenId(row.id)} />
          ))}
          {list.hasNextPage ? (
            <PillButton
              title={t('mobile.saleReviews.more')}
              variant="soft"
              loading={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            />
          ) : null}
        </>
      )}

      <ActionSheet
        visible={picker === 'till'}
        title={t('mobile.saleReviews.till')}
        cancelLabel={t('mobile.saleReviews.close')}
        onCancel={close}
        actions={[
          { label: t('mobile.saleReviews.allTills'), onPress: () => (setTillId(null), close()) },
          ...tills.map((till) => ({
            label: till.code,
            onPress: () => (setTillId(till.id), close()),
          })),
        ]}
      />
      <ActionSheet
        visible={picker === 'cashier'}
        title={t('mobile.saleReviews.cashier')}
        cancelLabel={t('mobile.saleReviews.close')}
        onCancel={close}
        actions={[
          {
            label: t('mobile.saleReviews.allCashiers'),
            onPress: () => (setCashierId(null), close()),
          },
          ...cashiers.map((cashier) => ({
            label: cashier.name,
            onPress: () => (setCashierId(cashier.id), close()),
          })),
        ]}
      />
      <ActionSheet
        visible={picker === 'band'}
        title={t('mobile.saleReviews.amount')}
        cancelLabel={t('mobile.saleReviews.close')}
        onCancel={close}
        actions={(['ALL', 'HIGH', 'LOW'] as const).map((value) => ({
          label: t(`mobile.saleReviews.bands.${value}`),
          onPress: () => (setBand(value), close()),
        }))}
      />
      <ActionSheet
        visible={picker === 'status'}
        title={t('mobile.saleReviews.status')}
        cancelLabel={t('mobile.saleReviews.close')}
        onCancel={close}
        actions={(['OPEN', 'DONE', 'ISSUE', 'ALL'] as const).map((value) => ({
          label: t(`mobile.saleReviews.statuses.${value}`),
          onPress: () => (setStatus(value), close()),
        }))}
      />
      <ActionSheet
        visible={picker === 'sort'}
        title={t('mobile.saleReviews.sort')}
        cancelLabel={t('mobile.saleReviews.close')}
        onCancel={close}
        actions={(['AMOUNT', 'TIME'] as const).map((value) => ({
          label: t(`mobile.saleReviews.sorts.${value}`),
          onPress: () => (setSort(value), close()),
        }))}
      />
      <SaleSheet id={openId} onClose={() => setOpenId(null)} />
    </View>
  );
}

/** The day's quota: high- and low-amount receipts checked against the targets. */
function QuotaCard({ overview }: { overview: SaleReviewOverview }) {
  const { t } = useTranslation();
  const bands = [
    { key: 'HIGH' as const, quota: overview.high },
    { key: 'LOW' as const, quota: overview.low },
  ];
  return (
    <Card style={styles.quota}>
      <Text style={type.sectionHeader}>{t('mobile.saleReviews.quotaTitle')}</Text>
      {bands.map(({ key, quota }) => {
        const done = quota.reviewed >= quota.target;
        return (
          <View key={key} style={styles.quotaRow}>
            <View style={styles.quotaHead}>
              <Text style={styles.quotaLabel}>
                {t(`mobile.saleReviews.quota.${key}`, { amount: formatMnt(overview.highFrom) })}
              </Text>
              <Text style={[styles.quotaCount, { color: done ? colors.success : colors.warning }]}>
                {t('mobile.saleReviews.quotaCount', {
                  done: quota.reviewed,
                  target: quota.target,
                })}
              </Text>
            </View>
            <ProgressBar
              value={quota.target === 0 ? 1 : quota.reviewed / quota.target}
              color={done ? colors.success : colors.warning}
            />
          </View>
        );
      })}
      <Text style={styles.meta}>
        {t('mobile.saleReviews.dayTotals', {
          sales: overview.salesCount,
          reviewed: overview.reviewedCount,
          issues: overview.issueCount,
        })}
      </Text>
    </Card>
  );
}

function tenderLabel(
  t: TFunction,
  tender: { kind: SaleReviewRow['tenders'][number]['kind']; paymentTypeName: string | null },
): string {
  return tender.paymentTypeName ?? t(`mobile.saleReviews.tenders.${tender.kind}`);
}

function SaleCard({ row, onPress }: { row: SaleReviewRow; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Card style={styles.card} onPress={onPress} accessibilityLabel={row.number}>
      <View style={styles.head}>
        <Text style={styles.when}>{`${ubTime(row.soldAt)} · ${row.tillCode}`}</Text>
        <Text style={styles.total}>{`${formatMnt(row.total)}₮`}</Text>
      </View>
      <Text style={styles.meta} numberOfLines={1}>
        {t('mobile.saleReviews.cardMeta', {
          cashier: row.cashierName ?? '—',
          count: row.lineCount,
          number: row.number,
        })}
      </Text>
      <View style={styles.pills}>
        {row.kind === 'RETURN' ? (
          <Pill label={t('mobile.saleReviews.return')} tone="violet" />
        ) : null}
        <Pill
          label={t(`mobile.saleReviews.bandShort.${row.band}`)}
          tone={row.band === 'HIGH' ? 'info' : 'neutral'}
        />
        {row.tenders.map((tender) => (
          <Pill
            key={`${tender.kind}-${tender.paymentTypeName ?? ''}`}
            label={tenderLabel(t, tender)}
          />
        ))}
        {row.reviewOutcome ? (
          <Pill
            icon={CheckCircle2}
            label={t(`mobile.voidReviews.outcomes.${row.reviewOutcome}`)}
            tone={row.reviewOutcome === 'ISSUE' ? 'bad' : 'ok'}
          />
        ) : null}
      </View>
    </Card>
  );
}

/** One sale: the goods and quantities, the payments, the time and people; «Шалгасан» below. */
function SaleSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { t } = useTranslation();
  const sale = useSaleReview(id);
  const [reviewing, setReviewing] = useState(false);
  const detail = sale.data;
  const shut = () => {
    setReviewing(false);
    onClose();
  };
  return (
    <Sheet
      visible={id !== null}
      onClose={shut}
      closeLabel={t('mobile.saleReviews.close')}
      header={
        <SheetHeader
          title={detail ? `${detail.tillCode} · ${detail.number}` : t('mobile.saleReviews.sale')}
          right={<SheetClose label={t('mobile.saleReviews.close')} onPress={shut} />}
        />
      }
      footer={
        detail && !detail.reviewOutcome && !reviewing ? (
          <PillButton title={t('mobile.saleReviews.check')} onPress={() => setReviewing(true)} />
        ) : undefined
      }
    >
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        {sale.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : sale.error ? (
          <ProblemText problem={problemFrom(sale.error)} />
        ) : detail ? (
          <>
            <SaleFacts detail={detail} />
            {detail.reviewOutcome ? (
              <Reviewed detail={detail} />
            ) : reviewing ? (
              <ReviewForm id={detail.id} onDone={() => setReviewing(false)} />
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function SaleFacts({ detail }: { detail: SaleReviewDetail }) {
  const { t } = useTranslation();
  const facts: [string, string][] = [
    [t('mobile.saleReviews.soldAt'), `${ubDate(detail.soldAt)} ${ubTime(detail.soldAt)}`],
    [t('mobile.saleReviews.till'), detail.tillCode],
    [t('mobile.saleReviews.cashier'), detail.cashierName ?? '—'],
    ...(detail.approvedByName
      ? ([[t('mobile.saleReviews.approvedBy'), detail.approvedByName]] as [string, string][])
      : []),
    ...(detail.customerName
      ? ([[t('mobile.saleReviews.customer'), detail.customerName]] as [string, string][])
      : []),
  ];
  return (
    <View style={styles.facts}>
      {detail.kind === 'RETURN' ? (
        <Pill label={t('mobile.saleReviews.return')} tone="violet" />
      ) : null}
      {facts.map(([label, value]) => (
        <View key={label} style={styles.fact}>
          <Text style={styles.factLabel}>{label}</Text>
          <Text style={styles.factValue}>{value}</Text>
        </View>
      ))}
      <Text style={[type.sectionHeader, styles.section]}>
        {t('mobile.saleReviews.goods', { count: detail.lines.length })}
      </Text>
      {detail.lines.map((line) => (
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
      {new Decimal(detail.discountTotal).gt(0) ? (
        <View style={styles.fact}>
          <Text style={styles.factLabel}>{t('mobile.saleReviews.discount')}</Text>
          <Text style={styles.factValue}>{`−${formatMnt(detail.discountTotal)}₮`}</Text>
        </View>
      ) : null}
      <View style={styles.fact}>
        <Text style={styles.totalLabel}>{t('mobile.saleReviews.total')}</Text>
        <Text style={styles.total}>{`${formatMnt(detail.total)}₮`}</Text>
      </View>
      <Text style={[type.sectionHeader, styles.section]}>{t('mobile.saleReviews.payments')}</Text>
      {detail.tenders.map((tender, index) => (
        <View key={index} style={styles.fact}>
          <Text style={styles.factLabel}>
            {tender.tendered
              ? t('mobile.saleReviews.cashGiven', {
                  name: tenderLabel(t, tender),
                  given: formatMnt(tender.tendered),
                })
              : tenderLabel(t, tender)}
          </Text>
          <Text style={styles.factValue}>{`${formatMnt(tender.amount)}₮`}</Text>
        </View>
      ))}
    </View>
  );
}

function Reviewed({ detail }: { detail: SaleReviewDetail }) {
  const { t } = useTranslation();
  return (
    <View style={styles.result}>
      <Pill
        icon={CheckCircle2}
        label={t(`mobile.voidReviews.outcomes.${detail.reviewOutcome ?? 'OK'}`)}
        tone={detail.reviewOutcome === 'ISSUE' ? 'bad' : 'ok'}
      />
      {detail.reviewNote ? <Text style={styles.note}>{detail.reviewNote}</Text> : null}
      <Text style={styles.meta}>
        {t('mobile.voidReviews.checkedBy', {
          name: detail.reviewedByName ?? '—',
          at: detail.reviewedAt ? `${ubDate(detail.reviewedAt)} ${ubTime(detail.reviewedAt)}` : '',
        })}
      </Text>
    </View>
  );
}

/** «Асуудалтай» or «Асуудалгүй», a few words, «Илгээх». */
function ReviewForm({ id, onDone }: { id: number; onDone: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const problemText = useProblemText();
  const review = useReviewSale();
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
      await review.mutateAsync({ id, body: { outcome, note: note.trim() } });
      toast.show({ message: t('mobile.voidReviews.sent') });
      onDone();
    } catch (failure) {
      setError(problemText(problemFrom(failure)));
    }
  };

  return (
    <View style={styles.review}>
      <Text style={type.label}>{t('mobile.voidReviews.outcome')}</Text>
      <View style={styles.pills}>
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
        placeholder={t('mobile.saleReviews.notePlaceholder')}
        value={note}
        onChangeText={(text) => {
          setNote(text);
          setError(null);
        }}
        maxLength={VOID_REVIEW_NOTE_MAX}
        multiline
      />
      {error ? <Text style={[type.body, styles.error]}>{error}</Text> : null}
      <PillButton
        title={t('mobile.voidReviews.send')}
        icon={<Send size={18} strokeWidth={2.2} color={colors.primaryForeground} />}
        disabled={!outcome || note.trim().length === 0}
        loading={review.isPending}
        onPress={() => void submit()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: spacing.md },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  filters: { flexDirection: 'row', gap: spacing.sm },
  quota: { gap: spacing.sm },
  quotaRow: { gap: spacing.xs },
  quotaHead: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  quotaLabel: { fontSize: 15, color: colors.foreground, flexShrink: 1 },
  quotaCount: { fontSize: 15, fontWeight: '700' },
  card: { gap: spacing.xs },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  when: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  total: { fontSize: 17, fontWeight: '700', color: colors.foreground },
  totalLabel: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  meta: { fontSize: 14, color: colors.muted },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  form: { padding: spacing.lg, gap: spacing.md },
  facts: { gap: spacing.xs },
  fact: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  factLabel: { fontSize: 15, color: colors.muted, flexShrink: 1 },
  factValue: { fontSize: 15, color: colors.foreground, textAlign: 'right', flexShrink: 1 },
  section: { marginTop: spacing.md },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineName: { flex: 1, fontSize: 15, color: colors.foreground },
  lineQty: { fontSize: 15, color: colors.label2 },
  lineTotal: { fontSize: 15, color: colors.foreground, minWidth: 72, textAlign: 'right' },
  result: { gap: spacing.xs, alignItems: 'flex-start', marginTop: spacing.md },
  note: { fontSize: 15, color: colors.foreground },
  review: { gap: spacing.md, marginTop: spacing.md },
  error: { color: colors.destructive },
});
