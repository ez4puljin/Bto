import type { FacilityEquipmentStatus } from '@tugeel/shared';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { ubDate, ubTime } from '../dates/dates';
import type { EquipmentCheck } from '../api/facility';
import { useSignedIn } from '../state/session';
import { colors, radii, spacing, type } from '../theme/tokens';
import { Card, Pill } from '../ui/staff-kit';
import { Text } from '../ui/text';

// «Төхөөрөмжийн шалгалт» (ADR-0393): what the operator's sheet and the organiser's list both draw.

/** «2026-12-23» as «12.23». */
export const dayOf = (date: string): string => date.slice(5).replace('-', '.');
/** An instant as «12.23 14:05» in Ulaanbaatar. */
export const minuteOf = (at: string): string => `${dayOf(ubDate(at))} ${ubTime(at)}`;

const STATUS_TONE = { SENT: 'warn', CONFIRMED: 'ok', RETURNED: 'bad' } as const;

export function EquipmentStatusPill({ status }: { status: FacilityEquipmentStatus }) {
  const { t } = useTranslation();
  return (
    <Pill
      label={t(`mobile.facility.equipment.state.${status}`)}
      tone={STATUS_TONE[status]}
      style={styles.pill}
    />
  );
}

/** What each piece was found to be, with what is wrong and its photo. */
export function EquipmentAnswers({
  check,
  onView,
}: {
  check: EquipmentCheck;
  onView: (uri: string) => void;
}) {
  const { t } = useTranslation();
  const { server } = useSignedIn();
  return (
    <Card>
      <View style={styles.list}>
        {check.answers.map((answer) => {
          const uri = answer.photoUrl === null ? null : `${server}${answer.photoUrl}`;
          return (
            <View key={answer.itemId} style={styles.item}>
              <View style={styles.row}>
                <Text style={[type.body, styles.flex]}>{answer.itemName}</Text>
                <Pill
                  label={t(`mobile.facility.equipment.item.${answer.state}`)}
                  tone={answer.state === 'OK' ? 'ok' : 'bad'}
                />
              </View>
              {answer.note ? <Text style={type.secondary}>{answer.note}</Text> : null}
              {uri ? (
                <Pressable
                  accessibilityRole="imagebutton"
                  accessibilityLabel={t('mobile.facility.viewer.open')}
                  onPress={() => onView(uri)}
                >
                  <Image
                    source={{ uri }}
                    style={styles.thumb}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                  />
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {check.note ? <Text style={type.body}>{check.note}</Text> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Beside a row's two lines it stands in the middle.
  pill: { alignSelf: 'center' },
  list: { gap: spacing.md },
  item: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  thumb: { width: 84, height: 112, borderRadius: radii.control, backgroundColor: colors.fill },
});
