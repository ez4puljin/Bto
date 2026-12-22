import {
  KPI_RATING_LIMITS,
  KPI_RATING_OUTCOMES,
  type KpiRatingOutcome,
  kpiRatingNeedsComment,
} from '@tugeel/shared/payroll';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import { ClipboardCheck, ImagePlus, MessageSquareText, X } from 'lucide-react';
import { type FormEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAuthState, useHasAnyPermission, useHasPermission } from '@/app/auth-context';
import { MonthInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  SearchField,
  SegmentedControl,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute, ubTodayDate } from '@/lib/dayjs';
import { resizeToJpeg, UnsupportedImageError } from '@/lib/image-resize';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type PayrollRating,
  type PayrollRatingEntry,
  type PayrollRatingsMonth,
  useRatingMutations,
  useRatings,
} from './payroll-api';

const SCOPES = ['MINE', 'ALL'] as const;
type Scope = (typeof SCOPES)[number];

/** A chosen outcome's colour: the traffic light everyone reads without a legend. */
const CHOSEN: Record<KpiRatingOutcome, string> = {
  GOOD: 'border-transparent bg-success-soft text-success',
  FAIR: 'border-transparent bg-warning-soft text-warning',
  POOR: 'border-transparent bg-danger-soft text-destructive',
  NOT_WORKED: 'border-transparent bg-fill text-foreground',
};

const keyOf = (entry: PayrollRatingEntry) => `${entry.userId}:${entry.itemKey}:${entry.date}`;
/** «2026.12.26» for reading. */
const dotted = (date: string) => date.replaceAll('-', '.');

/** «Өдөр: 2026.12.24», «7 хоног: 2026.12.20 – 2026.12.26». */
function usePeriodLabel() {
  const { t } = useTranslation();
  return (entry: Pick<PayrollRatingEntry, 'frequency' | 'from' | 'date'>): string => {
    const at = { from: dotted(entry.from), date: dotted(entry.date) };
    if (entry.frequency === 'DAILY') return t('payroll.ratings.dayPeriod', at);
    return entry.frequency === 'WEEKLY'
      ? t('payroll.ratings.weekPeriod', at)
      : t('payroll.ratings.biweekPeriod', at);
  };
}

/** The four answers as one row of pills; the chosen one carries its colour. */
function OutcomePills(props: {
  name: string;
  value: KpiRatingOutcome | null;
  disabled: boolean;
  onChoose: (outcome: KpiRatingOutcome) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={props.name} className="flex flex-wrap gap-1.5">
      {KPI_RATING_OUTCOMES.map((outcome) => {
        const chosen = props.value === outcome;
        return (
          <button
            key={outcome}
            type="button"
            aria-pressed={chosen}
            disabled={props.disabled}
            onClick={() => props.onChoose(outcome)}
            className={cn(
              'h-8.5 rounded-full border px-3 text-[0.8125rem] font-medium whitespace-nowrap transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default touch:h-11',
              chosen
                ? CHOSEN[outcome]
                : 'border-border bg-background text-muted-foreground enabled:hover:bg-accent',
              props.disabled && !chosen && 'opacity-50',
            )}
          >
            {t(`payroll.ratings.outcomes.${outcome}`)}
          </button>
        );
      })}
    </div>
  );
}

