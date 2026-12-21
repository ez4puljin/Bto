// When the picker has finished a command (ADR-0380), from the microphone's level in dBFS as the
// recorder reports it every ~120 ms: speech is a level clearly above the room's own noise; a
// command ends after a quiet spell once speech was heard. Pure, so it is tested without a phone.

export interface VadState {
  startedAt: number;
  /** The room's level, following the quiet moments. */
  noise: number;
  speaking: boolean;
  speechAt: number | null;
  lastLoudAt: number | null;
}

export type VadAction = 'none' | 'finish' | 'restart';

/** dB above the room's noise that counts as a voice; never below the floor. */
const OVER_NOISE_DB = 12;
const SPEECH_FLOOR_DB = -50;
/** A quiet spell this long after speech ends the command. */
const END_SILENCE_MS = 900;
/** A command longer than this is sent as it is. */
const MAX_SPEECH_MS = 12_000;
/** Nothing said for this long: the clip is thrown away and recording starts afresh (small files). */
const IDLE_RESTART_MS = 20_000;
const START_NOISE_DB = -60;
/** The first moments only learn the room's level (the phone has just stopped speaking). */
const CALIBRATE_MS = 400;

export function startVad(now: number): VadState {
  return {
    startedAt: now,
    noise: START_NOISE_DB,
    speaking: false,
    speechAt: null,
    lastLoudAt: null,
  };
}

export function nextVad(
  state: VadState,
  level: number | undefined,
  now: number,
): { state: VadState; action: VadAction } {
  // A phone that reports no level: the picker taps to send; only the idle restart is skipped too.
  if (level === undefined || !Number.isFinite(level)) return { state, action: 'none' };
  if (now - state.startedAt < CALIBRATE_MS) {
    const noise = state.noise === START_NOISE_DB ? level : (state.noise + level) / 2;
    return { state: { ...state, noise }, action: 'none' };
  }
  const threshold = Math.max(state.noise + OVER_NOISE_DB, SPEECH_FLOOR_DB);
  const loud = level > threshold;
  // The room's level follows quiet moments quickly and loud ones slowly (a machine starting up).
  const noise = loud ? state.noise * 0.99 + level * 0.01 : state.noise * 0.8 + level * 0.2;
  let next: VadState = { ...state, noise };
  if (loud) {
    next = {
      ...next,
      speaking: true,
      speechAt: state.speechAt ?? now,
      lastLoudAt: now,
    };
  }
  if (next.speaking && next.lastLoudAt !== null && now - next.lastLoudAt >= END_SILENCE_MS) {
    return { state: next, action: 'finish' };
  }
  if (next.speechAt !== null && now - next.speechAt >= MAX_SPEECH_MS) {
    return { state: next, action: 'finish' };
  }
  if (!next.speaking && now - state.startedAt >= IDLE_RESTART_MS) {
    return { state: next, action: 'restart' };
  }
  return { state: next, action: 'none' };
}
