import { KPI_RATING_OUTCOMES, type KpiRatingOutcome } from '@tugeel/shared/payroll';
import { addDays } from '@tugeel/shared/time';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, ClipboardCheck, X } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { useToday } from '../api/community';
import { ubDate, ubTime } from '../dates/dates';
import { PhotoViewer } from '../facility/photo-viewer';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, tabular, TOUCH, type } from '../theme/tokens';
import { RatingChoices } from '../ui/rating-choices';
import { Notice, Pill } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { monthParts } from './logic';
import { type RatingEntry, type RatingPhoto, useRatingsStatus } from './ratings-api';
import { dayParts, OUTCOME_TONE, periodText, shiftMonth } from './ratings-logic';

// The pieces «KPI-ийн үнэлгээ» and «Миний үнэлгээ» share (ADR-0385).

/** «Сайн», «Дунд», «Муу», «Ажиллаагүй» as one row of buttons. */
export function OutcomeChoices({
  value,
  label,
  onChoose,
}: {
  value: KpiRatingOutcome | null;
  /** Who and what is rated, for a screen reader. */
  label: string;
  onChoose: (outcome: KpiRatingOutcome) => void;
}) {
  const { t } = useTranslation();
  return (
    <RatingChoices
      options={KPI_RATING_OUTCOMES.map((outcome) => ({
        value: outcome,
        label: t(`payroll.ratings.outcomes.${outcome}`),
        tone: OUTCOME_TONE[outcome],
      }))}
      value={value}
      label={label}
      onChoose={onChoose}
    />
  );
}

export function OutcomePill({ outcome }: { outcome: KpiRatingOutcome }) {
  const { t } = useTranslation();
  return <Pill label={t(`payroll.ratings.outcomes.${outcome}`)} tone={OUTCOME_TONE[outcome]} />;
}

/**
 * «Өнөөдөр · 12-р сарын 24, Пүрэв» of a day's ratings, «7 хоног: 2026.12.20 – 2026.12.26» of a
 * week's.
 */
export function usePeriodTitle(): (
  entry: Pick<RatingEntry, 'frequency' | 'from' | 'date'>,
) => string {
  const { t } = useTranslation();
  const today = useToday();
  return (entry) => {
    if (entry.frequency !== 'DAILY') {
      const { key, values } = periodText(entry);
      return t(key, values);
    }
    const { month, day, weekday } = dayParts(entry.date);
    const values = { month, day, weekday: t(`mobile.weekdaysLong.${weekday}`) };
    if (entry.date === today) return t('payroll.app.ratings.today', values);
    if (entry.date === addDays(today, -1)) return t('payroll.app.ratings.yesterday', values);
    return t('payroll.app.ratings.day', values);
  };
}

/** Who rated and when, then every earlier state of the rating. */
export function RatingHistory({ rating }: { rating: NonNullable<RatingEntry['rating']> }) {
  const { t } = useTranslation();
  const by = (name: string | null, at: string) =>
    t('payroll.web.ratings.ratedBy', {
      name: name ?? t('common.none'),
      at: `${ubDate(at)} ${ubTime(at)}`,
    });
  return (
    <View style={styles.history}>
      <Text style={type.secondary}>{by(rating.ratedByName, rating.ratedAt)}</Text>
      {rating.history.length > 0 ? (
        <>
          <Text style={type.label}>{t('payroll.web.ratings.history')}</Text>
          {rating.history.map((change) => (
            <Text key={change.at} style={type.secondary}>
              {[
                t(`payroll.ratings.outcomes.${change.outcome}`),
                change.comment,
                by(change.byName, change.at),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ))}
        </>
      ) : null}
    </View>
  );
}

/** A rating's photos; a press opens one on the whole screen, `onRemove` puts an × on each. */
export function RatingPhotos({
  photos,
  onRemove,
}: {
  photos: readonly RatingPhoto[];
  onRemove?: (id: number) => void;
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  const [viewing, setViewing] = useState<string | null>(null);
  if (photos.every((photo) => photo.url === null)) return null;
  return (
    <View style={styles.photos}>
      {photos.map((photo, index) =>
        photo.url ? (
          <View key={photo.id}>
            <Pressable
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
            {onRemove ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('payroll.web.ratings.removePhoto', { index: index + 1 })}
                onPress={() => onRemove(photo.id)}
                hitSlop={8}
                style={styles.remove}
              >
                <X size={16} strokeWidth={2.6} color={colors.primaryForeground} />
              </Pressable>
            ) : null}
          </View>
        ) : null,
      )}
      <PhotoViewer uri={viewing} onClose={() => setViewing(null)} />
    </View>
  );
}

/** The month under a screen's title with its arrows; never past `latest`. */
export function MonthBar({
  month,
  latest,
  onChange,
}: {
  month: string;
  latest: string;
  onChange: (month: string) => void;
}) {
  const { t } = useTranslation();
  const { year, month: number } = monthParts(month);
  const last = month >= latest;
  return (
    <View style={styles.monthBar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('payroll.app.ratings.prevMonth')}
        onPress={() => onChange(shiftMonth(month, -1))}
        style={styles.monthButton}
      >
        <ChevronLeft size={22} strokeWidth={2.2} color={colors.primaryForeground} />
      </Pressable>
      <Text style={[type.heading, tabular, styles.monthText]}>
        {t('mobile.calendar.month', { year, month: number })}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('payroll.app.ratings.nextMonth')}
        disabled={last}
        onPress={() => onChange(shiftMonth(month, 1))}
        style={[styles.monthButton, last && styles.off]}
      >
        <ChevronRight size={22} strokeWidth={2.2} color={colors.primaryForeground} />
      </Pressable>
    </View>
  );
}

/** On «Нүүр» until every rating that has come due is given: the pay cannot be approved without. */
export function KpiRatingsReminder() {
  const { t } = useTranslation();
  const router = useRouter();
  const status = useRatingsStatus().data;
  if (!status || status.pending === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/ratings')}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Notice
        icon={ClipboardCheck}
        tone="warn"
        right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
      >
        {t('payroll.app.ratings.reminder', { count: status.pending })}
      </Notice>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  history: { gap: spacing.xs },
  remove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.popupBackdrop,
  },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 84, height: 112, borderRadius: radii.control, backgroundColor: colors.fill },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  monthButton: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  monthText: { color: colors.primaryForeground },
  off: { opacity: 0.3 },
  pressed: { opacity: 0.7 },
});
