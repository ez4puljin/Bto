import { HR_LIMITS, PHOTO_PUNCH_STATUSES } from '@tugeel/shared/hr';
import { Check, ScanFace, UserX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DateFilter, EmptyState, FilterBar } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PhotoPunch, usePhotoPunches, usePhotoPunchReview } from './api';

const STATUS_VARIANT = {
  PENDING: 'warning',
  CONFIRMED: 'success',
  REJECTED: 'destructive',
} as const;
/** The server's own limit; at it the page asks for narrower dates. */
const LIST_LIMIT = 200;
const ALL = 'ALL';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * «Зурагтай ирц» (ADR-0398): attendance of people without a phone, registered on a colleague's.
 * Each card sets the photo taken beside the one on the employee's card; HR says it is them, or
 * that it is somebody else, which strikes the punch out. Opens on what waits.
 */
export function PhotoPunchesPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.attendance.manage');
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const asked = search.get('status');
  const status =
    asked === ALL ? undefined : (PHOTO_PUNCH_STATUSES.find((one) => one === asked) ?? 'PENDING');
  const dateOf = (key: string) => {
    const value = search.get(key) ?? '';
    return DATE.test(value) ? value : undefined;
  };
  const from = dateOf('from');
  const to = dateOf('to');
  const punches = usePhotoPunches({ status, from, to });
  const [rejecting, setRejecting] = useState<PhotoPunch | null>(null);
  const rows = punches.data ?? [];

  return (
    <div>
      <PageHeader
        title={t('hr.photoPunches.title')}
        description={t('hr.photoPunches.description')}
      />
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('hr.photoPunches.status')}
          value={status ?? ALL}
          onChange={(event) =>
            setParam('status', event.target.value === 'PENDING' ? null : event.target.value)
          }
        >
          {PHOTO_PUNCH_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`hr.photoPunches.statuses.${value}`)}
            </option>
          ))}
          <option value={ALL}>{t('hr.photoPunches.all')}</option>
        </NativeSelect>
        <DateFilter
          label={t('hr.photoPunches.from')}
          value={from}
          onChange={(value) => setParam('from', value ?? null)}
        />
        <DateFilter
          label={t('hr.photoPunches.to')}
          value={to}
          onChange={(value) => setParam('to', value ?? null)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(punches.error)} onRetry={punches.refetch} />
      {punches.isPending ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : null}
      {punches.data && rows.length === 0 ? (
        <div className="rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]">
          <EmptyState
            icon={ScanFace}
            title={t(
              status === 'PENDING' && !from && !to
                ? 'hr.photoPunches.empty'
                : 'hr.photoPunches.noMatch',
            )}
          />
        </div>
      ) : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(19rem,100%),1fr))] gap-4">
        {rows.map((punch) => (
          <PunchCard
            key={punch.event.id}
            punch={punch}
            canManage={canManage}
            onReject={() => setRejecting(punch)}
          />
        ))}
      </ul>
      {rows.length >= LIST_LIMIT ? (
        <p className="mt-3 text-sm text-muted-foreground">{t('hr.photoPunches.limit')}</p>
      ) : null}
      {rejecting ? (
        <RejectDialog
          key={rejecting.event.id}
          punch={rejecting}
          onClose={() => setRejecting(null)}
        />
      ) : null}
    </div>
  );
}