function RatingPhotos({ name, photos }: { name: string; photos: PayrollRating['photos'] }) {
  const { t } = useTranslation();
  const shown = photos.filter((photo) => photo.url !== null);
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {shown.map((photo, index) => (
        <li key={photo.id}>
          <a href={photo.url ?? undefined} target="_blank" rel="noreferrer">
            <img
              src={photo.url ?? undefined}
              alt={t('payroll.web.ratings.photoOf', { name, index: index + 1 })}
              loading="lazy"
              className="size-14 rounded-lg border object-cover"
            />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** One rating with its reason and photos: opened for «Дунд», «Муу», or to say more about a good one. */
function RatingDialog(props: {
  entry: PayrollRatingEntry;
  outcome: KpiRatingOutcome | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const period = usePeriodLabel();
  const mutations = useRatingMutations();
  const action = useAction();
  const { entry } = props;
  const [outcome, setOutcome] = useState<KpiRatingOutcome | null>(
    props.outcome ?? entry.rating?.outcome ?? null,
  );
  const [comment, setComment] = useState(entry.rating?.comment ?? '');
  const [photos, setPhotos] = useState<PayrollRating['photos']>([]);
  const [photoError, setPhotoError] = useState<string | undefined>();
  const [errors, setErrors] = useState<{ outcome?: string; comment?: string }>({});
  const file = useRef<HTMLInputElement>(null);
  const kept = entry.rating?.photos ?? [];
  const room = KPI_RATING_LIMITS.maxPhotos - kept.length - photos.length;

  const add = async (files: FileList | null) => {
    setPhotoError(undefined);
    for (const chosen of [...(files ?? [])].slice(0, Math.max(0, room))) {
      try {
        const photo = await resizeToJpeg(chosen, KPI_RATING_LIMITS.photoSide);
        const saved = await mutations.addPhoto.mutateAsync({ photo, key: randomUuid() });
        setPhotos((list) => [...list, saved]);
      } catch (error) {
        setPhotoError(
          error instanceof UnsupportedImageError
            ? t('payroll.web.ratings.photoUnsupported')
            : t('payroll.web.ratings.photoFailed'),
        );
      }
    }
    if (file.current) file.current.value = '';
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (outcome === null) {
      setErrors({ outcome: 'validation.required' });
      return;
    }
    if (kpiRatingNeedsComment(outcome) && comment.trim() === '') {
      setErrors({ comment: 'validation.required' });
      return;
    }
    const ok = await action.run(() =>
      mutations.save.mutateAsync([
        {
          userId: entry.userId,
          itemKey: entry.itemKey,
          date: entry.date,
          outcome,
          comment: comment.trim() === '' ? null : comment.trim(),
          photoIds: photos.map((photo) => photo.id),
        },
      ]),
    );
    if (ok) {
      toast.success(t('payroll.web.ratings.saved', { count: 1 }));
      props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="md">
        <DialogHeader>
          <DialogTitle>
            {t('payroll.web.ratings.dialogTitle', { name: entry.fullName, item: entry.itemName })}
          </DialogTitle>
          <p className="text-[0.8125rem] text-muted-foreground">{period(entry)}</p>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <FormField label={t('payroll.web.ratings.outcome')} error={errors.outcome}>
            <OutcomePills
              name={t('payroll.web.ratings.outcome')}
              value={outcome}
              disabled={false}
              onChoose={(value) => {
                setErrors({});
                setOutcome(value);
              }}
            />
          </FormField>
          <FormField
            label={t('payroll.web.ratings.comment')}
            htmlFor="rating-comment"
            hint={t('payroll.web.ratings.commentHint')}
            error={errors.comment}
          >
            <Textarea
              id="rating-comment"
              rows={3}
              maxLength={KPI_RATING_LIMITS.maxComment}
              value={comment}
              onChange={(event) => {
                setErrors({});
                setComment(event.target.value);
              }}
            />
          </FormField>
          <FormField label={t('payroll.web.ratings.photos')}>
            <div className="flex flex-wrap items-center gap-2">
              <RatingPhotos name={entry.fullName} photos={kept} />
              {photos.map((photo, index) => (
                <span key={photo.id} className="relative">
                  <img
                    src={photo.url ?? undefined}
                    alt={t('payroll.web.ratings.photoOf', {
                      name: entry.fullName,
                      index: kept.length + index + 1,
                    })}
                    className="size-14 rounded-lg border object-cover"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-xs"
                    className="absolute -top-2 -right-2"
                    aria-label={t('payroll.web.ratings.removePhoto', { index: index + 1 })}
                    onClick={() => setPhotos((list) => list.filter((one) => one.id !== photo.id))}
                  >
                    <X />
                  </Button>
                </span>
              ))}
              {room > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={mutations.addPhoto.isPending}
                  onClick={() => file.current?.click()}
                >
                  <ImagePlus />
                  {t('payroll.web.ratings.addPhoto')}
                </Button>
              ) : null}
              <input
                ref={file}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                hidden
                onChange={(event) => void add(event.target.files)}
              />
            </div>
            {photoError ? (
              <p role="alert" className="mt-1 text-xs text-destructive">
                {photoError}
              </p>
            ) : null}
          </FormField>
          {entry.rating && entry.rating.history.length > 0 ? (
            <section className="flex flex-col gap-1">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {t('payroll.web.ratings.history')}
              </h3>
              <ul className="flex flex-col gap-1 text-[0.8125rem] text-muted-foreground">
                {entry.rating.history.map((change) => (
                  <li key={change.at}>
                    {[
                      t(`payroll.ratings.outcomes.${change.outcome}`),
                      change.comment,
                      t('payroll.web.ratings.ratedBy', {
                        name: change.byName ?? t('common.none'),
                        at: formatUbMinute(change.at),
                      }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <DialogFormFooter
            pending={mutations.save.isPending}
            disabled={mutations.addPhoto.isPending}
            onCancel={props.onClose}
            submitLabel={t('common.save')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface Group {
  key: string;
  first: PayrollRatingEntry;
  entries: PayrollRatingEntry[];
}

/** The entries by period and item, in the order they came (newest first). */
function groupsOf(entries: readonly PayrollRatingEntry[]): Group[] {
  const groups = new Map<string, Group>();
  for (const entry of entries) {
    const key = `${entry.date}:${entry.frequency}:${entry.itemName}`;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { key, first: entry, entries: [entry] });
  }
  return [...groups.values()];
}

function RatingsList(props: {
  data: PayrollRatingsMonth;
  scope: Scope;
  onlyDue: boolean;
  query: string;
}) {
  const { t } = useTranslation();
  const period = usePeriodLabel();
  const canManage = useHasPermission('hr.payroll.manage');
  const auth = useAuthState();
  const me = auth.status === 'authenticated' ? auth.me.id : null;
  const mutations = useRatingMutations();
  const action = useAction();
  const [open, setOpen] = useState<{
    entry: PayrollRatingEntry;
    outcome: KpiRatingOutcome | null;
  } | null>(null);
  const { data, scope, onlyDue, query } = props;
  const groups = useMemo(() => {
    const words = queryTerms(query);
    return groupsOf(
      data.entries.filter(
        (entry) =>
          (!onlyDue || entry.due) &&
          (words.length === 0 ||
            matchesQuery(searchKeys(entry.fullName, [entry.position, entry.itemName]), words)),
      ),
    );
  }, [data.entries, onlyDue, query]);
  const mayRate = (entry: PayrollRatingEntry) =>
    !data.closed && entry.userId !== me && (entry.evaluatorUserId === me || canManage);

  const save = async (entries: readonly PayrollRatingEntry[], outcome: KpiRatingOutcome) => {
    const ok = await action.run(() =>
      mutations.save.mutateAsync(
        entries.map((entry) => ({
          userId: entry.userId,
          itemKey: entry.itemKey,
          date: entry.date,
          outcome,
          comment: null,
        })),
      ),
    );
    if (ok) toast.success(t('payroll.web.ratings.saved', { count: entries.length }));
  };
  const choose = (entry: PayrollRatingEntry, outcome: KpiRatingOutcome) => {
    if (entry.rating?.outcome === outcome) return;
    // A reason to write, or one already written that a single press would drop: the dialog.
    if (kpiRatingNeedsComment(outcome) || entry.rating?.comment) setOpen({ entry, outcome });
    else void save([entry], outcome);
  };

  if (data.entries.length === 0) {
    return (
      <ListCard>
        <EmptyState
          title={
            scope === 'ALL'
              ? `${t('payroll.web.ratings.empty')}. ${t('payroll.web.ratings.emptyHint')}`
              : t('payroll.web.ratings.empty')
          }
          icon={ClipboardCheck}
        />
      </ListCard>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ProblemAlert problem={action.problem} />
      {groups.length === 0 ? (
        <ListCard>
          <EmptyState
            title={query === '' ? t('payroll.web.ratings.allDone') : t('payroll.web.noMatch')}
            icon={ClipboardCheck}
          />
        </ListCard>
      ) : null}
      {groups.map((group) => {
        const waiting = group.entries.filter((entry) => entry.due && mayRate(entry));
        return (
          <ListCard key={group.key}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[0.9375rem] font-semibold">{group.first.itemName}</h2>
                <p className="text-xs text-muted-foreground">{period(group.first)}</p>
              </div>
              {waiting.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={mutations.save.isPending}
                  onClick={() => void save(waiting, 'GOOD')}
                >
                  {t('payroll.web.ratings.allGood', { count: waiting.length })}
                </Button>
              ) : null}
            </div>
            <ul className="divide-y divide-border/80">
              {group.entries.map((entry) => (
                <li key={keyOf(entry)} className="@container px-4 py-2.5">
                  <div className="grid gap-2 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-center">
                    <div className="min-w-0">
                      <p className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{entry.fullName}</span>
                        {entry.worked ? null : (
                          <Badge variant="outline">{t('payroll.web.ratings.noPunch')}</Badge>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[
                          entry.position,
                          scope === 'ALL'
                            ? entry.evaluatorName
                              ? t('payroll.web.ratings.evaluator', { name: entry.evaluatorName })
                              : t('payroll.web.ratings.noEvaluator')
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {entry.rating?.comment ? (
                        <p className="mt-1 text-[0.8125rem]">{entry.rating.comment}</p>
                      ) : null}
                      {entry.rating ? (
                        <>
                          <RatingPhotos name={entry.fullName} photos={entry.rating.photos} />
                          <p className="text-xs text-muted-foreground">
                            {t('payroll.web.ratings.ratedBy', {
                              name: entry.rating.ratedByName ?? t('common.none'),
                              at: formatUbMinute(entry.rating.ratedAt),
                            })}
                          </p>
                        </>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <OutcomePills
                        name={t('payroll.web.ratings.choose', {
                          name: entry.fullName,
                          item: entry.itemName,
                          date: entry.date,
                        })}
                        value={entry.rating?.outcome ?? null}
                        disabled={!mayRate(entry) || mutations.save.isPending}
                        onChoose={(outcome) => choose(entry, outcome)}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!mayRate(entry)}
                        aria-label={t('payroll.web.ratings.openFor', { name: entry.fullName })}
                        onClick={() => setOpen({ entry, outcome: null })}
                      >
                        <MessageSquareText />
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </ListCard>
        );
      })}
      {open ? (
        <RatingDialog entry={open.entry} outcome={open.outcome} onClose={() => setOpen(null)} />
      ) : null}
    </div>
  );
}

/**
 * «KPI-ийн үнэлгээ» (ADR-0385): who a KPI item names as its evaluator rates it here day by day or
 * week by week («Сайн», «Дунд», «Муу», «Ажиллаагүй»); no permission is asked, the list holds only
 * their own. Holders of a payroll right may turn to everyone's; HR may rate in another's place.
 */
export function PayrollRatingsPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const seesAll = useHasAnyPermission(['hr.payroll.view', 'hr.payroll.score', 'hr.payroll.manage']);
  const [query, setQuery] = useState('');
  const month = search.get('month') ?? ubTodayDate().slice(0, 7);
  const scope: Scope = seesAll && search.get('scope') === 'all' ? 'ALL' : 'MINE';
  const onlyDue = search.get('due') === '1';
  const ratings = useRatings(month, scope);
  const { data } = ratings;
  return (
    <div>
      <PageHeader
        title={t('payroll.web.ratings.title')}
        description={t('payroll.web.ratings.description')}
      />
      <FilterBar
        end={
          data && data.entries.length > 0 ? (
            <span className="text-[0.8125rem] text-muted-foreground">
              {data.pending > 0
                ? t('payroll.web.ratings.pending', { count: data.pending })
                : t('payroll.web.ratings.allDone')}
            </span>
          ) : null
        }
      >
        <MonthInput
          variant="filter"
          label={t('payroll.web.ratings.month')}
          required
          value={month}
          onChange={(value) => setParam('month', value || null)}
        />
        {seesAll ? (
          <SegmentedControl
            name={t('payroll.web.ratings.scope')}
            options={SCOPES}
            value={scope}
            label={(value) => t(`payroll.web.ratings.scopes.${value}`)}
            onChange={(value) => setParam('scope', value === 'ALL' ? 'all' : null)}
          />
        ) : null}
        <FilterToggle
          label={t('payroll.web.ratings.onlyDue')}
          checked={onlyDue}
          onCheckedChange={(checked) => setParam('due', checked ? '1' : null)}
        />
        <SearchField
          className="sm:w-auto sm:max-w-72 sm:min-w-48 sm:flex-1"
          aria-label={t('payroll.web.search')}
          placeholder={t('payroll.web.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(ratings.error)} onRetry={ratings.refetch} />
      {data?.closed ? (
        <Alert className="mb-3">
          <ClipboardCheck aria-hidden />
          <AlertDescription>{t('payroll.web.ratings.closed')}</AlertDescription>
        </Alert>
      ) : null}
      {data?.kpiFrom && data.kpiFrom.slice(0, 7) >= data.month ? (
        <Alert className="mb-3">
          <ClipboardCheck aria-hidden />
          <AlertDescription>
            {t('payroll.web.ratings.startsOn', { date: dotted(data.kpiFrom) })}
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <RatingsList
          key={`${scope}:${data.month}`}
          data={data}
          scope={scope}
          onlyDue={onlyDue}
          query={query}
        />
      ) : null}
    </div>
  );
}
