import { FACILITY_VIDEO } from '@tugeel/shared';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { Camera, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { EmptyState } from '../ui/kit';
import { Page } from '../ui/layout';
import { StoreHeader } from '../ui/store-header';
import { Text } from '../ui/text';
import { styles } from './video-camera-styles';
import { clock } from './video-rules';

/**
 * The counter video's camera (ADR-0312): one press starts a recording with its sound (silent when
 * the person refused the microphone), 480p at a low bitrate so a minute weighs about 5 MB; it may
 * be stopped after a few seconds and stops by itself at `FACILITY_VIDEO.maxSeconds`. The phone's
 * own encoder compresses while it records. Only what the lens sees now goes up: there is no way to
 * pick a video from the phone.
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
  /** The recording's local address and the phone's clock when it began. */
  onVideo: (video: { uri: string; shotAt: string }) => void;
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

  // The microphone is asked once, after the camera; a refusal only makes the videos silent.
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
    const shotAt = new Date().toISOString();
    setSeconds(0);
    try {
      const video = await camera.current?.recordAsync({ maxDuration: FACILITY_VIDEO.maxSeconds });
      if (video?.uri) onVideo({ uri: video.uri, shotAt });
    } catch {
      // A recording that failed is simply not there; the person presses again.
    } finally {
      setSeconds(null);
    }
  };

  const mayStop = seconds !== null && seconds >= FACILITY_VIDEO.minSeconds;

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
              hint={t('mobile.facility.shelf.cameraHint')}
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
              videoBitrate={FACILITY_VIDEO.videoBitrate}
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
                recording ? t('mobile.facility.shelf.stopRec') : t('mobile.facility.shelf.startRec')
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
