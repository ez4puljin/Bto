import { addDays } from '@tugeel/shared/time';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { colors, spacing, tabular, TOUCH, type } from '../theme/tokens';
import { Text } from '../ui/text';

/** ‹ the day › on the blue header: back a day, forward up to today. */
export function DayBar({
  shown,
  today,
  onChange,
}: {
  /** The day on the screen; null while the first answer is on its way. */
  shown: string | null;
  today: string | null;
  onChange: (date: string) => void;
}) {
  const { t } = useTranslation();
  const isToday = shown !== null && shown === today;
  const atEnd = shown === null || today === null || shown >= today;
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('mobile.facility.prevDay')}
        disabled={shown === null}
        onPress={() => shown && onChange(addDays(shown, -1))}
        style={styles.button}
      >
        <ChevronLeft size={22} strokeWidth={2.2} color={colors.primaryForeground} />
      </Pressable>
      <Text style={[type.heading, tabular, styles.text]}>
        {shown ? (isToday ? t('mobile.facility.today', { date: shown }) : shown) : ''}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('mobile.facility.nextDay')}
        disabled={atEnd}
        onPress={() => shown && onChange(addDays(shown, 1))}
        style={[styles.button, atEnd && styles.off]}
      >
        <ChevronRight size={22} strokeWidth={2.2} color={colors.primaryForeground} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  button: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.3 },
  text: { color: colors.primaryForeground },
});
