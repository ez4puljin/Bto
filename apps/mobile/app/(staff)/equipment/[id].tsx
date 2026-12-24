import { FACILITY_NOTE_MAX } from '@tugeel/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useDecideEquipment, useEquipmentMonth } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import {
  dayOf,
  EquipmentAnswers,
  EquipmentStatusPill,
  minuteOf,
} from '../../../src/facility/equipment-parts';
import { PhotoViewer } from '../../../src/facility/photo-viewer';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/** One week's equipment check for the organiser: what was found, then «Баталгаажуулах» or «Буцаах». */
export default function EquipmentCheckScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const params = useLocalSearchParams<{ id: string; month: string }>();
  const report = useEquipmentMonth(params.month);
  const check = report.data?.checks.find((one) => String(one.id) === params.id);
  const decide = useDecideEquipment();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);

  const onDecide = (status: 'CONFIRMED' | 'RETURNED') => {
    if (!check) return;
    decide.mutate(
      { id: check.id, status, note: status === 'RETURNED' ? note.trim() : null },
      {
        onSuccess: () => {
          toast.show({
            message: t(
              status === 'CONFIRMED'
                ? 'mobile.facility.equipment.confirmed'
                : 'mobile.facility.equipment.returned',
            ),
          });
          router.back();
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={check?.userName ?? t('mobile.staffMenu.items.equipmentCheck')}
        onBack={() => router.back()}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          {report.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : !check ? (
            <ProblemText problem={problemFrom(report.error)} />
          ) : (
            <>
              <View style={styles.head}>
                <Text style={[type.bodyStrong, styles.flex]}>
                  {t('mobile.facility.equipment.week', {
                    from: dayOf(check.weekFrom),
                    to: dayOf(check.weekDate),
                  })}
                </Text>
                <EquipmentStatusPill status={check.status} />
              </View>
              <Text style={type.secondary}>
                {check.decidedByName && check.decidedAt
                  ? t('facility.equipment.decidedBy', {
                      name: check.decidedByName,
                      time: minuteOf(check.decidedAt),
                    })
                  : t('facility.equipment.sentAt', { time: minuteOf(check.sentAt) })}
              </Text>
              {check.decisionNote ? <Text style={type.body}>{check.decisionNote}</Text> : null}
              <EquipmentAnswers check={check} onView={setViewing} />
              {returning ? (
                <TextField
                  label={t('mobile.facility.equipment.why')}
                  value={note}
                  onChangeText={setNote}
                  maxLength={FACILITY_NOTE_MAX}
                  autoFocus
                  multiline
                />
              ) : null}
            </>
          )}
        </ScrollView>
        {check ? (
          <FooterBar>
            {returning ? (
              <>
                <PillButton
                  title={t('common.cancel')}
                  variant="soft"
                  onPress={() => setReturning(false)}
                  style={styles.flex}
                />
                <PillButton
                  title={t('mobile.facility.equipment.return')}
                  disabled={note.trim() === ''}
                  loading={decide.isPending}
                  onPress={() => onDecide('RETURNED')}
                  style={styles.flex}
                />
              </>
            ) : (
              <>
                <PillButton
                  title={t('mobile.facility.equipment.return')}
                  variant="soft"
                  disabled={decide.isPending}
                  onPress={() => setReturning(true)}
                  style={styles.flex}
                />
                {check.status === 'CONFIRMED' ? null : (
                  <PillButton
                    title={t('mobile.facility.equipment.confirm')}
                    loading={decide.isPending}
                    onPress={() => onDecide('CONFIRMED')}
                    style={styles.confirm}
                  />
                )}
              </>
            )}
          </FooterBar>
        ) : null}
      </KeyboardAvoidingView>
      <PhotoViewer uri={viewing} onClose={() => setViewing(null)} />
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // «Баталгаажуулах» whole on a 360 px phone.
  confirm: { flex: 1.4, paddingHorizontal: spacing.md },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
