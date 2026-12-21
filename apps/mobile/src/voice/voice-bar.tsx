import { Mic, MicOff, Send } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import type { AppProblem } from '../api/problem';
import { colors, radii, spacing, type } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { ProblemText } from '../ui/kit';
import { Text } from '../ui/text';
import type { VoicePhase } from './use-voice-loop';

/**
 * Voice picking's bar (ADR-0380): off, one «Дуугаар» button; on, what the phone is doing (listening,
 * hearing, understanding, speaking), the last words heard and said, «Илгээх» for a phone that does
 * not hear the end of a command by itself, and «Зогсоох».
 */
export function VoiceBar({
  phase,
  heard,
  said,
  problem,
  hint,
  onStart,
  onStop,
  onSend,
}: {
  phase: VoicePhase;
  heard: string | null;
  said: string | null;
  problem: AppProblem | null;
  hint: string;
  onStart: () => void;
  onStop: () => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  if (phase === 'off') {
    return (
      <View style={styles.offWrap}>
        {problem ? <ProblemText problem={problem} /> : null}
        <PillButton
          title={t('mobile.picking.voice.start')}
          variant="soft"
          icon={<Mic size={20} strokeWidth={2} color={colors.link} />}
          onPress={onStart}
        />
      </View>
    );
  }
  const listening = phase === 'listening' || phase === 'hearing';
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <View style={[styles.dot, phase === 'hearing' && styles.dotHearing]}>
          {phase === 'thinking' ? (
            <ActivityIndicator size="small" color={colors.primaryForeground} />
          ) : (
            <Mic size={18} strokeWidth={2.2} color={colors.primaryForeground} />
          )}
        </View>
        <View style={styles.grow}>
          <Text style={type.rowStrong} numberOfLines={1}>
            {t(`mobile.picking.voice.phase.${phase}`)}
          </Text>
          <Text style={type.secondary} numberOfLines={2}>
            {said ?? hint}
          </Text>
        </View>
        {listening ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.picking.voice.send')}
            onPress={onSend}
            hitSlop={8}
            style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
          >
            <Send size={20} strokeWidth={2} color={colors.link} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mobile.picking.voice.stop')}
          onPress={onStop}
          hitSlop={8}
          style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
        >
          <MicOff size={20} strokeWidth={2} color={colors.destructive} />
        </Pressable>
      </View>
      {heard ? (
        <Text style={type.secondary} numberOfLines={2}>
          {t('mobile.picking.voice.heard', { text: heard })}
        </Text>
      ) : null}
      {problem ? <ProblemText problem={problem} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  offWrap: { gap: spacing.xs },
  card: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.secondary,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  dot: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  dotHearing: { backgroundColor: colors.tint.green },
  icon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
  },
  pressed: { opacity: 0.6 },
});
