import { useRouter } from 'expo-router';
import { AlertTriangle, Camera, ChevronRight } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet } from 'react-native';
import { useFacilityStatus } from '../api/facility';
import { mayRecordFacility, mayTakeCleaningPhotos } from '../state/phase';
import { useSignedIn } from '../state/session';
import { colors } from '../theme/tokens';
import { Notice } from '../ui/staff-kit';

/**
 * The reminder on «Нүүр» that stays until the day's work is done (ADR-0271 #5): for the floor
 * organiser, today's readings not typed and the photos not rated; for the cleaner, today's tasks
 * without a photo. Pressing it opens the screen that ends it.
 */
export function FacilityReminder() {
  const { t } = useTranslation();
  const router = useRouter();
  const { me } = useSignedIn();
  const organiser = mayRecordFacility(me);
  const cleaner = mayTakeCleaningPhotos(me);
  const status = useFacilityStatus(organiser || cleaner).data;
  if (!status) return null;

  if (organiser && (status.missingReadings > 0 || status.unratedPhotos > 0)) {
    const parts = [
      status.missingReadings > 0
        ? t('mobile.facility.missingReadings', { count: status.missingReadings })
        : null,
      status.unratedPhotos > 0
        ? t('mobile.facility.unratedPhotos', { count: status.unratedPhotos })
        : null,
    ].filter(Boolean);
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/facility')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={AlertTriangle}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {`${t('mobile.facility.reminderTitle')} ${parts.join(' ')}`}
        </Notice>
      </Pressable>
    );
  }
  if (cleaner && status.tasksWithoutPhoto > 0) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/cleaning')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={Camera}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {t('mobile.facility.cleanerReminder', { count: status.tasksWithoutPhoto })}
        </Notice>
      </Pressable>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
});
