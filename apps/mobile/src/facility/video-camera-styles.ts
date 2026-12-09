import { StyleSheet } from 'react-native';
import { colors, radii, spacing } from '../theme/tokens';

// The counter video camera's look, shared by the phone's camera view and the browser's stream.

const SHUTTER = 76;

export const styles = StyleSheet.create({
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
