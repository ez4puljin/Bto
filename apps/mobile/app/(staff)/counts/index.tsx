import { useRouter } from 'expo-router';
import { ClipboardCheck, ClipboardList, CloudOff, UserCheck } from 'lucide-react-native';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type OpenStockCount, useMyParticipation, useOpenCounts } from '../../../src/api/counts';
import { problemFrom } from '../../../src/api/problem';
import { useCountQueue } from '../../../src/counts/count-queue';
import { formatCount } from '../../../src/format/format';
import { colors, spacing } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { FootNote, Page, SectionHeader } from '../../../src/ui/layout';
import { Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';

/** The last counts whose mark the person sees. */
const MARKS_SHOWN = 10;
const MARK_TONE = {
  WAITING: 'neutral',
  GOOD: 'ok',
  FAIR: 'warn',
  POOR: 'bad',
  ABSENT: 'bad',
} as const;

/**
 * «Тооллого» (ADR-0176 #4): the counts being counted now in two grouped lists — the ones this
 * person still counts (or has not begun), then the ones they sent — each with their own state in
 * it («Тоолж байна» until they send). A count is made on the web; here it is only counted. Below them, how
 * the person was marked on the counts they were called to (ADR-0393).
 */
export default function CountsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const counts = useOpenCounts();
  const rows = counts.data ?? [];
  // ADR-0393: how the person took part, part of their KPI; it says nothing without a server.
  const called = useMyParticipation();
  const marks = (called.data ?? []).slice(0, MARKS_SHOWN);
  const { pending, ensureCatalogue } = useCountQueue();
  // The product list goes on the phone while there is a server, before the walk into the
  // warehouse (ADR-0366).
  useEffect(() => {
    if (rows.length > 0) ensureCatalogue();
  }, [rows.length, ensureCatalogue]);

  // A sent count with products nobody counted is still work to do (ADR-0281).
  const counting = rows.filter((count) => count.mine !== 'SENT' || count.recount > 0);
  const sent = rows.filter((count) => count.mine === 'SENT' && count.recount === 0);

  const row = (count: OpenStockCount) => (
    <Row
      key={count.id}
      icon={
        count.mine === 'SENT' ? (
          <IconTile color={colors.successSoft}>
            <ClipboardCheck size={20} strokeWidth={2} color={colors.success} />
          </IconTile>
        ) : (
          <IconTile color={colors.tint.purple}>
            <ClipboardList size={20} strokeWidth={2} color={colors.primaryForeground} />
          </IconTile>
        )
      }
      title={count.warehouseName}
      subtitle={[count.scopeLabel, count.note].filter(Boolean).join(' · ')}
      minHeight={56}
      right={
        pending.some((entry) => entry.countId === count.id && entry.status === 'waiting') ? (
          <Pill
            label={t('mobile.counts.offline.pill', {
              n: formatCount(
                pending.filter((entry) => entry.countId === count.id && entry.status === 'waiting')
                  .length,
              ),
            })}
            tone="warn"
          />
        ) : count.recount > 0 ? (
          <Pill
            label={t('mobile.counts.recount.pill', { n: formatCount(count.recount) })}
            tone="warn"
          />
        ) : count.mine === 'OPEN' ? (
          <Pill label={t('mobile.counts.mine.OPEN')} tone="warn" />
        ) : count.mine === 'SENT' ? (
          <Pill label={t('mobile.counts.mine.SENT')} tone="ok" />
        ) : null
      }
      onPress={() => router.push(`/counts/${count.id}`)}
    />
  );

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.counts.title')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={counts.isRefetching}
            onRefresh={() => {
              void counts.refetch();
              void called.refetch();
            }}
          />
        }
      >
        {counts.fromPhone ? (
          <Notice icon={CloudOff} tone="warn">
            {t('mobile.counts.offline.listNotice')}
          </Notice>
        ) : null}
        {counts.isPending && !counts.data ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : counts.error && !counts.data ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(counts.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void counts.refetch()}
            />
          </View>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.counts.empty')}
            hint={t('mobile.counts.emptyHint')}
          />
        ) : (
          <>
            {counting.length > 0 ? (
              <View>
                <SectionHeader style={styles.head}>
                  {t('mobile.counts.sections.counting')}
                </SectionHeader>
                <Group inset={ICON_INSET}>{counting.map(row)}</Group>
              </View>
            ) : null}
            {sent.length > 0 ? (
              <View>
                <SectionHeader style={styles.head}>{t('mobile.counts.mine.SENT')}</SectionHeader>
                <Group inset={ICON_INSET}>{sent.map(row)}</Group>
              </View>
            ) : null}
            <FootNote center>{t('mobile.counts.emptyHint')}</FootNote>
          </>
        )}
        {marks.length > 0 ? (
          <View>
            <SectionHeader style={styles.head}>
              {t('mobile.counts.participation.title')}
            </SectionHeader>
            <Group inset={ICON_INSET}>
              {marks.map((mark) => {
                const state = mark.came === null ? 'WAITING' : (mark.rating ?? 'ABSENT');
                return (
                  <Row
                    key={mark.stocktakeId}
                    icon={
                      <IconTile color={colors.tint.gray}>
                        <UserCheck size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                      </IconTile>
                    }
                    title={mark.warehouseName}
                    subtitle={[mark.day.replaceAll('-', '.'), mark.note ?? mark.scopeLabel]
                      .filter(Boolean)
                      .join(' · ')}
                    minHeight={56}
                    right={
                      <Pill
                        label={t(`mobile.counts.participation.states.${state}`)}
                        tone={MARK_TONE[state]}
                        style={styles.pill}
                      />
                    }
                  />
                );
              })}
            </Group>
            <FootNote>{t('mobile.counts.participation.hint')}</FootNote>
          </View>
        ) : null}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.lg, flexGrow: 1 },
  head: { marginTop: 0 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  pill: { alignSelf: 'center' },
});
