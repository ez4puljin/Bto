import { FACILITY_NAME_MAX } from '@tugeel/shared';
import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { Archive, ArchiveRestore, Sparkles } from 'lucide-react-native';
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
import { type FacilityTask, useFacilitySetup, useSaveTask } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { colors, radii, spacing, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * «Цэвэрлэгээний ажлууд» (owner 2026-12-02): the floor organiser adds, renames and archives the
 * cleaning tasks («Шал угаалт», «Гадаргуу арчих», «Хог хаягдал»…) the cleaners photograph. An
 * archived task leaves the cleaners' list; its old photos stay.
 */
export default function CleaningTasksScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const setup = useFacilitySetup(true);
  const save = useSaveTask();
  const tasks = setup.data?.tasks ?? [];
  const [editing, setEditing] = useState<FacilityTask | null>(null);
  const [name, setName] = useState('');
  const [addKey, setAddKey] = useState(() => Crypto.randomUUID());

  const open = (task: FacilityTask | null) => {
    setEditing(task);
    setName(task?.name ?? '');
  };

  const send = (task: FacilityTask | null, next: { name: string; active: boolean }) => {
    const sortOrder =
      task?.sortOrder ?? tasks.reduce((most, one) => Math.max(most, one.sortOrder), 0) + 1;
    save.mutate(
      { id: task?.id ?? null, key: addKey, name: next.name, sortOrder, active: next.active },
      {
        onSuccess: () => {
          toast.show({ message: t('mobile.facility.cleaningTasks.saved') });
          if (task === null) setAddKey(Crypto.randomUUID());
          open(null);
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  const trimmed = name.trim();
  const active = tasks.filter((task) => task.active);
  const archived = tasks.filter((task) => !task.active);

  return (
    <Page edges={['bottom']}>
      <StoreHeader title={t('mobile.facility.cleaningTasks.title')} onBack={() => router.back()} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <View style={styles.form}>
            <Text style={type.bodyStrong}>
              {editing
                ? t('mobile.facility.cleaningTasks.edit')
                : t('mobile.facility.cleaningTasks.add')}
            </Text>
            <TextField
              label={t('mobile.facility.cleaningTasks.name')}
              value={name}
              onChangeText={setName}
              maxLength={FACILITY_NAME_MAX}
              returnKeyType="done"
            />
            <View style={styles.buttons}>
              {editing ? (
                <PillButton
                  title={t('common.cancel')}
                  variant="soft"
                  onPress={() => open(null)}
                  style={styles.flex}
                />
              ) : null}
              <PillButton
                title={t('common.save')}
                disabled={trimmed === '' || trimmed === editing?.name}
                loading={save.isPending}
                onPress={() => send(editing, { name: trimmed, active: editing?.active ?? true })}
                style={styles.flex}
              />
            </View>
          </View>

          {setup.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : setup.error ? (
            <ProblemText problem={problemFrom(setup.error)} />
          ) : (
            <>
              <SectionHeader>{t('mobile.facility.cleaningTasks.active')}</SectionHeader>
              <Group inset={ICON_INSET}>
                {active.map((task) => (
                  <Row
                    key={task.id}
                    icon={
                      <IconTile color={colors.tint.teal}>
                        <Sparkles size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                      </IconTile>
                    }
                    title={task.name}
                    onPress={() => open(task)}
                    chevron={false}
                    right={
                      <PillButton
                        title={t('mobile.facility.cleaningTasks.archive')}
                        variant="soft"
                        height={36}
                        icon={<Archive size={16} strokeWidth={2.2} color={colors.primary} />}
                        disabled={save.isPending}
                        onPress={() => send(task, { name: task.name, active: false })}
                      />
                    }
                  />
                ))}
              </Group>
              {archived.length > 0 ? (
                <>
                  <SectionHeader>{t('mobile.facility.cleaningTasks.archived')}</SectionHeader>
                  <Group inset={ICON_INSET}>
                    {archived.map((task) => (
                      <Row
                        key={task.id}
                        icon={
                          <IconTile color={colors.muted}>
                            <Sparkles
                              size={18}
                              strokeWidth={2.2}
                              color={colors.primaryForeground}
                            />
                          </IconTile>
                        }
                        title={task.name}
                        chevron={false}
                        right={
                          <View style={styles.right}>
                            <Pill label={t('mobile.facility.cleaningTasks.off')} tone="neutral" />
                            <PillButton
                              title={t('mobile.facility.cleaningTasks.restore')}
                              variant="soft"
                              height={36}
                              icon={
                                <ArchiveRestore
                                  size={16}
                                  strokeWidth={2.2}
                                  color={colors.primary}
                                />
                              }
                              disabled={save.isPending}
                              onPress={() => send(task, { name: task.name, active: true })}
                            />
                          </View>
                        }
                      />
                    ))}
                  </Group>
                </>
              ) : null}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  form: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  right: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
