import type { FacilityRating } from '@tugeel/shared';
import { FACILITY_RATINGS } from '@tugeel/shared';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Camera } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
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
import {
  type FacilityPhoto,
  useHandover,
  useRatePhoto,
  useSaveReview,
  useSendPhoto,
  useShelfPhotos,
} from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { PhotoRow } from '../../../src/facility/parts';
import { PhotoViewer } from '../../../src/facility/photo-viewer';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import { useSignedIn } from '../../../src/state/session';
import { colors, radii, spacing, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Card, FooterBar, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * Today's handover review of one seller (ADR-0273): each criterion «Сайн», «Дунд» or «Муу», a note,
 * and evidence photos from the app's camera if the organiser wants them. Saved again the same day,
 * it replaces the earlier review.
 */
export default function HandoverReviewScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const { server } = useSignedIn();
  const params = useLocalSearchParams<{ sellerId: string }>();
  const sellerId = Number.parseInt(params.sellerId ?? '', 10);
  const handover = useHandover(null);
  const save = useSaveReview();
  const send = useSendPhoto();
  const data = handover.data;
  const seller = data?.sellers.find((one) => one.id === sellerId);
  const earlier = data?.reviews.find((one) => one.sellerId === sellerId);
  const [ratings, setRatings] = useState<Record<number, FacilityRating>>({});
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<FacilityPhoto[]>([]);
  const [shooting, setShooting] = useState(false);
  const [filled, setFilled] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const shelf = useShelfPhotos(sellerId);
  const rate = useRatePhoto();

  useEffect(() => {
    if (!data || filled) return;
    if (earlier) {
      setRatings(
        Object.fromEntries(earlier.scores.map((score) => [score.criterionId, score.rating])),
      );
      setNote(earlier.note ?? '');
    }
    setFilled(true);
  }, [data, earlier, filled]);

  const criteria = useMemo(() => data?.criteria ?? [], [data]);
  const missing = criteria.filter((one) => ratings[one.id] === undefined).length;

  const onShot = (shot: Shot) => {
    send.mutate(
      { key: Crypto.randomUUID(), kind: 'REVIEW', ...shot },
      {
        onSuccess: (photo) => {
          setShooting(false);
          setPhotos((list) => [...list, photo]);
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  const onSave = () => {
    if (!seller || missing > 0) return;
    save.mutate(
      {
        sellerId,
        scores: criteria.flatMap((one) => {
          const rating = ratings[one.id];
          return rating ? [{ criterionId: one.id, rating }] : [];
        }),
        note: note.trim() === '' ? null : note.trim(),
        photoIds: photos.map((photo) => photo.id),
      },
      {
        onSuccess: () => {
          toast.show({ message: t('mobile.facility.handover.saved', { name: seller.fullName }) });
          router.back();
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  const shown = [...(earlier?.photos ?? []), ...photos];

  return (
    <Page edges={[]}>
      <StoreHeader
        title={seller?.fullName ?? t('mobile.facility.handover.reviewTitle')}
        onBack={() => router.back()}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          {handover.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : handover.error || !seller ? (
            <ProblemText problem={problemFrom(handover.error)} />
          ) : (
            <>
              {earlier ? <Notice>{t('mobile.facility.handover.replace')}</Notice> : null}
              {/* The seller's counter photos of today, rated here since the day sheet left them. */}
              <SectionHeader>{t('mobile.facility.handover.shelfToday')}</SectionHeader>
              {(shelf.data ?? []).length === 0 ? (
                <Text style={type.secondary}>{t('mobile.facility.handover.noShelf')}</Text>
              ) : (
                (shelf.data ?? []).map((photo) => (
                  <PhotoRow
                    key={photo.id}
                    photo={photo}
                    showWho={false}
                    rating={rate.isPending && rate.variables?.id === photo.id}
                    onRate={(value) =>
                      rate.mutate(
                        { id: photo.id, rating: value },
                        {
                          onError: (error) =>
                            toast.show({ message: problemText(problemFrom(error)) }),
                        },
                      )
                    }
                  />
                ))
              )}
              <SectionHeader>{t('mobile.facility.handover.criteria')}</SectionHeader>
              {criteria.map((criterion) => (
                <Card key={criterion.id}>
                  <View style={styles.criterion}>
                    <Text style={type.bodyStrong}>{criterion.name}</Text>
                    <View style={styles.choices}>
                      {FACILITY_RATINGS.map((one) => (
                        <ChoiceChip
                          key={one}
                          label={t(`mobile.facility.rating.${one}`)}
                          selected={ratings[criterion.id] === one}
                          onWhite
                          onPress={() =>
                            setRatings((current) => ({ ...current, [criterion.id]: one }))
                          }
                        />
                      ))}
                    </View>
                  </View>
                </Card>
              ))}
              <TextField
                label={t('mobile.facility.note')}
                value={note}
                onChangeText={setNote}
                maxLength={300}
                multiline
              />
              <SectionHeader>{t('mobile.facility.handover.evidence')}</SectionHeader>
              {shown.length > 0 ? (
                <View style={styles.photos}>
                  {shown.map((photo) =>
                    photo.url ? (
                      <Pressable
                        key={photo.id}
                        accessibilityRole="imagebutton"
                        accessibilityLabel={t('mobile.facility.viewer.open')}
                        onPress={() => setViewing(`${server}${photo.url}`)}
                      >
                        <Image
                          source={{ uri: `${server}${photo.url}` }}
                          style={styles.thumb}
                          contentFit="cover"
                          cachePolicy="memory-disk"
                        />
                      </Pressable>
                    ) : null,
                  )}
                </View>
              ) : null}
              <PillButton
                title={t('mobile.facility.handover.addEvidence')}
                variant="soft"
                icon={<Camera size={18} strokeWidth={2.2} color={colors.primary} />}
                onPress={() => setShooting(true)}
              />
            </>
          )}
        </ScrollView>
        {seller ? (
          <FooterBar>
            <PillButton
              title={
                missing > 0
                  ? t('mobile.facility.handover.notAll', { count: missing })
                  : t('mobile.facility.handover.save')
              }
              disabled={missing > 0}
              loading={save.isPending}
              onPress={onSave}
              style={styles.flex}
            />
          </FooterBar>
        ) : null}
      </KeyboardAvoidingView>
      <PhotoViewer uri={viewing} onClose={() => setViewing(null)} />
      <ShotCamera
        visible={shooting}
        title={seller?.fullName ?? ''}
        hint={t('mobile.facility.handover.evidence')}
        busy={send.isPending}
        onShot={onShot}
        onClose={() => {
          if (!send.isPending) setShooting(false);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  criterion: { gap: spacing.sm },
  choices: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 84, height: 112, borderRadius: radii.control, backgroundColor: colors.fill },
});
