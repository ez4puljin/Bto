import { FACILITY_VIDEO } from '@tugeel/shared';
import { X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { Text } from '../ui/text';
import { styles } from './video-camera-styles';
import { clock } from './video-rules';

const MP4 = 'video/mp4';

/** Whether this browser records MP4 (an iPhone's Safari since iOS 14.3, a current Chrome). */
function recordsMp4(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    MediaRecorder.isTypeSupported(MP4)
  );
}

/**
 * The counter video's camera in the browser (the iPhones' staff app, ADR-0301, ADR-0312): the
 * page's own camera stream asked at 480p, recorded by the browser as MP4 at the same low bitrate
 * as the Android app, stopped by the person or at `FACILITY_VIDEO.maxSeconds`. Only the live
 * stream goes up: there is no file picker here.
 */
export function VideoCamera({
  visible,
  title,
  hint,
  onVideo,
  onClose,
}: {
  visible: boolean;
  title: string;
  hint: string;
  onVideo: (video: { uri: string; shotAt: string }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const preview = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<'unsupported' | 'camera' | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const recording = seconds !== null;

  useEffect(() => {
    if (!visible) return;
    if (!recordsMp4()) {
      setFailed('unsupported');
      return;
    }
    let shut = false;
    setFailed(null);
    const open = async () => {
      const video = {
        facingMode: { ideal: 'environment' },
        // A phone held upright gives the short side as the width; either way the short side is 480.
        width: { ideal: FACILITY_VIDEO.width },
        height: { ideal: FACILITY_VIDEO.height },
        frameRate: { ideal: 30, max: 30 },
      };
      let media: MediaStream;
      try {
        media = await navigator.mediaDevices.getUserMedia({ video, audio: true });
      } catch {
        // The microphone refused or missing: a silent video, like the Android app.
        media = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      }
      if (shut) {
        for (const track of media.getTracks()) track.stop();
        return;
      }
      stream.current = media;
      if (preview.current) {
        preview.current.srcObject = media;
        await preview.current.play().catch(() => undefined);
      }
      setReady(true);
    };
    open().catch(() => {
      if (!shut) setFailed('camera');
    });
    return () => {
      shut = true;
      const live = recorder.current;
      recorder.current = null;
      if (live && live.state !== 'inactive') {
        // Closed while recording: the recording is dropped, not sent.
        live.ondataavailable = null;
        live.onstop = null;
        live.stop();
      }
      for (const track of stream.current?.getTracks() ?? []) track.stop();
      stream.current = null;
      setReady(false);
      setSeconds(null);
    };
  }, [visible]);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setSeconds((now) => (now === null ? null : now + 1)), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  const stop = () => {
    const live = recorder.current;
    if (live && live.state !== 'inactive') live.stop();
  };

  // The recording stops by itself at its longest.
  useEffect(() => {
    if (seconds !== null && seconds >= FACILITY_VIDEO.maxSeconds) stop();
  }, [seconds]);

  const record = () => {
    const media = stream.current;
    if (recording || !ready || !media) return;
    const shotAt = new Date().toISOString();
    const chunks: Blob[] = [];
    const live = new MediaRecorder(media, {
      mimeType: MP4,
      videoBitsPerSecond: FACILITY_VIDEO.videoBitrate,
      audioBitsPerSecond: FACILITY_VIDEO.audioBitrate,
    });
    live.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    live.onstop = () => {
      recorder.current = null;
      setSeconds(null);
      const blob = new Blob(chunks, { type: MP4 });
      if (blob.size > 0) onVideo({ uri: URL.createObjectURL(blob), shotAt });
    };
    live.onerror = () => {
      recorder.current = null;
      setSeconds(null);
    };
    recorder.current = live;
    live.start();
    setSeconds(0);
  };

  const mayStop = seconds !== null && seconds >= FACILITY_VIDEO.minSeconds;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={recording ? undefined : onClose}>
      <View style={styles.root}>
        {failed ? (
          <View style={styles.ask}>
            <Text style={[type.body, styles.clock]}>
              {t(
                failed === 'unsupported'
                  ? 'mobile.facility.shelf.unsupported'
                  : 'mobile.facility.shelf.cameraFailed',
              )}
            </Text>
            <PillButton title={t('common.close')} variant="white" onPress={onClose} />
          </View>
        ) : (
          <>
            <video
              ref={preview}
              muted
              playsInline
              autoPlay
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
            {recording ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                onPress={onClose}
                hitSlop={spacing.xs}
                style={[styles.close, { top: insets.top + spacing.md }]}
              >
                <X size={20} strokeWidth={2.6} color={colors.foreground} />
              </Pressable>
            )}
            <View style={[styles.hint, { top: insets.top + spacing.md }]}>
              <Text style={[type.heading, styles.hintText]} numberOfLines={1}>
                {title}
              </Text>
              <Text style={[type.secondary, styles.hintText]}>
                {recording
                  ? t('mobile.facility.shelf.recording', {
                      time: clock(seconds),
                      max: clock(FACILITY_VIDEO.maxSeconds),
                    })
                  : hint}
              </Text>
            </View>
            <View
              style={[
                styles.bar,
                { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
              ]}
            >
              {recording ? (
                <Text style={[type.heading, tabular, styles.clock]}>{clock(seconds)}</Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  recording
                    ? t('mobile.facility.shelf.stopRec')
                    : t('mobile.facility.shelf.startRec')
                }
                accessibilityState={{ disabled: recording ? !mayStop : !ready }}
                disabled={recording ? !mayStop : !ready}
                onPress={() => (recording ? stop() : record())}
                style={({ pressed }) => [
                  styles.shutter,
                  (pressed || (recording ? !mayStop : !ready)) && styles.shutterDown,
                ]}
              >
                <View style={recording ? styles.stopCore : styles.recordCore} />
              </Pressable>
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}
