import { isPermission, type Permission, type PermissionGroup } from '@tugeel/shared/auth';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import {
  Archive,
  ArchiveRestore,
  BriefcaseBusiness,
  Pencil,
  Plus,
  ShieldCheck,
  Undo2,
  UserRound,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, type Location, useSearchParams } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DialogFormFooter, FormField } from '@/components/form';
import { LeaveGuard } from '@/components/leave-guard';
import { EmptyState, FilterToggle, SearchField, SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { usePermissionCatalog } from '@/features/identity/api';
import { groupPermissions } from '@/features/identity/permission-groups';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useCreateParam } from '@/lib/use-create-param';
import { cn } from '@/lib/utils';
import {
  type HrPosition,
  type HrStaff,
  usePositions,
  useStaff,
  useWorkforceMutations,
} from './workforce-api';

/*
 * «Хүний нөөц → Албан тушаал» (ADR-0275: a position is the access itself), redone 2026-12-17 after
 * the owner found the old list awkward: every position a row with its rights folded in a box that
 * ran the whole window. Now a list of positions on the left (search, staff and rights counts) and
 * the chosen one on the right: who holds it and its rights by menu, searchable, ticked in place and
 * saved from a bar at the foot. Which rights a position has is changed only by what is ticked here.
 */

type View = 'granted' | 'all';