function PunchCard({
  punch,
  canManage,
  onReject,
}: {
  punch: PhotoPunch;
  canManage: boolean;
  onReject: () => void;
}) {
  const { t } = useTranslation();
  const { confirm } = usePhotoPunchReview();
  const action = useAction();
  const { event, status, fullName: name } = punch;
  const time = formatUbMinute(event.at);
  return (
    <li className="flex flex-col overflow-hidden rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]">
      <div className="grid h-64 grid-cols-[3fr_2fr] gap-px bg-border">
        <Photo
          src={event.photoUrl}
          caption={t('hr.photoPunches.taken')}
          alt={t('hr.photoPunches.photoOf', { name })}
        />
        <Photo
          src={punch.cardPhotoUrl}
          caption={t(punch.cardPhotoUrl ? 'hr.photoPunches.card' : 'hr.photoPunches.noCard')}
          alt={`${name}: ${t('hr.photoPunches.card')}`}
        />
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-2">
          <h2 className="min-w-0 text-base leading-snug font-semibold break-words">{name}</h2>
          <Badge variant={STATUS_VARIANT[status]}>{t(`hr.photoPunches.statuses.${status}`)}</Badge>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={event.kind === 'IN' ? 'success' : 'secondary'}>
            {t(`hr.kinds.${event.kind}`)}
          </Badge>
          <span className="font-mono">{time}</span>
        </p>
        <div className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          {event.siteName ? <p>{event.siteName}</p> : null}
          <p>{t('hr.photoPunches.by', { name: punch.registeredByName })}</p>
          {punch.reviewedByName ? (
            <p>{t('hr.photoPunches.decidedBy', { name: punch.reviewedByName })}</p>
          ) : null}
          {event.deleteReason ? <p className="text-destructive">{event.deleteReason}</p> : null}
        </div>
        <ProblemAlert problem={action.problem} />
        {canManage && status !== 'REJECTED' ? (
          <div className="mt-auto flex gap-2 pt-1">
            <Button
              variant="outline"
              className="flex-1"
              aria-label={t('hr.photoPunches.rejectFor', { name })}
              disabled={confirm.isPending}
              onClick={onReject}
            >
              <UserX />
              {t('hr.photoPunches.reject')}
            </Button>
            {status === 'PENDING' ? (
              <Button
                className="flex-1"
                aria-label={t('hr.photoPunches.confirmFor', { name })}
                disabled={confirm.isPending}
                onClick={() =>
                  void action
                    .run(() => confirm.mutateAsync(event.id))
                    .then((ok) => (ok ? toast.success(t('hr.photoPunches.confirmed')) : undefined))
                }
              >
                <Check />
                {t('hr.photoPunches.confirm')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** One picture with its caption; a press opens it in full. */
function Photo({ src, caption, alt }: { src: string | null; caption: string; alt: string }) {
  const label = (
    <span className="absolute inset-x-0 top-0 bg-card/85 px-2 py-1 text-xs text-foreground">
      {caption}
    </span>
  );
  if (!src) {
    return (
      <div className="relative grid place-items-center bg-muted text-muted-foreground">
        <ScanFace aria-hidden className="size-10 opacity-40" />
        {label}
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noreferrer" className="relative block min-w-0 bg-muted">
      <img src={src} alt={alt} loading="lazy" className="absolute inset-0 size-full object-cover" />
      {label}
    </a>
  );
}

/** «Өөр хүн»: the reason stays in the day's record beside the struck-out punch. */
function RejectDialog({ punch, onClose }: { punch: PhotoPunch; onClose: () => void }) {
  const { t } = useTranslation();
  const { reject } = usePhotoPunchReview();
  const action = useAction();
  const [reason, setReason] = useState<string>(t('hr.photoPunches.rejectDefault'));
  const submit = async () => {
    const ok = await action.run(() =>
      reject.mutateAsync({ id: punch.event.id, reason: reason.trim() }),
    );
    if (!ok) return;
    toast.success(t('hr.photoPunches.rejected'));
    onClose();
  };
  return (
    <ConfirmDialog
      open
      title={t('hr.photoPunches.rejectTitle')}
      description={t('hr.photoPunches.rejectDescription', {
        name: punch.fullName,
        time: formatUbMinute(punch.event.at),
        kind: t(`hr.kinds.${punch.event.kind}`),
      })}
      confirmLabel={t('hr.photoPunches.reject')}
      pending={reject.isPending}
      disabled={reason.trim() === ''}
      problem={action.problem}
      onClose={onClose}
      onConfirm={() => void submit()}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="photo-reject-reason">{t('hr.photoPunches.rejectReason')}</Label>
        <Textarea
          id="photo-reject-reason"
          maxLength={HR_LIMITS.maxNote}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
    </ConfirmDialog>
  );
}
