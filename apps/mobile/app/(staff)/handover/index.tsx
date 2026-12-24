import { addDays } from '@tugeel/shared/time';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Store } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { type FacilityPhoto, type FacilityReview, useHandover } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { shortDate } from '../../../src/dates/dates';
import { ReviewCard } from '../../../src/facility/review-card';
import { ShelfRow } from '../../../src/facility/shelf-row';
import { colors, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';

/** A past day by seller: the review given, if any, and their counter videos and photos. */
function sellersOfDay(reviews: readonly FacilityReview[], shelf: readonly FacilityPhoto[]) {
  const sellers = new Map<
    number,
    { sellerId: number; name: string; review: FacilityReview | null; shelf: FacilityPhoto[] }
  >();
  for (const review of reviews) {
    sellers.set(review.sellerId, {
      sellerId: review.sellerId,
      name: review.sellerName,
      review,
      shelf: [],
    });
  }
  for (const photo of shelf) {
    const seller = sellers.get(photo.takenById) ?? {
      sellerId: photo.takenById,
      name: photo.takenByName,
      review: null,
      shelf: [],
    };
    seller.shelf.push(photo);
    sellers.set(photo.takenById, seller);
  }
  return [...sellers.values()];
}

/**
 * «Ээлжийн үнэлгээ» (ADR-0273): at the 16:00 handover the floor organiser rates each seller on the
 * criteria. Today lists every seller with whether they were rated and their counter photos; a past
 * day (any day, ADR-0312) shows the reviews given then and each seller's counter videos and photos,
 * rated there while their days last (ADR-0392).
 */
export default function HandoverScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const [date, setDate] = useState<string | null>(null);
  const handover = useHandover(date);
  const data = handover.data;
  const shown = data?.date ?? date;
  const isToday = data ? data.date === data.today : date === null;
  const past = useMemo(() => sellersOfDay(data?.reviews ?? [], data?.shelf ?? []), [data]);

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
        ) : (
          <UnratedDays days={data.unratedDays} shown={data.date} onChoose={setDate} />
        )}
        {!data || handover.error ? null : isToday ? (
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
            {past.length === 0 ? (
              <EmptyState
                icon={<Store size={40} strokeWidth={1.5} color={colors.input} />}
                title={t('mobile.facility.handover.nothingThatDay')}
              />
            ) : (
              past.map((one) => (
                <View key={one.sellerId} style={styles.seller}>
                  {one.review ? (
                    <ReviewCard review={one.review} title={one.name} />
                  ) : (
                    <>
                      <SectionHeader>{one.name}</SectionHeader>
                      <Text style={type.secondary}>{t('mobile.facility.handover.noReview')}</Text>
                    </>
                  )}
                  {one.shelf.length > 0 ? (
                    <>
                      <Text style={type.secondary}>{t('mobile.facility.handover.shelfOf')}</Text>
                      {one.shelf.map((photo) => (
                        <ShelfRow key={photo.id} photo={photo} />
                      ))}
                    </>
                  ) : null}
                </View>
              ))
            )}
          </>
        )}
      </ScrollView>
    </Page>
  );
}

/**
 * The month's days whose counter videos nobody has rated: until they are, the month's payroll
 * cannot be approved (ADR-0392). One press goes to the day.
 */
function UnratedDays({
  days,
  shown,
  onChoose,
}: {
  days: readonly { date: string; count: number }[];
  shown: string;
  onChoose: (date: string) => void;
}) {
  const { t } = useTranslation();
  if (days.length === 0) return null;
  return (
    <View style={styles.unrated}>
      <Text style={type.label}>{t('facility.handover.unrated')}</Text>
      <View style={styles.days}>
        {days.map((day) => (
          <ChoiceChip
            key={day.date}
            label={t('facility.handover.unratedDay', {
              day: shortDate(day.date).replace('-', '.'),
              count: day.count,
            })}
            selected={day.date === shown}
            onPress={() => onChoose(day.date)}
            hitSlop={{ top: 4, bottom: 4 }}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  unrated: { gap: spacing.sm },
  days: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  failed: { gap: spacing.md },
  seller: { gap: spacing.sm },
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
