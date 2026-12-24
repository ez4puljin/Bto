import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { Camera, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radii, spacing, type } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { EmptyState } from '../ui/kit';
import { Page } from '../ui/layout';
import { StoreHeader } from '../ui/store-header';
import { Text } from '../ui/text';

export interface Shot {
  uri: string;
  width: number;
  height: number;
  /** The phone's clock at the shutter; the server stamps its own. */
  shotAt: string;
}

/**
 * The cleaning photo's camera (ADR-0271): the app's own camera view, one press, one photo. There is
 * no way here to pick a picture from the phone's gallery: only what the lens sees now goes up.
 * `busy` covers the view while the photo is sent; the caller closes it when the server took it.
 */
export function ShotCamera({
  visible,
  title,
  hint,
  busy,
  facing = 'back',
  permissionHint,
  action,
  problem,
  onShot,
  onClose,
}: {
  visible: boolean;
  /** What the photo is of, shown on top («Шал угаалт»). */
  title: string;
  /** What to photograph; the cleaning hint when left out. */
  hint?: string;
  busy: boolean;
  /** The front lens looks at the person beside the phone (ADR-0398). */
  facing?: 'back' | 'front';
  /** Why the camera is asked for; the cleaning wording when left out. */
  permissionHint?: string;
  /** A named button in place of the round shutter: the press takes the photo and sends it. */
  action?: { label: string; sending: string; color: string; onFailed: () => void };
  /** What went wrong with the last press, shown over the picture (a toast stays under it). */
  problem?: string | null;
  onShot: (shot: Shot) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [shooting, setShooting] = useState(false);

  const shoot = async () => {
    if (shooting || busy) return;
    setShooting(true);
    try {
      // The quality is the phone's first JPEG; the app scales it down before it goes up.
      const photo = await camera.current?.takePictureAsync({ quality: 0.6, skipProcessing: false });
      if (photo?.uri) {
        onShot({
          uri: photo.uri,
          width: photo.width,
          height: photo.height,
          shotAt: new Date().toISOString(),
        });
      } else action?.onFailed();
    } catch {
      // A photo that failed is simply not there; the person presses again.
      action?.onFailed();
    } finally {
      setShooting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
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
              hint={permissionHint ?? t('mobile.facility.camera.permissionHint')}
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
            <CameraView ref={camera} style={StyleSheet.absoluteFill} facing={facing} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            onPress={onClose}
            hitSlop={spacing.xs}
            style={[styles.close, { top: insets.top + spacing.md }]}
          >
            <X size={20} strokeWidth={2.6} color={colors.foreground} />
          </Pressable>
          <View style={[styles.hint, { top: insets.top + spacing.md }]}>
            <Text style={[type.heading, styles.hintText]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[type.secondary, styles.hintText]}>
              {hint ?? t('mobile.facility.camera.hint')}
            </Text>
          </View>
          <View
            style={[
              styles.bar,
              { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
            ]}
          >
            {problem ? (
              <View accessibilityRole="alert" style={styles.problem}>
                <Text style={[type.body, styles.problemText]}>{problem}</Text>
              </View>
            ) : null}
            {action ? (
              <PillButton
                title={action.label}
                icon={<Camera size={22} strokeWidth={2.2} color={colors.primaryForeground} />}
                height={60}
                disabled={shooting || busy}
                onPress={() => void shoot()}
                style={[styles.action, { backgroundColor: action.color }]}
              />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('mobile.facility.camera.shoot')}
                accessibilityState={{ disabled: shooting || busy, busy: shooting || busy }}
                disabled={shooting || busy}
                onPress={() => void shoot()}
                style={({ pressed }) => [
                  styles.shutter,
                  (pressed || shooting || busy) && styles.shutterDown,
                ]}
              >
                <View style={styles.shutterCore} />
              </Pressable>
            )}
          </View>
          {busy ? (
            <View style={styles.sending}>
              <ActivityIndicator color={colors.primaryForeground} size="large" />
              <Text style={[type.heading, styles.sendingText]}>
                {action?.sending ?? t('mobile.facility.camera.sending')}
              </Text>
            </View>
          ) : null}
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
  sendingText: { color: colors.primaryForeground },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingTop: spacing.lg,
  },
  problem: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.lg,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.field,
    backgroundColor: colors.card,
  },
  problemText: { color: colors.destructive, textAlign: 'center' },
  action: { alignSelf: 'stretch', marginHorizontal: spacing.lg },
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
  shutterCore: {
    width: SHUTTER - 16,
    height: SHUTTER - 16,
    borderRadius: (SHUTTER - 16) / 2,
    backgroundColor: colors.primaryForeground,
  },
  sending: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.popupBackdrop,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
});
