import { PAYROLL_LIMITS, PAYROLL_TURN_LIMITS, turnDays } from '@tugeel/shared/payroll';
import { businessDate } from '@tugeel/shared/time';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DateInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  LinkRow,
  ListCard,
  ListTable,
  SkeletonRows,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useCreateParam } from '@/lib/use-create-param';
import { randomUuid } from '@/lib/uuid';
import {
  type PayrollRunDetail,
  type PayrollTurnPerson,
  usePayrollMutations,
  useTurnPeople,
  useTurns,
} from './payroll-api';
import { money } from './payroll-helpers';
import { RunStatusBadge } from './payroll-kit';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'employee', kind: 'text', weight: 3, min: 8 },
  // «2026-12-07 – 2026-12-15» whole, on an upright tablet too.
  { key: 'days', kind: 'text', min: 14 },
  { key: 'count', kind: 'count', width: 5, drop: 2 },
  { key: 'status', kind: 'status', width: 7.75 },
  { key: 'gross', kind: 'money', width: 9.5, drop: 1 },
  { key: 'net', kind: 'money' },
  { key: 'unscored', kind: 'status', width: 7, drop: 3 },
  { key: 'chevron', kind: 'chevron' },
];

interface Days {
  from: string;
  to: string;
}
interface TurnChoice extends Days {
  userId: number;
}

/** What is wrong with a turn's days, by field; the api asks the same. */
function daysErrors({ from, to }: Days): Partial<Record<keyof Days, string>> {
  if (from === '') return { from: 'validation.date' };
  if (to === '') return { to: 'validation.date' };
  if (to < from) return { to: 'payroll.web.turns.toBeforeFrom' };
  if (to > businessDate()) return { to: 'payroll.web.turns.toInFuture' };
  if (turnDays(from, to) > PAYROLL_TURN_LIMITS.maxDays) return { to: 'payroll.web.turns.tooLong' };
  return {};
}

function DaysFields(props: {
  days: Days;
  errors: Partial<Record<keyof Days, string>>;
  onChange: (days: Days) => void;
}) {
  const { t } = useTranslation();
  const { days } = props;
  const valid = Object.keys(daysErrors(days)).length === 0;
  return (
    <div className="@container flex flex-col gap-1.5">
      <div className="grid gap-4 @sm:grid-cols-2">
        <FormField
          label={t('payroll.web.turns.from')}
          htmlFor="turn-from"
          error={props.errors.from}
        >
          <DateInput
            id="turn-from"
            required
            value={days.from}
            onChange={(from) => props.onChange({ ...days, from })}
          />
        </FormField>
        <FormField label={t('payroll.web.turns.to')} htmlFor="turn-to" error={props.errors.to}>
          <DateInput
            id="turn-to"
            required
            value={days.to}
            onChange={(to) => props.onChange({ ...days, to })}
          />
        </FormField>
      </div>
      <p className="text-xs text-muted-foreground">
        {valid
          ? t('payroll.web.turns.daysTotal', { days: turnDays(days.from, days.to) })
          : t('payroll.web.turns.daysHint')}
      </p>
    </div>
  );
}

/** The turn a person's pay is most likely wanted for: the oldest finished one, else the running one. */
function likelyTurn(person: PayrollTurnPerson | undefined): Days {
  const found = person?.unpaid.find((stretch) => !stretch.running) ?? person?.unpaid[0];
  return { from: found?.from ?? '', to: found?.to ?? '' };
}

