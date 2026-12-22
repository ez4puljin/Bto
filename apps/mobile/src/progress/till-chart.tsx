import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { shortDate } from '../dates/dates';
import { formatMnt } from '../format/format';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { Text } from '../ui/text';
import type { SalesProgress } from './api';
import { chartColumns, labelled } from './logic';

const HEIGHT = 150;
/** The web chart's order: a till keeps its colour by its place in the list. */
const TILL_COLORS = [
  colors.primary,
  colors.tint.orange,
  colors.tint.green,
  colors.tint.purple,
  colors.tint.cyan,
] as const;
const colorOf = (index: number) =>
  TILL_COLORS[Math.min(index, TILL_COLORS.length - 1)] ?? colors.primary;

/**
 * The tills' net sales stacked by hour or day, with each till's sum as the legend. A press on a
 * column shows that hour's or day's numbers in place of the sums; a second press goes back.
 */
export function TillChart({ view }: { view: SalesProgress }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string | null>(null);
  const columns = useMemo(() => chartColumns(view.points, view.tills), [view]);
  const at = chosen === null ? -1 : view.points.indexOf(chosen);
  const byHour = view.period === 'TODAY';
  const nameOf = (point: string) => (byHour ? `${point}:00` : shortDate(point));
  const money = (value: string) => t('payroll.app.money', { amount: formatMnt(value) });
  const picked = at < 0 ? null : (columns[at] ?? null);
  return (
    <View style={styles.box}>
      <View style={styles.legend}>
        {view.tills.map((till, index) => (
          <View key={till.tillId} style={styles.till}>
            <View style={[styles.dot, { backgroundColor: colorOf(index) }]} />
            <Text style={[type.body, styles.grow]} numberOfLines={1}>
              {till.name}
            </Text>
            <Text style={[type.rowStrong, tabular]}>
              {money(picked ? (till.nets[at] ?? '0') : till.net)}
            </Text>
          </View>
        ))}
        <Text style={type.secondary}>
          {picked
            ? t('pos.progress.pointTotal', {
                point: nameOf(picked.point),
                amount: money(picked.total),
              })
            : t('pos.progress.pressBar')}
        </Text>
      </View>
      <View style={styles.plot}>
        {columns.map((column) => (
          <Pressable
            key={column.point}
            accessibilityRole="button"
            accessibilityLabel={`${nameOf(column.point)}: ${money(column.total)}`}
            accessibilityState={{ selected: column.point === chosen }}
            onPress={() => setChosen(column.point === chosen ? null : column.point)}
            style={styles.column}
          >
            <View style={[styles.bars, picked && column !== picked ? styles.faded : null]}>
              {column.shares.map((share, till) =>
                share > 0 ? (
                  <View
                    key={view.tills[till]?.tillId ?? till}
                    style={[
                      styles.bar,
                      { height: Math.max(2, share * HEIGHT), backgroundColor: colorOf(till) },
                    ]}
                  />
                ) : null,
              )}
            </View>
          </Pressable>
        ))}
      </View>
      <View style={styles.labels}>
        {columns.map((column, index) => (
          <View key={column.point} style={styles.label}>
            {labelled(index, columns.length) ? (
              <Text style={[type.caption, tabular, styles.labelText]}>
                {column.point.slice(-2)}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  legend: { gap: spacing.xs },
  till: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 10, height: 10, borderRadius: 3 },
  grow: { flex: 1 },
  plot: {
    height: HEIGHT + spacing.sm,
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  column: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  bars: { width: '78%', maxWidth: 28, flexDirection: 'column-reverse', gap: 1 },
  bar: { width: '100%', borderRadius: 2 },
  faded: { opacity: 0.35 },
  labels: { flexDirection: 'row' },
  label: { flex: 1, height: 16 },
  // Wider than a month's column, so it hangs over its neighbours' empty ones.
  labelText: { position: 'absolute', left: '50%', width: 24, marginLeft: -12, textAlign: 'center' },
});
