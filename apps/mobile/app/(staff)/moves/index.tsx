import { useRouter } from 'expo-router';
import { Shuffle } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMovesToConfirm } from '../../../src/api/location-moves';
import { problemFrom } from '../../../src/api/problem';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { colors, spacing } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';

/**
 * «Хөдөлгөөн батлах» (ADR-0371): the moves one of my locations has still to confirm. A move is
 * made on the web; here the keeper confirms what left and the seller what arrived.
 */
export default function MovesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const moves = useMovesToConfirm();
  const rows = moves.data ?? [];

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.moves.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl refreshing={moves.isRefetching} onRefresh={() => void moves.refetch()} />
        }
      >
        {moves.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : moves.error ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(moves.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void moves.refetch()}
            />
          </View>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Shuffle size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.moves.empty')}
          />
        ) : (
          <Group inset={ICON_INSET}>
            {rows.map((move) => (
              <Row
                key={move.id}
                icon={
                  <IconTile color={colors.tint.orange}>
                    <Shuffle size={20} strokeWidth={2} color={colors.primaryForeground} />
                  </IconTile>
                }
                title={move.number ?? String(move.id)}
                subtitle={[
                  `${shortDate(ubDate(move.createdAt))} ${ubTime(move.createdAt)}`,
                  move.warehouseNames.join(', '),
                ].join(' · ')}
                minHeight={56}
                right={<Pill label={t('mobile.moves.lines', { n: move.lineCount })} tone="warn" />}
                onPress={() => router.push(`/moves/${move.id}`)}
              />
            ))}
          </Group>
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.lg, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
});
