import { addDays } from '@tugeel/shared/time';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Store } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useHandover } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { ReviewCard } from '../../../src/facility/review-card';
import { colors, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/**
 * «Ээлжийн үнэлгээ» (ADR-0273): at the 16:00 handover the floor organiser rates each seller on the
 * criteria. Today lists every seller with whether they were rated and their counter photos; a past
 * day shows the reviews given then.
 */
export default function HandoverScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const [date, setDate] = useState<string | null>(null);
  const handover = useHandover(date);
  const data = handover.data;
  const shown = data?.date ?? date;
  const isToday = data ? data.date === data.today : date === null;

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.handover')} onBack={() => router.back()}>
        <View style={styles.dayBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.facility.prevDay')}
            onPress={() => shown && setDate(addDays(shown, -1))}
            style={styles.dayButton}
          >
            <ChevronLeft size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
          <Text style={[type.heading, tabular, styles.dayText]}>
            {shown ? (isToday ? t('mobile.facility.today', { date: shown }) : shown) : ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('mobile.facility.nextDay')}
            disabled={!data || isToday}
            onPress={() => shown && setDate(addDays(shown, 1))}
            style={[styles.dayButton, (!data || isToday) && styles.dayButtonOff]}
          >
            <ChevronRight size={22} strokeWidth={2.2} color={colors.primaryForeground} />
          </Pressable>
        </View>
      </StoreHeader>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={handover.isRefetching}
            onRefresh={() => void handover.refetch()}
          />
        }
      >
        {handover.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : handover.error || !data ? (
          <View style={styles.failed}>
            <ProblemText problem={problemFrom(handover.error)} />
            <PillButton
              title={t('common.retry')}
              variant="soft"
              onPress={() => void handover.refetch()}
            />
          </View>
        ) : isToday ? (
          <>
            <Notice>{t('mobile.facility.handover.title')}</Notice>
            <SectionHeader>{t('mobile.facility.handover.sellers')}</SectionHeader>
            {data.sellers.length === 0 ? (
              <EmptyState
                icon={<Store size={40} strokeWidth={1.5} color={colors.input} />}
                title={t('mobile.facility.handover.noSellers')}
              />
            ) : (
              <Group inset={ICON_INSET}>
                {data.sellers.map((seller) => (
                  <Row
                    key={seller.id}
                    icon={
                      <IconTile color={colors.tint.green}>
                        <Store size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                      </IconTile>
                    }
                    title={seller.fullName}
                    subtitle={t('mobile.facility.handover.shelfPhotos', {
                      count: seller.shelfPhotos,
                    })}
                    minHeight={60}
                    right={
                      <Pill
                        label={
                          seller.reviewed
                            ? t('mobile.facility.handover.reviewed')
                            : t('mobile.facility.handover.notReviewed')
                        }
                        tone={seller.reviewed ? 'ok' : 'warn'}
                      />
                    }
                    onPress={() => router.push(`/handover/${seller.id}`)}
                  />
                ))}
              </Group>
            )}
            {data.reviews.length > 0 ? (
              <SectionHeader>{t('mobile.facility.handover.reviewed')}</SectionHeader>
            ) : null}
            {data.reviews.map((review) => (
              <ReviewCard
                key={review.id}
                review={review}
                title={review.sellerName}
                onPress={() => router.push(`/handover/${review.sellerId}`)}
              />
            ))}
          </>
        ) : (
          <>
            <Notice>{t('mobile.facility.handover.pastDay')}</Notice>
            {data.reviews.length === 0 ? (
              <EmptyState
                icon={<Store size={40} strokeWidth={1.5} color={colors.input} />}
                title={t('mobile.facility.shelf.noReviews')}
              />
            ) : (
              data.reviews.map((review) => (
                <ReviewCard key={review.id} review={review} title={review.sellerName} />
              ))
            )}
          </>
        )}
      </ScrollView>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  dayBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  dayButton: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  dayButtonOff: { opacity: 0.3 },
  dayText: { color: colors.primaryForeground },
});
