import { FACILITY_RATINGS, type FacilityRating } from '@tugeel/shared';
import { addDays, businessDate, businessDateTime, isIsoDate } from '@tugeel/shared/time';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { DateInput } from '@/components/date-input';
import { EmptyState, FilterBar } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import { type FacilityPhoto, type HandoverReview, useHandoverDay, useRateShelf } from './api';

const RATING_TONE: Record<FacilityRating, string> = {
  GOOD: 'bg-success-soft text-success',
  FAIR: 'bg-warning-soft text-warning',
  POOR: 'bg-danger-soft text-destructive',
};

/** «2026-12-23» as «12-23»: the page already says which month it is. */
const dayOf = (date: string) => date.slice(5);

/** The hour and minute of an instant in Ulaanbaatar. */
const timeOf = (at: string) => businessDateTime(new Date(at)).slice(11, 16);

const megabytes = (bytes: number) => `${Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)} MB`;

interface SellerDay {
  sellerId: number;
  name: string;
  review: HandoverReview | null;
  shelf: FacilityPhoto[];
}

function sellersOfDay(
  reviews: readonly HandoverReview[],
  shelf: readonly FacilityPhoto[],
): SellerDay[] {
  const sellers = new Map<number, SellerDay>();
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
  return [...sellers.values()].sort((a, b) => a.name.localeCompare(b.name, 'mn'));
}

function RatingBadge({ rating }: { rating: FacilityRating | null }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        'rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap',
        rating ? RATING_TONE[rating] : 'bg-muted text-muted-foreground',
      )}
    >
      {t(`facility.handover.rating.${rating ?? 'NONE'}`)}
    </span>
  );
}

/**
 * The organiser's rating of a counter video (ADR-0392): «Сайн» is one click, «Дунд» and «Муу» say
 * why before they are kept.
 */
