import type { FacilityRating } from '@tugeel/shared';
import { Image } from 'expo-image';
import { Clock3 } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import type { FacilityPhoto } from '../api/facility';
import { ubTime } from '../dates/dates';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, tabular, type } from '../theme/tokens';
import { Pill, type Tone } from '../ui/staff-kit';
import { Text } from '../ui/text';

/** «Сайн» green, «Дунд» orange, «Муу» red, none yet grey. */
export const RATING_TONE: Record<FacilityRating, Tone> = {
  GOOD: 'ok',
  FAIR: 'warn',
  POOR: 'bad',
};

export function RatingPill({ rating }: { rating: FacilityRating | null }) {
  const { t } = useTranslation();
  return rating ? (
    <Pill label={t(`mobile.facility.rating.${rating}`)} tone={RATING_TONE[rating]} />
  ) : (
    <Pill label={t('mobile.facility.unrated')} tone="neutral" />
  );
}

/** A photo's row: its picture, the hour and minute it was taken, the task, who, the rating. */
export function PhotoRow({
  photo,
  showWho,
  onPress,
}: {
  photo: FacilityPhoto;
  showWho: boolean;
  onPress?: () => void;
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {photo.url ? (
        <Image
          source={{ uri: `${server}${photo.url}` }}
          style={styles.thumb}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        <View style={[styles.thumb, styles.gone]}>
          <Text style={type.caption}>{t('mobile.facility.photoGone')}</Text>
        </View>
      )}
      <View style={styles.text}>
        <View style={styles.time}>
          <Clock3 size={15} strokeWidth={2.2} color={colors.muted} />
          <Text style={[type.heading, tabular]}>{ubTime(photo.takenAt)}</Text>
        </View>
        <Text style={type.body} numberOfLines={1}>
          {photo.taskName}
        </Text>
        {showWho ? (
          <Text style={type.secondary} numberOfLines={1}>
            {photo.takenByName}
          </Text>
        ) : null}
        {photo.clockSkewed ? (
          <Text style={[type.caption, styles.warn]}>{t('mobile.facility.clockSkewed')}</Text>
        ) : null}
        <RatingPill rating={photo.rating} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  pressed: { backgroundColor: colors.accent },
  thumb: { width: 84, height: 112, borderRadius: radii.control, backgroundColor: colors.fill },
  gone: { alignItems: 'center', justifyContent: 'center', padding: spacing.xs },
  text: { flex: 1, gap: spacing.xs, alignItems: 'flex-start' },
  time: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  warn: { color: colors.warningText },
});
