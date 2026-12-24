import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { UsersRound } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  type AttendanceColleague,
  useAttendanceColleagues,
  usePhotoPunch,
} from '../../../src/api/attendance';
import { problemFrom } from '../../../src/api/problem';
import { readFixOnce } from '../../../src/attendance/punch-now';
import { type Fix, nextKind } from '../../../src/attendance/status';
import { ubTime } from '../../../src/dates/dates';
import * as Location from '../../../src/device/location';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import { ColleagueAvatar } from '../../../src/org/colleague';
import { roleLine } from '../../../src/org/people';
import { colors, spacing, type } from '../../../src/theme/tokens';
import { SearchField } from '../../../src/ui/controls';
import { Group, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { PAGE, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const AVATAR = 44;

type Place = Fix | 'denied' | null;

/** The phone's place for one registration; `denied` when the person refused it. */
async function readPlace(): Promise<Place> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    return permission.granted ? await readFixOnce() : 'denied';
  } catch {
    return null;
  }
}

/**
 * «Өөр хүний ирц» (ADR-0398): pick the colleague who has no phone, the front camera opens, and
 * «Ирсэн» (or «Явсан» when they are in) takes their photo and registers it. HR looks at the photo
 * on the web. The phone must stand at the person's work site and reach the server.
 */
export default function ColleaguePunchScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const colleagues = useAttendanceColleagues();
  const send = usePhotoPunch();
  const [text, setText] = useState('');
  const [person, setPerson] = useState<AttendanceColleague | null>(null);
  const [locating, setLocating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Read from the moment the person is picked, so the press rarely waits for it.
  const place = useRef<Promise<Place> | null>(null);

  const people = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return (colleagues.data ?? []).filter((one) => {
      const about = `${one.fullName} ${one.displayName} ${roleLine(one)}`.toLowerCase();
      return words.every((word) => about.includes(word));
    });
  }, [colleagues.data, text]);

  const kind = nextKind(person?.state ?? null);
  const busy = locating || send.isPending;

  const pick = (one: AttendanceColleague) => {
    setProblem(null);
    place.current = readPlace();
    setPerson(one);
  };

  const onShot = async (shot: Shot) => {
    if (!person || busy) return;
    setProblem(null);
    setLocating(true);
    const fix = await (place.current ?? readPlace());
    setLocating(false);
    if (fix === null || fix === 'denied') {
      // The next press asks the phone again.
      place.current = null;
      setProblem(
        t(
          fix === 'denied'
            ? 'mobile.attendance.locationDenied'
            : 'mobile.attendance.colleague.noFix',
        ),
      );
      return;
    }
    send.mutate(
      { key: Crypto.randomUUID(), userId: person.userId, kind, fix, shot },
      {
        onSuccess: ({ event }) => {
          setPerson(null);
          setText('');
          toast.show({
            message: t(
              event.kind === 'IN'
                ? 'mobile.attendance.colleague.doneIn'
                : 'mobile.attendance.colleague.doneOut',
              { name: person.displayName, time: ubTime(event.at) },
            ),
          });
        },
        onError: (failure) => {
          place.current = null;
          const refused = problemFrom(failure);
          setProblem(
            refused.code === 'ATTENDANCE_NO_SITE'
              ? t('mobile.attendance.colleague.noSite')
              : problemText(refused),
          );
        },
      },
    );
  };

  return (
    <Page edges={['bottom']}>
      <StoreHeader title={t('mobile.attendance.colleague.title')} onBack={() => router.back()} />
      <View style={styles.top}>
        <SearchField
          value={text}
          onChangeText={setText}
          placeholder={t('mobile.attendance.colleague.search')}
          accessibilityLabel={t('mobile.attendance.colleague.search')}
          autoCapitalize="none"
        />
        <Text style={type.secondary}>{t('mobile.attendance.colleague.hint')}</Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={colleagues.isRefetching}
            onRefresh={() => void colleagues.refetch()}
          />
        }
      >
        {colleagues.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : colleagues.error && !colleagues.data ? (
          <ProblemText problem={problemFrom(colleagues.error)} />
        ) : people.length === 0 ? (
          <EmptyState
            icon={<UsersRound size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('mobile.attendance.colleague.empty')}
          />
        ) : (
          <Group inset={spacing.lg + AVATAR + spacing.md}>
            {people.map((one) => (
              <Row
                key={one.userId}
                minHeight={64}
                icon={<ColleagueAvatar photoUrl={one.photoUrl} size={AVATAR} />}
                title={one.displayName}
                subtitle={roleLine(one) || null}
                right={
                  one.state === 'IN' ? (
                    <Pill label={t('mobile.attendance.colleague.stateIn')} tone="ok" />
                  ) : null
                }
                onPress={() => pick(one)}
              />
            ))}
          </Group>
        )}
      </ScrollView>
      <ShotCamera
        visible={person !== null}
        facing="front"
        title={person?.fullName ?? ''}
        hint={t('mobile.attendance.colleague.camera')}
        permissionHint={t('mobile.attendance.colleague.permission')}
        busy={busy}
        problem={problem}
        action={{
          label: t(
            kind === 'IN'
              ? 'mobile.attendance.colleague.actionIn'
              : 'mobile.attendance.colleague.actionOut',
          ),
          sending: t('mobile.attendance.colleague.sending'),
          color: kind === 'IN' ? colors.primary : colors.destructive,
          onFailed: () => setProblem(t('mobile.attendance.colleague.noPhoto')),
        }}
        onShot={(shot) => void onShot(shot)}
        onClose={() => {
          if (!busy) setPerson(null);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  top: {
    paddingHorizontal: PAGE.padding,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  body: { paddingHorizontal: PAGE.padding, paddingBottom: spacing.xl, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
});
