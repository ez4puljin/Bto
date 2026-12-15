import * as Location from '../device/location';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MyAttendance } from '../api/attendance';
import { ubTime } from '../dates/dates';
import { useToast } from '../ui/toast';
import { usePunchAction } from './punch-queue';
import { blockerOf, coordinateText, type Fix, nextKind } from './status';

/**
 * «Нүүр»'s punch (owner 2026-11-16): one press reads the phone's place once and sends «ирсэн» or
 * «явсан», whichever comes next. Whatever stands in the way — no permission, the location off, a
 * loose fix, outside the site, the server's refusal — opens «Ирц», which says why and waits there.
 * Without a connection the punch is kept on the phone and sent once the server answers (ADR-0366).
 */
export function usePunchNow(data: MyAttendance | undefined): {
  kind: 'IN' | 'OUT';
  busy: boolean;
  press: () => void;
} {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { press } = usePunchAction();
  const [busy, setBusy] = useState(false);
  const kind = nextKind(data?.state ?? null);

  const run = async () => {
    if (!data) return;
    setBusy(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw new Error('no permission');
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      const accuracy = position.coords.accuracy;
      const fix: Fix = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracyM:
          typeof accuracy === 'number' && Number.isFinite(accuracy) ? Math.round(accuracy) : null,
      };
      if (blockerOf(fix, data.sites) !== null) throw new Error('blocked');
      const result = await press(kind, {
        lat: coordinateText(fix.lat),
        lng: coordinateText(fix.lng),
        accuracyM: fix.accuracyM,
      });
      // Kept on the phone without the server (ADR-0366): it goes by itself once it can.
      toast.show({
        message: result.kept
          ? t(
              kind === 'IN'
                ? 'mobile.attendance.offline.keptIn'
                : 'mobile.attendance.offline.keptOut',
            )
          : t(
              result.event.kind === 'IN'
                ? 'mobile.attendance.punchedIn'
                : 'mobile.attendance.punchedOut',
              { time: ubTime(result.event.at) },
            ),
      });
    } catch {
      router.push('/attendance');
    } finally {
      setBusy(false);
    }
  };

  return { kind, busy, press: () => void run() };
}
