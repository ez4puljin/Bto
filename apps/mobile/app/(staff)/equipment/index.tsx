import { facilityWeekOf } from '@tugeel/shared';
import { addMonths } from '@tugeel/shared/time';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, ClipboardPen, Wrench } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { type EquipmentCheck, useEquipmentMonth } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { dayOf, EquipmentStatusPill } from '../../../src/facility/equipment-parts';
import { mayCheckEquipment } from '../../../src/state/phase';
import { useSignedIn } from '../../../src/state/session';
import { colors, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * «Төхөөрөмжийн шалгалт» for the floor organiser (ADR-0393): a month's weekly checks, the ones
 * waiting for a decision first, then the decided ones and the weeks nobody sent.
 */
export default function EquipmentScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { me } = useSignedIn();
  // Null is the running week's month, which the server knows.
  const [asked, setMonth] = useState<string | null>(null);
  const report = useEquipmentMonth(asked);
  const data = report.data;
  const month = asked ?? data?.month ?? null;
  // In a month's last days the running week already belongs to the next one.
  const last = data ? facilityWeekOf(data.today).slice(0, 7) : null;
  const atLast = month === null || last === null || month >= last;
  const checks = data?.checks ?? [];
  const waiting = checks.filter((check) => check.status === 'SENT');
  const decided = checks.filter((check) => check.status !== 'SENT');
  const missing = (data?.weeks ?? [])
    .filter((week) => week.weekDate < (data?.today ?? ''))
    .flatMap((week) =>
      (data?.people ?? [])
        .filter(
          (person) =>
            !checks.some((one) => one.userId === person.id && one.weekDate === week.weekDate),
        )
        .map((person) => ({ ...week, person })),
    );
  const move = (by: number) => {
    if (month !== null) setMonth(addMonths(`${month}-01`, by).slice(0, 7));
  };

  const icon = (
    <IconTile color={colors.tint.brown}>
      <Wrench size={18} strokeWidth={2.2} color={colors.primaryForeground} />
    </IconTile>
  );
  const weekText = (week: { weekFrom: string; weekDate: string }) =>
    t('mobile.facility.equipment.week', { from: dayOf(week.weekFrom), to: dayOf(week.weekDate) });
  const row = (check: EquipmentCheck) => (
    <Row
      key={check.id}
      icon={icon}
      title={check.userName}
      subtitle={[
        weekText(check),
        check.faulty > 0 ? t('mobile.facility.equipment.faulty', { count: check.faulty }) : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      minHeight={60}
      right={<EquipmentStatusPill status={check.status} />}
      onPress={() => router.push(`/equipment/${check.id}?month=${check.weekDate.slice(0, 7)}`)}
    />
  );

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.equipmentCheck')} onBack={() => router.back()}>
        <View style={styles.monthBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('facility.equipment.previous')}
            onPress={() => move(-1)}
            style={styles.monthButton}
          >
            <ChevronLeft size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
          <Text style={[type.heading, tabular, styles.monthText]}>
            {month?.replace('-', '.') ?? ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('facility.equipment.next')}
            disabled={atLast}
            onPress={() => move(1)}
            style={[styles.monthButton, atLast && styles.monthButtonOff]}
          >
            <ChevronRight size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
        </View>
      </StoreHeader>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={report.isRefetching}
            onRefresh={() => void report.refetch()}
          />
        }
      >
        {mayCheckEquipment(me) ? (
          <PillButton
            title={t('mobile.facility.equipment.mine')}
            variant="soft"
            icon={<ClipboardPen size={18} strokeWidth={2.2} color={colors.primary} />}
            onPress={() => router.push('/equipment/mine')}
          />
        ) : null}
        {report.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : !data ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(report.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void report.refetch()}
            />
          </View>
        ) : checks.length === 0 && missing.length === 0 ? (
          <EmptyState
            icon={<Wrench size={40} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.facility.equipment.nobody')}
          />
        ) : (
          <>
            {waiting.length > 0 ? (
              <View>
                <SectionHeader>{t('mobile.facility.equipment.waiting')}</SectionHeader>
                <Group inset={ICON_INSET}>{waiting.map(row)}</Group>
              </View>
            ) : null}
            {decided.length > 0 ? (
              <View>
                <SectionHeader>{t('mobile.facility.equipment.decided')}</SectionHeader>
                <Group inset={ICON_INSET}>{decided.map(row)}</Group>
              </View>
            ) : null}
            {missing.length > 0 ? (
              <View>
                <SectionHeader>{t('mobile.facility.equipment.missing')}</SectionHeader>
                <Group inset={ICON_INSET}>
                  {missing.map((one) => (
                    <Row
                      key={`${one.person.id}:${one.weekDate}`}
                      icon={icon}
                      title={one.person.fullName}
                      subtitle={weekText(one)}
                      minHeight={56}
                      right={
                        <Pill
                          label={t('mobile.facility.equipment.state.NONE')}
                          tone="neutral"
                          style={styles.pill}
                        />
                      }
                    />
                  ))}
                </Group>
              </View>
            ) : null}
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
  pill: { alignSelf: 'center' },
  monthBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  monthButton: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  monthButtonOff: { opacity: 0.3 },
  monthText: { color: colors.primaryForeground },
});
