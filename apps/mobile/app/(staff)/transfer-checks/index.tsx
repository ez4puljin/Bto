import { useRouter } from 'expo-router';
import { ScanBarcode } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemFrom } from '../../../src/api/problem';
import { type TransferCheckSummary, useTransferChecks } from '../../../src/api/transfer-checks';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { colors, spacing } from '../../../src/theme/tokens';
import { PillButton, Segmented } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Pill, type Tone } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';

const TONE: Record<TransferCheckSummary['state'], Tone> = {
  NOT_CHECKED: 'bad',
  COUNTING: 'warn',
  COUNTED: 'warn',
  RETURNED: 'bad',
  DONE: 'ok',
};

type Show = 'todo' | 'all';

/**
 * «Хөдөлгөөн тулгах» (ADR-0375): today's transfer orders of my halls and warehouses, and every
 * older one not closed yet. «Хийх» shows only what is mine to do: a hall's part to count, a
 * warehouse's difference to confirm.
 */
export default function TransferChecksScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const checks = useTransferChecks();
  const [show, setShow] = useState<Show>('todo');
  const rows = useMemo(() => {
    const all = checks.data ?? [];
    return show === 'all'
      ? all
      : all.filter((row) => (row.state === 'COUNTED' ? row.mayConfirm : row.mayCount));
  }, [checks.data, show]);

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.transferChecks.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={checks.isRefetching}
            onRefresh={() => void checks.refetch()}
          />
        }
      >
        <Segmented
          options={[
            { value: 'todo', label: t('mobile.transferChecks.todo') },
            { value: 'all', label: t('mobile.transferChecks.all') },
          ]}
          value={show}
          onChange={setShow}
        />
        {checks.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : checks.error ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(checks.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void checks.refetch()}
            />
          </View>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<ScanBarcode size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.transferChecks.empty')}
          />
        ) : (
          <Group inset={ICON_INSET}>
            {rows.map((row) => (
              <Row
                key={`${row.orderId}-${row.warehouseId}`}
                icon={
                  <IconTile color={row.late ? colors.tint.red : colors.tint.green}>
                    <ScanBarcode size={20} strokeWidth={2} color={colors.primaryForeground} />
                  </IconTile>
                }
                title={`${row.customerName || row.orderNumber || row.orderId}`}
                subtitle={[
                  `${row.orderNumber ?? row.orderId}`,
                  t('inventory.transferChecks.fromTo', {
                    from: row.warehouseName,
                    to: row.hallName,
                  }),
                  `${shortDate(ubDate(row.deliveredAt))} ${ubTime(row.deliveredAt)}`,
                  row.batchId !== null
                    ? t('inventory.transferChecks.batch', { id: row.batchId })
                    : null,
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
                minHeight={64}
                right={
                  <Pill
                    label={
                      row.state === 'COUNTING'
                        ? `${row.countedLines}/${row.lineCount}`
                        : t(`inventory.transferChecks.states.${row.state}`)
                    }
                    tone={TONE[row.state]}
                  />
                }
                onPress={() => router.push(`/transfer-checks/${row.orderId}-${row.warehouseId}`)}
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
