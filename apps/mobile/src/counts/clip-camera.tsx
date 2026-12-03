import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { Camera, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radii, spacing, tabular, type } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { EmptyState } from '../ui/kit';
import { Page } from '../ui/layout';
import { StoreHeader } from '../ui/store-header';
import { Text } from '../ui/text';
import { CLIP } from './rules';

/**
 * The count's clip camera (ADR-0282): one press starts a recording, with its sound, of the product
 * being counted (silent when the person refused the microphone), 480p at a low bitrate so a clip is well under a megabyte; it may be stopped after
 * `CLIP.minSeconds` and stops by itself at `CLIP.maxSeconds`. Only what the lens sees now goes up:
 * there is no way to pick a video from the phone.
 */
export function ClipCamera({
  visible,
  title,
  onClip,
  onClose,
}: {
  visible: boolean;
  /** The product filmed, shown on top. */
  title: string;
  onClip: (uri: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [microphone, requestMicrophone] = useMicrophonePermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [seconds, setSeconds] = useState<number | null>(null);
  const recording = seconds !== null;

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setSeconds((now) => (now === null ? null : now + 1)), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if (!visible) {
      setSeconds(null);
      setReady(false);
    }
  }, [visible]);

  // The microphone is asked once, after the camera; a refusal only makes the clips silent.
  const askMicrophone =
    visible &&
    permission?.granted === true &&
    microphone?.granted === false &&
    microphone.canAskAgain;
  useEffect(() => {
    if (askMicrophone) void requestMicrophone();
  }, [askMicrophone, requestMicrophone]);

  const record = async () => {
    if (recording || !ready) return;
    setSeconds(0);
    try {
      const video = await camera.current?.recordAsync({ maxDuration: CLIP.maxSeconds });
      if (video?.uri) onClip(video.uri);
    } catch {
      // A recording that failed is simply not there; the person presses again.
    } finally {
      setSeconds(null);
    }
  };

  const mayStop = seconds !== null && seconds >= CLIP.minSeconds;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={recording ? undefined : onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      {!permission ? (
        <Page />
      ) : !permission.granted ? (
        <Page edges={['bottom']}>
          <StatusBar style="light" />
          <StoreHeader title={title} onBack={onClose} right={null} />
          <View style={styles.ask}>
            <EmptyState
              icon={<Camera size={48} strokeWidth={1.5} color={colors.input} />}
              title={t('mobile.scan.permission')}
              hint={t('mobile.counts.clip.permissionHint')}
            />
            {permission.canAskAgain ? (
              <PillButton title={t('mobile.scan.allow')} onPress={() => void requestPermission()} />
            ) : (
              <PillButton
                title={t('mobile.scan.openSettings')}
                onPress={() => void Linking.openSettings()}
              />
            )}
            <PillButton title={t('common.close')} variant="white" onPress={onClose} />
          </View>
        </Page>
      ) : (
        <View style={styles.root}>
          <StatusBar style="light" />
          {visible ? (
            <CameraView
              ref={camera}
              style={StyleSheet.absoluteFill}
              facing="back"
              mode="video"
              mute={microphone?.granted !== true}
              videoQuality="480p"
              videoBitrate={CLIP.bitrate}
              onCameraReady={() => setReady(true)}
            />
          ) : null}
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
                ? t('mobile.counts.clip.recording', { n: seconds, max: CLIP.maxSeconds })
                : t('mobile.counts.clip.hint', { min: CLIP.minSeconds, max: CLIP.maxSeconds })}
            </Text>
          </View>
          <View
            style={[
              styles.bar,
              { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
            ]}
          >
            {recording ? (
              <Text style={[type.heading, tabular, styles.clock]}>
                {t('mobile.counts.clip.clock', { n: seconds })}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                recording ? t('mobile.counts.clip.stop') : t('mobile.counts.clip.start')
              }
              accessibilityState={{ disabled: recording ? !mayStop : !ready }}
              disabled={recording ? !mayStop : !ready}
              onPress={() => (recording ? camera.current?.stopRecording() : void record())}
              style={({ pressed }) => [
                styles.shutter,
                (pressed || (recording ? !mayStop : !ready)) && styles.shutterDown,
              ]}
            >
              <View style={recording ? styles.stopCore : styles.recordCore} />
            </Pressable>
          </View>
        </View>
      )}
    </Modal>
  );
}

const SHUTTER = 76;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.foreground },
  ask: { flex: 1, justifyContent: 'center', padding: spacing.lg, gap: spacing.md },
  close: {
    position: 'absolute',
    right: spacing.lg,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.floatingFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg + 36 + spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.field,
    backgroundColor: colors.floatingFill,
  },
  hintText: { color: colors.foreground },
  clock: { color: colors.primaryForeground },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingTop: spacing.lg,
    gap: spacing.md,
  },
  shutter: {
    width: SHUTTER,
    height: SHUTTER,
    borderRadius: SHUTTER / 2,
    borderWidth: 4,
    borderColor: colors.primaryForeground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterDown: { opacity: 0.5 },
  recordCore: {
    width: SHUTTER - 16,
    height: SHUTTER - 16,
    borderRadius: (SHUTTER - 16) / 2,
    backgroundColor: colors.destructive,
  },
  stopCore: {
    width: SHUTTER / 2.5,
    height: SHUTTER / 2.5,
    borderRadius: 6,
    backgroundColor: colors.destructive,
  },
});
