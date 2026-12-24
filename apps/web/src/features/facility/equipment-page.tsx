import { FACILITY_NAME_MAX, FACILITY_NOTE_MAX, facilityWeekOf } from '@tugeel/shared';
import { addMonths, businessDate } from '@tugeel/shared/time';
import { ChevronLeft, ChevronRight, Plus, Settings2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, FilterBar, ListCard } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type EquipmentCheck,
  type EquipmentItem,
  useEquipmentItems,
  useEquipmentMonth,
  useEquipmentMutations,
} from './api';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const STATE_VARIANT = { SENT: 'warning', CONFIRMED: 'success', RETURNED: 'destructive' } as const;

/** «2026-12-23» as «12.23»: the page already says which month it is. */
const dayOf = (date: string) => date.slice(5).replace('-', '.');

/**
 * «Төхөөрөмжийн шалгалт» (ADR-0393): the camera operators' weekly check of the store's equipment by
 * person and week; a press opens what they found, and the organiser confirms it or sends it back.
 */
export function EquipmentPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const today = businessDate();
  const current = today.slice(0, 7);
  // In a month's last days the running week already belongs to the next one.
  const last = facilityWeekOf(today).slice(0, 7);
  const asked = search.get('month') ?? '';
  const month = MONTH.test(asked) && asked <= last ? asked : current;
  const report = useEquipmentMonth(month);
  const data = report.data;
  const [openId, setOpenId] = useState<number | null>(null);
  const [itemsOpen, setItemsOpen] = useState(false);
  const checks = useMemo(
    () =>
      new Map((data?.checks ?? []).map((check) => [`${check.userId}:${check.weekDate}`, check])),
    [data],
  );
  const open = data?.checks.find((check) => check.id === openId) ?? null;
  const waiting = (data?.checks ?? []).filter((check) => check.status === 'SENT').length;
  const move = (by: number) => {
    const next = addMonths(`${month}-01`, by).slice(0, 7);
    setParam('month', next === current ? null : next);
  };

  return (
    <div>
      <PageHeader
        title={t('facility.equipment.title')}
        description={t('facility.equipment.description')}
        actions={
          <Button variant="outline" size="sm" onClick={() => setItemsOpen(true)}>
            <Settings2 />
            {t('facility.equipment.items')}
          </Button>
        }
      />
      <FilterBar>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.equipment.previous')}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-20 text-center font-mono text-sm font-semibold">{month}</span>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.equipment.next')}
            disabled={month >= last}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </Button>
        </div>
        {waiting > 0 ? (
          <Badge variant="warning">{t('facility.equipment.waiting', { count: waiting })}</Badge>
        ) : null}
      </FilterBar>
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      <ListCard>
        {!data ? (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground">
            {t('common.loading')}
          </p>
        ) : data.people.length === 0 ? (
          <EmptyState title={t('facility.equipment.empty')} />
        ) : data.weeks.length === 0 ? (
          <EmptyState title={t('mobile.facility.equipment.nobody')} />
        ) : (
          <div className="overflow-x-auto [scrollbar-width:thin]">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 min-w-36 border-b bg-card px-3 py-2 text-left font-semibold">
                    {t('facility.equipment.employee')}
                  </th>
                  {data.weeks.map((week) => (
                    <th
                      key={week.weekDate}
                      className="min-w-32 border-b px-2 py-2 text-left font-mono text-[0.8125rem] font-medium whitespace-nowrap"
                    >
                      {t('facility.equipment.week', {
                        from: dayOf(week.weekFrom),
                        to: dayOf(week.weekDate),
                      })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.people.map((person) => (
                  <tr key={person.id}>
                    <th
                      scope="row"
                      className="sticky left-0 z-[1] border-b bg-card px-3 py-2 text-left font-medium"
                    >
                      {person.fullName}
                    </th>
                    {data.weeks.map((week) => {
                      const check = checks.get(`${person.id}:${week.weekDate}`);
                      return (
                        <td key={week.weekDate} className="border-b px-1 py-1">
                          {check ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-auto flex-col items-start gap-0.5 px-1 py-1 touch:min-h-11"
                              aria-label={t('facility.equipment.open', {
                                name: person.fullName,
                                from: dayOf(week.weekFrom),
                                to: dayOf(week.weekDate),
                              })}
                              onClick={() => setOpenId(check.id)}
                            >
                              <Badge variant={STATE_VARIANT[check.status]}>
                                {t(`facility.equipment.state.${check.status}`)}
                              </Badge>
                              {check.faulty > 0 ? (
                                <span className="text-xs text-destructive">
                                  {t('facility.equipment.faulty', { count: check.faulty })}
                                </span>
                              ) : null}
                            </Button>
                          ) : (
                            <span className="px-1 text-xs text-muted-foreground">
                              {t(
                                week.weekDate < data.today
                                  ? 'facility.equipment.state.NONE'
                                  : 'facility.equipment.state.LATER',
                              )}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListCard>
      <p className="mt-2 text-xs text-muted-foreground">{t('facility.equipment.legend')}</p>
      <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpenId(null))}>
        {open ? <CheckDialog key={open.id} check={open} onDone={() => setOpenId(null)} /> : null}
      </Dialog>
      <Dialog open={itemsOpen} onOpenChange={setItemsOpen}>
        {itemsOpen ? <ItemsDialog onDone={() => setItemsOpen(false)} /> : null}
      </Dialog>
    </div>
  );
}

/** One week's sheet: every piece, what is wrong with a photo, and the decision. */
function CheckDialog({ check, onDone }: { check: EquipmentCheck; onDone: () => void }) {
  const { t } = useTranslation();
  const { decide } = useEquipmentMutations();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState(check.decisionNote ?? '');
  const send = (status: 'CONFIRMED' | 'RETURNED') =>
    decide.mutate(
      { id: check.id, status, note: status === 'RETURNED' ? note.trim() : null },
      {
        onSuccess: () => {
          toast.success(
            t(
              status === 'CONFIRMED'
                ? 'facility.equipment.confirmed'
                : 'facility.equipment.returned',
            ),
          );
          onDone();
        },
      },
    );
  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>{check.userName}</DialogTitle>
        <DialogDescription>
          {[
            t('facility.equipment.week', {
              from: dayOf(check.weekFrom),
              to: dayOf(check.weekDate),
            }),
            t('facility.equipment.sentAt', { time: formatUbMinute(check.sentAt) }),
          ].join(' · ')}
        </DialogDescription>
      </DialogHeader>
      <ul className="flex max-h-[50vh] flex-col overflow-y-auto rounded-lg border border-border [scrollbar-width:thin]">
        {check.answers.map((answer) => (
          <li
            key={answer.itemId}
            className="flex flex-col gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium">{answer.itemName}</span>
              <Badge variant={answer.state === 'OK' ? 'success' : 'destructive'}>
                {t(`facility.equipment.item.${answer.state}`)}
              </Badge>
            </div>
            {answer.note ? (
              <p className="break-words text-muted-foreground">{answer.note}</p>
            ) : null}
            {answer.photoUrl ? (
              <a href={answer.photoUrl} target="_blank" rel="noreferrer" className="w-fit">
                <img
                  src={answer.photoUrl}
                  alt={t('facility.equipment.photo')}
                  loading="lazy"
                  className="max-h-48 rounded-md bg-muted object-contain"
                />
              </a>
            ) : null}
          </li>
        ))}
      </ul>
      {check.note ? <p className="text-sm break-words">{check.note}</p> : null}
      {check.decidedByName && check.decidedAt ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={STATE_VARIANT[check.status]}>
            {t(`facility.equipment.state.${check.status}`)}
          </Badge>
          <span className="text-muted-foreground">
            {t('facility.equipment.decidedBy', {
              name: check.decidedByName,
              time: formatUbMinute(check.decidedAt),
            })}
          </span>
        </div>
      ) : null}
      {returning || check.decisionNote ? (
        <Textarea
          rows={2}
          autoFocus={returning}
          readOnly={!returning}
          maxLength={FACILITY_NOTE_MAX}
          value={note}
          aria-label={t('facility.equipment.why')}
          placeholder={t('facility.equipment.why')}
          onChange={(event) => setNote(event.target.value)}
        />
      ) : null}
      <ProblemAlert problem={problemFromError(decide.error)} />
      <DialogFooter>
        {returning ? (
          <>
            <Button type="button" variant="ghost" onClick={() => setReturning(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={note.trim() === '' || decide.isPending}
              onClick={() => send('RETURNED')}
            >
              {t('facility.equipment.return')}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={decide.isPending}
              onClick={() => setReturning(true)}
            >
              {t('facility.equipment.return')}
            </Button>
            {check.status === 'CONFIRMED' ? null : (
              <Button type="button" disabled={decide.isPending} onClick={() => send('CONFIRMED')}>
                {t('facility.equipment.confirm')}
              </Button>
            )}
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

/** What is checked: a name kept as it is left, a switch, and a new one at the end. */
function ItemsDialog({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const items = useEquipmentItems();
  const { saveItem } = useEquipmentMutations();
  const [name, setName] = useState('');
  const [key, setKey] = useState(randomUuid);
  const rows = items.data ?? [];
  const add = () =>
    saveItem.mutate(
      {
        id: null,
        key,
        name: name.trim(),
        sortOrder: Math.max(0, ...rows.map((row) => row.sortOrder)) + 1,
        active: true,
      },
      {
        onSuccess: () => {
          setName('');
          setKey(randomUuid());
        },
      },
    );
  const change = (row: EquipmentItem, values: Partial<EquipmentItem>) => {
    const next = { ...row, ...values };
    if (next.name === '' || (next.name === row.name && next.active === row.active)) return;
    saveItem.mutate({
      id: row.id,
      key: '',
      name: next.name,
      sortOrder: row.sortOrder,
      active: next.active,
    });
  };
  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>{t('facility.equipment.items')}</DialogTitle>
        <DialogDescription>{t('facility.equipment.itemsHint')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={problemFromError(items.error ?? saveItem.error)} />
      <ul className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto [scrollbar-width:thin]">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center gap-3">
            <Input
              // Another person's change comes in with a new value.
              key={row.name}
              defaultValue={row.name}
              maxLength={FACILITY_NAME_MAX}
              aria-label={t('facility.equipment.itemName')}
              className={cn('flex-1', !row.active && 'text-muted-foreground')}
              onBlur={(event) => change(row, { name: event.target.value.trim() })}
            />
            <label className="flex items-center gap-2 text-sm touch:min-h-11">
              <Switch
                checked={row.active}
                disabled={saveItem.isPending}
                onCheckedChange={(active) => change(row, { active })}
              />
              {t('facility.equipment.active')}
            </label>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '' && !saveItem.isPending) add();
        }}
      >
        <Input
          value={name}
          maxLength={FACILITY_NAME_MAX}
          aria-label={t('facility.equipment.newItem')}
          placeholder={t('facility.equipment.newItem')}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={name.trim() === '' || saveItem.isPending}>
          <Plus />
          {t('facility.equipment.add')}
        </Button>
      </form>
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {t('common.close')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
