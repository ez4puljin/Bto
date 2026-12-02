import type { FacilityRating } from '@tugeel/shared';
import { useRouter } from 'expo-router';
import { AlertTriangle, Camera, CheckCircle2, ListChecks } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCleaningDay, useRatePhoto } from '../api/facility';
import { problemFrom } from '../api/problem';
import { colors, spacing } from '../theme/tokens';
import { ChoiceChip, PillButton } from '../ui/controls';
import { EmptyState, ProblemText, useProblemText } from '../ui/kit';
import { Page, SectionHeader } from '../ui/layout';
import { Notice, Pill } from '../ui/staff-kit';
import { HeaderIconButton, StoreHeader } from '../ui/store-header';
import { useToast } from '../ui/toast';
import { DayBar } from './day-bar';
import { PhotoRow } from './parts';

/**
 * «Цэвэрлэгээний зураг» for the floor organiser (owner 2026-12-02): a chosen day's cleaning photos
 * by the minute, all cleaners or one, each rated at once with «Сайн», «Дунд» or «Муу» (a note on
 * the photo's own page); the header's list button keeps the cleaning tasks.
 */
export function CleaningReview() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const problemText = useProblemText();
  const [date, setDate] = useState<string | null>(null);
  const [cleaner, setCleaner] = useState<number | null>(null);
  const day = useCleaningDay(date, cleaner);
  const rate = useRatePhoto();
  const data = day.data;
  const [rating, setRating] = useState<number | null>(null);

  const onRate = (id: number, value: FacilityRating) => {
    setRating(id);
    rate.mutate(
      { id, rating: value },
      {
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
        onSettled: () => setRating(null),
      },
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.staffMenu.items.cleaningPhotos')}
        onBack={() => router.back()}
        right={
          <HeaderIconButton
            icon={<ListChecks size={22} strokeWidth={2.2} color={colors.primaryForeground} />}
            label={t('mobile.facility.cleaningTasks.title')}
            onPress={() => router.push('/cleaning/tasks')}
          />
        }
      >
        <DayBar
          shown={data?.date ?? date}
          today={data?.today ?? null}
          onChange={(next) => setDate(next)}
        />
      </StoreHeader>
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl refreshing={day.isRefetching} onRefresh={() => void day.refetch()} />
        }
      >
        {day.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : day.error || !data ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(day.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void day.refetch()}
            />
          </View>
        ) : (
          <>
            {data.unratedPhotos > 0 ? (
              <Notice icon={AlertTriangle} tone="warn">
                {t('mobile.facility.unratedPhotos', { count: data.unratedPhotos })}
              </Notice>
            ) : data.photos.length > 0 ? (
              <Notice icon={CheckCircle2} tone="ok">
                {t('mobile.facility.cleaningReview.allRated')}
              </Notice>
            ) : null}

            <View style={styles.wrap}>
              {data.tasks.map((task) => (
                <Pill
                  key={task.id}
                  icon={Camera}
                  label={`${task.name} · ${task.photoCount}`}
                  tone={task.photoCount > 0 ? 'ok' : 'warn'}
                />
              ))}
            </View>

            <SectionHeader>{t('mobile.facility.cleaningReview.cleaners')}</SectionHeader>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.chips}>
                <ChoiceChip
                  compact
                  label={t('mobile.facility.cleaningReview.all')}
                  selected={cleaner === null}
                  onPress={() => setCleaner(null)}
                />
                {data.cleaners.map((one) => (
                  <ChoiceChip
                    key={one.id}
                    compact
                    label={
                      one.unrated > 0
                        ? t('mobile.facility.cleaningReview.cleanerUnrated', {
                            name: one.fullName,
                            count: one.photos,
                            unrated: one.unrated,
                          })
                        : t('mobile.facility.cleaningReview.cleaner', {
                            name: one.fullName,
                            count: one.photos,
                          })
                    }
                    selected={cleaner === one.id}
                    onPress={() => setCleaner(one.id)}
                  />
                ))}
              </View>
            </ScrollView>

            {data.photos.length === 0 ? (
              <EmptyState
                icon={<Camera size={40} strokeWidth={1.5} color={colors.input} />}
                title={t('mobile.facility.noPhotosDay')}
              />
            ) : (
              data.photos.map((photo) => (
                <PhotoRow
                  key={photo.id}
                  photo={photo}
                  showWho={cleaner === null}
                  rating={rating === photo.id}
                  onRate={(value) => onRate(photo.id, value)}
                  onPress={() => router.push(`/facility/photo/${photo.id}`)}
                />
              ))
            )}
          </>
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chips: { flexDirection: 'row', gap: spacing.sm },
});
