import { CloudOff, MapPin } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { ubTime } from '../dates/dates';
import { spacing } from '../theme/tokens';
import { Group, ICON_INSET, IconTile, Row } from '../ui/grouped';
import { useProblemText } from '../ui/kit';
import { ActionSheet } from '../ui/sheet';
import { Notice, TONES } from '../ui/staff-kit';
import type { PendingPunch } from './pending';
import { usePunchQueue } from './punch-queue';

/**
 * «Ирц»'s note while the server does not answer, and the punches kept on the phone (ADR-0366):
 * each waiting one says it goes by itself; one the server refused says why and may be removed.
 */
export function PendingPunches({ fromPhone }: { fromPhone: boolean }) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const { pending, remove } = usePunchQueue();
  const [asking, setAsking] = useState<PendingPunch | null>(null);
  if (!fromPhone && pending.length === 0) return null;
  return (
    <View style={styles.block}>
      {fromPhone ? (
        <Notice icon={CloudOff} tone="warn">
          {t('mobile.attendance.offline.fromPhone')}
        </Notice>
      ) : null}
      {pending.length > 0 ? (
        <Group inset={ICON_INSET}>
          {pending.map((punch) => {
            const tone = punch.status === 'refused' ? TONES.bad : TONES.warn;
            return (
              <Row
                key={punch.key}
                minHeight={56}
                icon={
                  <IconTile color={tone.background}>
                    <MapPin size={18} strokeWidth={2.2} color={tone.text} />
                  </IconTile>
                }
                title={t(
                  punch.kind === 'IN' ? 'mobile.attendance.eventIn' : 'mobile.attendance.eventOut',
                  { time: ubTime(punch.writtenAt) },
                )}
                subtitle={
                  punch.status === 'refused' && punch.problem
                    ? problemText(punch.problem)
                    : t('mobile.attendance.offline.waiting')
                }
                {...(punch.status === 'refused' ? { onPress: () => setAsking(punch) } : {})}
              />
            );
          })}
        </Group>
      ) : null}
      <ActionSheet
        visible={asking !== null}
        title={t('mobile.attendance.offline.removeTitle')}
        message={t('mobile.attendance.offline.removeMessage')}
        actions={[
          {
            label: t('mobile.attendance.offline.remove'),
            destructive: true,
            onPress: () => {
              const punch = asking;
              setAsking(null);
              if (punch) void remove(punch.key);
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: spacing.sm },
});
