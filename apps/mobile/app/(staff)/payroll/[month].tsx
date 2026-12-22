import { hoursAndMinutes } from '@tugeel/shared/hr';
import { roundHalfUp } from '@tugeel/shared/money';
import { hourlyPay, missedPay } from '@tugeel/shared/payroll';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { TFunction } from 'i18next';
import { WalletCards } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { useDayName } from '../../../src/attendance/roster-parts';
import { formatMnt } from '../../../src/format/format';
import { type Payslip, type PayslipItem, useMyPayslips } from '../../../src/payroll/api';
import {
  deductionLines,
  isZero,
  monthParts,
  percentText,
  salaryFraction,
  splitAdjustments,
} from '../../../src/payroll/logic';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { Group } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Card } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * One month's payslip (ADR-0235), whole: the fixed salary, each KPI item with its score and what
 * it earned, the additions and deductions, the total, НДШ and ХХОАТ when present, the advance,
 * and «Гарт олгох» big. It reads the list's cache: no second request.
 */
export default function PayslipScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { month = '' } = useLocalSearchParams<{ month: string }>();
  const slips = useMyPayslips();
  const slip = slips.data?.find((one) => one.month === month);
  const parts = monthParts(month);
  const money = (value: string) => t('payroll.app.money', { amount: formatMnt(value) });

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.calendar.month', { year: parts.year, month: parts.month })}
        subtitle={slip?.fullName ?? null}
        onBack={() => router.back()}
      />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl refreshing={slips.isRefetching} onRefresh={() => void slips.refetch()} />
        }
      >
        {slip ? (
          <Slip slip={slip} money={money} />
        ) : slips.isLoading ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : slips.error ? (
          <ProblemText problem={problemFrom(slips.error)} />
        ) : (
          <EmptyState
            icon={<WalletCards size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('payroll.app.empty')}
          />
        )}
      </ScrollView>
    </Page>
  );
}

function Line({
  label,
  value,
  strong = false,
  negative = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
  negative?: boolean;
}) {
  return (
    <View style={styles.line}>
      <Text style={[strong ? type.rowStrong : type.row, styles.grow]}>{label}</Text>
      <Text style={[strong ? type.rowStrong : type.row, tabular, negative && styles.negative]}>
        {value}
      </Text>
    </View>
  );
}

/** The salary of the planned hours the person missed, day by day (ADR-0391). */
function AttendanceCut({ slip, money }: { slip: Payslip; money: (value: string) => string }) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const basis = slip.attendanceBasis;
  if (!basis || isZero(slip.attendanceCut)) return null;
  const worded = (minutes: number): string => {
    const parts = hoursAndMinutes(minutes);
    return parts.hours === 0
      ? t('hr.minutes', { minutes: parts.minutes })
      : t('hr.hoursMinutes', parts);
  };
  const hour = hourlyPay(slip.monthlySalary, basis.monthMinutes);
  return (
    <Group>
      <View>
        <Line label={t('payroll.cut.title')} value={`−${money(slip.attendanceCut)}`} negative />
        <View style={styles.missed}>
          {basis.days.map((day) => (
            <View key={`${day.date} ${day.kind}`} style={styles.missedDay}>
              <Text style={[type.secondary, tabular, styles.grow]}>
                {`${dayName(day.date)} · ${t(`payroll.cut.kinds.${day.kind}`)} · ${worded(day.minutes)}`}
              </Text>
              <Text style={[type.secondary, tabular]}>
                {money(missedPay(slip.monthlySalary, basis.monthMinutes, day.minutes).toFixed(2))}
              </Text>
            </View>
          ))}
          {hour ? (
            <Text style={type.secondary}>
              {t('payroll.cut.hour', {
                amount: formatMnt(roundHalfUp(hour, 0).toFixed(2)),
                duration: worded(basis.monthMinutes),
              })}
            </Text>
          ) : null}
        </View>
      </View>
    </Group>
  );
}

