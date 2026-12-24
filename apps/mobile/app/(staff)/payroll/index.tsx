import { useRouter } from 'expo-router';
import { ClipboardCheck, Star, Target, WalletCards } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { formatMnt } from '../../../src/format/format';
import { useMyPayslips, useMyPendingDeductions } from '../../../src/payroll/api';
import {
  mayRateEveryone,
  mayScoreKpi,
  monthParts,
  payslipKey,
  shortDay,
} from '../../../src/payroll/logic';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * «Миний цалин» (ADR-0235): the person's approved payslips, newest month first, each with what
 * they take in hand (a turn's by its days, ADR-0402); «Миний KPI» above them, and «KPI үнэлгээ»
 * for a scorer. The deductions not on an approved payslip yet sit above the months (ADR-0359 #12).
 */
export default function PayrollScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { me } = useSignedIn();
  const slips = useMyPayslips();
  const pending = useMyPendingDeductions();
  const rows = slips.data ?? [];
  const money = (value: string) => t('payroll.app.money', { amount: formatMnt(value) });

  return (
    <Page edges={[]}>
      <StoreHeader title={t('payroll.app.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={slips.isRefetching}
            onRefresh={() => {
              void slips.refetch();
              void pending.refetch();
            }}
          />
        }
      >
        <Group inset={ICON_INSET}>
          <Row
            icon={
              <IconTile color={colors.tint.indigo}>
                <Target size={20} strokeWidth={2} color={colors.primaryForeground} />
              </IconTile>
            }
            title={t('payroll.app.myKpi')}
            onPress={() => router.push('/payroll/terms')}
          />
          <Row
            icon={
              <IconTile color={colors.tint.green}>
                <Star size={20} strokeWidth={2} color={colors.primaryForeground} />
              </IconTile>
            }
            title={t('payroll.app.ratings.mine')}
            onPress={() => router.push('/payroll/ratings')}
          />
          {mayRateEveryone(me) ? (
            <Row
              icon={
                <IconTile color={colors.tint.orange}>
                  <Star size={20} strokeWidth={2} color={colors.primaryForeground} />
                </IconTile>
              }
              title={t('payroll.app.ratings.give')}
              onPress={() => router.push('/ratings')}
            />
          ) : null}
          {mayScoreKpi(me) ? (
            <Row
              icon={
                <IconTile color={colors.tint.purple}>
                  <ClipboardCheck size={20} strokeWidth={2} color={colors.primaryForeground} />
                </IconTile>
              }
              title={t('payroll.app.scoring')}
              onPress={() => router.push('/payroll/scoring')}
            />
          ) : null}
        </Group>
        {pending.data && pending.data.length > 0 ? (
          <View style={styles.block}>
            <Text style={[type.sectionHeader, styles.section]}>{t('payroll.app.pending')}</Text>
            <Group inset={spacing.lg}>
              {pending.data.map((entry) => {
                const when = entry.month ? monthParts(entry.month) : null;
                const credit = entry.amount.startsWith('-');
                return (
                  <Row
                    key={entry.id}
                    title={t(`payroll.web.sourceDeductions.kinds.${entry.sourceKind}`)}
                    subtitle={
                      when
                        ? t('payroll.app.pendingMonth', { year: when.year, month: when.month })
                        : t('payroll.app.pendingNoMonth')
                    }
                    right={
                      <Text style={[type.rowStrong, tabular, !credit && styles.negative]}>
                        {credit ? `+${money(entry.amount.slice(1))}` : `−${money(entry.amount)}`}
                      </Text>
                    }
                  />
                );
              })}
            </Group>
          </View>
        ) : null}
        {rows.length > 0 ? (
          <Group inset={spacing.lg}>
            {rows.map((slip) => {
              const { year, month } = monthParts(slip.month);
              return (
                <Row
                  key={slip.id}
                  title={
                    slip.kind === 'TURN'
                      ? t('payroll.app.turn', {
                          from: shortDay(slip.turnFrom),
                          to: shortDay(slip.turnTo),
                        })
                      : t('mobile.calendar.month', { year, month })
                  }
                  subtitle={t('payroll.app.netLabel')}
                  right={
                    <Text style={[type.rowStrong, tabular]}>
                      {t('payroll.app.money', { amount: formatMnt(slip.net) })}
                    </Text>
                  }
                  onPress={() => router.push(`/payroll/${payslipKey(slip)}`)}
                />
              );
            })}
          </Group>
        ) : slips.isLoading ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : slips.error ? (
          <ProblemText problem={problemFrom(slips.error)} style={styles.problem} />
        ) : (
          <View>
            <EmptyState
              icon={<WalletCards size={40} strokeWidth={1.5} color={colors.muted} />}
              title={t('payroll.app.empty')}
            />
          </View>
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.lg },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: 0 },
  block: { gap: spacing.sm },
  section: { paddingHorizontal: spacing.xs },
  negative: { color: colors.destructive },
});
