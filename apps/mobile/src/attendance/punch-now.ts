import * as Location from '../device/location';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HR_LIMITS } from '@tugeel/shared/hr';
import type { MyAttendance } from '../api/attendance';
import { ubTime } from '../dates/dates';
import { useToast } from '../ui/toast';
import { stateWith } from './pending';
import { usePunchAction, usePunchQueue } from './punch-queue';
import { blockerOf, coordinateText, type Fix, nextKind } from './status';

/** How long a press waits for a fresh position before it takes the phone's last one. */
const FIX_WAIT_MS = 20_000;
/** The oldest last-known position a press may use. */
const LAST_KNOWN_MAX_AGE_MS = 5 * 60_000;

function fixOf(position: Location.LocationObject): Fix {
  const accuracy = position.coords.accuracy;
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracyM:
      typeof accuracy === 'number' && Number.isFinite(accuracy) ? Math.round(accuracy) : null,
  };
}

/**
 * The phone's place for one press: a fresh fix within 20 s, else the last one the phone knows from
 * the past five minutes, else null. Inside a building a precise fix may never come (2026-12-18),
 * and the press must not hang on it.
 */
export async function readFixOnce(): Promise<Fix | null> {
  try {
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), FIX_WAIT_MS)),
    ]);
    if (fresh) return fixOf(fresh);
  } catch {
    // No fresh position: try the last one below.
  }
  try {
    const last = await Location.getLastKnownPositionAsync({ maxAge: LAST_KNOWN_MAX_AGE_MS });
    return last ? fixOf(last) : null;
  } catch {
    return null;
  }
}

/** Without the work sites (never read while online) only the fix's looseness is checked here. */
export function looseFix(fix: Fix): boolean {
  return fix.accuracyM !== null && fix.accuracyM > HR_LIMITS.maxAccuracyM;
}

/**
 * «Нүүр»'s punch (owner 2026-11-16): one press reads the phone's place once and sends «ирсэн» or
 * «явсан», whichever comes next. Whatever stands in the way — no permission, the location off, a
 * loose fix, outside the site, the server's refusal — opens «Ирц», which says why and waits there.
 * Without a connection the punch is kept on the phone and sent once the server answers (ADR-0366);
 * that holds even when the phone never kept a copy of the day (`offline` with no `data`,
 * 2026-12-18): the server checks the site when the punch arrives.
 */
export function usePunchNow(
  data: MyAttendance | undefined,
  offline = false,
): {
  kind: 'IN' | 'OUT';
  busy: boolean;
  press: () => void;
} {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { press } = usePunchAction();
  const { pending } = usePunchQueue();
  const [busy, setBusy] = useState(false);
  const kind = nextKind(data?.state ?? stateWith(null, pending));

  const run = async () => {
    if (!data && !offline) return;
    setBusy(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw new Error('no permission');
      const fix = await readFixOnce();
      if (!fix) throw new Error('no fix');
      if (data ? blockerOf(fix, data.sites) !== null : looseFix(fix)) throw new Error('blocked');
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
