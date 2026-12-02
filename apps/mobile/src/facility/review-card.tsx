import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import type { FacilityReview } from '../api/facility';
import { ubTime } from '../dates/dates';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, tabular, type } from '../theme/tokens';
import { Card } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { RatingPill } from './parts';

/**
 * A handover review (ADR-0273): the day, who gave it, each criterion's «Сайн», «Дунд» or «Муу»,
 * the note and the organiser's evidence photos. The seller's «Миний үнэлгээ» and the organiser's
 * day list show the same card.
 */
export function ReviewCard({
  review,
  title,
  onPress,
}: {
  review: FacilityReview;
  /** What heads the card: the day for the seller, the seller's name for the organiser. */
  title: string;
  onPress?: () => void;
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  return (
    <Card onPress={onPress} accessibilityLabel={title}>
      <View style={styles.body}>
        <Text style={[type.heading, tabular]}>{title}</Text>
        <Text style={type.secondary}>
          {t('mobile.facility.handover.by', {
            name: review.reviewedByName,
            time: ubTime(review.reviewedAt),
          })}
        </Text>
        <View style={styles.scores}>
          {review.scores.map((score) => (
            <View key={score.criterionId} style={styles.score}>
              <Text style={[type.body, styles.flex]} numberOfLines={2}>
                {score.criterionName}
              </Text>
              <RatingPill rating={score.rating} />
            </View>
          ))}
        </View>
        {review.note ? <Text style={type.body}>{review.note}</Text> : null}
        {review.photos.length > 0 ? (
          <View style={styles.photos}>
            {review.photos.map((photo) =>
              photo.url ? (
                <Image
                  key={photo.id}
                  source={{ uri: `${server}${photo.url}` }}
                  style={styles.thumb}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
              ) : null,
            )}
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  flex: { flex: 1 },
  scores: { gap: spacing.xs },
  score: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 72, height: 96, borderRadius: radii.control, backgroundColor: colors.fill },
});