/** The rights a position gives by itself, as the old dialog read them. */
function ownPermissions(position: HrPosition): string[] {
  const own = position.roles.find((role) => role.id === position.roleId);
  return [...new Set(own?.permissions ?? position.permissions)];
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

function PositionList(props: {
  positions: readonly HrPosition[];
  staff: readonly HrStaff[];
  selectedId: number | null;
  archived: boolean;
  onArchived: (value: boolean) => void;
  onSelect: (id: number) => void;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const terms = useMemo(() => queryTerms(query), [query]);
  const box = useRef<HTMLElement>(null);
  // The chosen position stays in sight in the list's own scroll; the page itself never moves.
  useEffect(() => {
    const nav = box.current;
    const item = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !item) return;
    const top = item.offsetTop - nav.offsetTop;
    if (top < nav.scrollTop || top + item.offsetHeight > nav.scrollTop + nav.clientHeight)
      nav.scrollTop = top - nav.clientHeight / 2 + item.offsetHeight / 2;
  }, [props.selectedId, props.loading]);
  // A person's name finds the position they hold; who matched is written under it.
  const matchedStaff = useMemo(() => {
    const found = new Map<number, HrStaff[]>();
    if (terms.length === 0) return found;
    for (const person of props.staff) {
      if (person.positionId === null) continue;
      if (!matchesQuery(searchKeys(person.fullName), terms)) continue;
      found.set(person.positionId, [...(found.get(person.positionId) ?? []), person]);
    }
    return found;
  }, [props.staff, terms]);
  const shown = props.positions.filter(
    (position) =>
      terms.length === 0 ||
      matchedStaff.has(position.id) ||
      matchesQuery(searchKeys(position.name), terms),
  );
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="flex flex-col gap-2 border-b p-3">
        <SearchField
          className="sm:w-full"
          aria-label={t('hr.positions.searchPositions')}
          placeholder={t('hr.positions.searchPositions')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div>
          <FilterToggle
            label={t('hr.positions.showArchived')}
            checked={props.archived}
            onCheckedChange={props.onArchived}
          />
        </div>
      </div>
      <nav
        ref={box}
        aria-label={t('hr.positions.title')}
        className="max-h-[16rem] overflow-y-auto p-1.5 @3xl/page:max-h-[max(20rem,calc(100dvh-16rem))]"
      >
        {props.loading ? (
          <p className="p-3 text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : shown.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">
            {props.positions.length === 0
              ? t('hr.positions.empty')
              : t('hr.positions.noPositionMatch')}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {shown.map((position) => {
              const selected = position.id === props.selectedId;
              const rights = new Set(position.permissions).size;
              const people = matchedStaff.get(position.id) ?? [];
              return (
                <li key={position.id}>
                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11',
                      selected ? 'bg-secondary text-secondary-foreground' : 'hover:bg-accent',
                    )}
                    onClick={() => props.onSelect(position.id)}
                  >
                    <span className="flex w-full items-center gap-2">
                      <span className="min-w-0 truncate font-medium" title={position.name}>
                        {position.name}
                      </span>
                      {position.grantsAdmin || position.adminPosition ? (
                        <ShieldCheck
                          aria-label={t('hr.positions.adminBadge')}
                          className="size-4 shrink-0 text-link"
                        />
                      ) : null}
                      {position.archivedAt ? (
                        <Badge variant="outline" className="ml-auto shrink-0">
                          {t('hr.positions.archived')}
                        </Badge>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        'text-xs',
                        selected ? 'text-secondary-foreground/80' : 'text-muted-foreground',
                      )}
                    >
                      {t('hr.positions.listMeta', {
                        staff: position.employeeCount,
                        rights:
                          position.grantsAdmin || position.adminPosition
                            ? t('hr.positions.allRights')
                            : t('hr.positions.rightsCount', { count: rights }),
                      })}
                    </span>
                    {people.length > 0 ? (
                      <span className="mt-0.5 flex items-start gap-1.5 text-[0.8125rem] font-medium text-link">
                        <UserRound aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                        <span>{people.map((person) => person.fullName).join(', ')}</span>
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>
    </Card>
  );
}

function RightsGroup(props: {
  group: PermissionGroup;
  codes: readonly Permission[];
  total: number;
  checked: ReadonlySet<string>;
  editable: boolean;
  onToggle: (code: Permission, value: boolean) => void;
  onAll: (codes: readonly Permission[], value: boolean) => void;
  allCodes: readonly Permission[];
}) {
  const { t } = useTranslation();
  const name = t(`roles.groups.${props.group}`);
  const ticked = props.allCodes.filter((code) => props.checked.has(code)).length;
  const full = ticked === props.allCodes.length;
  return (
    <section
      aria-label={name}
      className="flex break-inside-avoid flex-col gap-1 rounded-xl border bg-background p-3"
    >
      <header className="mb-1 flex items-center gap-2">
        <h3 className="min-w-0 truncate text-sm font-semibold">{name}</h3>
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-medium tabular-nums',
            ticked > 0 ? 'bg-secondary text-secondary-foreground' : 'bg-fill text-muted-foreground',
          )}
        >
          {t('hr.positions.groupCount', { checked: ticked, total: props.total })}
        </span>
        {props.editable ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="ml-auto shrink-0 text-link"
            aria-label={t(full ? 'hr.positions.clearGroupFor' : 'hr.positions.selectGroupFor', {
              group: name,
            })}
            onClick={() => props.onAll(props.allCodes, !full)}
          >
            {t(full ? 'hr.positions.clearGroup' : 'hr.positions.selectGroup')}
          </Button>
        ) : null}
      </header>
      {props.codes.map((code) => {
        const id = `right-${code}`;
        return (
          <div
            key={code}
            className="flex items-start gap-2 py-0.5 touch:min-h-10 touch:items-center"
          >
            <Checkbox
              id={id}
              className="mt-0.5 touch:mt-0"
              checked={props.checked.has(code)}
              disabled={!props.editable}
              onCheckedChange={(value) => props.onToggle(code, value === true)}
            />
            <label
              htmlFor={id}
              className={cn(
                'text-sm leading-snug',
                props.editable ? 'cursor-pointer' : '',
                props.checked.has(code) ? '' : 'text-muted-foreground',
              )}
            >
              {t(`permissions.${code}`)}
            </label>
          </div>
        );
      })}
    </section>
  );
}

function PositionPanel(props: {
  position: HrPosition;
  admin: boolean;
  holders: readonly HrStaff[];
  catalog: ReturnType<typeof usePermissionCatalog>;
  draft: string[];
  setDraft: (next: string[]) => void;
  grantsAdmin: boolean;
  setGrantsAdmin: (value: boolean) => void;
  onRename: () => void;
  onArchive: () => void;
}) {
  const { t } = useTranslation();
  const { position, admin } = props;
  const locked = position.adminPosition;
  const editable = admin && !locked;
  const [view, setView] = useState<View>(
    admin && ownPermissions(position).length === 0 && !locked ? 'all' : 'granted',
  );
  const [query, setQuery] = useState('');
  const terms = useMemo(() => queryTerms(query), [query]);
  const checked = useMemo(() => new Set(props.draft), [props.draft]);
  const offered = (props.catalog.data ?? []).filter(
    (permission) => permission.assignable || (locked && checked.has(permission.code)),
  );
  const offeredCodes = offered.map((permission) => permission.code).filter(isPermission);
  const allGroups = groupPermissions(offeredCodes);
  const grantedCount = offeredCodes.filter((code) => checked.has(code)).length;
  const everything = locked || props.grantsAdmin;
  const groups = allGroups
    .map(({ group, codes }) => {
      const groupName = t(`roles.groups.${group}`);
      return {
        group,
        allCodes: codes,
        codes: codes.filter(
          (code) =>
            (view === 'all' || checked.has(code)) &&
            (terms.length === 0 ||
              matchesQuery(searchKeys(t(`permissions.${code}`), [groupName, code]), terms)),
        ),
      };
    })
    .filter((group) => group.codes.length > 0);
  const toggle = (code: Permission, value: boolean) =>
    props.setDraft(value ? [...props.draft, code] : props.draft.filter((item) => item !== code));
  const all = (codes: readonly Permission[], value: boolean) => {
    const rest = props.draft.filter((item) => !codes.includes(item as Permission));
    props.setDraft(value ? [...rest, ...codes] : rest);
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="gap-3 px-5 py-4">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight">{position.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{t('hr.positions.staffCount', { count: position.employeeCount })}</span>
              <span aria-hidden>·</span>
              <span>
                {everything
                  ? t('hr.positions.allRights')
                  : t('hr.positions.rightsCount', { count: grantedCount })}
              </span>
              {position.grantsAdmin || locked ? (
                <Badge variant="secondary">{t('hr.positions.adminBadge')}</Badge>
              ) : null}
              {position.archivedAt ? (
                <Badge variant="outline">{t('hr.positions.archived')}</Badge>
              ) : null}
            </div>
          </div>
          {admin ? (
            <div className="ml-auto flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                aria-label={t('hr.positions.editFor', { name: position.name })}
                onClick={props.onRename}
              >
                <Pencil />
                {t('hr.positions.rename')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={t(
                  position.archivedAt ? 'hr.positions.restoreFor' : 'hr.positions.archiveFor',
                  { name: position.name },
                )}
                onClick={props.onArchive}
              >
                {position.archivedAt ? <ArchiveRestore /> : <Archive />}
                {t(position.archivedAt ? 'hr.positions.restore' : 'hr.positions.archive')}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="border-t pt-3">
          <h3 className="mb-2 text-[0.8125rem] font-semibold text-muted-foreground">
            {t('hr.positions.holders')}
          </h3>
          {props.holders.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('hr.positions.noHolders')}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {props.holders.map((person) => (
                <li key={person.userId}>
                  <Link
                    to={`/hr/staff/${person.userId}`}
                    className={cn(
                      'inline-flex h-7 items-center rounded-full bg-fill px-3 text-[0.8125rem] font-medium hover:bg-accent touch:h-11',
                      person.status === 'DISABLED' ? 'text-muted-foreground line-through' : '',
                    )}
                  >
                    {person.fullName}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Card className="@container gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-base font-semibold">{t('hr.positions.rights')}</h3>
          <SegmentedControl<View>
            name={t('hr.positions.viewLabel')}
            options={['granted', 'all']}
            value={view}
            onChange={setView}
            label={(value) =>
              value === 'granted'
                ? t('hr.positions.viewGranted', { count: grantedCount })
                : t('hr.positions.viewAll', { count: offeredCodes.length })
            }
          />
          <SearchField
            aria-label={t('hr.positions.searchRights')}
            placeholder={t('hr.positions.searchRights')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <ProblemAlert
          problem={problemFromError(props.catalog.error)}
          onRetry={props.catalog.refetch}
        />
        {locked ? (
          <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
            {t('hr.positions.adminLocked')}
          </p>
        ) : admin ? (
          <div className="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
            <Checkbox
              id="position-admin"
              aria-describedby="position-admin-hint"
              className="mt-0.5"
              checked={props.grantsAdmin}
              onCheckedChange={(value) => props.setGrantsAdmin(value === true)}
            />
            <div>
              <label htmlFor="position-admin" className="cursor-pointer font-medium">
                {t('hr.positions.grantsAdmin')}
              </label>
              <p id="position-admin-hint" className="text-xs text-muted-foreground">
                {t('hr.positions.grantsAdminHint')}
              </p>
            </div>
          </div>
        ) : position.grantsAdmin ? (
          <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
            {t('hr.positions.grantsAdminHint')}
          </p>
        ) : null}
        {!admin ? (
          <p className="text-sm text-muted-foreground">{t('hr.positions.adminOnly')}</p>
        ) : null}
        {props.catalog.isPending ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : groups.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            {terms.length > 0 ? t('hr.positions.noRightsMatch') : t('hr.positions.noPermissions')}
          </p>
        ) : (
          <div className="columns-1 gap-3 @3xl:columns-2 @6xl:columns-3 @[96rem]:columns-4 [&>section]:mb-3">
            {groups.map((group) => (
              <RightsGroup
                key={group.group}
                group={group.group}
                codes={group.codes}
                allCodes={group.allCodes}
                total={group.allCodes.length}
                checked={checked}
                editable={editable}
                onToggle={toggle}
                onAll={all}
              />
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('hr.positions.rightsImmediate')}</p>
      </Card>
    </div>
  );
}

/** A new position: its name, and the rights of another position to start from if wanted. */
function CreateDialog(props: {
  positions: readonly HrPosition[];
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const { t } = useTranslation();
  const mutations = useWorkforceMutations();
  const action = useAction();
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [error, setError] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') {
      setError('validation.required');
      return;
    }
    setError(undefined);
    const source = props.positions.find((position) => String(position.id) === copyFrom);
    const result: { id?: number } = {};
    const ok = await action.run(async () => {
      const made = await mutations.savePosition.mutateAsync({
        id: null,
        name: name.trim(),
        permissions: source ? ownPermissions(source) : [],
        grantsAdmin: false,
      });
      result.id = made.id;
    });
    if (ok) {
      toast.success(t('hr.positions.created'));
      if (result.id !== undefined) props.onCreated(result.id);
      else props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="sm">
        <DialogHeader>
          <DialogTitle>{t('hr.positions.create')}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <FormField label={t('hr.positions.name')} htmlFor="position-name" error={error}>
            <Input
              id="position-name"
              autoFocus
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          <FormField
            label={t('hr.positions.copyFrom')}
            htmlFor="position-copy"
            hint={t('hr.positions.copyFromHint')}
          >
            <NativeSelect
              id="position-copy"
              value={copyFrom}
              onChange={(event) => setCopyFrom(event.target.value)}
            >
              <option value="">{t('hr.positions.copyFromNone')}</option>
              {props.positions
                .filter((position) => !position.adminPosition && !position.archivedAt)
                .map((position) => (
                  <option key={position.id} value={position.id}>
                    {position.name}
                  </option>
                ))}
            </NativeSelect>
          </FormField>
          <p className="text-sm text-muted-foreground">{t('hr.positions.salaryInPayroll')}</p>
          <DialogFormFooter
            pending={mutations.savePosition.isPending}
            onCancel={props.onClose}
            submitLabel={t('common.create')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog(props: { position: HrPosition; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useWorkforceMutations();
  const action = useAction();
  const [name, setName] = useState(props.position.name);
  const [error, setError] = useState<string | undefined>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') {
      setError('validation.required');
      return;
    }
    setError(undefined);
    // Only the name changes: the rights go back as the server holds them.
    const ok = await action.run(() =>
      mutations.savePosition.mutateAsync({
        id: props.position.id,
        name: name.trim(),
        permissions: ownPermissions(props.position),
        grantsAdmin: props.position.grantsAdmin,
      }),
    );
    if (ok) {
      toast.success(t('hr.positions.saved'));
      props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="sm">
        <DialogHeader>
          <DialogTitle>{t('hr.positions.rename')}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <FormField label={t('hr.positions.name')} htmlFor="position-rename" error={error}>
            <Input
              id="position-rename"
              autoFocus
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          <DialogFormFooter
            pending={mutations.savePosition.isPending}
            onCancel={props.onClose}
            submitLabel={t('common.save')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PositionsPage() {
  const { t } = useTranslation();
  const auth = useAuthState();
  const admin =
    auth.status === 'authenticated' && auth.me.roles.some((role) => role.code === 'ADMIN');
  const [search, setSearch] = useSearchParams();
  const setParam = useSetParam();
  const archived = search.get('archived') === '1';
  const positions = usePositions(archived);
  const staff = useStaff();
  const catalog = usePermissionCatalog();
  const mutations = useWorkforceMutations();
  const action = useAction();
  const [creating, setCreating] = useCreateParam();
  const [renaming, setRenaming] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const list = positions.data ?? [];
  const wanted = Number(search.get('p') ?? '');
  const selected =
    list.find((position) => position.id === wanted) ??
    list.find((position) => !position.archivedAt) ??
    list[0] ??
    null;

  // The ticks being edited, kept per position until saved or put back.
  const [drafts, setDrafts] = useState<
    Record<number, { permissions: string[]; grantsAdmin: boolean }>
  >({});
  const saved = selected
    ? { permissions: ownPermissions(selected), grantsAdmin: selected.grantsAdmin }
    : null;
  const draft = selected ? (drafts[selected.id] ?? saved) : null;
  const dirty =
    selected !== null &&
    saved !== null &&
    draft !== null &&
    (!sameSet(draft.permissions, saved.permissions) || draft.grantsAdmin !== saved.grantsAdmin);
  const changes =
    dirty && draft && saved
      ? draft.permissions.filter((code) => !saved.permissions.includes(code)).length +
        saved.permissions.filter((code) => !draft.permissions.includes(code)).length +
        (draft.grantsAdmin !== saved.grantsAdmin ? 1 : 0)
      : 0;
  const setDraft = (next: { permissions: string[]; grantsAdmin: boolean }) => {
    if (!selected) return;
    setDrafts((previous) => ({ ...previous, [selected.id]: next }));
  };
  const revert = () => {
    if (!selected) return;
    setDrafts((previous) => {
      const next = { ...previous };
      delete next[selected.id];
      return next;
    });
  };
  const save = async () => {
    if (!selected || !draft) return;
    const ok = await action.run(() =>
      mutations.savePosition.mutateAsync({
        id: selected.id,
        name: selected.name,
        permissions: draft.permissions,
        grantsAdmin: draft.grantsAdmin,
      }),
    );
    if (ok) {
      revert();
      toast.success(t('hr.positions.saved'));
    }
  };
  const archive = async () => {
    if (!selected) return;
    const value = !selected.archivedAt;
    const ok = await action.run(() =>
      mutations.archivePosition.mutateAsync({ id: selected.id, archived: value }),
    );
    setConfirmArchive(false);
    if (ok) toast.success(t(value ? 'hr.positions.archivedToast' : 'hr.positions.restoredToast'));
  };
  const holders = selected
    ? (staff.data ?? [])
        .filter((person) => person.positionId === selected.id)
        .sort((a, b) =>
          a.status === b.status
            ? a.fullName.localeCompare(b.fullName, 'mn')
            : a.status === 'ACTIVE'
              ? -1
              : 1,
        )
    : [];
  const leavesWork = (current: Location, next: Location) => {
    const before = new URLSearchParams(current.search);
    const after = new URLSearchParams(next.search);
    return before.get('p') !== after.get('p') || before.get('archived') !== after.get('archived');
  };

  return (
    <div className="@container/page">
      <PageHeader
        title={t('hr.positions.title')}
        description={t('hr.positions.pageHint')}
        actions={
          admin ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus />
              {t('hr.positions.create')}
            </Button>
          ) : undefined
        }
      />
      <ProblemAlert
        problem={action.problem ?? problemFromError(positions.error ?? staff.error)}
        onRetry={positions.refetch}
      />
      <div className="grid items-start gap-4 @3xl/page:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
        <PositionList
          positions={list}
          staff={staff.data ?? []}
          selectedId={selected?.id ?? null}
          archived={archived}
          loading={positions.isPending}
          onArchived={(value) => setParam('archived', value ? '1' : null)}
          onSelect={(id) => setParam('p', String(id))}
        />
        {selected && draft ? (
          <div className="flex min-w-0 flex-col gap-4">
            <PositionPanel
              key={selected.id}
              position={selected}
              admin={admin}
              holders={holders}
              catalog={catalog}
              draft={draft.permissions}
              setDraft={(permissions) => setDraft({ ...draft, permissions })}
              grantsAdmin={draft.grantsAdmin}
              setGrantsAdmin={(grantsAdmin) => setDraft({ ...draft, grantsAdmin })}
              onRename={() => setRenaming(true)}
              onArchive={() => setConfirmArchive(true)}
            />
            {dirty ? (
              <StickyActions summary={t('hr.positions.unsaved', { count: changes })}>
                <Button variant="outline" onClick={revert}>
                  <Undo2 />
                  {t('hr.positions.revert')}
                </Button>
                <Button pending={mutations.savePosition.isPending} onClick={() => void save()}>
                  {t('common.save')}
                </Button>
              </StickyActions>
            ) : null}
          </div>
        ) : positions.isPending ? null : (
          <Card className="px-5 py-4">
            <EmptyState title={t('hr.positions.empty')} icon={BriefcaseBusiness} />
          </Card>
        )}
      </div>
      <LeaveGuard
        when={dirty}
        leaves={leavesWork}
        title={t('common.discard.title')}
        description={t('common.discard.description')}
        leaveLabel={t('common.discard.confirm')}
      />
      {admin && creating ? (
        <CreateDialog
          positions={list}
          onClose={() => setCreating(false)}
          onCreated={(id) =>
            // One step: closing the dialog and choosing the new position, so neither undoes the other.
            setSearch(
              (previous) => {
                const next = new URLSearchParams(previous);
                next.delete('new');
                next.set('p', String(id));
                return next;
              },
              { replace: true },
            )
          }
        />
      ) : null}
      {admin && renaming && selected ? (
        <RenameDialog position={selected} onClose={() => setRenaming(false)} />
      ) : null}
      {selected ? (
        <ConfirmDialog
          open={confirmArchive}
          variant={selected.archivedAt ? 'default' : 'destructive'}
          title={t(
            selected.archivedAt ? 'hr.positions.restoreTitle' : 'hr.positions.archiveTitle',
            { name: selected.name },
          )}
          description={
            selected.archivedAt
              ? undefined
              : t('hr.positions.archiveDescription', { count: selected.employeeCount })
          }
          confirmLabel={t(selected.archivedAt ? 'hr.positions.restore' : 'hr.positions.archive')}
          pending={mutations.archivePosition.isPending}
          onConfirm={() => void archive()}
          onClose={() => setConfirmArchive(false)}
        />
      ) : null}
    </div>
  );
}
