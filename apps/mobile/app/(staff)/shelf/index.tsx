import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { FACILITY_VIDEO } from '@tugeel/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, ShieldCheck, Video } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMyPhotos, useMyRatedVideos, useMyReviews } from '../../../src/api/facility';
import { PhotoRow } from '../../../src/facility/parts';
import { ReviewCard } from '../../../src/facility/review-card';
import {
  discardVideo,
  retryVideo,
  sendVideo,
  usePendingVideos,
} from '../../../src/facility/shelf-uploads';
import { VideoCamera } from '../../../src/facility/video-camera';
import { megabytes } from '../../../src/facility/video-rules';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { EmptyState } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Card, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * «Лангууны бичлэг» (ADR-0273, ADR-0312): every evening the seller films their counter with the
 * app's own camera, 480p, as long as the round takes; the video goes up behind the screen while
 * they work on. Below, today's own videos (and photos of an earlier version) and the floor
 * organiser's handover reviews.
 */
export default function ShelfScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSignedIn();
  const mine = useMyPhotos();
  const reviews = useMyReviews();
  const rated = useMyRatedVideos();
  const pending = usePendingVideos();
  const [recording, setRecording] = useState(false);
  const photos = (mine.data ?? []).filter((photo) => photo.kind === 'SHELF');

  const onVideo = (video: { uri: string; shotAt: string }) => {
    setRecording(false);
    sendVideo(session, { key: Crypto.randomUUID(), ...video }, () => {
      void queryClient.invalidateQueries({ queryKey: ['facility'] });
      toast.show({ message: t('mobile.facility.shelf.videoSent') });
    });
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
            refreshing={mine.isRefetching || reviews.isRefetching || rated.isRefetching}
            onRefresh={() => void Promise.all([mine.refetch(), reviews.refetch(), rated.refetch()])}
          />
        }
      >
        <Notice icon={ShieldCheck}>
          {t('mobile.facility.shelf.videoOnly', {
            minutes: Math.floor(FACILITY_VIDEO.maxSeconds / 60),
          })}
        </Notice>
        <PillButton title={t('mobile.facility.shelf.record')} onPress={() => setRecording(true)} />

        {pending.map((video) => (
          <Card key={video.key} style={styles.pending}>
            {video.status === 'sending' ? (
              <View style={styles.sending}>
                <ActivityIndicator color={colors.primary} />
                <View style={styles.sendingText}>
                  <Text style={type.body}>
                    {video.size === null
                      ? t('mobile.facility.shelf.uploading', { size: '…' })
                      : t('mobile.facility.shelf.uploadingPart', {
                          sent: megabytes(video.sent),
                          size: megabytes(video.size),
                        })}
                  </Text>
                  <Text style={type.secondary}>{t('mobile.facility.shelf.uploadNote')}</Text>
                </View>
              </View>
            ) : (
              <>
                <Text style={[type.body, styles.failed]}>
                  {t('mobile.facility.shelf.uploadFailed')}
                </Text>
                <View style={styles.actions}>
                  <PillButton
                    title={t('mobile.facility.shelf.retry')}
                    height={42}
                    style={styles.action}
                    onPress={() => retryVideo(video.key)}
                  />
                  <PillButton
                    title={t('mobile.facility.shelf.discard')}
                    variant="white"
                    height={42}
                    style={styles.action}
                    onPress={() => discardVideo(video.key)}
                  />
                </View>
              </>
            )}
          </Card>
        ))}

        <SectionHeader>{t('mobile.facility.shelf.myTodayVideos')}</SectionHeader>
        {mine.isPending ? null : photos.length === 0 ? (
          <EmptyState
            icon={<Video size={40} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.facility.shelf.noVideos')}
          />
        ) : (
          [...photos]
            .reverse()
            .map((photo) => <PhotoRow key={photo.id} photo={photo} showWho={false} />)
        )}

        {(rated.data ?? []).length > 0 ? (
          <>
            <SectionHeader>{t('mobile.facility.shelf.myRated')}</SectionHeader>
            {(rated.data ?? []).map((photo) => (
              <PhotoRow key={photo.id} photo={photo} showWho={false} showDay />
            ))}
          </>
        ) : null}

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
      <VideoCamera
        visible={recording}
        title={t('mobile.facility.shelf.videoName')}
        hint={t('mobile.facility.shelf.videoHint')}
        onVideo={onVideo}
        onClose={() => setRecording(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  pending: { gap: spacing.sm },
  sending: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  sendingText: { flex: 1, gap: spacing.xs },
  failed: { color: colors.destructive },
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1 },
});
