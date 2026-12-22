import { useRouter } from 'expo-router';
import { Target } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToday } from '../../../src/api/community';
import { problemFrom } from '../../../src/api/problem';
import { formatMnt } from '../../../src/format/format';
import { useMyKpi, useMyStockCharges, useMyTerms } from '../../../src/payroll/api';
import { KpiNowCard } from '../../../src/payroll/kpi-now';
import { openKpis } from '../../../src/payroll/logic';
import { MonthBar } from '../../../src/payroll/ratings-parts';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { Group } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Card } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * «Миний KPI»: a month's KPIs as they stand today, what each score was made of and what was taken
 * off, so nobody waits for the payslip to learn it; below them the fixed salary and the person's own
 * salary account, read only (ADR-0359 #12).
 */
export default function MyKpiScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const latest = useToday().slice(0, 7);
  const [month, setMonth] = useState(latest);
  const kpi = useMyKpi(month);
  const terms = useMyTerms();
  const items = kpi.data?.items ?? [];
  const charges = useMyStockCharges(
    month,
    items.some((item) => item.source === 'STOCK_ORDERING'),
  );
  const data = terms.data;
  const open = openKpis(items);
  const money = (value: string) => t('payroll.app.money', { amount: formatMnt(value) });
  const line = (key: string, label: string, value: string, strong = false) => (
    <View key={key} style={styles.line}>
      <Text style={[strong ? type.rowStrong : type.row, styles.grow]}>{label}</Text>
      <Text style={[strong ? type.rowStrong : type.row, tabular]}>{value}</Text>
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader title={t('payroll.app.myKpi')} onBack={() => router.back()}>
        <MonthBar month={month} latest={latest} onChange={setMonth} />
      </StoreHeader>
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={kpi.isRefetching}
            onRefresh={() => {
              void kpi.refetch();
              void terms.refetch();
              if (charges.isFetched) void charges.refetch();
            }}
          />
        }
      >
        {kpi.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : kpi.error ? (
          <ProblemText problem={problemFrom(kpi.error)} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Target size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('payroll.app.noTerms')}
          />
        ) : (
          <>
            <Card style={styles.total}>
              <Text style={type.secondary}>
                {t(kpi.data.approved ? 'payroll.app.kpiNow.final' : 'payroll.app.kpiNow.soFar')}
              </Text>
              <Text
                style={[type.display, tabular, styles.totalValue]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {money(kpi.data.earned)}
              </Text>
              <Text style={[type.secondary, tabular]}>
                {t('payroll.app.kpiNow.of', { amount: formatMnt(kpi.data.amount) })}
              </Text>
              {open > 0 ? (
                <Text style={[type.secondary, styles.center]}>
                  {t('payroll.app.kpiNow.open', { count: open })}
                </Text>
              ) : null}
            </Card>
            {items.map((item) => (
              <KpiNowCard
                key={item.key}
                item={item}
                charges={item.source === 'STOCK_ORDERING' ? (charges.data ?? []) : []}
              />
            ))}
          </>
        )}
        {data?.hasTerms ? (
          <>
            <Text style={[type.sectionHeader, styles.section]}>
              {t('payroll.app.kpiNow.terms')}
            </Text>
            <Group>
              {[line('base', t('payroll.app.baseSalary'), money(data.baseSalary), true)]}
            </Group>
            <Text style={[type.sectionHeader, styles.section]}>{t('payroll.app.account')}</Text>
            {data.bankName && data.bankAccount ? (
              <Group>
                {[
                  line('bank', data.bankName, data.bankAccount, true),
                  ...(data.bankHolder
                    ? [line('holder', t('payroll.app.accountHolder'), data.bankHolder)]
                    : []),
                ]}
              </Group>
            ) : (
              <Text style={[type.secondary, styles.section]}>{t('payroll.app.noAccount')}</Text>
            )}
            <Text style={[type.secondary, styles.section]}>{t('payroll.app.accountHint')}</Text>
          </>
        ) : null}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  section: { marginTop: spacing.sm, paddingHorizontal: spacing.xs },
  grow: { flex: 1 },
  center: { textAlign: 'center' },
  total: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.lg },
  totalValue: { color: colors.primary },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
});
