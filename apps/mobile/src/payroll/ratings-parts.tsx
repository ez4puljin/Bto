import { KPI_RATING_OUTCOMES, type KpiRatingOutcome } from '@tugeel/shared/payroll';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, ClipboardCheck } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { PhotoViewer } from '../facility/photo-viewer';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, tabular, TOUCH, type } from '../theme/tokens';
import { ChoiceChip } from '../ui/controls';
import { Notice, Pill } from '../ui/staff-kit';
import { Text } from '../ui/text';
import { monthParts } from './logic';
import { type RatingPhoto, useRatingsStatus } from './ratings-api';
import { OUTCOME_TONE, shiftMonth } from './ratings-logic';

// The pieces «KPI-ийн үнэлгээ» and «Миний үнэлгээ» share (ADR-0385).

/** «Сайн», «Дунд», «Муу», «Ажиллаагүй» as four chips. */
export function OutcomeChips({
  value,
  onChoose,
}: {
  value: KpiRatingOutcome | null;
  onChoose: (outcome: KpiRatingOutcome) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.chips}>
      {KPI_RATING_OUTCOMES.map((outcome) => (
        <ChoiceChip
          key={outcome}
          label={t(`payroll.ratings.outcomes.${outcome}`)}
          selected={value === outcome}
          onWhite
          onPress={() => onChoose(outcome)}
        />
      ))}
    </View>
  );
}

export function OutcomePill({ outcome }: { outcome: KpiRatingOutcome }) {
  const { t } = useTranslation();
  return <Pill label={t(`payroll.ratings.outcomes.${outcome}`)} tone={OUTCOME_TONE[outcome]} />;
}

/** A rating's photos; a press opens one on the whole screen. */
export function RatingPhotos({ photos }: { photos: readonly RatingPhoto[] }) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  const [viewing, setViewing] = useState<string | null>(null);
  if (photos.every((photo) => photo.url === null)) return null;
  return (
    <View style={styles.photos}>
      {photos.map((photo) =>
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 72, height: 96, borderRadius: radii.control, backgroundColor: colors.fill },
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
