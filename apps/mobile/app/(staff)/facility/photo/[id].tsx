import { FACILITY_RATINGS, type FacilityRating } from '@tugeel/shared';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useFacilityPhoto, useRatePhoto } from '../../../../src/api/facility';
import { problemFrom } from '../../../../src/api/problem';
import { ubTime } from '../../../../src/dates/dates';
import { RatingPill } from '../../../../src/facility/parts';
import { PhotoViewer } from '../../../../src/facility/photo-viewer';
import { useSignedIn } from '../../../../src/state/session';
import { colors, radii, spacing, tabular, type } from '../../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../../src/ui/controls';
import { TextField } from '../../../../src/ui/field';
import { ProblemText, useProblemText } from '../../../../src/ui/kit';
import { Page } from '../../../../src/ui/layout';
import { Notice } from '../../../../src/ui/staff-kit';
import { StoreHeader } from '../../../../src/ui/store-header';
import { Text } from '../../../../src/ui/text';
import { useToast } from '../../../../src/ui/toast';

/**
 * A cleaning photo full size with its stamp, and the floor organiser's rating: «Сайн», «Дунд» or
 * «Муу» with an optional note (ADR-0271). A photo older than its days is shown without the buttons.
 */
export default function FacilityPhotoScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const { server } = useSignedIn();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id ?? '', 10);
  const photo = useFacilityPhoto(id);
  const rate = useRatePhoto();
  const data = photo.data;
  const [rating, setRating] = useState<FacilityRating | null>(null);
  const [note, setNote] = useState('');
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    if (!data) return;
    setRating(data.rating);
    setNote(data.ratingNote ?? '');
  }, [data]);

  const onSave = () => {
    if (!data || !rating) return;
    rate.mutate(
      { id: data.id, rating, note: note.trim() === '' ? null : note.trim() },
      {
        onSuccess: () => {
          toast.show({ message: t('mobile.facility.rated') });
          router.back();
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  return (
    <Page edges={['bottom']}>
      <StoreHeader title={t('mobile.facility.photoTitle')} onBack={() => router.back()} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {photo.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : photo.error || !data ? (
            <ProblemText problem={problemFrom(photo.error)} />
          ) : (
            <>
              {data.url ? (
                <Pressable
                  accessibilityRole="imagebutton"
                  accessibilityLabel={t('mobile.facility.viewer.open')}
                  onPress={() => setViewing(true)}
                >
                  <Image
                    source={{ uri: `${server}${data.url}` }}
                    style={styles.picture}
                    contentFit="contain"
                    cachePolicy="memory-disk"
                  />
                </Pressable>
              ) : (
                <Notice>{t('mobile.facility.photoGone')}</Notice>
              )}
              <View style={styles.facts}>
                <Text style={[type.heading, tabular]}>
                  {`${data.checkDate} ${ubTime(data.takenAt)}`}
                </Text>
                <Text style={type.body}>{`${data.taskName} · ${data.takenByName}`}</Text>
                {data.clockSkewed ? (
                  <Text style={[type.secondary, styles.warn]}>
                    {t('mobile.facility.clockSkewed')}
                  </Text>
                ) : null}
                <RatingPill rating={data.rating} />
                {data.ratedByName ? (
                  <Text style={type.secondary}>
                    {t('mobile.facility.ratedBy', { name: data.ratedByName })}
                  </Text>
                ) : null}
              </View>
              {data.rateable ? (
                <View style={styles.rate}>
                  <Text style={type.bodyStrong}>{t('mobile.facility.rateTitle')}</Text>
                  <View style={styles.choices}>
                    {FACILITY_RATINGS.map((one) => (
                      <ChoiceChip
                        key={one}
                        label={t(`mobile.facility.rating.${one}`)}
                        selected={rating === one}
                        onPress={() => setRating(one)}
                      />
                    ))}
                  </View>
                  <TextField
                    label={t('mobile.facility.note')}
                    value={note}
                    onChangeText={setNote}
                    maxLength={300}
                    multiline
                  />
                  <PillButton
                    title={t('mobile.facility.saveRating')}
                    disabled={!rating}
                    loading={rate.isPending}
                    onPress={onSave}
                  />
                </View>
              ) : (
                <Notice>{t('mobile.facility.tooOld')}</Notice>
              )}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <PhotoViewer
        uri={viewing && data?.url ? `${server}${data.url}` : null}
        caption={data ? `${data.checkDate} ${ubTime(data.takenAt)} · ${data.taskName}` : undefined}
        onClose={() => setViewing(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  picture: {
    width: '100%',
    aspectRatio: 3 / 4,
    borderRadius: radii.card,
    backgroundColor: colors.foreground,
  },
  facts: { gap: spacing.xs, alignItems: 'flex-start' },
  warn: { color: colors.warningText },
  rate: { gap: spacing.md },
  choices: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
});
