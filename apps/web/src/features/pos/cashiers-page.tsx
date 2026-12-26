import { KeyRound, LockOpen, Pencil, Plus, Store, UserRoundCheck, UserRoundX } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { CheckboxGroup } from '@/components/checkbox-group';
import { DialogFormFooter, FormField } from '@/components/form';
import { EmptyState, ListCard, RowAction } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/features/hr/hr-kit';
import { type HrStaff, useStaff } from '@/features/hr/workforce-api';
import { useUsers } from '@/features/identity/api';
import { localPhone } from '@/features/partners/phone';
import { formatUbDateTime, formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useCreateParam } from '@/lib/use-create-param';
import { cn } from '@/lib/utils';
import { type Cashier, type Till, useCashiers, usePosMutations, useTills } from './api';
import { ActiveBadge } from './badges';

/** A till's mark on its section, taken in turn: its own colour tells one till from the next. */
const TILL_TONES = [
  { bar: 'bg-chart-1', code: 'bg-chart-1/15' },
  { bar: 'bg-chart-3', code: 'bg-chart-3/15' },
  { bar: 'bg-chart-4', code: 'bg-chart-4/15' },
  { bar: 'bg-chart-2', code: 'bg-chart-2/15' },
  { bar: 'bg-chart-5', code: 'bg-chart-5/20' },
] as const;
const PLAIN_TONE = { bar: 'bg-border', code: 'bg-fill' } as const;

const isWorking = (cashier: Cashier) =>
  cashier.status === 'ACTIVE' && cashier.userStatus === 'ACTIVE';

/**
 * «Кассчид» (ADR-0063 #6): who works the tills and their PINs, set by the admin, never shown. One
 * section per till (owner 2026-12-25): the people chosen for it, then those who work every till,
 * then whoever is switched off. A person opens their employee page; one of two tills stands in both.
 */
export function PosCashiersPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('pos.manage');
  const canViewStaff = useHasPermission('hr.attendance.view');
  const cashiers = useCashiers();
  const tills = useTills();
  const staff = useStaff(canViewStaff);
  const staffById = useMemo(
    () => new Map((staff.data ?? []).map((row) => [row.userId, row])),
    [staff.data],
  );
  const tillCodes = useMemo(
    () => new Map((tills.data ?? []).map((till) => [till.id, till.code])),
    [tills.data],
  );
  const [adding, setAdding] = useCreateParam();
  const [editing, setEditing] = useState<Cashier | null>(null);
  const mutations = usePosMutations();
  const action = useAction();

  const toggle = (cashier: Cashier) => {
    void action.run(async () => {
      await mutations.setCashierStatus.mutateAsync({
        userId: cashier.userId,
        status: cashier.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
      });
      toast.success(t('pos.cashiers.statusChanged'));
    });
  };
  const unlock = (cashier: Cashier) => {
    void action.run(async () => {
      await mutations.unlockCashier.mutateAsync(cashier.userId);
      toast.success(t('pos.cashiers.unlocked'));
    });
  };

  const all = cashiers.data ?? [];
  const working = all.filter(isWorking);
  const everywhere = working.filter((cashier) => cashier.tillIds.length === 0);
  const off = all.filter((cashier) => !isWorking(cashier));
  const usedTills = new Set(working.flatMap((cashier) => cashier.tillIds));
  // A till that stopped still shows whoever is left with it alone, so nobody drops off the page.
  const shownTills = (tills.data ?? []).filter(
    (till) => till.status === 'ACTIVE' || usedTills.has(till.id),
  );
  const unknownTills = [...usedTills].filter((id) => !tillCodes.has(id));

  const card = (cashier: Cashier, sectionTill: number | null) => (
    <CashierCard
      key={cashier.userId}
      cashier={cashier}
      staff={staffById.get(cashier.userId)}
      // Someone outside the staff list has no employee page to open.
      linked={canViewStaff && (staff.isPending || staffById.has(cashier.userId))}
      tillCodes={cashier.tillIds
        .filter((id) => id !== sectionTill)
        .map((id) => tillCodes.get(id) ?? `#${id}`)}
      canManage={canManage}
      onEdit={() => setEditing(cashier)}
      onToggle={() => toggle(cashier)}
      onUnlock={() => unlock(cashier)}
    />
  );
  const atTill = (id: number) =>
    working.filter((cashier) => cashier.tillIds.includes(id)).map((cashier) => card(cashier, id));

  return (
    <div>
      <PageHeader
        title={t('pos.cashiers.title')}
        description={t('pos.cashiers.description')}
        actions={
          canManage ? (
            <Button onClick={() => setAdding(true)}>
              <Plus />
              {t('pos.actions.newCashier')}
            </Button>
          ) : null
        }
      />
      <ProblemAlert
        problem={
          problemFromError(cashiers.error) ?? problemFromError(tills.error) ?? action.problem
        }
      />
      {cashiers.isPending || tills.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : all.length === 0 ? (
        cashiers.isError ? null : (
          <ListCard>
            <EmptyState icon={KeyRound} title={t('pos.cashiers.empty')} />
          </ListCard>
        )
      ) : (
        <div className="flex flex-col gap-4">
          {shownTills.map((till, index) => (
            <CashierSection
              key={till.id}
              tone={TILL_TONES[index % TILL_TONES.length] ?? PLAIN_TONE}
              mark={till.code}
              title={till.name}
              hint={till.warehouseName}
              badge={till.status === 'ACTIVE' ? null : <ActiveBadge status={till.status} />}
              empty={t('pos.cashiers.tillEmpty')}
            >
              {atTill(till.id)}
            </CashierSection>
          ))}
          {unknownTills.map((id) => (
            <CashierSection key={id} tone={PLAIN_TONE} mark={`#${id}`} title={t('pos.fields.till')}>
              {atTill(id)}
            </CashierSection>
          ))}
          {everywhere.length > 0 ? (
            <CashierSection
              tone={PLAIN_TONE}
              mark={<Store aria-hidden className="size-5" />}
              title={t('pos.cashiers.everyTill')}
              hint={t('pos.cashiers.everyTillHint')}
            >
              {everywhere.map((cashier) => card(cashier, null))}
            </CashierSection>
          ) : null}
          {off.length > 0 ? (
            <CashierSection
              tone={PLAIN_TONE}
              mark={<UserRoundX aria-hidden className="size-5" />}
              title={t('pos.cashiers.off')}
              hint={t('pos.cashiers.offHint')}
            >
              {off.map((cashier) => card(cashier, null))}
            </CashierSection>
          ) : null}
        </div>
      )}
      <PinDialog
        open={adding || editing !== null}
        cashier={editing}
        cashiers={cashiers.data ?? []}
        tills={tills.data ?? []}
        onClose={() => {
          if (editing) setEditing(null);
          else setAdding(false);
        }}
      />
    </div>
  );
}

