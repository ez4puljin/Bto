import { Decimal } from '@tugeel/shared/money';
import {
  SALES_PROGRESS_PERIODS,
  type SalesProgressPeriod,
  type SalesProgressState,
} from '@tugeel/shared/pos';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { Package, ShoppingBasket } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { ubTime } from '../../../src/dates/dates';
import { formatMnt, formatQty } from '../../../src/format/format';
import {
  type SalesProgressEntry,
  type SalesProgressPlace,
  type SalesProgressProduct,
  useSalesProgress,
  useSalesProgressProducts,
} from '../../../src/progress/api';
import { ownFirst, percentText, shareOf } from '../../../src/progress/logic';
import { TillChart } from '../../../src/progress/till-chart';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Card, PAGE, Pill, ProgressBar, type Tone } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

const SHORT_LIST = 5;

const STATE_LOOK: Record<SalesProgressState, { tone: Tone; bar: string }> = {
  MET: { tone: 'ok', bar: colors.success },
  MISSED: { tone: 'bad', bar: colors.destructive },
  WAITING: { tone: 'neutral', bar: colors.primary },
  ON_TRACK: { tone: 'ok', bar: colors.primary },
  BEHIND: { tone: 'warn', bar: colors.warning },
};

const dotted = (date: string) => date.replaceAll('-', '.');

function useMoney(): (value: string) => string {
  const { t } = useTranslation();
  return (value) => t('payroll.app.money', { amount: formatMnt(value) });
}

/**
 * «Борлуулалтын биелэлт» (ADR-0394): how far the hall's plan got, the tills' sales and the goods in
 * demand, for the people a plan concerns; their own hall and their own plan come first.
 */
export default function SalesProgressScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [period, setPeriod] = useState<SalesProgressPeriod>('TODAY');
  const [tillId, setTillId] = useState<number | null>(null);
  const progress = useSalesProgress(period);
  const products = useSalesProgressProducts(period, tillId);
  const view = progress.data;
  const refresh = () => {
    void progress.refetch();
    void products.refetch();
  };
  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('pos.progress.title')}
        subtitle={view ? t('pos.progress.at', { time: ubTime(view.at) }) : null}
        onBack={() => router.back()}
      />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={<RefreshControl refreshing={progress.isRefetching} onRefresh={refresh} />}
      >
        <View style={styles.chips}>
          {SALES_PROGRESS_PERIODS.map((value) => (
            <ChoiceChip
              key={value}
              compact
              label={t(`pos.progress.periods.${value}`)}
              selected={value === period}
              onPress={() => setPeriod(value)}
            />
          ))}
        </View>
        {progress.error ? <ProblemText problem={problemFrom(progress.error)} /> : null}
        {progress.isPending ? <ActivityIndicator color={colors.primary} /> : null}
        {view ? (
          <>
            {ownFirst(view.places).map((place) => (
              <PlaceCard key={place.tillId} place={place} month={view.month} />
            ))}
            {view.places.length === 0 ? (
              <Card>
                <Text style={type.body}>{t('pos.progress.noPlaces')}</Text>
              </Card>
            ) : null}
            <SectionHeader style={styles.section}>{t('pos.progress.tills')}</SectionHeader>
            <Card>
              {view.tills.length === 0 ? (
                <Text style={type.body}>{t('pos.progress.noSales')}</Text>
              ) : (
                <TillChart key={period} view={view} />
              )}
            </Card>
          </>
        ) : null}
        <SectionHeader style={styles.section}>{t('pos.progress.products')}</SectionHeader>
        {view && view.tills.length > 1 ? (
          <View style={styles.chips}>
            <ChoiceChip
              compact
              label={t('pos.progress.allTills')}
              selected={tillId === null}
              onPress={() => setTillId(null)}
            />
            {view.tills.map((till) => (
              <ChoiceChip
                key={till.tillId}
                compact
                label={till.name}
                selected={tillId === till.tillId}
                onPress={() => setTillId(till.tillId)}
              />
            ))}
          </View>
        ) : null}
        {products.error ? <ProblemText problem={problemFrom(products.error)} /> : null}
        {products.data && products.data.byAmount.length + products.data.byQty.length === 0 ? (
          <EmptyState
            icon={<ShoppingBasket size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('pos.progress.noSales')}
          />
        ) : products.data ? (
          <>
            <ProductCard by="AMOUNT" rows={products.data.byAmount} />
            <ProductCard by="QTY" rows={products.data.byQty} />
          </>
        ) : null}
      </ScrollView>
    </Page>
  );
}

function PlaceCard({ place, month }: { place: SalesProgressPlace; month: string }) {
  const { t } = useTranslation();
  const money = useMoney();
  // One plan says it all in its own row; a till planned by cashier also has their sum.
  const total = place.entries.length > 1 ? place.total : null;
  return (
    <Card style={styles.card}>
      <View style={styles.line}>
        <View style={styles.grow}>
          <Text style={type.heading}>{place.name}</Text>
          <Text style={type.secondary}>{t('pos.progress.planOf', { month: dotted(month) })}</Text>
        </View>
        {total ? <Text style={type.title3}>{percentText(total.percent)}</Text> : null}
      </View>
      {total ? (
        <Text style={[type.secondary, tabular]}>
          {t('pos.progress.soldOf', {
            actual: money(total.actual),
            plan: money(total.plan),
          })}
        </Text>
      ) : null}
      {place.entries.length === 0 ? (
        <Text style={type.body}>{t('pos.plans.nobody')}</Text>
      ) : (
        ownFirst(place.entries).map((entry, index) => (
          <View key={entry.userId ?? 0} style={index > 0 ? styles.divided : null}>
            <Entry entry={entry} />
          </View>
        ))
      )}
    </Card>
  );
}

