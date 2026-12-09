import { useRouter } from 'expo-router';
import { ChevronRight, Plus, Repeat } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  type Conversion,
  type ConversionStatus,
  useConversions,
} from '../../../src/api/conversions';
import { problemFrom } from '../../../src/api/problem';
import { CONVERSION_TONE } from '../../../src/conversions/tones';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton, Segmented } from '../../../src/ui/controls';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Card, FooterBar, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * «Хөрвүүлэлт» (ADR-0309) on the phone: the hall's orders to the warehouse by state, each opening
 * its conversions; «Шинэ захиалга» sends a new one onto the board.
 */
export default function ConversionsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const [status, setStatus] = useState<ConversionStatus>('OPEN');
  const list = useConversions(status);
  const rows = list.data?.data ?? [];
  return (
    <Page edges={[]}>
      <StoreHeader title={t('pos.conversions.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />
        }
      >
        <Segmented<ConversionStatus>
          label={t('pos.conversions.fields.status')}
          options={(['OPEN', 'POSTED', 'CANCELLED'] as const).map((value) => ({
            value,
            label: t(`pos.conversions.statuses.${value}`),
          }))}
          value={status}
          onChange={setStatus}
        />
        {list.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : list.error ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(list.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void list.refetch()}
            />
          </View>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Repeat size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('pos.conversions.empty')}
            hint={t('pos.conversions.emptyHint')}
          />
        ) : (
          rows.map((row) => (
            <ConversionCard
              key={row.id}
              row={row}
              onPress={() => router.push(`/conversions/${row.id}`)}
            />
          ))
        )}
      </ScrollView>
      <FooterBar>
        <PillButton
          title={t('pos.conversions.new')}
          icon={<Plus size={18} strokeWidth={2.4} color={colors.primaryForeground} />}
          style={styles.grow}
          onPress={() => router.push('/conversions/new')}
        />
      </FooterBar>
    </Page>
  );
}

function ConversionCard({ row, onPress }: { row: Conversion; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Card onPress={onPress} style={styles.card}>
      <View style={styles.grow}>
        <View style={styles.top}>
          <Text style={[type.rowStrong, styles.grow]} numberOfLines={1}>
            {[row.number ?? `#${row.id}`, row.warehouseName].join(' · ')}
          </Text>
          <Pill
            label={t(`pos.conversions.statuses.${row.status}`)}
            tone={CONVERSION_TONE[row.status]}
          />
        </View>
        <Text style={[type.secondary, tabular]} numberOfLines={1}>
          {[row.orderNumber, row.stageName].filter(Boolean).join(' · ')}
        </Text>
        <Text style={[type.secondary, tabular]} numberOfLines={1}>
          {[
            `${shortDate(ubDate(row.createdAt))} ${ubTime(row.createdAt)}`,
            row.createdByName,
            t('mobile.conversions.converted', {
              done: row.convertedCount,
              total: row.productCount,
            }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      <ChevronRight size={18} strokeWidth={2.4} color={colors.input} />
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  grow: { flex: 1, minWidth: 0 },
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  top: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