/** One till's people under its code, name, hall and head count, with the till's colour on top. */
function CashierSection(props: {
  tone: { bar: string; code: string };
  mark: ReactNode;
  title: string;
  hint?: string | null;
  badge?: ReactNode;
  empty?: string;
  children: ReactNode[];
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="overflow-hidden rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]"
    >
      <div aria-hidden className={cn('h-1', props.tone.bar)} />
      <header className="flex items-center gap-3 px-4 pt-3.5 pb-3">
        <span
          className={cn(
            'grid h-11 min-w-11 shrink-0 place-items-center rounded-xl px-2 font-mono text-base font-bold',
            props.tone.code,
          )}
        >
          {props.mark}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 id={headingId} className="truncate text-[0.9375rem] font-semibold tracking-tight">
              {props.title}
            </h2>
            {props.badge}
          </div>
          {props.hint ? (
            <p className="truncate text-[0.8125rem] text-muted-foreground">{props.hint}</p>
          ) : null}
        </div>
        <Badge variant="secondary">
          {t('pos.tills.access.cashierCount', { count: props.children.length })}
        </Badge>
      </header>
      {props.children.length > 0 ? (
        <ul className="grid gap-3 px-4 pb-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]">
          {props.children}
        </ul>
      ) : (
        <p className="px-4 pb-4 text-sm text-muted-foreground">{props.empty}</p>
      )}
    </section>
  );
}

