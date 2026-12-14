import { Decimal } from '@tugeel/shared/money';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ListCard,
  ListTable,
  RowAction,
  RowActionSpacer,
  RowActions,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
} from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatCount, formatMnt } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useAction } from '@/lib/use-action';
import { useCreateParam } from '@/lib/use-create-param';
import { useDeleteConfirm } from '@/lib/use-delete-confirm';
import { type FreightClass, useCatalogMutations, useFreightClasses } from './api';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'position', kind: 'count' },
  { key: 'name', kind: 'text', weight: 3, min: 12 },
  { key: 'costPerTonne', kind: 'money' },
  { key: 'products', kind: 'count' },
  { key: 'spacer', kind: 'spacer' },
  { key: 'actions', kind: 'actions', actions: 2 },
];
const READER_COLUMNS = COLUMNS.slice(0, -1);

/** «Ачааны ангилал» of the products (ADR-0355): a name and the transport cost of one tonne. */
export function FreightClassesPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('catalog.products.manage');
  const classes = useFreightClasses();
  const mutations = useCatalogMutations();
  const [creating, setCreating] = useCreateParam();
  const [editing, setEditing] = useState<FreightClass | null>(null);
  const deletion = useDeleteConfirm<FreightClass>((id) =>
    mutations.deleteFreightClass.mutateAsync(id),
  );
  const dialog: FreightClass | 'new' | null = editing ?? (creating && canManage ? 'new' : null);
  const rows = classes.data?.data ?? [];
  const without = classes.data?.withoutClass ?? 0;

  return (
    <div>
      <PageHeader
        title={t('catalog.freightClasses.title')}
        description={t('catalog.freightClasses.description')}
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t('catalog.freightClasses.create')}
            </Button>
          ) : null
        }
      />
      <ProblemAlert problem={problemFromError(classes.error)} onRetry={classes.refetch} />
      {without > 0 ? (
        <p className="mb-3 flex flex-wrap items-center gap-x-2 rounded-lg bg-warning-soft px-3 py-2 text-sm">
          {t('catalog.freightClasses.without', { count: formatCount(without) })}
          <Link
            to="/catalog/products?missing=freight"
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {t('catalog.freightClasses.showWithout')}
          </Link>
        </p>
      ) : null}
      <ListCard scroll>
        <ListTable columns={canManage ? COLUMNS : READER_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('catalog.freightClasses.position')}</TableHead>
              <TableHead>{t('catalog.freightClasses.name')}</TableHead>
              <TableHead className="text-right">
                {t('catalog.freightClasses.costPerTonne')}
              </TableHead>
              <TableHead className="text-right">{t('catalog.freightClasses.products')}</TableHead>
              <SpacerHead />
              {canManage ? <TableHead /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {classes.isPending ? <SkeletonRows columns={canManage ? 6 : 5} /> : null}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="tabular-nums text-muted-foreground">{row.position}</TableCell>
                <TableCell className="font-medium">{row.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {new Decimal(row.costPerTonne).gt(0) ? (
                    t('pricing.money', { amount: formatMnt(row.costPerTonne) })
                  ) : (
                    <span className="text-muted-foreground">
                      {t('catalog.freightClasses.notSet')}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(row.productCount)}
                </TableCell>
                <SpacerCell />
                {canManage ? (
                  <RowActions>
                    <RowAction
                      icon={Pencil}
                      label={t('common.editRecord', { name: row.name })}
                      onClick={() => setEditing(row)}
                    />
                    {row.productCount > 0 ? (
                      <RowActionSpacer />
                    ) : (
                      <RowAction
                        icon={Trash2}
                        label={`${t('common.delete')}: ${row.name}`}
                        destructive
                        onClick={() => deletion.ask(row)}
                      />
                    )}
                  </RowActions>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
      </ListCard>
      {dialog ? (
        <FreightClassDialog
          value={dialog}
          next={rows.reduce((top, row) => Math.max(top, row.position), 0) + 1}
          onClose={() => (editing ? setEditing(null) : setCreating(false))}
        />
      ) : null}
      <ConfirmDialog
        open={deletion.target !== null}
        title={t('common.delete')}
        description={t('catalog.freightClasses.deleteConfirm', {
          name: deletion.target?.name ?? '',
        })}
        confirmLabel={t('common.delete')}
        pending={mutations.deleteFreightClass.isPending}
        problem={deletion.problem}
        onClose={deletion.close}
        onConfirm={deletion.confirm}
      />
    </div>
  );
}

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const POSITION = /^\d{1,4}$/;

function FreightClassDialog(props: {
  value: FreightClass | 'new';
  next: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useCatalogMutations();
  const action = useAction();
  const current = props.value === 'new' ? null : props.value;
  const [name, setName] = useState(current?.name ?? '');
  const [cost, setCost] = useState(
    current ? current.costPerTonne.replace(/\.00$/, '').replace(/^0$/, '') : '',
  );
  const [position, setPosition] = useState(String(current?.position ?? props.next));
  const [tried, setTried] = useState(false);
  const nameError = name.trim() ? undefined : t('validation.required');
  const costError = cost === '' || MONEY.test(cost) ? undefined : t('validation.money');
  const positionError = POSITION.test(position) ? undefined : t('validation.required');
  const pending = mutations.createFreightClass.isPending || mutations.updateFreightClass.isPending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (nameError || costError || positionError) return;
    const body = {
      name: name.trim(),
      costPerTonne: cost === '' ? '0' : cost,
      position: Number.parseInt(position, 10),
    };
    const ok = await action.run(() =>
      current
        ? mutations.updateFreightClass.mutateAsync({ id: current.id, body })
        : mutations.createFreightClass.mutateAsync(body),
    );
    if (ok) props.onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="sm">
        <DialogHeader>
          <DialogTitle>
            {current ? t('catalog.freightClasses.edit') : t('catalog.freightClasses.create')}
          </DialogTitle>
          <DialogDescription>{t('catalog.freightClasses.costHint')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={action.problem} />
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <FormField
            label={t('catalog.freightClasses.name')}
            htmlFor="freight-name"
            error={tried ? nameError : undefined}
          >
            <Input
              id="freight-name"
              autoComplete="off"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          <FormField
            label={t('catalog.freightClasses.costPerTonne')}
            htmlFor="freight-cost"
            error={tried ? costError : undefined}
          >
            <MoneyInput
              id="freight-cost"
              value={cost}
              onValueChange={setCost}
              suffix={t('catalog.freightClasses.perTonne')}
            />
          </FormField>
          <FormField
            label={t('catalog.freightClasses.position')}
            htmlFor="freight-position"
            error={tried ? positionError : undefined}
          >
            <Input
              id="freight-position"
              inputMode="numeric"
              autoComplete="off"
              className="w-24"
              value={position}
              onChange={(event) => setPosition(event.target.value.replace(/\D/g, ''))}
            />
          </FormField>
          <DialogFormFooter pending={pending} onCancel={props.onClose} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
