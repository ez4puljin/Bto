import type { Permission } from '@tugeel/shared/auth';
import { Archive, ArchiveRestore, BriefcaseBusiness, Pencil, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  RowAction,
  RowActions,
  SkeletonRows,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { CheckboxGroup } from '@/components/checkbox-group';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePermissionCatalog } from '@/features/identity/api';
import { groupPermissions } from '@/features/identity/permission-groups';
import type { ColumnSpec } from '@/lib/column-layout';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useCreateParam } from '@/lib/use-create-param';
import { PositionPermissions } from './position-kit';
import { type HrPosition, usePositions, useWorkforceMutations } from './workforce-api';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'name', kind: 'text', weight: 3, min: 12 },
  { key: 'members', kind: 'count', width: 7 },
  { key: 'actions', kind: 'actions', actions: 2 },
];

function PermissionLabel({ code }: { code: Permission }) {
  const { t } = useTranslation();
  return <>{t(`permissions.${code}`)}</>;
}

/**
 * ADR-0275: a position is the access itself. Its rights are ticked here, module by module, and
 * reach its staff at once; «Админ» on top gives every right. The ADMIN position is all rights and
 * shows them locked.
 */
function PositionDialog({
  position,
  onClose,
}: {
  position: HrPosition | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const catalog = usePermissionCatalog();
  const mutations = useWorkforceMutations();
  const action = useAction();
  const [name, setName] = useState(position?.name ?? '');
  const own = position?.roles.find((role) => role.id === position.roleId);
  const [permissions, setPermissions] = useState<string[]>(own?.permissions ?? []);
  const [grantsAdmin, setGrantsAdmin] = useState(position?.grantsAdmin ?? false);
  const [errors, setErrors] = useState<{ name?: string }>({});
  const locked = position?.adminPosition ?? false;
  const offered = (catalog.data ?? []).filter(
    (permission) => permission.assignable || (locked && permissions.includes(permission.code)),
  );
  const groups = groupPermissions(offered.map((permission) => permission.code));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = { name: name.trim() === '' ? 'validation.required' : undefined };
    setErrors(next);
    if (next.name) return;
    const ok = await action.run(() =>
      mutations.savePosition.mutateAsync({
        id: position?.id ?? null,
        name: name.trim(),
        permissions,
        grantsAdmin,
      }),
    );
    if (ok) {
      toast.success(t(position ? 'hr.positions.saved' : 'hr.positions.created'));
      onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent closeLabel={t('common.close')} size="lg">
        <DialogHeader>
          <DialogTitle>{t(position ? 'hr.positions.edit' : 'hr.positions.create')}</DialogTitle>
        </DialogHeader>
        <form
          className="@container flex flex-col gap-4"
          noValidate
          onSubmit={(event) => void submit(event)}
        >
          <ProblemAlert
            problem={action.problem ?? problemFromError(catalog.error)}
            onRetry={catalog.refetch}
          />
          <div className="grid gap-4 @xl:grid-cols-2">
            <FormField label={t('hr.positions.name')} htmlFor="position-name" error={errors.name}>
              <Input
                id="position-name"
                autoFocus
                maxLength={80}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
          </div>
          {/* ADR-0359: salaries are set per employee in Payroll, not on the position. */}
          <p className="text-sm text-muted-foreground">{t('hr.positions.salaryInPayroll')}</p>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-sm font-medium">{t('hr.positions.rights')}</legend>
            {locked ? (
              <p className="text-sm text-muted-foreground">{t('hr.positions.adminLocked')}</p>
            ) : (
              <div className="flex min-h-10 items-start gap-2 rounded-lg border px-3 py-2 text-sm">
                <Checkbox
                  id="position-admin"
                  aria-describedby="position-admin-hint"
                  checked={grantsAdmin}
                  onCheckedChange={(checked) => setGrantsAdmin(checked === true)}
                />
                <div>
                  <label htmlFor="position-admin" className="font-medium">
                    {t('hr.positions.grantsAdmin')}
                  </label>
                  <p id="position-admin-hint" className="text-xs text-muted-foreground">
                    {t('hr.positions.grantsAdminHint')}
                  </p>
                </div>
              </div>
            )}
            {groups.map(({ group, codes }) => (
              <div key={group} className="flex flex-col gap-2">
                <h3 className="text-[0.8125rem] font-semibold text-muted-foreground">
                  {t(`roles.groups.${group}`)}
                </h3>
                <CheckboxGroup
                  name="permission"
                  value={permissions}
                  onChange={setPermissions}
                  options={codes.map((code) => ({
                    value: code,
                    label: <PermissionLabel code={code} />,
                    disabled: locked,
                  }))}
                />
              </div>
            ))}
          </fieldset>
          <p className="text-xs text-muted-foreground">{t('hr.positions.rightsImmediate')}</p>
          <DialogFormFooter
            pending={mutations.savePosition.isPending}
            onCancel={onClose}
            submitLabel={t(position ? 'common.save' : 'common.create')}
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
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const archived = search.get('archived') === '1';
  const positions = usePositions(archived);
  const mutations = useWorkforceMutations();
  const action = useAction();
  const [creating, setCreating] = useCreateParam();
  const [editing, setEditing] = useState<HrPosition | null>(null);
  const archive = async (position: HrPosition, value: boolean) => {
    const ok = await action.run(() =>
      mutations.archivePosition.mutateAsync({ id: position.id, archived: value }),
    );
    if (ok) toast.success(t(value ? 'hr.positions.archivedToast' : 'hr.positions.restoredToast'));
  };
  return (
    <div>
      <PageHeader
        title={t('hr.positions.title')}
        description={t('hr.positions.description')}
        actions={
          admin ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus />
              {t('hr.positions.create')}
            </Button>
          ) : undefined
        }
      />
      {!admin ? (
        <p className="mb-4 text-sm text-muted-foreground">{t('hr.positions.adminOnly')}</p>
      ) : null}
      <FilterBar>
        <FilterToggle
          label={t('hr.positions.showArchived')}
          checked={archived}
          onCheckedChange={(checked) => setParam('archived', checked ? '1' : null)}
        />
      </FilterBar>
      <ProblemAlert
        problem={action.problem ?? problemFromError(positions.error)}
        onRetry={positions.refetch}
      />
      <ListCard scroll>
        {positions.data?.length === 0 ? (
          <EmptyState title={t('hr.positions.empty')} icon={BriefcaseBusiness} />
        ) : (
          <ListTable columns={COLUMNS}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('hr.positions.name')}</TableHead>
                <TableHead className="text-right">{t('hr.positions.members')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {positions.isPending ? <SkeletonRows columns={3} /> : null}
              {(positions.data ?? []).map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <p className="mb-2 font-medium">
                      {row.name}{' '}
                      {row.archivedAt ? (
                        <Badge variant="outline">{t('hr.positions.archived')}</Badge>
                      ) : null}
                    </p>
                    {row.grantsAdmin ? (
                      <Badge variant="secondary" className="mb-2">
                        {t('hr.positions.adminBadge')}
                      </Badge>
                    ) : null}
                    <PositionPermissions permissions={row.permissions} />
                  </TableCell>
                  <TableCell className="text-right font-mono">{row.employeeCount}</TableCell>
                  {admin ? (
                    <RowActions>
                      <RowAction
                        label={t('hr.positions.editFor', { name: row.name })}
                        icon={Pencil}
                        onClick={() => setEditing(row)}
                      />
                      <RowAction
                        label={t(
                          row.archivedAt ? 'hr.positions.restoreFor' : 'hr.positions.archiveFor',
                          { name: row.name },
                        )}
                        icon={row.archivedAt ? ArchiveRestore : Archive}
                        destructive={!row.archivedAt}
                        onClick={() => void archive(row, !row.archivedAt)}
                      />
                    </RowActions>
                  ) : (
                    <TableCell />
                  )}
                </TableRow>
              ))}
            </TableBody>
          </ListTable>
        )}
      </ListCard>
      {admin && creating ? (
        <PositionDialog position={null} onClose={() => setCreating(false)} />
      ) : null}
      {admin && editing ? (
        <PositionDialog position={editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}
