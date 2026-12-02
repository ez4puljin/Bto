import { addDays } from '@tugeel/shared/time';
import { FACILITY_VALUE_PATTERN, type FacilityPointKind } from '@tugeel/shared';
import { useRouter } from 'expo-router';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { type FacilityDayPoint, useFacilityDay, useSaveReadings } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { PhotoRow } from '../../../src/facility/parts';
import { colors, radii, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { FooterBar, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const GROUPS: { key: 'CHILLER' | 'FREEZER' | 'HALL'; kinds: FacilityPointKind[] }[] = [
  { key: 'CHILLER', kinds: ['CHILLER'] },
  { key: 'FREEZER', kinds: ['FREEZER'] },
  { key: 'HALL', kinds: ['HALL_TEMP', 'HALL_HUMIDITY'] },
];

/** A typed reading kept to what the server takes: a sign, three digits, one decimal. */
function cleanValue(text: string): string {
  const sign = text.trim().startsWith('-') || text.trim().startsWith('−') ? '-' : '';
  const body = text.replace(/[^0-9.,]/g, '').replace(',', '.');
  const [whole = '', fraction] = body.split('.');
  const digits = whole.slice(0, 3);
  return fraction === undefined ? `${sign}${digits}` : `${sign}${digits}.${fraction.slice(0, 1)}`;
}

/** The point's standard as the sheet prints it: «+1…+5», «≤ −18», «40…60». */
function standardOf(point: FacilityDayPoint): string {
  const show = (value: string) => {
    const number = value.replace(/\.0$/, '').replace('-', '−');
    return point.kind === 'HALL_HUMIDITY' || number.startsWith('−') ? number : `+${number}`;
  };
  const unit = point.kind === 'HALL_HUMIDITY' ? '%' : '°C';
  if (point.minValue !== null && point.maxValue !== null) {
    return `${show(point.minValue)}…${show(point.maxValue)} ${unit}`;
  }
  if (point.maxValue !== null) return `≤ ${show(point.maxValue)} ${unit}`;
  if (point.minValue !== null) return `≥ ${show(point.minValue)} ${unit}`;
  return unit;
}

function outside(point: FacilityDayPoint, value: string): boolean {
  if (!FACILITY_VALUE_PATTERN.test(value)) return false;
  const reading = Number.parseFloat(value);
  if (point.minValue !== null && reading < Number.parseFloat(point.minValue)) return true;
  if (point.maxValue !== null && reading > Number.parseFloat(point.maxValue)) return true;
  return false;
}

/**
 * «Орчны хяналт» (ADR-0271): the floor organiser's day sheet, the paper «Тоног төхөөрөмж ба
 * орчны хяналт» in the app. Today's readings are typed here once a day (a value outside its
 * standard is kept and shown red); under them the cleaners' photos by the hour and minute they
 * were taken, each opened to be rated. Earlier days are read only.
 */
export default function FacilityDayScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const [date, setDate] = useState<string | null>(null);
  const day = useFacilityDay(date);
  const save = useSaveReadings();
  const data = day.data;
  const [draft, setDraft] = useState<Record<number, string>>({});

  // The typed values start from what is stored, each time another day is shown.
  useEffect(() => {
    if (!data) return;
    setDraft(
      Object.fromEntries(
        data.points.map((point) => [point.id, point.reading?.value.replace(/\.0$/, '') ?? '']),
      ),
    );
  }, [data]);

  const changed = useMemo(() => {
    if (!data) return [];
    return data.points.flatMap((point) => {
      const text = draft[point.id] ?? '';
      if (!FACILITY_VALUE_PATTERN.test(text)) return [];
      const stored = point.reading?.value ?? null;
      if (stored !== null && Number.parseFloat(stored) === Number.parseFloat(text)) return [];
      return [{ pointId: point.id, value: text }];
    });
  }, [data, draft]);

  const shown = data?.date ?? null;
  const isToday = !!data && data.date === data.today;

  const onSave = () => {
    if (!data || changed.length === 0) return;
    save.mutate(
      { date: data.date, readings: changed },
      {
        onSuccess: (next) =>
          toast.show({
            message:
              next.missingReadings === 0
                ? t('mobile.facility.savedAll')
                : t('mobile.facility.saved', { missing: next.missingReadings }),
          }),
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.facilityChecks')} onBack={() => router.back()}>
        <View style={styles.dayBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.facility.prevDay')}
            onPress={() => shown && setDate(addDays(shown, -1))}
            style={styles.dayButton}
          >
            <ChevronLeft size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
          <Text style={[type.heading, tabular, styles.dayText]}>
            {shown ? (isToday ? t('mobile.facility.today', { date: shown }) : shown) : ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.facility.nextDay')}
            disabled={!data || isToday}
            onPress={() => shown && setDate(addDays(shown, 1))}
            style={[styles.dayButton, (!data || isToday) && styles.dayButtonOff]}
          >
            <ChevronRight size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
        </View>
      </StoreHeader>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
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
              {data.missingReadings > 0 || data.unratedPhotos > 0 ? (
                <Notice icon={AlertTriangle} tone="warn">
                  {[
                    data.missingReadings > 0
                      ? t('mobile.facility.missingReadings', { count: data.missingReadings })
                      : null,
                    data.unratedPhotos > 0
                      ? t('mobile.facility.unratedPhotos', { count: data.unratedPhotos })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </Notice>
              ) : (
                <Notice icon={CheckCircle2} tone="ok">
                  {t('mobile.facility.dayDone')}
                </Notice>
              )}
              {data.outOfRange > 0 ? (
                <Notice icon={AlertTriangle} tone="bad">
                  {t('mobile.facility.outOfRange', { count: data.outOfRange })}
                </Notice>
              ) : null}

              {GROUPS.map((group) => {
                const points = data.points.filter((point) => group.kinds.includes(point.kind));
                if (points.length === 0) return null;
                return (
                  <View key={group.key} style={styles.group}>
                    <SectionHeader>{t(`mobile.facility.groups.${group.key}`)}</SectionHeader>
                    <View style={styles.card}>
                      {points.map((point, index) => {
                        const text = draft[point.id] ?? '';
                        const bad = outside(point, text);
                        return (
                          <View
                            key={point.id}
                            style={[styles.pointRow, index > 0 && styles.pointLine]}
                          >
                            <View style={styles.pointName}>
                              <Text style={type.bodyStrong} numberOfLines={1}>
                                {point.name}
                              </Text>
                              <Text style={type.caption}>{standardOf(point)}</Text>
                            </View>
                            {data.editable ? (
                              <>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={t('mobile.facility.sign')}
                                  onPress={() =>
                                    setDraft((old) => ({
                                      ...old,
                                      [point.id]: text.startsWith('-') ? text.slice(1) : `-${text}`,
                                    }))
                                  }
                                  style={styles.sign}
                                >
                                  <Text style={type.heading}>±</Text>
                                </Pressable>
                                <TextInput
                                  accessibilityLabel={point.name}
                                  value={text}
                                  onFocus={() => {
                                    if (text === '' && point.kind === 'FREEZER') {
                                      setDraft((old) => ({ ...old, [point.id]: '-' }));
                                    }
                                  }}
                                  onChangeText={(next) =>
                                    setDraft((old) => ({ ...old, [point.id]: cleanValue(next) }))
                                  }
                                  keyboardType="decimal-pad"
                                  selectTextOnFocus
                                  placeholder="—"
                                  placeholderTextColor={colors.placeholder}
                                  style={[
                                    type.heading,
                                    tabular,
                                    styles.input,
                                    bad && styles.inputBad,
                                  ]}
                                />
                              </>
                            ) : (
                              <Text
                                style={[
                                  type.heading,
                                  tabular,
                                  point.reading?.outOfRange && styles.valueBad,
                                ]}
                              >
                                {point.reading ? point.reading.value.replace('-', '−') : '—'}
                              </Text>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  </View>
                );
              })}

              <SectionHeader>{t('mobile.facility.cleaning')}</SectionHeader>
              <View style={styles.tasks}>
                {data.tasks.map((task) => (
                  <Pill
                    key={task.id}
                    icon={Camera}
                    label={`${task.name} · ${task.photoCount}`}
                    tone={task.photoCount > 0 ? 'ok' : 'warn'}
                  />
                ))}
              </View>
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
                    showWho
                    onPress={() => router.push(`/facility/photo/${photo.id}`)}
                  />
                ))
              )}
            </>
          )}
        </ScrollView>
        {data?.editable ? (
          <FooterBar>
            <PillButton
              title={
                changed.length > 0
                  ? t('mobile.facility.save', { count: changed.length })
                  : t('mobile.facility.nothingToSave')
              }
              disabled={changed.length === 0}
              loading={save.isPending}
              onPress={onSave}
              style={styles.flex}
            />
          </FooterBar>
        ) : null}
      </KeyboardAvoidingView>
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  dayBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  dayButton: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  dayButtonOff: { opacity: 0.3 },
  dayText: { color: colors.primaryForeground },
  group: { gap: spacing.sm },
  card: { borderRadius: radii.card, backgroundColor: colors.card },
  pointRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 56,
  },
  pointLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  pointName: { flex: 1, gap: 2 },
  sign: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: radii.control,
    backgroundColor: colors.fieldFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    width: 88,
    height: TOUCH,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.field,
    textAlign: 'center',
    color: colors.foreground,
  },
  inputBad: { borderColor: colors.destructive, color: colors.destructive },
  valueBad: { color: colors.destructive },
  tasks: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