function RateMedia({ photo }: { photo: FacilityPhoto }) {
  const { t } = useTranslation();
  const rate = useRateShelf();
  const [asked, setAsked] = useState<FacilityRating | null>(null);
  const [note, setNote] = useState('');
  const send = (rating: FacilityRating, why: string | null) =>
    rate.mutate({ id: photo.id, rating, note: why }, { onSuccess: () => setAsked(null) });
  const shown = asked ?? photo.rating;
  return (
    <div className="grid gap-1.5">
      <div
        role="group"
        aria-label={t('facility.handover.rate', { time: timeOf(photo.takenAt) })}
        className="grid grid-cols-3 gap-1"
      >
        {FACILITY_RATINGS.map((one) => (
          <Button
            key={one}
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={shown === one}
            disabled={rate.isPending}
            className={cn('px-0 touch:min-h-11', shown === one && RATING_TONE[one])}
            onClick={() => {
              if (one === 'GOOD') {
                if (photo.rating !== 'GOOD') send(one, null);
                setAsked(null);
                return;
              }
              setNote(photo.ratingNote ?? '');
              setAsked(one);
            }}
          >
            {t(`facility.handover.rating.${one}`)}
          </Button>
        ))}
      </div>
      {asked ? (
        <>
          <Textarea
            autoFocus
            rows={2}
            maxLength={300}
            value={note}
            aria-label={t('facility.handover.why')}
            placeholder={t('facility.handover.why')}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsked(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={note.trim() === '' || rate.isPending}
              onClick={() => send(asked, note.trim())}
            >
              {t('common.save')}
            </Button>
          </div>
        </>
      ) : photo.ratingNote ? (
        <p className="text-xs break-words text-muted-foreground">{photo.ratingNote}</p>
      ) : null}
      <ProblemAlert problem={problemFromError(rate.error)} />
    </div>
  );
}

/** A video with the browser's own controls, a photo that opens large, or what is left of either. */
function Media({
  photo,
  onOpen,
}: {
  photo: FacilityPhoto;
  onOpen: (photo: FacilityPhoto) => void;
}) {
  const { t } = useTranslation();
  return (
    <figure className="grid w-56 gap-1.5">
      {photo.url === null ? (
        <div className="flex aspect-[3/4] items-center justify-center rounded-md bg-muted text-sm text-muted-foreground">
          {t('facility.handover.gone')}
        </div>
      ) : photo.media === 'VIDEO' ? (
        <video
          src={photo.url}
          controls
          playsInline
          preload="metadata"
          className="aspect-[3/4] w-full rounded-md bg-foreground object-contain"
        />
      ) : (
        <button
          type="button"
          aria-label={t('facility.handover.open')}
          onClick={() => onOpen(photo)}
          className="cursor-zoom-in"
        >
          <img
            src={photo.url}
            alt=""
            loading="lazy"
            className="aspect-[3/4] w-full rounded-md bg-muted object-cover"
          />
        </button>
      )}
      <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-mono">
          {photo.media === 'VIDEO'
            ? `${timeOf(photo.takenAt)} · ${t('facility.handover.video', { size: megabytes(photo.sizeBytes) })}`
            : timeOf(photo.takenAt)}
        </span>
        {photo.kind === 'SHELF' ? <RatingBadge rating={photo.rating} /> : null}
      </figcaption>
      {photo.kind !== 'SHELF' ? null : photo.rateable ? (
        <RateMedia photo={photo} />
      ) : photo.ratingNote ? (
        <p className="text-xs break-words text-muted-foreground">{photo.ratingNote}</p>
      ) : null}
    </figure>
  );
}

/**
 * «Ээлжийн үнэлгээ» in the office (owner 2026-12-09, ADR-0312): any day's handover reviews by
 * seller, each criterion's rating, the note, the organiser's evidence photos, and the seller's
 * counter videos and photos of that day, played, opened and rated here (ADR-0392). The review
 * itself is given in the staff app at the handover.
 */
export function HandoverPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const today = businessDate();
  const asked = search.get('date') ?? '';
  const date = isIsoDate(asked) && asked <= today ? asked : today;
  const day = useHandoverDay(date);
  const [open, setOpen] = useState<FacilityPhoto | null>(null);
  const sellers = useMemo(
    () => sellersOfDay(day.data?.reviews ?? [], day.data?.shelf ?? []),
    [day.data],
  );
  const go = (next: string) => setParam('date', next >= today ? null : next);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={t('facility.handover.title')}
        description={t('facility.handover.description')}
      />
      <FilterBar>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.handover.previous')}
            onClick={() => go(addDays(date, -1))}
          >
            <ChevronLeft />
          </Button>
          <DateInput
            variant="filter"
            label={t('facility.handover.date')}
            value={date}
            max={today}
            onChange={(value) => {
              if (isIsoDate(value)) go(value);
            }}
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.handover.next')}
            disabled={date >= today}
            onClick={() => go(addDays(date, 1))}
          >
            <ChevronRight />
          </Button>
        </div>
      </FilterBar>
      {day.data && day.data.unratedDays.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-muted-foreground">{t('facility.handover.unrated')}</span>
          {day.data.unratedDays.map((one) => (
            <Button
              key={one.date}
              size="sm"
              variant="outline"
              aria-current={one.date === date ? 'date' : undefined}
              className={cn('touch:min-h-11', one.date === date && 'border-primary text-primary')}
              onClick={() => go(one.date)}
            >
              {t('facility.handover.unratedDay', { day: dayOf(one.date), count: one.count })}
            </Button>
          ))}
        </div>
      ) : null}
      <ProblemAlert problem={problemFromError(day.error)} onRetry={day.refetch} />
      {day.isPending ? (
        <p className="px-6 py-10 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : sellers.length === 0 ? (
        <EmptyState title={t('facility.handover.empty')} />
      ) : (
        sellers.map((seller) => (
          <Card key={seller.sellerId}>
            <CardHeader>
              <CardTitle>{seller.name}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {seller.review ? (
                <div className="grid gap-2">
                  <p className="text-sm text-muted-foreground">
                    {t('facility.handover.by', {
                      name: seller.review.reviewedByName,
                      time: timeOf(seller.review.reviewedAt),
                    })}
                  </p>
                  <ul className="grid gap-1.5 @container sm:grid-cols-2">
                    {seller.review.scores.map((score) => (
                      <li
                        key={score.criterionId}
                        className="flex items-center justify-between gap-3 rounded-md border px-3 py-1.5 text-sm"
                      >
                        <span>{score.criterionName}</span>
                        <RatingBadge rating={score.rating} />
                      </li>
                    ))}
                  </ul>
                  {seller.review.note ? <p className="text-sm">{seller.review.note}</p> : null}
                  {seller.review.photos.length > 0 ? (
                    <div className="grid gap-2">
                      <h3 className="text-sm font-semibold">{t('facility.handover.evidence')}</h3>
                      <div className="flex flex-wrap gap-3">
                        {seller.review.photos.map((photo) => (
                          <Media key={photo.id} photo={photo} onOpen={setOpen} />
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{t('facility.handover.noReview')}</p>
              )}
              {seller.shelf.length > 0 ? (
                <div className="grid gap-2">
                  <h3 className="text-sm font-semibold">{t('facility.handover.shelf')}</h3>
                  <div className="flex flex-wrap gap-3">
                    {seller.shelf.map((photo) => (
                      <Media key={photo.id} photo={photo} onOpen={setOpen} />
                    ))}
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))
      )}
      <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
        <DialogContent guard={false} size="lg" closeLabel={t('common.close')}>
          <DialogHeader>
            <DialogTitle>
              {open ? `${open.takenByName} · ${open.checkDate} ${timeOf(open.takenAt)}` : ''}
            </DialogTitle>
          </DialogHeader>
          {open?.url ? (
            <img src={open.url} alt="" className="max-h-[75vh] w-full rounded-md object-contain" />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
