import { Pressable, StyleSheet, View } from 'react-native';
import { colors, fonts, radii, TOUCH, type } from '../theme/tokens';
import type { Tone } from './staff-kit';
import { Text } from './text';

/** The chosen answer's fill: the traffic light everyone reads without a legend. */
const FILL: Partial<Record<Tone, string>> = {
  ok: colors.success,
  warn: colors.warning,
  bad: colors.destructive,
  neutral: colors.label2,
};

export interface RatingChoice<T extends string> {
  value: T;
  label: string;
  tone: Tone;
}

/**
 * «Сайн», «Дунд», «Муу» (and «Ажиллаагүй») as one row of buttons a thumb hits (44 px): each takes
 * the room its word needs and they share the rest, so four stay on one line of a 360 px phone. The
 * chosen one is filled with its colour.
 */
export function RatingChoices<T extends string>({
  options,
  value,
  onChoose,
  label,
  disabled = false,
  height = TOUCH,
}: {
  options: readonly RatingChoice<T>[];
  value: T | null;
  onChoose: (value: T) => void;
  /** What is being rated, for a screen reader. */
  label: string;
  disabled?: boolean;
  /** 40 inside a photo's row. */
  height?: number;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.row}>
      {options.map((option) => {
        const chosen = option.value === value;
        const fill = FILL[option.tone] ?? colors.primary;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen, disabled }}
            disabled={disabled}
            onPress={() => onChoose(option.value)}
            style={({ pressed }) => [
              styles.choice,
              { height },
              pressed && styles.pressed,
              chosen && { backgroundColor: fill, borderColor: fill },
              disabled && styles.off,
            ]}
          >
            <Text numberOfLines={1} style={[styles.text, chosen && styles.textChosen]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6, alignSelf: 'stretch', maxWidth: 480 },
  choice: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 7,
    borderRadius: radii.field,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.card,
  },
  pressed: { backgroundColor: colors.accent },
  off: { opacity: 0.5 },
  text: { ...type.body, fontFamily: fonts.medium },
  textChosen: { color: colors.primaryForeground, fontFamily: fonts.semibold },
});
