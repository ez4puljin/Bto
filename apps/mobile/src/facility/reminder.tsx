import { useRouter } from 'expo-router';
import { AlertTriangle, Camera, ChevronRight, Wrench } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet } from 'react-native';
import { useFacilityStatus } from '../api/facility';
import {
  mayCheckEquipment,
  mayRecordFacility,
  mayTakeCleaningPhotos,
  mayTakeShelfPhotos,
} from '../state/phase';
import { useSignedIn } from '../state/session';
import { colors } from '../theme/tokens';
import { Notice } from '../ui/staff-kit';

/**
 * The reminder on «Нүүр» that stays until the day's work is done (ADR-0271 #5): for the floor
 * organiser, today's readings not typed and the photos not rated; for the cleaner, today's tasks
 * without a photo; at the 16:00 handover, the sellers not yet reviewed; in the evening, the seller's
 * counter photo not yet taken (ADR-0273); the week's equipment check not sent, or the ones waiting
 * for the organiser (ADR-0393). Pressing it opens the screen that ends it.
 */
export function FacilityReminder() {
  const { t } = useTranslation();
  const router = useRouter();
  const { me } = useSignedIn();
  const organiser = mayRecordFacility(me);
  const cleaner = mayTakeCleaningPhotos(me);
  const seller = mayTakeShelfPhotos(me);
  const operator = mayCheckEquipment(me);
  const status = useFacilityStatus(organiser || cleaner || seller || operator).data;
  if (!status) return null;

  // The 16:00 handover (ADR-0273) comes first: it is the organiser's work of the hour.
  if (organiser && status.handoverDue) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/handover')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={AlertTriangle}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {t('mobile.facility.handover.reminder', { count: status.sellersNotReviewed })}
        </Notice>
      </Pressable>
    );
  }

  // The readings go to «Орчны хяналт», the photos to rate to «Цэвэрлэгээний зураг» (owner 2026-12-02).
  if (organiser && (status.missingReadings > 0 || status.unratedPhotos > 0)) {
    const readings = status.missingReadings > 0;
    const parts = readings
      ? [t('mobile.facility.missingReadings', { count: status.missingReadings })]
      : [t('mobile.facility.unratedPhotos', { count: status.unratedPhotos })];
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push(readings ? '/facility' : '/cleaning')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={AlertTriangle}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {readings
            ? `${t('mobile.facility.reminderTitle')} ${parts.join(' ')}`
            : `${t('mobile.facility.cleaningReview.reminderTitle')} ${parts.join(' ')}`}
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
  if (seller && status.shelfDue) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/shelf')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={Camera}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {t('mobile.facility.shelf.reminder')}
        </Notice>
      </Pressable>
    );
  }
  if ((organiser && status.equipmentToDecide > 0) || status.equipmentDue) {
    const deciding = organiser && status.equipmentToDecide > 0;
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push(deciding ? '/equipment' : '/equipment/mine')}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Notice
          icon={Wrench}
          tone="warn"
          right={<ChevronRight size={18} strokeWidth={2.2} color={colors.warningText} />}
        >
          {deciding
            ? t('mobile.facility.equipment.toDecide', { count: status.equipmentToDecide })
            : t('mobile.facility.equipment.reminder')}
        </Notice>
      </Pressable>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
});
