import {
  AudioQuality,
  IOSOutputFormat,
  type RecordingOptions,
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { type AppProblem, problemFrom } from '../api/problem';
import { type VoiceAnswer, type VoiceRequest, useVoiceApi } from '../api/voice';
import { type VadState, nextVad, startVad } from './vad';

// Voice picking's loop (ADR-0380): listen until the picker stops speaking, send the clip with what
// the screen shows, let the screen apply the answer, speak its reply, listen again. The microphone
// is off while the phone speaks, so it never hears itself.

export type VoicePhase = 'off' | 'listening' | 'hearing' | 'thinking' | 'speaking';

/** What the screen shows, sent with each clip. */
export type VoiceScreen = Omit<VoiceRequest, 'audio' | 'mimeType' | 'speak'>;

export interface VoiceLoopOptions {
  /** Read at each clip, so it is always the screen as it is now. */
  screen: () => VoiceScreen;
  /**
   * Applies an answer; returns the sentence to speak (null for silence) and whether to keep
   * listening afterwards.
   */
  onAnswer: (answer: VoiceAnswer) => { say: string | null; keepListening: boolean };
}

/** A short mono AAC clip: about 4 KB a second. */
const RECORDING: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 32_000,
  isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.LOW,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: { mimeType: 'audio/webm', bitsPerSecond: 32_000 },
};
const MIME = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
const METER_MS = 120;

export function useVoiceLoop({ screen, onAnswer }: VoiceLoopOptions) {
  const api = useVoiceApi();
  const recorder = useAudioRecorder(RECORDING);
  const state = useAudioRecorderState(recorder, METER_MS);
  const [phase, setPhase] = useState<VoicePhase>('off');
  const [heard, setHeard] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const on = useRef(false);
  const vad = useRef<VadState | null>(null);
  const busy = useRef(false);
  const latest = useRef({ screen, onAnswer });
  latest.current = { screen, onAnswer };

  const listen = useCallback(async () => {
    if (!on.current) return;
    try {
      await recorder.prepareToRecordAsync();
      recorder.record();
      vad.current = startVad(Date.now());
      setPhase('listening');
    } catch (error) {
      setProblem(problemFrom(error));
      on.current = false;
      setPhase('off');
    }
  }, [recorder]);

  const play = useCallback(async (audio: string): Promise<void> => {
    const uri = Platform.OS === 'web' ? `data:audio/mpeg;base64,${audio}` : writeCache(audio);
    const player = createAudioPlayer({ uri });
    await new Promise<void>((resolve) => {
      const done = () => {
        subscription.remove();
        clearTimeout(timer);
        resolve();
      };
      const subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) done();
      });
      // A clip that never reports its end does not stop the loop.
      const timer = setTimeout(done, 15_000);
      player.play();
    });
    player.remove();
  }, []);

  /** Speaks a sentence (no microphone meanwhile), then listens again while the loop is on. */
  const say = useCallback(
    async (text: string | null) => {
      setSaid(text);
      if (text) {
        setPhase('speaking');
        try {
          const audio = await api.speak(text);
          if (audio && on.current) await play(audio);
        } catch {
          // No voice: the words stay on the screen.
        }
      }
      if (on.current) await listen();
    },
    [api, listen, play],
  );

  const finish = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    vad.current = null;
    try {
      await recorder.stop();
      if (!on.current) return;
      const uri = recorder.uri;
      if (!uri) {
        await listen();
        return;
      }
      setPhase('thinking');
      const audio = await readBase64(uri);
      const answer = await api.understand({
        ...latest.current.screen(),
        audio,
        mimeType: MIME,
        speak: false,
      });
      setHeard(answer.heard);
      setProblem(null);
      const next = latest.current.onAnswer(answer);
      if (!next.keepListening) on.current = false;
      await say(next.say);
      if (!on.current) setPhase('off');
    } catch (error) {
      setProblem(problemFrom(error));
      if (on.current) await listen();
    } finally {
      busy.current = false;
    }
  }, [api, listen, recorder, say]);

  // The end of speech: a quiet spell after a loud one (the level comes every METER_MS).
  useEffect(() => {
    if (!vad.current || !state.isRecording) return;
    const step = nextVad(vad.current, state.metering, Date.now());
    vad.current = step.state;
    if (step.state.speaking && phase === 'listening') setPhase('hearing');
    if (step.action === 'finish') void finish();
    if (step.action === 'restart') {
      vad.current = null;
      void recorder.stop().then(() => listen());
    }
  }, [state.metering, state.durationMillis, state.isRecording, finish, listen, phase, recorder]);

  const start = useCallback(
    async (greeting?: string | null) => {
      if (on.current) return;
      setProblem(null);
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setProblem({ code: 'MIC_DENIED', status: 0 });
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      on.current = true;
      await say(greeting ?? null);
    },
    [say],
  );

  const stop = useCallback(async () => {
    on.current = false;
    vad.current = null;
    setPhase('off');
    if (recorder.isRecording) await recorder.stop().catch(() => undefined);
    await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
  }, [recorder]);

  /** The big button while listening: «I have said it», for a phone that reports no level. */
  const sendNow = useCallback(() => {
    if (on.current && recorder.isRecording) void finish();
  }, [finish, recorder]);

  useEffect(
    () => () => {
      on.current = false;
    },
    [],
  );

  return { phase, heard, said, problem, start, stop, sendNow, say };
}

function writeCache(audio: string): string {
  const file = new File(Paths.cache, 'voice-reply.mp3');
  if (file.exists) file.delete();
  file.create();
  file.write(audio, { encoding: 'base64' });
  return file.uri;
}

async function readBase64(uri: string): Promise<string> {
  if (Platform.OS !== 'web') return new File(uri).base64();
  const blob = await (await fetch(uri)).blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read failed'));
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(blob);
  });
}
