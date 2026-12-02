import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, tabular, TOUCH, type } from '../theme/tokens';
import { Text } from '../ui/text';

/**
 * A stamped photo on the whole screen (owner 2026-12-02: «зургийг дарж томоор нь харах»): black
 * around it, the stamp readable, closed by the cross, the back button or a tap on the picture.
 * iOS also zooms it with two fingers.
 */
export function PhotoViewer({
  uri,
  caption,
  onClose,
}: {
  /** The picture's address; null keeps the viewer shut. */
  uri: string | null;
  caption?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const size = { width: window.width, height: window.height };
  return (
    <Modal
      visible={uri !== null}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.page}>
        <ScrollView
          contentContainerStyle={styles.zoom}
          maximumZoomScale={4}
          minimumZoomScale={1}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.facility.viewer.close')}
            onPress={onClose}
            style={size}
          >
            {uri ? (
              <Image source={{ uri }} style={size} contentFit="contain" cachePolicy="memory-disk" />
            ) : null}
          </Pressable>
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mobile.facility.viewer.close')}
          onPress={onClose}
          hitSlop={8}
          style={[styles.close, { top: insets.top + spacing.sm }]}
        >
          <X size={26} strokeWidth={2.2} color={colors.primaryForeground} />
        </Pressable>
        {caption ? (
          <View style={[styles.caption, { paddingBottom: insets.bottom + spacing.md }]}>
            <Text style={[type.body, tabular, styles.captionText]}>{caption}</Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.foreground },
  zoom: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  close: {
    position: 'absolute',
    right: spacing.md,
    width: TOUCH,
    height: TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  caption: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  captionText: { color: colors.primaryForeground, textAlign: 'center' },
});
