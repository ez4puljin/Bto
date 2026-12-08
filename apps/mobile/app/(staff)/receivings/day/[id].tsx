import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronRight, PackageOpen, Plus } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native';
import { problemFrom } from '../../../../src/api/problem';
import { useReceivingDay } from '../../../../src/api/store-receivings';
import { formatMnt } from '../../../../src/format/format';
import { colors, radii, spacing, tabular, type } from '../../../../src/theme/tokens';
import { PillButton } from '../../../../src/ui/controls';
import { Separator } from '../../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../../src/ui/kit';
import { Page } from '../../../../src/ui/layout';
import { FooterBar, Pill } from '../../../../src/ui/staff-kit';
import { StoreHeader } from '../../../../src/ui/store-header';
import { Text } from '../../../../src/ui/text';

/**
 * One open day's receiving (ADR-0307): its suppliers with what the sellers entered so far; a seller
 * opens a supplier to scan its goods, or picks another supplier with «Нийлүүлэгч сонгох». The floor
 * organizer matches each supplier on the web or here.
 */
export default function ReceivingDayScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const day = useReceivingDay(Number.isFinite(id) ? id : null);
  const data = day.data;
  const suppliers = (data?.suppliers ?? []).filter((row) => row.status !== 'CANCELLED');

  return (
    <Page edges={[]}>
      <StoreHeader
        title={data ? data.businessDate : t('mobile.receivings.title')}
        subtitle={data ? [data.warehouseName, data.note].filter(Boolean).join(' · ') : null}
        onBack={() => router.back()}
      />
      <FlatList
        data={suppliers}
        keyExtractor={(row) => String(row.receivingId)}
        style={styles.fill}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={day.isRefetching} onRefresh={() => void day.refetch()} />
        }
        renderItem={({ item, index }) => (
          <View
            style={[
              styles.cell,
              index === 0 && styles.firstCell,
              index === suppliers.length - 1 && styles.lastCell,
            ]}
          >
            {index > 0 ? <Separator /> : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(`/receivings/${item.receivingId}`)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <View style={styles.grow}>
                <View style={styles.rowTop}>
                  <Text style={[type.rowStrong, styles.grow]} numberOfLines={1}>
                    {item.supplierName}
                  </Text>
                  <Pill
                    label={t(`pos.receivingDays.supplierStatuses.${item.status}`)}
                    tone={item.status === 'APPROVED' ? 'ok' : 'warn'}
                  />
                </View>
                <Text style={[type.secondary, tabular]} numberOfLines={1}>
                  {[
                    t('mobile.receivings.lineCount', { n: item.lineCount }),
                    `${formatMnt(item.totalAmount)}₮`,
                  ].join(' · ')}
                </Text>
                {item.enteredByNames.length > 0 ? (
                  <Text style={type.secondary} numberOfLines={1}>
                    {item.enteredByNames.join(', ')}
                  </Text>
                ) : null}
              </View>
              <ChevronRight size={18} strokeWidth={2.4} color={colors.input} />
            </Pressable>
          </View>
        )}
        ListEmptyComponent={
          day.isLoading ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : day.error ? (
            <ProblemText problem={problemFrom(day.error)} />
          ) : (
            <EmptyState
              icon={<PackageOpen size={44} strokeWidth={1.5} color={colors.input} />}
              title={t('pos.receivingDays.noSuppliers')}
              hint={t('mobile.receivings.dayEmptyHint')}
            />
          )
        }
      />
      {data?.status === 'OPEN' ? (
        <FooterBar>
          <PillButton
            title={t('mobile.receivings.chooseSupplier')}
            icon={<Plus size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
            style={styles.fill}
            onPress={() => router.push(`/receivings/new?day=${id}`)}
          />
        </FooterBar>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: spacing.xs },
  list: { padding: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  firstCell: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  lastCell: { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
});
