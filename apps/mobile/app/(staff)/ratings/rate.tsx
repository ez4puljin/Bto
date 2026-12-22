import {
  KPI_RATING_LIMITS,
  KPI_RATING_OUTCOMES,
  type KpiRatingOutcome,
  kpiRatingNeedsComment,
} from '@tugeel/shared/payroll';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Camera } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { problemFrom } from '../../../src/api/problem';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import {
  type RatingPhoto,
  useMyRatings,
  useSaveRatings,
  useSendRatingPhoto,
} from '../../../src/payroll/ratings-api';
import { periodText, ratingKey } from '../../../src/payroll/ratings-logic';
import { OutcomeChips, RatingPhotos } from '../../../src/payroll/ratings-parts';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { FooterBar, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * One rating with its reason and photos (ADR-0385): «Дунд» and «Муу» need the reason, any rating may
 * carry both. The employee reads them in «Миний үнэлгээ». Photos come from the app's camera only.
 */
export default function RateScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const params = useLocalSearchParams<{ month: string; entry: string; outcome?: string }>();
  const ratings = useMyRatings(params.month ?? '');
  const save = useSaveRatings();
  const send = useSendRatingPhoto();
  const entry = ratings.data?.entries.find((one) => ratingKey(one) === params.entry);
  const [outcome, setOutcome] = useState<KpiRatingOutcome | null>(
    KPI_RATING_OUTCOMES.find((one) => one === params.outcome) ?? null,
  );
  const [comment, setComment] = useState('');
  const [photos, setPhotos] = useState<RatingPhoto[]>([]);
  const [shooting, setShooting] = useState(false);
  const [filled, setFilled] = useState(false);

  useEffect(() => {
    if (!entry || filled) return;
    setOutcome((current) => current ?? entry.rating?.outcome ?? null);
    setComment(entry.rating?.comment ?? '');
    setFilled(true);
  }, [entry, filled]);

  const kept = entry?.rating?.photos ?? [];
  const needsComment = outcome !== null && kpiRatingNeedsComment(outcome) && comment.trim() === '';
  const onShot = (shot: Shot) =>
    send.mutate(
      { key: Crypto.randomUUID(), uri: shot.uri, width: shot.width, height: shot.height },
      {
        onSuccess: (photo) => {
          setShooting(false);
          setPhotos((list) => [...list, photo]);
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  const onSave = () => {
    if (!entry || outcome === null || needsComment) return;
    save.mutate(
      [
        {
          userId: entry.userId,
          itemKey: entry.itemKey,
          date: entry.date,
          outcome,
          comment: comment.trim() === '' ? null : comment.trim(),
          photoIds: photos.map((photo) => photo.id),
        },
      ],
      {
        onSuccess: () => {
          toast.show({ message: t('payroll.web.ratings.saved', { count: 1 }) });
          router.back();
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };
  const period = entry ? periodText(entry) : null;

  return (
    <Page edges={[]}>
      <StoreHeader
        title={entry?.fullName ?? t('mobile.staffMenu.items.kpiRatings')}
        subtitle={entry?.itemName ?? null}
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
          {ratings.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : !entry ? (
            <ProblemText problem={problemFrom(ratings.error)} />
          ) : (
            <>
              {period ? <Text style={type.secondary}>{t(period.key, period.values)}</Text> : null}
              <OutcomeChips value={outcome} onChoose={setOutcome} />
              {needsComment ? (
                <Notice tone="warn">{t('payroll.ratings.commentRequired')}</Notice>
              ) : null}
              <TextField
                label={t('payroll.web.ratings.comment')}
                value={comment}
                onChangeText={setComment}
                maxLength={KPI_RATING_LIMITS.maxComment}
                multiline
              />
              <Text style={type.secondary}>{t('payroll.web.ratings.commentHint')}</Text>
              <SectionHeader>{t('payroll.web.ratings.photos')}</SectionHeader>
              <RatingPhotos photos={[...kept, ...photos]} />
              {kept.length + photos.length < KPI_RATING_LIMITS.maxPhotos ? (
                <PillButton
                  title={t('payroll.web.ratings.addPhoto')}
                  variant="soft"
                  icon={<Camera size={18} strokeWidth={2.2} color={colors.primary} />}
                  onPress={() => setShooting(true)}
                />
              ) : null}
            </>
          )}
        </ScrollView>
        {entry ? (
          <FooterBar>
            <PillButton
              title={t('common.save')}
              disabled={outcome === null || needsComment}
              loading={save.isPending}
              onPress={onSave}
              style={styles.flex}
            />
          </FooterBar>
        ) : null}
      </KeyboardAvoidingView>
      <ShotCamera
        visible={shooting}
        title={entry?.fullName ?? ''}
        hint={entry?.itemName ?? ''}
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
});
