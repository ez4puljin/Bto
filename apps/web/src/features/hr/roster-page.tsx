import { type RosterShift, type ShiftHours } from '@tugeel/shared/hr';
import { addDays, businessDate } from '@tugeel/shared/time';
import {
  ArrowLeftRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  CopyPlus,
  Eraser,
  Moon,
  PaintRoller,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { LeaveGuard } from '@/components/leave-guard';
import { EmptyState, FilterBar, ListCard, SearchField, SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/tooltip';
import { shiftMonth, weekdayOf } from '@/lib/calendar';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { WEEKDAYS } from './hr-helpers';
import {
  type HrRosterCell,
  type HrRosterCellRequest,
  type HrRosterPerson,
  useReadRoster,
  useRoster,
  useRosterMutations,
  useTeamSwaps,
} from './roster-api';
import {
  datesIn,
  type DayFace,
  faceOf,
  rangeOf,
  ROSTER_VIEWS,
  type RosterView,
  sameHours,
  shiftIndex,
  tintOf,
  useDayName,
  useFaceText,
} from './roster-helpers';
import { RosterShiftsDialog } from './roster-shifts-dialog';
import { TeamSwapsDialog } from './roster-swaps-dialog';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (userId: number, date: string) => `${userId}:${date}`;
const dotted = (date: string) => date.replaceAll('-', '.');

/**
 * What attendance says against the plan: a shift nobody came to or came late to, an approved absence,
 * and somebody who came on a day off (a swap nobody asked for shows here on both people). A day
 * without a shift is only said when the person came.
 */
function attendanceOf(cell: HrRosterCell): 'ABSENT' | 'LATE' | 'LEAVE' | 'AWAY' | 'CAME' | null {
  if (cell.status === null) return null;
  if (cell.status === 'LEAVE' || cell.status === 'AWAY') return cell.status;
  const planned = cell.source !== 'COMPANY' && cell.works;
  if (cell.status === 'ABSENT') return planned ? 'ABSENT' : null;
  if (cell.status === 'OFF') return null;
  if (!planned) return 'CAME';
  return cell.lateMinutes > 0 ? 'LATE' : null;
}

/** What a press on a day writes. */
type Brush = { kind: 'SHIFT'; shift: RosterShift } | { kind: 'OFF' } | { kind: 'CLEAR' };
type Drafts = ReadonlyMap<string, HrRosterCellRequest>;

const cellFor = (brush: Brush, userId: number, date: string): HrRosterCellRequest =>
  brush.kind === 'SHIFT'
    ? {
        userId,
        date,
        kind: 'SHIFT',
        shift: {
          start: brush.shift.start,
          end: brush.shift.end,
          breakMinutes: brush.shift.breakMinutes,
        },
      }
    : { userId, date, kind: brush.kind, shift: null };

/** The draft says what is saved already. */
function isSaved(cell: HrRosterCell, draft: HrRosterCellRequest): boolean {
  if (draft.kind === 'CLEAR') return cell.source !== 'ROSTER';
  if (cell.source !== 'ROSTER') return false;
  if (draft.kind === 'OFF') return !cell.works;
  const hours: ShiftHours | null =
    cell.start === null || cell.end === null
      ? null
      : { start: cell.start, end: cell.end, breakMinutes: cell.breakMinutes };
  return sameHours(hours, draft.shift ?? null);
}

/**
 * «Ээлжийн хуваарь» (ADR-0391): the people one leads by day, painted with the named shifts. A brush
 * is chosen above the grid, a press on a day (or a drag along it) paints it, and everything painted
 * is kept as a draft until «Хадгалах». Past days show what attendance says of them.
 */
export function RosterPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const canManage = useHasPermission('hr.attendance.manage');
  const leader = useHasPermission('hr.team.manage') || canManage;
  const today = businessDate();
  const view: RosterView =
    ROSTER_VIEWS.find((value) => value === params.get('view')) ?? ROSTER_VIEWS[0];
  const dateParam = params.get('date') ?? '';
  const date = DATE.test(dateParam) ? dateParam : today;
  const range = rangeOf(view, date);
  const roster = useRoster(range);
  const readRoster = useReadRoster();
  const openSwaps = useTeamSwaps(true);
  const mutations = useRosterMutations();
  const action = useAction();
  const position = params.get('position') ?? '';
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<number | 'OFF' | 'CLEAR'>(0);
  const [drafts, setDrafts] = useState<Drafts>(new Map());
  const [editingShifts, setEditingShifts] = useState(false);
  const [showingSwaps, setShowingSwaps] = useState(false);
  const [copying, setCopying] = useState(false);

  const board = roster.data;
  const shifts = useMemo(() => board?.shifts ?? [], [board]);
  const days = datesIn(range);
  const pickedShift = typeof picked === 'number' ? shifts[picked] : undefined;
  const brush: Brush = pickedShift
    ? { kind: 'SHIFT', shift: pickedShift }
    : { kind: picked === 'CLEAR' ? 'CLEAR' : 'OFF' };
  const everybody = board?.people ?? [];
  const positions = [...new Set(everybody.flatMap((person) => person.position ?? []))];
  const needle = query.trim().toLocaleLowerCase('mn');
  const people = everybody.filter(
    (person) =>
      (position === '' || person.position === position) &&
      person.fullName.toLocaleLowerCase('mn').includes(needle),
  );
  const editable = people.some((person) => person.editable);
  const swapCount = openSwaps.data?.length ?? 0;

  const paint = (cells: HrRosterCellRequest[], toggle = false) => {
    setDrafts((previous) => {
      const next = new Map(previous);
      for (const cell of cells) {
        const key = keyOf(cell.userId, cell.date);
        const before = previous.get(key);
        const saved = everybody
          .find((person) => person.userId === cell.userId)
          ?.days.find((day) => day.date === cell.date);
        const again =
          toggle &&
          before !== undefined &&
          before.kind === cell.kind &&
          sameHours(before.shift ?? null, cell.shift ?? null);
        if (again || (saved && isSaved(saved, cell))) next.delete(key);
        else next.set(key, cell);
      }
      return next;
    });
  };
  const paintRow = (person: HrRosterPerson) =>
    paint(days.filter((day) => day >= today).map((day) => cellFor(brush, person.userId, day)));
  /** The week before, day by day, onto the days still to come. */
  const copyWeek = async () => {
    setCopying(true);
    await action.run(async () => {
      const last = await readRoster({ from: addDays(range.from, -7), to: addDays(range.to, -7) });
      const chosen = new Set(people.filter((row) => row.editable).map((row) => row.userId));
      const cells = last.people
        .filter((person) => chosen.has(person.userId))
        .flatMap((person) =>
          person.days
            .filter((day) => day.source === 'ROSTER' && addDays(day.date, 7) >= today)
            .map((day): HrRosterCellRequest => {
              const shift =
                day.start !== null && day.end !== null
                  ? { start: day.start, end: day.end, breakMinutes: day.breakMinutes }
                  : null;
              return {
                userId: person.userId,
                date: addDays(day.date, 7),
                kind: shift ? 'SHIFT' : 'OFF',
                shift,
              };
            }),
        );
      if (cells.length === 0) toast.info(t('hr.roster.nothingToCopy'));
      else paint(cells);
    });
    setCopying(false);
  };
  const save = async () => {
    const ok = await action.run(() => mutations.save.mutateAsync([...drafts.values()]));
    if (!ok) return;
    setDrafts(new Map());
    toast.success(t('hr.roster.saved'));
  };
  const move = (steps: number) =>
    setParam(
      'date',
      view === 'MONTH'
        ? `${shiftMonth(range.from.slice(0, 7), steps)}-01`
        : addDays(range.from, steps * 7),
    );

  // Whom nobody gave a shift: everybody here works by the roster (ADR-0396).
  const unplanned = people
    .filter((person) => person.editable)
    .map(
      (person) =>
        person.days.filter(
          (cell) =>
            faceOf(cell, drafts.get(keyOf(person.userId, cell.date))).kind === 'NONE' &&
            cell.date >= today,
        ).length,
    )
    .filter((count) => count > 0);
  const unplannedDays = unplanned.reduce((sum, count) => sum + count, 0);

  return (
    <div>
      <PageHeader
        title={t('hr.roster.title')}
        description={t('hr.roster.description')}
        actions={
          <>
            {leader ? (
              <Button variant="outline" size="sm" onClick={() => setEditingShifts(true)}>
                <Clock />
                {t('hr.roster.shifts.open')}
              </Button>
            ) : null}
            <Button
              variant={swapCount > 0 ? 'default' : 'outline'}
              size="sm"
              onClick={() => setShowingSwaps(true)}
            >
              <ArrowLeftRight />
              {swapCount > 0 ? t('hr.swaps.openCount', { count: swapCount }) : t('hr.swaps.open')}
            </Button>
          </>
        }
      />
      <FilterBar
        end={
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={t(view === 'MONTH' ? 'hr.roster.prevMonth' : 'hr.roster.prevWeek')}
              onClick={() => move(-1)}
            >
              <ChevronLeft />
            </Button>
            <span className="min-w-44 text-center font-mono text-sm font-medium" aria-live="polite">
              {view === 'MONTH'
                ? dotted(range.from.slice(0, 7))
                : `${dotted(range.from)} – ${dotted(range.to.slice(5))}`}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={t(view === 'MONTH' ? 'hr.roster.nextMonth' : 'hr.roster.nextWeek')}
              onClick={() => move(1)}
            >
              <ChevronRight />
            </Button>
          </div>
        }
      >
        <SegmentedControl
          name={t('hr.roster.view')}
          options={ROSTER_VIEWS}
          value={view}
          label={(value) => t(`hr.roster.views.${value}`)}
          onChange={(value) => setParam('view', value === 'WEEK' ? null : value)}
        />
        {positions.length > 1 ? (
          <NativeSelect
            variant="filter"
            aria-label={t('hr.roster.position')}
            value={position}
            onChange={(event) => setParam('position', event.target.value || null)}
          >
            <option value="">{t('hr.roster.allPositions')}</option>
            {positions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <SearchField
          aria-label={t('hr.roster.search')}
          placeholder={t('hr.roster.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </FilterBar>
      <div className="flex flex-col gap-3">
        <ProblemAlert
          problem={action.problem ?? problemFromError(roster.error)}
          onRetry={action.problem ? undefined : roster.refetch}
        />
        {unplannedDays > 0 ? (
          <p className="flex items-center gap-2 text-[0.8125rem] text-warning">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            {t('hr.roster.unplanned', { people: unplanned.length, days: unplannedDays })}
          </p>
        ) : null}
        {editable ? (
          <div
            role="radiogroup"
            aria-label={t('hr.roster.brush')}
            className="flex flex-wrap items-center gap-2"
          >
            {shifts.map((shift, index) => (
              <BrushButton
                key={shift.name}
                chosen={picked === index}
                tint={tintOf(index)}
                onChoose={() => setPicked(index)}
              >
                {shift.name}
                <span className="font-mono text-xs text-muted-foreground">
                  {shift.start}–{shift.end}
                </span>
              </BrushButton>
            ))}
            <BrushButton chosen={picked === 'OFF'} tint="bg-fill" onChoose={() => setPicked('OFF')}>
              <Moon aria-hidden className="size-3.5" />
              {t('hr.roster.off')}
            </BrushButton>
            <BrushButton
              chosen={picked === 'CLEAR'}
              tint="bg-background"
              onChoose={() => setPicked('CLEAR')}
            >
              <Eraser aria-hidden className="size-3.5" />
              {t('hr.roster.clear')}
            </BrushButton>
            {view === 'WEEK' ? (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-link"
                pending={copying}
                onClick={() => void copyWeek()}
              >
                <CopyPlus />
                {t('hr.roster.copyWeek')}
              </Button>
            ) : null}
          </div>
        ) : null}
        <ListCard scroll>
          {board && people.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              title={t(everybody.length === 0 ? 'hr.roster.nobody' : 'hr.roster.noMatch')}
            />
          ) : (
            <Grid
              view={view}
              days={days}
              today={today}
              people={people}
              shifts={shifts}
              drafts={drafts}
              brush={brush}
              openCards={canManage}
              onPaint={paint}
              onPaintRow={paintRow}
            />
          )}
        </ListCard>
        {drafts.size > 0 ? (
          <StickyActions summary={t('hr.roster.changed', { count: drafts.size })}>
            <Button variant="outline" onClick={() => setDrafts(new Map())}>
              {t('common.cancel')}
            </Button>
            <Button pending={mutations.save.isPending} onClick={() => void save()}>
              {t('common.save')}
            </Button>
          </StickyActions>
        ) : null}
      </div>
      {editingShifts && board ? (
        <RosterShiftsDialog shifts={shifts} onClose={() => setEditingShifts(false)} />
      ) : null}
      {showingSwaps ? (
        <TeamSwapsDialog shifts={shifts} onClose={() => setShowingSwaps(false)} />
      ) : null}
      <LeaveGuard
        when={drafts.size > 0}
        title={t('hr.roster.leave.title')}
        description={t('hr.roster.leave.description')}
        leaveLabel={t('hr.roster.leave.confirm')}
      />
    </div>
  );
}

function BrushButton(props: {
  chosen: boolean;
  tint: string;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.chosen}
      className={cn(
        'inline-flex h-8.5 items-center gap-2 rounded-full px-3.5 text-[0.8125rem] font-medium ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11',
        props.tint,
        props.chosen && 'ring-2 ring-primary',
      )}
      onClick={props.onChoose}
    >
      {props.children}
    </button>
  );
}

/** The names stay while the days scroll sideways, the days while the people scroll. */
const NAMES = 'sticky left-0 z-10 bg-card';
const DAYS = 'sticky top-0 z-10 bg-card';

function Grid(props: {
  view: RosterView;
  days: readonly string[];
  today: string;
  people: readonly HrRosterPerson[];
  shifts: readonly RosterShift[];
  drafts: Drafts;
  brush: Brush;
  /** The names open the cards, where a person is put on the roster and taken off it. */
  openCards: boolean;
  onPaint: (cells: HrRosterCellRequest[], toggle?: boolean) => void;
  onPaintRow: (person: HrRosterPerson) => void;
}) {
  const { t } = useTranslation();
  const month = props.view === 'MONTH';
  // The people come sorted by position: a heading before each.
  const groups: { name: string; people: HrRosterPerson[] }[] = [];
  for (const person of props.people) {
    const name = person.position ?? t('hr.roster.noPosition');
    const last = groups.at(-1);
    if (last?.name === name) last.people.push(person);
    else groups.push({ name, people: [person] });
  }
  return (
    <table className="w-full border-separate border-spacing-0 text-sm select-none">
      <thead>
        <tr>
          <th
            className={cn(
              NAMES,
              'top-0 z-20 h-10 min-w-48 border-b px-3 text-left text-xs font-medium text-muted-foreground',
            )}
          >
            {t('hr.roster.employee')}
          </th>
          {props.days.map((day) => (
            <th
              key={day}
              scope="col"
              aria-current={day === props.today ? 'date' : undefined}
              className={cn(
                DAYS,
                'border-b px-0.5 text-center text-xs font-medium text-muted-foreground',
                month ? 'min-w-8' : 'min-w-24',
                weekdayOf(day) > 4 && 'text-destructive',
                day === props.today && 'bg-info-soft text-link',
              )}
            >
              <span className="block font-mono">
                {month ? String(Number(day.slice(8))) : day.slice(5).replace('-', '.')}
              </span>
              <span className="block">{t(`hr.weekdays.${WEEKDAYS[weekdayOf(day)] ?? 'd0'}`)}</span>
            </th>
          ))}
        </tr>
      </thead>
      {groups.map((group) => (
        <tbody key={group.name}>
          <tr>
            <th
              colSpan={props.days.length + 1}
              scope="colgroup"
              className="border-b bg-table-head px-3 py-1.5 text-left text-xs font-semibold"
            >
              <span className="sticky left-3">{group.name}</span>
            </th>
          </tr>
          {group.people.map((person) => (
            <tr key={person.userId}>
              <th
                scope="row"
                className={cn(NAMES, 'border-b px-3 py-1 text-left font-medium whitespace-nowrap')}
              >
                <span className="flex items-center justify-between gap-2">
                  {props.openCards ? (
                    <Link to={`/hr/staff/${person.userId}`} className="hover:underline">
                      {person.fullName}
                    </Link>
                  ) : (
                    person.fullName
                  )}
                  {person.editable ? (
                    <Hint label={t('hr.roster.paintRow')}>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t('hr.roster.paintRowFor', { name: person.fullName })}
                        onClick={() => props.onPaintRow(person)}
                      >
                        <PaintRoller />
                      </Button>
                    </Hint>
                  ) : null}
                </span>
              </th>
              {person.days.map((cell) => (
                <DayCell
                  key={cell.date}
                  compact={month}
                  person={person}
                  cell={cell}
                  draft={props.drafts.get(keyOf(person.userId, cell.date))}
                  shifts={props.shifts}
                  brush={props.brush}
                  onPaint={props.onPaint}
                />
              ))}
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

function DayCell(props: {
  compact: boolean;
  person: HrRosterPerson;
  cell: HrRosterCell;
  draft: HrRosterCellRequest | undefined;
  shifts: readonly RosterShift[];
  brush: Brush;
  onPaint: (cells: HrRosterCellRequest[], toggle?: boolean) => void;
}) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const faceText = useFaceText(props.shifts);
  const { person, cell, draft } = props;
  const face = faceOf(cell, draft);
  const text = faceText(face);
  const seen = attendanceOf(cell);
  const attendance =
    seen === null
      ? null
      : seen === 'LATE'
        ? t('hr.roster.late', { minutes: cell.lateMinutes })
        : t(`hr.roster.seen.${seen}`);
  const missed = seen === 'ABSENT';
  const named = shiftIndex(props.shifts, face.hours) >= 0;
  const label = [
    person.fullName,
    dayName(cell.date),
    text,
    ...(face.kind === 'SHIFT' && named && face.hours
      ? [`${face.hours.start}–${face.hours.end}`]
      : []),
    ...(attendance ? [attendance] : []),
  ].join(', ');
  const paint = (toggle: boolean) =>
    props.onPaint([cellFor(props.brush, person.userId, cell.date)], toggle);
  const body = props.compact ? (
    <CompactFace face={face} marked={attendance !== null} missed={missed} />
  ) : (
    <>
      <span
        className={cn(
          'block truncate text-[0.8125rem] font-medium',
          face.kind !== 'SHIFT' && 'font-normal text-muted-foreground',
        )}
      >
        {text}
      </span>
      {face.kind === 'SHIFT' && named && face.hours ? (
        <span className="block font-mono text-xs text-muted-foreground">
          {face.hours.start}–{face.hours.end}
        </span>
      ) : null}
      {attendance ? (
        <span
          className={cn(
            'block truncate text-xs font-medium',
            missed ? 'text-destructive' : 'text-warning',
          )}
        >
          {attendance}
        </span>
      ) : null}
    </>
  );
  const look = cn(
    'block w-full rounded-lg text-center',
    props.compact ? 'h-8 px-0.5 leading-8' : 'min-h-11 px-1 py-1',
    face.kind === 'SHIFT' && tintOf(shiftIndex(props.shifts, face.hours)),
    face.kind === 'OFF' && 'bg-canvas',
    face.kind === 'NONE' && 'border border-dashed border-input/60',
    face.inherited && face.kind === 'SHIFT' && 'bg-fill',
    draft && 'ring-2 ring-primary',
  );
  return (
    <td className="border-b p-0.5 align-middle">
      {person.editable ? (
        <button
          type="button"
          aria-label={label}
          title={props.compact ? label : undefined}
          className={cn(
            look,
            'cursor-pointer outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11',
          )}
          onClick={() => paint(true)}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse' && event.buttons === 1) paint(false);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse' && event.buttons === 1) paint(false);
          }}
          onDragStart={(event) => event.preventDefault()}
        >
          {body}
        </button>
      ) : (
        <span className={look} title={props.compact ? label : undefined}>
          {body}
        </span>
      )}
    </td>
  );
}

/** A month's day in two rem: the hour the shift starts, a dot when attendance says something. */
function CompactFace(props: { face: DayFace; marked: boolean; missed: boolean }) {
  return (
    <span aria-hidden className="relative block text-xs font-semibold">
      {props.face.kind === 'SHIFT' ? (
        (props.face.hours?.start.replace(/^0/, '').replace(/:00$/, '') ?? '•')
      ) : (
        <span className="font-normal text-muted-foreground">
          {props.face.kind === 'OFF' ? '–' : ''}
        </span>
      )}
      {props.marked ? (
        <span
          className={cn(
            'absolute top-1 right-0.5 size-1.5 rounded-full',
            props.missed ? 'bg-destructive' : 'bg-warning',
          )}
        />
      ) : null}
      {props.face.kind === 'NONE' ? '\u00a0' : null}
    </span>
  );
}