function NewTurnDialog(props: {
  people: readonly PayrollTurnPerson[];
  choice: TurnChoice | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const mutations = usePayrollMutations();
  const action = useAction();
  const key = useRef(randomUuid());
  const [userId, setUserId] = useState(props.choice ? String(props.choice.userId) : '');
  const [days, setDays] = useState<Days>({
    from: props.choice?.from ?? '',
    to: props.choice?.to ?? '',
  });
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Partial<Record<keyof Days | 'userId', string>>>({});
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = {
      ...(userId === '' ? { userId: 'validation.required' } : {}),
      ...daysErrors(days),
    };
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const created: { id: number | null } = { id: null };
    const ok = await action.run(async () => {
      const run = await mutations.createTurn.mutateAsync({
        key: key.current,
        userId: Number(userId),
        ...days,
        note: note.trim() === '' ? null : note.trim(),
      });
      created.id = run.id;
    });
    if (ok && created.id !== null) {
      toast.success(t('payroll.web.turns.created'));
      void navigate(`/hr/payroll/turns/${created.id}`, { replace: true });
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="sm">
        <DialogHeader>
          <DialogTitle>{t('payroll.web.turns.create')}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <FormField
            label={t('payroll.web.turns.employee')}
            htmlFor="turn-user"
            error={errors.userId}
          >
            <NativeSelect
              id="turn-user"
              autoFocus={props.choice === null}
              value={userId}
              onChange={(event) => {
                setUserId(event.target.value);
                setDays(
                  likelyTurn(props.people.find((row) => String(row.userId) === event.target.value)),
                );
              }}
            >
              <option value="">{t('payroll.web.turns.chooseEmployee')}</option>
              {props.people
                .filter((row) => row.hasTerms)
                .map((row) => (
                  <option key={row.userId} value={row.userId}>
                    {row.fullName}
                  </option>
                ))}
            </NativeSelect>
          </FormField>
          <DaysFields days={days} errors={errors} onChange={setDays} />
          <FormField label={t('payroll.web.runs.note')} htmlFor="turn-note">
            <Input
              id="turn-note"
              maxLength={PAYROLL_LIMITS.maxNote}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </FormField>
          <DialogFormFooter
            pending={mutations.createTurn.isPending}
            onCancel={props.onClose}
            submitLabel={t('payroll.web.runs.build')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Other days for a turn that is not approved. */
export function TurnDaysDialog(props: {
  run: PayrollRunDetail & { turn: NonNullable<PayrollRunDetail['turn']> };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePayrollMutations();
  const action = useAction();
  const [days, setDays] = useState<Days>({ from: props.run.turn.from, to: props.run.turn.to });
  const [errors, setErrors] = useState<Partial<Record<keyof Days, string>>>({});
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = daysErrors(days);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const ok = await action.run(() =>
      mutations.changeTurn.mutateAsync({ id: props.run.id, ...days }),
    );
    if (ok) {
      toast.success(t('payroll.web.turns.daysSaved'));
      props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="sm">
        <DialogHeader>
          <DialogTitle>{t('payroll.web.turns.changeDays')}</DialogTitle>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('payroll.web.turns.changeDaysHint')}
          </p>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <DaysFields days={days} errors={errors} onChange={setDays} />
          <DialogFormFooter
            pending={mutations.changeTurn.isPending}
            onCancel={props.onClose}
            submitLabel={t('payroll.web.runs.build')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The turns the punches show that nobody opened yet, one row a stretch of days. */
function UnpaidTurns(props: {
  people: readonly PayrollTurnPerson[];
  onOpen: ((choice: TurnChoice) => void) | null;
}) {
  const { t } = useTranslation();
  const rows = props.people.flatMap((person) =>
    person.unpaid.map((stretch) => ({ person, stretch })),
  );
  if (rows.length === 0) return null;
  return (
    <section
      aria-label={t('payroll.web.turns.unpaid')}
      className="@container mb-4 rounded-2xl border bg-card"
    >
      <div className="border-b px-4 py-3">
        <h2 className="font-semibold">{t('payroll.web.turns.unpaid')}</h2>
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('payroll.web.turns.unpaidHint')}
        </p>
      </div>
      <ul className="divide-y divide-border/80">
        {rows.map(({ person, stretch }) => (
          <li
            key={`${person.userId}:${stretch.from}`}
            className="grid grid-cols-[minmax(0,1fr)_13rem_11rem] items-center gap-x-5 px-4 py-2.5 @2xl:grid-cols-[minmax(0,1fr)_13rem_18rem]"
          >
            <div>
              <p className="font-medium">{person.fullName}</p>
              <p className="text-xs text-muted-foreground">{person.position}</p>
            </div>
            <div>
              <p className="font-mono whitespace-nowrap">
                {t('payroll.web.turns.range', { from: stretch.from, to: stretch.to })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('payroll.web.turns.workedDays', { days: stretch.workedDays })}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5 @2xl:flex-row @2xl:items-center @2xl:justify-end">
              {stretch.running ? (
                <Badge variant="outline">{t('payroll.web.turns.running')}</Badge>
              ) : null}
              {!person.hasTerms ? (
                <Badge variant="warning">{t('payroll.web.turns.noSalary')}</Badge>
              ) : props.onOpen ? (
                <Button
                  variant={stretch.running ? 'outline' : 'default'}
                  size="sm"
                  onClick={() =>
                    props.onOpen?.({ userId: person.userId, from: stretch.from, to: stretch.to })
                  }
                >
                  {t('payroll.web.turns.open')}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * «Ээлжийн тооцоо» (ADR-0402, hr.payroll.view): the pay of the people off the month's run, one turn
 * at a time. Bto shows the turns their punches make and HR opens the pay when the turn is handed over.
 */
export function PayrollTurnsPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const turns = useTurns();
  const people = useTurnPeople();
  const [creatingOpen, setCreatingOpen] = useCreateParam();
  const [choice, setChoice] = useState<TurnChoice | null>(null);
  const rows = turns.data ?? [];
  const everybody = people.data ?? [];
  const nobody = people.data !== undefined && everybody.length === 0;
  return (
    <div>
      <PageHeader
        title={t('payroll.web.turns.title')}
        description={t('payroll.web.turns.description')}
        actions={
          canManage && everybody.length > 0 ? (
            <Button
              size="sm"
              onClick={() => {
                setChoice(null);
                setCreatingOpen(true);
              }}
            >
              <Plus />
              {t('payroll.web.turns.create')}
            </Button>
          ) : null
        }
      />
      <ProblemAlert
        problem={problemFromError(turns.error ?? people.error)}
        onRetry={() => {
          void turns.refetch();
          void people.refetch();
        }}
      />
      <UnpaidTurns
        people={everybody}
        onOpen={
          canManage
            ? (next) => {
                setChoice(next);
                setCreatingOpen(true);
              }
            : null
        }
      />
      <ListCard scroll>
        {turns.data && rows.length === 0 ? (
          <EmptyState
            title={nobody ? t('payroll.web.turns.nobody') : t('payroll.web.turns.empty')}
            icon={ArrowLeftRight}
          />
        ) : (
          <ListTable columns={COLUMNS}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('payroll.web.turns.employee')}</TableHead>
                <TableHead>{t('payroll.web.turns.turn')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.turns.days')}</TableHead>
                <TableHead>{t('payroll.web.runs.status')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.run.columns.gross')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.runs.net')}</TableHead>
                <TableHead>{t('payroll.web.runs.unscored')}</TableHead>
                <ChevronHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {turns.isPending ? <SkeletonRows columns={8} /> : null}
              {rows.map((row) => (
                <LinkRow key={row.id} to={`/hr/payroll/turns/${row.id}`}>
                  <TableCell className="truncate">
                    <Link
                      to={`/hr/payroll/turns/${row.id}`}
                      className="font-medium text-link hover:underline"
                    >
                      {row.turn?.fullName}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono">
                    {t('payroll.web.turns.range', { from: row.turn?.from, to: row.turn?.to })}
                  </TableCell>
                  <TableCell className="text-right font-mono">{row.turn?.days}</TableCell>
                  <TableCell>
                    <RunStatusBadge status={row.status} />
                  </TableCell>
                  <TableCell className="text-right font-mono">{money(row.totals.gross)}</TableCell>
                  <TableCell className="text-right font-mono">{money(row.totals.net)}</TableCell>
                  <TableCell>
                    {row.status === 'DRAFT' && row.unscoredCount > 0 ? (
                      <Badge variant="warning">
                        {t('payroll.web.runs.unscoredCount', { count: row.unscoredCount })}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">{t('common.none')}</span>
                    )}
                  </TableCell>
                </LinkRow>
              ))}
            </TableBody>
          </ListTable>
        )}
      </ListCard>
      {creatingOpen && canManage && people.data ? (
        <NewTurnDialog
          people={everybody}
          choice={choice}
          onClose={() => {
            setChoice(null);
            setCreatingOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
