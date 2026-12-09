import { useVideoPlayer, VideoView } from 'expo-video';
import { X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, tabular, TOUCH, type } from '../theme/tokens';
import { Text } from '../ui/text';

/** The player itself: mounted only while the viewer is open, so a closed one holds no stream. */
function Player({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (created) => {
    created.play();
  });
  return (
    <VideoView
      player={player}
      style={styles.video}
      contentFit="contain"
      nativeControls
      fullscreenOptions={{ enable: false }}
    />
  );
}

/**
 * A counter video on the whole screen (ADR-0312): black around it, the player's own controls to
 * pause and seek, closed by the cross or the back button. The caption says when and whose it is,
 * since nothing is stamped on a video.
 */
export function VideoViewer({
  uri,
  caption,
  onClose,
}: {
  /** The video's address; null keeps the viewer shut. */
  uri: string | null;
  caption?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={uri !== null}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.page, { paddingTop: insets.top + TOUCH + spacing.sm }]}>
        {uri ? <Player uri={uri} /> : null}
        {caption ? (
          <View style={[styles.caption, { paddingBottom: insets.bottom + spacing.md }]}>
            <Text style={[type.body, tabular, styles.captionText]}>{caption}</Text>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('mobile.facility.viewer.close')}
          onPress={onClose}
          hitSlop={8}
          style={[styles.close, { top: insets.top + spacing.sm }]}
        >
          <X size={26} strokeWidth={2.2} color={colors.primaryForeground} />
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.foreground },
  video: { flex: 1, alignSelf: 'stretch' },
  close: {
    position: 'absolute',
    right: spacing.md,
    width: TOUCH,
    height: TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  caption: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  captionText: { color: colors.primaryForeground, textAlign: 'center' },
});
