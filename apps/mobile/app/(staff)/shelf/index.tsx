import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { Camera, ClipboardCheck, ShieldCheck } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshControl, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMyPhotos, useMyReviews, useSendPhoto } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { PhotoRow } from '../../../src/facility/parts';
import { ReviewCard } from '../../../src/facility/review-card';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import { colors, spacing } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { EmptyState, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { useToast } from '../../../src/ui/toast';

/**
 * «Лангууны зураг» (ADR-0273): every evening the seller photographs their counter with the app's
 * own camera; the server stamps its date and time on it. Below, today's own photos and the floor
 * organiser's handover reviews of them.
 */
export default function ShelfScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const problemText = useProblemText();
  const mine = useMyPhotos();
  const reviews = useMyReviews();
  const send = useSendPhoto();
  const [shooting, setShooting] = useState(false);
  const photos = (mine.data ?? []).filter((photo) => photo.kind === 'SHELF');

  const onShot = (shot: Shot) => {
    send.mutate(
      { key: Crypto.randomUUID(), kind: 'SHELF', ...shot },
      {
        onSuccess: () => {
          setShooting(false);
          toast.show({ message: t('mobile.facility.shelf.sent') });
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.shelfPhotos')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={mine.isRefetching || reviews.isRefetching}
            onRefresh={() => void Promise.all([mine.refetch(), reviews.refetch()])}
          />
        }
      >
        <Notice icon={ShieldCheck}>{t('mobile.facility.cameraOnly')}</Notice>
        <PillButton title={t('mobile.facility.shelf.take')} onPress={() => setShooting(true)} />

        <SectionHeader>{t('mobile.facility.myToday')}</SectionHeader>
        {mine.isPending ? null : photos.length === 0 ? (
          <EmptyState
            icon={<Camera size={40} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.facility.noPhotos')}
          />
        ) : (
          [...photos]
            .reverse()
            .map((photo) => <PhotoRow key={photo.id} photo={photo} showWho={false} />)
        )}

        <SectionHeader>{t('mobile.facility.shelf.myReviews')}</SectionHeader>
        {reviews.isPending ? null : (reviews.data ?? []).length === 0 ? (
          <EmptyState
            icon={<ClipboardCheck size={40} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.facility.shelf.noReviews')}
          />
        ) : (
          (reviews.data ?? []).map((review) => (
            <ReviewCard key={review.id} review={review} title={review.reviewDate} />
          ))
        )}
      </ScrollView>
      <ShotCamera
        visible={shooting}
        title={t('mobile.facility.kinds.SHELF')}
        hint={t('mobile.facility.shelf.hint')}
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
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
});