/** A cashier: the whole card opens their employee page, its buttons stand above that link. */
function CashierCard(props: {
  cashier: Cashier;
  staff: HrStaff | undefined;
  linked: boolean;
  /** The other tills they work. */
  tillCodes: readonly string[];
  canManage: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onUnlock: () => void;
}) {
  const { t } = useTranslation();
  const { cashier } = props;
  const active = cashier.status === 'ACTIVE';
  const lockedUntil = cashier.lockedUntil === null ? 0 : Date.parse(cashier.lockedUntil);
  const locked = lockedUntil > Date.now();
  // The phone first: a narrow card cuts the position's end, never the number.
  const facts = [cashier.phone ? localPhone(cashier.phone) : null, props.staff?.position].filter(
    Boolean,
  );
  return (
    <li
      aria-label={cashier.fullName}
      className={cn(
        'relative flex min-w-0 flex-col gap-2.5 rounded-xl border bg-card p-3 transition-[box-shadow,border-color] duration-200 ease-apple',
        props.linked &&
          'hover:border-primary/40 hover:shadow-card has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring',
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <Avatar
          name={cashier.fullName}
          src={props.staff?.photoUrl ?? null}
          className={cn('size-11 text-sm', !isWorking(cashier) && 'opacity-50 grayscale')}
        />
        <div className="min-w-0 flex-1">
          {props.linked ? (
            <Link
              to={`/hr/staff/${cashier.userId}`}
              title={cashier.fullName}
              className="block truncate font-semibold outline-none after:absolute after:inset-0 after:rounded-xl"
            >
              {cashier.fullName}
            </Link>
          ) : (
            <p className="truncate font-semibold" title={cashier.fullName}>
              {cashier.fullName}
            </p>
          )}
          <p className="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
            {facts.length > 0 ? facts.join(' · ') : t('common.none')}
          </p>
        </div>
        {props.canManage ? (
          <div className="relative z-10 flex shrink-0 gap-0.5 self-start">
            {locked ? (
              <RowAction
                label={`${t('pos.actions.unlock')}: ${cashier.fullName}`}
                icon={LockOpen}
                onClick={props.onUnlock}
              />
            ) : null}
            <RowAction
              label={`${t('pos.actions.edit')}: ${cashier.fullName}`}
              icon={Pencil}
              onClick={props.onEdit}
            />
            <RowAction
              label={`${t(active ? 'pos.actions.deactivate' : 'pos.actions.activate')}: ${cashier.fullName}`}
              icon={active ? UserRoundX : UserRoundCheck}
              onClick={props.onToggle}
            />
          </div>
        ) : null}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1">
        {active ? null : <ActiveBadge status={cashier.status} />}
        {cashier.userStatus === 'DISABLED' ? (
          <Badge variant="destructive">{t('pos.cashiers.userDisabled')}</Badge>
        ) : null}
        {cashier.senior ? <Badge>{t('pos.cashiers.seniorBadge')}</Badge> : null}
        {props.tillCodes.length > 0 ? (
          <Badge variant="outline">
            {t(isWorking(cashier) ? 'pos.cashiers.alsoTills' : 'pos.cashiers.tillsBadge', {
              codes: props.tillCodes.join(', '),
            })}
          </Badge>
        ) : null}
        {locked ? (
          <Badge variant="warning">
            {t('pos.cashiers.lockedUntil', { time: formatUbDateTime(lockedUntil) })}
          </Badge>
        ) : null}
        <span className="text-xs text-muted-foreground tabular-nums">
          {t(cashier.pinSetByName ? 'pos.cashiers.pinSince' : 'pos.cashiers.pinSinceOnly', {
            time: formatUbMinute(cashier.pinSetAt),
            name: cashier.pinSetByName ?? '',
          })}
        </span>
      </div>
    </li>
  );
}

function PinDialog({
  open,
  cashier,
  cashiers,
  tills,
  onClose,
}: {
  open: boolean;
  cashier: Cashier | null;
  cashiers: readonly Cashier[];
  tills: readonly Till[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      {open ? (
        <PinForm cashier={cashier} cashiers={cashiers} tills={tills} onClose={onClose} />
      ) : (
        <DialogContent closeLabel={t('common.close')} />
      )}
    </Dialog>
  );
}

/**
 * A new cashier (a staff member found by typing their name or phone) or an existing one's tills
 * and PIN (owner 2026-11-17): the tills they work are ticked among the active ones, none ticked
 * means every till; an existing cashier's PIN changes only when a new one is typed.
 */
function PinForm({
  cashier,
  cashiers,
  tills,
  onClose,
}: {
  cashier: Cashier | null;
  cashiers: readonly Cashier[];
  tills: readonly Till[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const users = useUsers({ status: 'ACTIVE' });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = users;
  // The picker filters in the browser, so a staff larger than one page is read to its end.
  useEffect(() => {
    if (cashier === null && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [cashier, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const mutations = usePosMutations();
  const action = useAction();
  const [userId, setUserId] = useState<number | null>(cashier?.userId ?? null);
  const [tillIds, setTillIds] = useState<number[]>(cashier?.tillIds ?? []);
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [checked, setChecked] = useState(false);
  // ADR-0294: «Ахлах касс»; a position's right shows ticked and stays.
  const byPosition = cashier?.seniorByPosition ?? false;
  const [senior, setSenior] = useState(cashier?.senior ?? false);
  const keepPin = cashier !== null && pin === '' && again === '';
  const pinOk = keepPin || /^[0-9]{6}$/.test(pin);
  const same = pin === again;
  const activeTills = tills.filter((till) => till.status === 'ACTIVE');
  const userOptions = useMemo(() => {
    const taken = new Set(cashiers.map((row) => row.userId));
    return (users.data?.pages.flatMap((page) => page.data) ?? [])
      .filter((user) => !taken.has(user.id))
      .map((user) => ({
        value: String(user.id),
        label: user.phone ? `${user.fullName} · ${localPhone(user.phone)}` : user.fullName,
        keys: user.phone ? [user.phone, localPhone(user.phone).replace(/\s/g, '')] : [],
      }));
  }, [users.data, cashiers]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (userId === null || !pinOk || !same) return;
    // A till that stopped since the dialog opened is not sent back.
    const chosen = tillIds.filter((id) => activeTills.some((till) => till.id === id));
    void action
      .run(async () => {
        if (keepPin) {
          await mutations.setCashierTills.mutateAsync({ userId, tillIds: chosen });
        } else {
          await mutations.setPin.mutateAsync({ userId, pin, tillIds: chosen });
        }
        if (!byPosition && senior !== (cashier?.senior ?? false)) {
          await mutations.setCashierSenior.mutateAsync({ userId, senior });
        }
        toast.success(t(keepPin ? 'pos.cashiers.saved' : 'pos.cashiers.pinSet'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };

  return (
    <DialogContent closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>
          {cashier
            ? t('pos.cashiers.editTitle', { name: cashier.fullName })
            : t('pos.cashiers.dialogTitle')}
        </DialogTitle>
        <DialogDescription>
          {cashier ? t('pos.cashiers.editDescription') : t('pos.cashiers.dialogDescription')}
        </DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {cashier ? null : (
          <FormField
            label={t('pos.fields.user')}
            htmlFor="cashier-user"
            error={checked && userId === null ? 'validation.required' : undefined}
          >
            <SearchSelect
              id="cashier-user"
              value={userId === null ? '' : String(userId)}
              options={userOptions}
              placeholder={t('pos.cashiers.chooseUser')}
              invalid={checked && userId === null}
              onChange={(value) => setUserId(Number.parseInt(value, 10) || null)}
            />
          </FormField>
        )}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm leading-none font-medium">
            {t('pos.cashiers.tills')}
          </legend>
          {activeTills.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('pos.cashiers.noTills')}</p>
          ) : (
            <CheckboxGroup
              name="cashier-till"
              options={activeTills.map((till) => ({
                value: till.id,
                label: `${till.code} · ${till.name}`,
              }))}
              value={tillIds}
              onChange={setTillIds}
            />
          )}
          <p className="text-xs text-muted-foreground">{t('pos.cashiers.tillsHint')}</p>
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="cashier-senior"
            className="flex min-h-10 items-center gap-2 text-sm font-medium touch:min-h-11"
          >
            <Checkbox
              id="cashier-senior"
              checked={byPosition || senior}
              disabled={byPosition}
              onCheckedChange={(on) => setSenior(on === true)}
            />
            {t('pos.cashiers.senior')}
          </label>
          <p className="text-xs text-muted-foreground">
            {byPosition ? t('pos.cashiers.seniorByPosition') : t('pos.cashiers.seniorHint')}
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label={t('pos.fields.pin')}
            htmlFor="cashier-pin"
            hint={cashier ? t('pos.cashiers.pinKeep') : undefined}
            error={checked && !pinOk ? 'validation.pin' : undefined}
          >
            <Input
              id="cashier-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className="font-mono tracking-widest"
              value={pin}
              maxLength={6}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            />
          </FormField>
          <FormField
            label={t('pos.fields.pinAgain')}
            htmlFor="cashier-pin-again"
            error={checked && pinOk && !same ? 'validation.pinMismatch' : undefined}
          >
            <Input
              id="cashier-pin-again"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className="font-mono tracking-widest"
              value={again}
              maxLength={6}
              onChange={(event) => setAgain(event.target.value.replace(/\D/g, ''))}
            />
          </FormField>
        </div>
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={
            mutations.setPin.isPending ||
            mutations.setCashierTills.isPending ||
            mutations.setCashierSenior.isPending
          }
          onCancel={onClose}
        />
      </form>
    </DialogContent>
  );
}
