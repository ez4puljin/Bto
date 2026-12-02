import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { Camera, ShieldCheck, Sparkles } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  type FacilityTask,
  useFacilitySetup,
  useMyPhotos,
  useSendPhoto,
} from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { CleaningReview } from '../../../src/facility/cleaning-review';
import { PhotoRow } from '../../../src/facility/parts';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import { mayRecordFacility } from '../../../src/state/phase';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { useToast } from '../../../src/ui/toast';

/**
 * «Цэвэрлэгээний зураг»: the floor organiser looks at the day's photos, rates them and keeps the
 * task list (owner 2026-12-02); the cleaner takes them.
 */
export default function CleaningScreen() {
  const { me } = useSignedIn();
  return mayRecordFacility(me) ? <CleaningReview /> : <CleanerScreen />;
}

/**
 * The cleaner's side (ADR-0271): the cleaner photographs each cleaning task with the app's own
 * camera; the server stamps its date and time on the picture and the floor organiser rates it.
 * Below, today's own photos with their ratings.
 */
function CleanerScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const problemText = useProblemText();
  const setup = useFacilitySetup();
  const mine = useMyPhotos();
  const send = useSendPhoto();
  const [task, setTask] = useState<FacilityTask | null>(null);
  const tasks = setup.data?.tasks ?? [];
  const photos = mine.data ?? [];

  const onShot = (shot: Shot) => {
    if (!task) return;
    send.mutate(
      { key: Crypto.randomUUID(), taskId: task.id, ...shot },
      {
        onSuccess: (photo) => {
          setTask(null);
          toast.show({
            message: t('mobile.facility.sent', { task: photo.taskName }),
          });
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.staffMenu.items.cleaningPhotos')}
        onBack={() => router.back()}
      />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={mine.isRefetching}
            onRefresh={() => void Promise.all([setup.refetch(), mine.refetch()])}
          />
        }
      >
        <Notice icon={ShieldCheck}>{t('mobile.facility.cameraOnly')}</Notice>
        {setup.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : setup.error ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(setup.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void setup.refetch()}
            />
          </View>
        ) : (
          <Group inset={ICON_INSET}>
            {tasks.map((one) => {
              const count = photos.filter((photo) => photo.taskId === one.id).length;
              return (
                <Row
                  key={one.id}
                  icon={
                    <IconTile color={colors.tint.teal}>
                      <Sparkles size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                    </IconTile>
                  }
                  title={one.name}
                  minHeight={60}
                  chevron={false}
                  right={
                    <View style={styles.right}>
                      <Pill
                        label={t('mobile.facility.photoCount', { count })}
                        tone={count > 0 ? 'ok' : 'warn'}
                      />
                      <Camera size={22} strokeWidth={2} color={colors.primary} />
                    </View>
                  }
                  accessibilityLabel={t('mobile.facility.takeFor', { task: one.name })}
                  onPress={() => setTask(one)}
                />
              );
            })}
          </Group>
        )}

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
      </ScrollView>
      <ShotCamera
        visible={task !== null}
        title={task?.name ?? ''}
        busy={send.isPending}
        onShot={onShot}
        onClose={() => {
          if (!send.isPending) setTask(null);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  right: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
