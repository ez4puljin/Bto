import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { ubDate, ubTime } from '../dates/dates';
import { formatMnt } from '../format/format';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { Card, ProgressBar } from '../ui/staff-kit';
import { Text } from '../ui/text';
import type { MyKpiItem, MyStockCharge } from './api';
import { basisFullLine, basisLines } from './basis';
import { isZero, percentText } from './logic';

/** One KPI as it stands today: what it pays, out of what, what the score was made of. */
export function KpiNowCard({
  item,
  charges,
}: {
  item: MyKpiItem;
  /** What the floor organiser took off this item, a product each. */
  charges: readonly MyStockCharge[];
}) {
  const { t } = useTranslation();
  const money = (value: string) => t('payroll.app.money', { amount: formatMnt(value) });
  const percent = percentText(item.scorePercent);
  const { basis } = item;
  const lines = basis
    ? [
        ...basisLines(t, basis),
        ...(basis.kind === 'RATINGS' && basis.from !== null && basis.measuredPercent === null
          ? [t('payroll.ratings.basisNothing')]
          : []),
        ...(basis.missing > 0 ? [t('payroll.ratings.basisMissing', { count: basis.missing })] : []),
        ...basisFullLine(t, basis),
      ]
    : percent === null
      ? [
          item.evaluatorName
            ? t('payroll.app.kpiNow.byHandBy', { name: item.evaluatorName })
            : t('payroll.app.kpiNow.byHand'),
        ]
      : [];
  const share = percent === null ? 0 : Math.min(100, Math.max(0, Math.round(+percent))) / 100;
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text style={[type.rowStrong, styles.grow]}>{item.name}</Text>
        {item.earned === null ? (
          <Text style={type.secondary}>{t('payroll.app.kpiNow.openItem')}</Text>
        ) : (
          <Text style={[type.rowStrong, tabular, isZero(item.earned) && styles.negative]}>
            {money(item.earned)}
          </Text>
        )}
      </View>
      {percent === null ? null : (
        <ProgressBar
          value={share}
          color={share >= 1 ? colors.success : share > 0 ? colors.primary : colors.destructive}
        />
      )}
      <Text style={[type.secondary, tabular]}>
        {percent === null
          ? money(item.amount)
          : t('payroll.app.kpiNow.score', {
              amount: formatMnt(item.amount),
              percent: `${percent}%`,
            })}
      </Text>
      {lines.map((line) => (
        <Text key={line} style={type.secondary}>
          {line}
        </Text>
      ))}
      {charges.length > 0 ? (
        <View style={styles.charges}>
          {charges.map((charge) => (
            <View key={charge.id} style={styles.charge}>
              <View style={styles.grow}>
                <Text style={type.body}>{charge.productName}</Text>
                <Text style={type.secondary}>
                  {charge.kind === 'OUTAGE' && charge.outAt
                    ? t('payroll.app.kpiNow.chargeOut', {
                        hall: charge.warehouseName,
                        at: `${ubDate(charge.outAt)} ${ubTime(charge.outAt)}`,
                      })
                    : t('payroll.app.kpiNow.chargeOver', { hall: charge.warehouseName })}
                </Text>
                {charge.note ? <Text style={type.secondary}>{charge.note}</Text> : null}
              </View>
              <Text
                style={[type.body, tabular, styles.negative]}
              >{`−${money(charge.amount)}`}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  card: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  negative: { color: colors.destructive },
  charges: { gap: spacing.md, marginTop: spacing.xs },
  charge: { flexDirection: 'row', gap: spacing.md },
});