function Entry({ entry }: { entry: SalesProgressEntry }) {
  const { t } = useTranslation();
  const money = useMoney();
  const { plan, percent, state } = entry;
  const facts: [string, string][] = [
    [t('pos.plans.actual'), money(entry.actual)],
    ...(plan === null ? [] : ([[t('pos.plans.amount'), money(plan)]] as [string, string][])),
    ...(entry.expected === null
      ? []
      : ([[t('pos.progress.expected'), money(entry.expected)]] as [string, string][])),
    ...(entry.today === null
      ? []
      : ([[t('pos.progress.today'), money(entry.today)]] as [string, string][])),
    ...(entry.todayNeeded === null
      ? []
      : ([[t('pos.progress.todayNeeded'), money(entry.todayNeeded)]] as [string, string][])),
    ...(entry.forecast === null
      ? []
      : ([[t('pos.plans.forecast'), money(entry.forecast)]] as [string, string][])),
  ];
  return (
    <View style={styles.entry}>
      {entry.name !== null ? (
        <View style={styles.line}>
          <Text style={[type.rowStrong, styles.grow]}>{entry.name}</Text>
          {entry.mine ? <Pill label={t('pos.progress.mine')} tone="info" /> : null}
        </View>
      ) : null}
      <View style={styles.line}>
        <Pill
          label={t(`pos.progress.states.${state ?? 'NONE'}`)}
          tone={state ? STATE_LOOK[state].tone : 'neutral'}
        />
        <View style={styles.grow} />
        {percent !== null ? <Text style={type.title2}>{percentText(percent)}</Text> : null}
      </View>
      <Text style={[type.secondary, tabular]}>
        {t('pos.plans.days', { from: dotted(entry.from), to: dotted(entry.to) })}
      </Text>
      {plan !== null && state !== null ? (
        <View>
          <ProgressBar value={shareOf(entry.actual, plan)} color={STATE_LOOK[state].bar} />
          {entry.expected !== null && new Decimal(entry.expected).gt(0) ? (
            <View style={[styles.mark, { left: `${shareOf(entry.expected, plan) * 100}%` }]} />
          ) : null}
        </View>
      ) : null}
      <View>
        {facts.map(([label, value]) => (
          <View key={label} style={styles.fact}>
            <Text style={[type.body, styles.grow, styles.muted]}>{label}</Text>
            <Text style={[type.bodyStrong, tabular]}>{value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** The best sellers by money or by count; each row says both, the one it is ranked by in bold. */
function ProductCard({
  by,
  rows,
}: {
  by: 'AMOUNT' | 'QTY';
  rows: readonly SalesProgressProduct[];
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const shown = open ? rows : rows.slice(0, SHORT_LIST);
  return (
    <Card style={styles.card}>
      <Text style={type.heading}>
        {t(by === 'AMOUNT' ? 'pos.progress.byAmount' : 'pos.progress.byQty')}
      </Text>
      {shown.map((row, index) => {
        const amount = money(row.net);
        const count = `${formatQty(row.qty)} ${row.uomName}`;
        return (
          <View key={row.productId} style={styles.product}>
            <Text style={[type.secondary, tabular, styles.rank]}>{index + 1}</Text>
            <View style={styles.thumb}>
              {row.thumbUrl ? (
                <Image
                  source={{ uri: `${server}${row.thumbUrl}` }}
                  style={styles.image}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  recyclingKey={row.thumbUrl}
                />
              ) : (
                <Package size={20} strokeWidth={1.5} color={colors.input} />
              )}
            </View>
            <Text style={[type.body, styles.grow]} numberOfLines={2}>
              {row.name}
            </Text>
            <View style={styles.sums}>
              <Text style={[type.bodyStrong, tabular]}>{by === 'AMOUNT' ? amount : count}</Text>
              <Text style={[type.secondary, tabular]}>{by === 'AMOUNT' ? count : amount}</Text>
            </View>
          </View>
        );
      })}
      {rows.length > SHORT_LIST ? (
        <PillButton
          title={t(open ? 'pos.progress.less' : 'pos.progress.more')}
          variant="soft"
          height={44}
          onPress={() => setOpen(!open)}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: PAGE.padding, gap: PAGE.gap, flexGrow: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  section: { marginTop: 0, marginBottom: -spacing.sm },
  card: { gap: spacing.md },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1, minWidth: 0 },
  entry: { gap: spacing.sm },
  divided: {
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  fact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  muted: { color: colors.muted },
  mark: {
    position: 'absolute',
    top: -3,
    bottom: -3,
    width: 2,
    borderRadius: 1,
    backgroundColor: colors.foreground,
  },
  product: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rank: { width: 18, textAlign: 'right' },
  thumb: {
    width: 40,
    height: 40,
    borderRadius: 8,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.imageFill,
  },
  image: { width: 40, height: 40 },
  sums: { alignItems: 'flex-end' },
});
