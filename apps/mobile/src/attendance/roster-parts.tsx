import { ArrowRight } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import type { RosterCell, ShiftSwap } from '../api/roster';
import { weekdayOf } from '../dates/dates';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { Card, Pill } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { faceOf, SWAP_TONE } from './roster';
import { dottedShort } from './week';

// The pieces «Миний ээлж» and «Хүсэлт шийдэх» share (ADR-0391).

type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** «12.26 Бя». */
export function useDayName() {
  const { t } = useTranslation();
  return (date: string): string =>
    `${dottedShort(date)} ${t(`mobile.weekdays.${weekdayOf(date) as Weekday}`)}`;
}

/** «09:00–16:00», «Амарна», «Чөлөөт цаг» or «Ээлж тавиагүй». */
export function useShiftText() {
  const { t } = useTranslation();
  return (cell: RosterCell): string => {
    const face = faceOf(cell);
    return face.kind === 'SHIFT'
      ? `${face.start}–${face.end}`
      : t(`mobile.roster.face.${face.kind}`);
  };
}

/** What one person works on a day now, and after the swap. */
export function BeforeAfter({
  name,
  before,
  after,
}: {
  name: string;
  before: string;
  after: string;
}) {
  const { t } = useTranslation();
  return (
    <View
      style={styles.change}
      accessible
      accessibilityLabel={t('mobile.roster.changes', { name, before, after })}
    >
      <Text style={[type.secondary, styles.grow]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={[type.secondary, tabular]}>{before}</Text>
      <ArrowRight size={14} strokeWidth={2.2} color={colors.muted} />
      <Text style={[type.bodyStrong, tabular]}>{after}</Text>
    </View>
  );
}

/** A swap: who with whom, its status, what changes on each day; the buttons are the screen's. */
export function SwapCard({ swap, children }: { swap: ShiftSwap; children?: ReactNode }) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const shiftText = useShiftText();
  const dates = swap.peerDate ? [swap.onDate, swap.peerDate] : [swap.onDate];
  return (
    <Card>
      <View style={styles.swap}>
        <View style={styles.head}>
          <Text style={[type.bodyStrong, styles.grow]}>
            {t('hr.swaps.pair', { name: swap.fullName, peer: swap.peerName })}
          </Text>
          <Pill label={t(`hr.swaps.statuses.${swap.status}`)} tone={SWAP_TONE[swap.status]} />
        </View>
        {swap.days.length === 0 ? (
          <Text style={[type.secondary, tabular]}>{dates.map(dayName).join(', ')}</Text>
        ) : (
          swap.days.map((day) => (
            <View key={day.date} style={styles.day}>
              <Text style={[type.label, tabular]}>{dayName(day.date)}</Text>
              <BeforeAfter
                name={swap.fullName}
                before={shiftText(day.own)}
                after={shiftText(day.peer)}
              />
              <BeforeAfter
                name={swap.peerName}
                before={shiftText(day.peer)}
                after={shiftText(day.own)}
              />
            </View>
          ))
        )}
        {swap.note ? <Text style={type.body}>{swap.note}</Text> : null}
        {swap.decisionNote ? (
          <Text style={type.secondary}>
            {[swap.decidedBy, swap.decisionNote].filter(Boolean).join(': ')}
          </Text>
        ) : null}
        {children}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  swap: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  day: { gap: spacing.xs },
  change: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
