import {
  type Permission,
  isSystemRole,
  STAFF_APP_COMMON_MENUS,
  STAFF_APP_MENU_RIGHTS,
  type StaffAppMenuKey,
  staffAppMenusOf,
} from '@tugeel/shared/auth';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import { ChevronRight, UsersRound } from 'lucide-react';
import { type FormEvent, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter } from '@/components/form';
import { EmptyState, FilterBar, ListCard, SearchField } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type StaffAppMenuPerson, useSaveStaffAppMenus, useStaffAppMenus } from './api';

/** The right-bound menus in the phone's order, each once: the filter's choices. */
const RIGHT_MENUS: StaffAppMenuKey[] = [
  ...new Set(STAFF_APP_MENU_RIGHTS.flatMap((right) => right.menus)),
];

/** What the person sees, by where it comes from; ADMIN sees every menu by position. */
function menusOf(person: StaffAppMenuPerson) {
  const position = person.admin ? RIGHT_MENUS : staffAppMenusOf(person.positionPermissions);
  const extra = staffAppMenusOf(person.extraPermissions).filter((menu) => !position.includes(menu));
  return { position, extra };
}

/** The person's positions by name; a system position without one by its label. */
function usePositionNames() {
  const { t } = useTranslation();
  return useCallback(
    (person: StaffAppMenuPerson) =>
      person.positions
        .map(
          (position) =>
            position.name ??
            (position.code && isSystemRole(position.code)
              ? t(`roles.system.${position.code}`)
              : (position.code ?? '')),
        )
        .filter((name) => name !== '')
        .join(', '),
    [t],
  );
}

function MenuLabel({ menu }: { menu: StaffAppMenuKey }) {
  const { t } = useTranslation();
  return <>{t(`mobile.staffMenu.items.${menu}`)}</>;
}

/** One person's menus: the position's grey, the added ones blue with «+». */
function PersonMenus({ person }: { person: StaffAppMenuPerson }) {
  const { t } = useTranslation();
  if (person.admin) return <Badge variant="secondary">{t('appSettings.staffMenus.admin')}</Badge>;
  const { position, extra } = menusOf(person);
  if (position.length === 0 && extra.length === 0)
    return (
      <span className="text-xs text-muted-foreground">
        {t('appSettings.staffMenus.commonOnly')}
      </span>
    );
  return (
    <div className="flex flex-wrap gap-1">
      {position.map((menu) => (
        <Badge key={menu} variant="secondary">
          <MenuLabel menu={menu} />
        </Badge>
      ))}
      {extra.map((menu) => (
        <Badge key={menu} variant="default">
          {t('appSettings.staffMenus.extraBadge', { name: t(`mobile.staffMenu.items.${menu}`) })}
        </Badge>
      ))}
    </div>
  );
}

