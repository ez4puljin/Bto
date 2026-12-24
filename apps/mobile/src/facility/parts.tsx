import { FACILITY_RATINGS, type FacilityRating } from '@tugeel/shared';
import { Image } from 'expo-image';
import { Clock3, Play } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import type { FacilityPhoto } from '../api/facility';
import { ubTime } from '../dates/dates';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, tabular, type } from '../theme/tokens';
import { RatingChoices } from '../ui/rating-choices';
import { Pill, type Tone } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { PhotoViewer } from './photo-viewer';
import { megabytes } from './video-rules';
import { VideoViewer } from './video-viewer';

/** «Сайн» green, «Дунд» orange, «Муу» red, none yet grey. */
export const RATING_TONE: Record<FacilityRating, Tone> = {
  GOOD: 'ok',
  FAIR: 'warn',
  POOR: 'bad',
};

/** «Сайн», «Дунд», «Муу» as one row of buttons (the photos, the handover's criteria). */
export function FacilityRatingChoices({
  value,
  label,
  onChoose,
  disabled,
  height,
}: {
  value: FacilityRating | null;
  /** What is rated, for a screen reader. */
  label: string;
  onChoose: (rating: FacilityRating) => void;
  disabled?: boolean;
  height?: number;
}) {
  const { t } = useTranslation();
  return (
    <RatingChoices
      options={FACILITY_RATINGS.map((rating) => ({
        value: rating,
        label: t(`mobile.facility.rating.${rating}`),
        tone: RATING_TONE[rating],
      }))}
      value={value}
      label={label}
      onChoose={onChoose}
      disabled={disabled}
      height={height}
    />
  );
}

export function RatingPill({ rating }: { rating: FacilityRating | null }) {
  const { t } = useTranslation();
  return rating ? (
    <Pill label={t(`mobile.facility.rating.${rating}`)} tone={RATING_TONE[rating]} />
  ) : (
    <Pill label={t('mobile.facility.unrated')} tone="neutral" />
  );
}

/**
 * A photo's row: its picture, the hour and minute it was taken, the task, who, the rating. The
 * picture opens on the whole screen; `onRate` adds the organiser's three quick buttons while the
 * photo may still be rated.
 */
export function PhotoRow({
  photo,
  showWho,
  showDay = false,
  onPress,
  onRate,
  rating = false,
}: {
  photo: FacilityPhoto;
  showWho: boolean;
  /** The day beside the hour, where the list holds several days. */
  showDay?: boolean;
  onPress?: () => void;
  onRate?: (rating: FacilityRating) => void;
  /** A rating of this photo is on its way. */
  rating?: boolean;
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  const [viewing, setViewing] = useState(false);
  const uri = photo.url ? `${server}${photo.url}` : null;
  const video = photo.media === 'VIDEO';
  const caption = `${photo.checkDate} ${ubTime(photo.takenAt)} · ${photo.taskName} · ${photo.takenByName}`;
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {uri ? (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={t(
            video ? 'mobile.facility.shelf.play' : 'mobile.facility.viewer.open',
          )}
          onPress={() => setViewing(true)}
        >
          {video ? (
            <View style={[styles.thumb, styles.video]}>
              <Play size={32} strokeWidth={2.2} color={colors.primaryForeground} />
            </View>
          ) : (
            <Image
              source={{ uri }}
              style={styles.thumb}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
          )}
        </Pressable>
      ) : (
        <View style={[styles.thumb, styles.gone]}>
          <Text style={type.caption}>
            {t(video ? 'mobile.facility.shelf.videoGone' : 'mobile.facility.photoGone')}
          </Text>
        </View>
      )}
      <View style={styles.text}>
        <View style={styles.time}>
          <Clock3 size={15} strokeWidth={2.2} color={colors.muted} />
          <Text style={[type.heading, tabular]}>
            {showDay
              ? `${photo.checkDate.slice(5)} ${ubTime(photo.takenAt)}`
              : ubTime(photo.takenAt)}
          </Text>
        </View>
        <Text style={type.body} numberOfLines={1}>
          {video
            ? t('mobile.facility.shelf.videoLabel', { size: megabytes(photo.sizeBytes) })
            : photo.taskName}
        </Text>
        {showWho ? (
          <Text style={type.secondary} numberOfLines={1}>
            {photo.takenByName}
          </Text>
        ) : null}
        {photo.clockSkewed ? (
          <Text style={[type.caption, styles.warn]}>{t('mobile.facility.clockSkewed')}</Text>
        ) : null}
        {onRate && photo.rateable ? (
          <FacilityRatingChoices
            value={photo.rating}
            label={caption}
            disabled={rating}
            height={40}
            onChoose={(one) => {
              if (photo.rating !== one) onRate(one);
            }}
          />
        ) : (
          <RatingPill rating={photo.rating} />
        )}
        {photo.ratingNote ? <Text style={type.secondary}>{photo.ratingNote}</Text> : null}
      </View>
      {video ? (
        <VideoViewer
          uri={viewing ? uri : null}
          caption={caption}
          onClose={() => setViewing(false)}
        />
      ) : (
        <PhotoViewer
          uri={viewing ? uri : null}
          caption={caption}
          onClose={() => setViewing(false)}
        />
      )}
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
  video: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.foreground },
  text: { flex: 1, gap: spacing.xs, alignItems: 'flex-start' },
  time: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  warn: { color: colors.warningText },
});