function Slip({ slip, money }: { slip: Payslip; money: (value: string) => string }) {
  const { t } = useTranslation();
  const prorated = salaryFraction(slip);
  const { bonuses, others } = splitAdjustments(slip.adjustments);
  return (
    <>
      <Group>
        <View>
          <Line label={t('payroll.app.baseSalary')} value={money(slip.baseSalary)} strong />
          {prorated ? (
            <Text style={[type.secondary, styles.fraction]}>
              {t('payroll.salaryDays', prorated)}
            </Text>
          ) : null}
        </View>
      </Group>

      <AttendanceCut slip={slip} money={money} />

      {slip.items.length > 0 ? (
        <>
          <Text style={[type.sectionHeader, styles.section]}>{t('payroll.app.kpiSection')}</Text>
          {slip.items.map((item) => (
            <KpiItem key={item.id} item={item} slip={slip} money={money} />
          ))}
        </>
      ) : null}

      {bonuses.length > 0 ? (
        <>
          <Text style={[type.sectionHeader, styles.section]}>{t('payroll.app.bonus')}</Text>
          <Group>
            {bonuses.map((line) => (
              <Line key={line.id} label={line.name} value={`+${money(line.amount)}`} />
            ))}
          </Group>
        </>
      ) : null}

      {others.length > 0 ? (
        <>
          <Text style={[type.sectionHeader, styles.section]}>{t('payroll.app.adjustments')}</Text>
          <Group>
            {others.map((line) => (
              <Line
                key={line.id}
                label={line.name}
                value={`${line.kind === 'DEDUCTION' ? '−' : '+'}${money(line.amount)}`}
                negative={line.kind === 'DEDUCTION'}
              />
            ))}
          </Group>
        </>
      ) : null}

      <Group>
        <Line label={t('payroll.app.gross')} value={money(slip.gross)} strong />
        {isZero(slip.employeeSi) ? null : (
          <Line label={t('payroll.app.si')} value={`−${money(slip.employeeSi)}`} negative />
        )}
        {isZero(slip.pit) ? null : (
          <Line label={t('payroll.app.pit')} value={`−${money(slip.pit)}`} negative />
        )}
        {isZero(slip.advance) ? null : (
          <Line label={t('payroll.app.advance')} value={`−${money(slip.advance)}`} negative />
        )}
        {deductionLines(slip).map((entry) => (
          <Line
            key={entry.key}
            label={t(`payroll.app.${entry.key}`)}
            value={`−${money(entry.amount)}`}
            negative
          />
        ))}
        {isZero(slip.otherAdditions) ? null : (
          <Line label={t('payroll.app.otherAdditions')} value={`+${money(slip.otherAdditions)}`} />
        )}
      </Group>

      {isZero(slip.carried) ? null : (
        <Group>
          <View>
            <Line label={t('payroll.app.carried')} value={money(slip.carried)} />
            <Text style={[type.secondary, styles.fraction]}>{t('payroll.app.carriedHint')}</Text>
          </View>
        </Group>
      )}

      <Card style={styles.net}>
        <Text style={type.secondary}>{t('payroll.app.netLabel')}</Text>
        <Text
          style={[type.display, tabular, styles.netValue]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {money(slip.net)}
        </Text>
      </Card>
    </>
  );
}

function KpiItem({
  item,
  slip,
  money,
}: {
  item: PayslipItem;
  slip: Payslip;
  money: (value: string) => string;
}) {
  const { t } = useTranslation();
  const attendance = item.source === 'ATTENDANCE';
  const score = percentText(item.scorePercent);
  return (
    <Card style={styles.item}>
      <Text style={[type.rowStrong, styles.itemName]}>{item.name}</Text>
      <Line label={t('payroll.app.itemAmount')} value={money(item.amount)} />
      <Line
        label={t('payroll.app.itemScore')}
        value={score === null ? t('payroll.app.notScored') : `${score}%`}
      />
      <Line label={t('payroll.app.itemEarned')} value={money(item.earned)} strong />
      {attendance && slip.attendanceMeasured ? (
        <>
          <Line label={t('payroll.app.workdays')} value={String(slip.workdays ?? 0)} />
          <Line label={t('payroll.app.attended')} value={String(slip.attendedDays ?? 0)} />
          <Line label={t('payroll.app.late')} value={String(slip.lateDays ?? 0)} />
          <Line
            label={t('payroll.app.penalty')}
            value={`${percentText(item.penaltyPercent) ?? '0'}%`}
          />
        </>
      ) : null}
      {item.basis
        ? basisLines(t, item.basis).map((line) => (
            <Text key={line} style={[type.secondary, styles.basis]}>
              {line}
            </Text>
          ))
        : null}
      {item.basis?.from && item.basis.fullDays > 0 ? (
        <Text style={[type.secondary, styles.basis]}>
          {t('payroll.ratings.basisFull', {
            days: item.basis.fullDays,
            from: item.basis.from.replaceAll('-', '.'),
          })}
        </Text>
      ) : null}
      {item.note ? (
        <Text style={type.secondary}>{`${t('payroll.app.note')}: ${item.note}`}</Text>
      ) : null}
    </Card>
  );
}

/** What the score was made of: the ratings, the sales plan or the race (ADR-0385, ADR-0386). */
function basisLines(t: TFunction, basis: NonNullable<PayslipItem['basis']>): string[] {
  const day = (date: string) => date.replaceAll('-', '.');
  if (basis.from === null) return [t('payroll.ratings.basisWhole')];
  if (basis.kind === 'SALES_PLAN') {
    const { plan, share } = basis;
    if (!plan) return [t('payroll.basis.planNone')];
    return [
      t('payroll.basis.plan', {
        place: plan.place,
        from: day(plan.from),
        to: day(plan.to),
        actual: formatMnt(plan.actual),
        amount: formatMnt(plan.amount),
        percent: `${percentText(plan.percent) ?? '0'}%`,
      }),
      plan.met === null
        ? t('payroll.basis.planRunning')
        : t(plan.met ? 'payroll.basis.planMet' : 'payroll.basis.planMissed'),
      ...(share ? [t('payroll.basis.share', share)] : []),
    ];
  }
  if (basis.kind === 'SALES_RACE') {
    const { race } = basis;
    if (!race) return [];
    return [
      t('payroll.basis.race', {
        rank: race.rank,
        of: race.of,
        sales: formatMnt(race.sales),
        prize: formatMnt(race.prize),
      }),
      ...(race.final ? [] : [t('payroll.basis.raceRunning')]),
    ];
  }
  if (basis.kind === 'UNIT_CUTS') {
    const { cuts } = basis;
    if (!cuts) return [t('payroll.basis.cutsUnset')];
    if (cuts.count === 0) return [t('payroll.basis.cutsNone')];
    return [
      t('payroll.basis.cuts', {
        count: cuts.count,
        each: formatMnt(cuts.each),
        total: formatMnt(cuts.total),
      }),
    ];
  }
  if (basis.kind === 'ACCURACY') {
    const { accuracy } = basis;
    if (!accuracy || accuracy.all === 0) return [t('payroll.basis.accuracyNone')];
    return [
      t('payroll.basis.accuracy', {
        ...accuracy,
        percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
      }),
    ];
  }
  if (basis.kind === 'SHELF') {
    const { shelf } = basis;
    if (!shelf) return [];
    return [
      shelf.reviewPercent === null
        ? t('payroll.basis.shelfNoReview')
        : t('payroll.basis.shelfReview', {
            days: shelf.reviewedDays,
            percent: `${percentText(shelf.reviewPercent) ?? '0'}%`,
          }),
      ...(shelf.videoPercent === null
        ? []
        : [
            t('payroll.basis.shelfVideo', {
              days: shelf.ratedVideoDays,
              without: shelf.daysWithoutVideo,
              percent: `${percentText(shelf.videoPercent) ?? '0'}%`,
            }),
          ]),
    ];
  }
  if (basis.kind === 'DAYS_DONE') {
    const { days } = basis;
    return [
      days && days.due > 0 ? t('payroll.basis.days', { ...days }) : t('payroll.basis.daysNone'),
    ];
  }
  if (basis.kind === 'WEEKS_DONE') {
    const { weeks } = basis;
    return [
      weeks && weeks.due > 0
        ? t('payroll.basis.weeks', { ...weeks })
        : t('payroll.basis.weeksNone'),
    ];
  }
  if (basis.kind === 'CHARGES') {
    const { charges } = basis;
    if (!charges || charges.outages + charges.overstock === 0) {
      return [t('payroll.basis.chargesNone')];
    }
    return [t('payroll.basis.charges', { ...charges, total: formatMnt(charges.total) })];
  }
  if (basis.kind === 'COUNTS') {
    const { counts, good, fair, poor } = basis;
    if (!counts || counts.all === 0) return [t('payroll.basis.countsNone')];
    return [
      t('payroll.basis.counts', {
        ...counts,
        good,
        fair,
        poor,
        percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
      }),
    ];
  }
  if (basis.measuredPercent === null) return [];
  return [
    t('payroll.ratings.basis', {
      good: basis.good,
      fair: basis.fair,
      poor: basis.poor,
      percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
    }),
  ];
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  section: { marginTop: spacing.sm, paddingHorizontal: spacing.xs },
  grow: { flex: 1 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  negative: { color: colors.destructive },
  fraction: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, marginTop: -spacing.xs },
  missed: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md, gap: 2 },
  missedDay: { flexDirection: 'row', gap: spacing.sm },
  itemName: { paddingHorizontal: spacing.lg },
  basis: { paddingHorizontal: spacing.lg },
  item: { paddingHorizontal: 0, gap: 0, paddingVertical: spacing.md },
  net: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xl,
    borderRadius: radii.card,
  },
  netValue: { color: colors.primary },
});