/** The person's own menus: the position's ticked and locked, the rest ADMIN's to add. */
function PersonDialog(props: { person: StaffAppMenuPerson; onClose: () => void }) {
  const { t } = useTranslation();
  const { person } = props;
  const positionNames = usePositionNames()(person);
  const save = useSaveStaffAppMenus();
  const action = useAction();
  const [extras, setExtras] = useState<string[]>(person.extraPermissions);
  const fromPosition = (code: Permission) =>
    person.admin || person.positionPermissions.includes(code);
  const changed = [...extras].sort().join(',') !== [...person.extraPermissions].sort().join(',');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action
      .run(() =>
        save.mutateAsync({
          userId: person.id,
          permissions: extras as StaffAppMenuPerson['extraPermissions'],
        }),
      )
      .then((ok) => {
        if (!ok) return;
        toast.success(t('appSettings.staffMenus.saved', { name: person.fullName }));
        props.onClose();
      });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{person.fullName}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {positionNames !== ''
              ? t('appSettings.staffMenus.positionIs', { name: positionNames })
              : t('appSettings.staffMenus.noPosition')}
          </p>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <ProblemAlert problem={action.problem} />
          <p className="text-[0.8125rem] text-muted-foreground">
            {person.admin
              ? t('appSettings.staffMenus.adminHint')
              : t('appSettings.staffMenus.dialogHint')}
          </p>
          <ul className="flex flex-col gap-1">
            {STAFF_APP_MENU_RIGHTS.map((right) => {
              const id = `staff-menu-${right.permission}`;
              const locked = fromPosition(right.permission);
              return (
                <li key={right.permission} className="flex items-start gap-3 py-1 touch:min-h-11">
                  <Checkbox
                    id={id}
                    className="mt-0.5"
                    checked={locked || extras.includes(right.permission)}
                    disabled={locked}
                    onCheckedChange={(next) =>
                      setExtras((current) =>
                        next === true
                          ? [...current, right.permission]
                          : current.filter((code) => code !== right.permission),
                      )
                    }
                  />
                  <label htmlFor={id} className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium">
                      {right.menus.map((menu) => t(`mobile.staffMenu.items.${menu}`)).join(', ')}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t(`permissions.${right.permission}`)}
                    </span>
                  </label>
                  {locked ? (
                    <Badge variant="secondary">{t('appSettings.staffMenus.byPosition')}</Badge>
                  ) : extras.includes(right.permission) ? (
                    <Badge variant="default">{t('appSettings.staffMenus.byPerson')}</Badge>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">{t('appSettings.staffMenus.immediate')}</p>
          <DialogFormFooter
            pending={save.isPending}
            disabled={!changed || person.admin}
            onCancel={props.onClose}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Апп → Ажилтны аппын цэс» (ADR-0278, ADMIN): every active staff member and the staff-app menus
 * they see, from their position (grey) or added to them alone (blue «+»); a row opens the person,
 * where ADMIN ticks the menus they get on top of their position. The menus everyone sees are
 * listed below.
 */
export function AppStaffMenusPage() {
  const { t } = useTranslation();
  const people = useStaffAppMenus();
  const positionsOf = usePositionNames();
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const rows = useMemo(() => {
    const terms = queryTerms(query);
    return (people.data ?? [])
      .filter((person) => {
        if (menu === '') return true;
        const { position, extra } = menusOf(person);
        return [...position, ...extra].includes(menu as StaffAppMenuKey);
      })
      .filter(
        (person) =>
          terms.length === 0 ||
          matchesQuery(searchKeys(person.fullName, [person.username, positionsOf(person)]), terms),
      );
  }, [people.data, query, menu, positionsOf]);
  const opened = (people.data ?? []).find((person) => person.id === open) ?? null;

  return (
    <div>
      <PageHeader
        title={t('appSettings.staffMenus.title')}
        description={t('appSettings.staffMenus.description')}
      />
      <FilterBar>
        <SearchField
          aria-label={t('appSettings.staffMenus.search')}
          placeholder={t('appSettings.staffMenus.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('appSettings.staffMenus.byMenu')}
          value={menu}
          onChange={(event) => setMenu(event.target.value)}
        >
          <option value="">{t('appSettings.staffMenus.allMenus')}</option>
          {RIGHT_MENUS.map((key) => (
            <option key={key} value={key}>
              {t(`mobile.staffMenu.items.${key}`)}
            </option>
          ))}
        </NativeSelect>
      </FilterBar>
      <ProblemAlert problem={problemFromError(people.error)} onRetry={people.refetch} />
      <ListCard scroll>
        {people.isPending ? (
          <p className="p-4 text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : null}
        {people.isSuccess && rows.length === 0 ? (
          <EmptyState icon={UsersRound} title={t('appSettings.staffMenus.empty')} />
        ) : null}
        <ul className="divide-y">
          {rows.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none touch:min-h-11"
                onClick={() => setOpen(person.id)}
              >
                <span className="flex w-56 min-w-0 shrink-0 flex-col">
                  <span className="truncate text-sm font-semibold">{person.fullName}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {positionsOf(person) ||
                      (person.admin
                        ? t('roles.system.ADMIN')
                        : t('appSettings.staffMenus.noPosition'))}
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <PersonMenus person={person} />
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
              </button>
            </li>
          ))}
        </ul>
      </ListCard>
      <Card className="mt-4" role="region" aria-label={t('appSettings.staffMenus.commonTitle')}>
        <CardHeader>
          <CardTitle>{t('appSettings.staffMenus.commonTitle')}</CardTitle>
          <CardDescription>{t('appSettings.staffMenus.commonHint')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-1">
          {STAFF_APP_COMMON_MENUS.map((key) => (
            <Badge key={key} variant="outline">
              <MenuLabel menu={key} />
            </Badge>
          ))}
        </CardContent>
      </Card>
      {opened ? <PersonDialog person={opened} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
