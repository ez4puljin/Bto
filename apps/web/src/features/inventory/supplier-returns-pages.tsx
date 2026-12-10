import { Decimal } from '@tugeel/shared/money';
import { Check, PackageMinus, Pencil, Plus, Printer, Settings, Trash2, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FieldList } from '@/components/detail';
import { FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  RowAction,
  RowActions,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useBarcodeLookup } from '@/features/catalog/api';
import { type PickedSupplier, SupplierPicker } from '@/features/partners/supplier-picker';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { RevisionDialog, RevisionHistory } from './issue-revision';
import { supplierReturnNextStep, unnumberedTitle } from './next-step';
import { DocStatusBadge, NextStep, ProductSearch } from './shared';
import {
  type SupplierReturnContext,
  type SupplierReturnDetail,
  type SupplierReturnFilter,
  type SupplierReturnLine,
  useSupplierReturn,
  useSupplierReturnContext,
  useSupplierReturnMutations,
  useSupplierReturnPrice,
  useSupplierReturns,
} from './supplier-returns-api';

const FILTERS: readonly SupplierReturnFilter[] = ['OPEN', 'POSTED', 'ALL'];
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const PRICE = /^\d{1,12}(\.\d{1,2})?$/;

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'number', kind: 'number' },
  { key: 'date', kind: 'date' },
  { key: 'supplier', kind: 'text', weight: 2 },
  { key: 'location', kind: 'text' },
  { key: 'maker', kind: 'text' },
  { key: 'lines', kind: 'count' },
  { key: 'total', kind: 'money' },
  { key: 'status', kind: 'status' },
  { key: 'chevron', kind: 'chevron' },
];

const isFilter = (value: string | null): value is SupplierReturnFilter =>
  FILTERS.some((one) => one === value);

/** A recorded return reads «Бүртгэж байна»; the rest as every document's status. */
function ReturnStatus({ status }: { status: SupplierReturnDetail['status'] }) {
  const { t } = useTranslation();
  if (status === 'DRAFT') {
    return <Badge variant="warning">{t('inventory.supplierReturns.recording')}</Badge>;
  }
  return <DocStatusBadge status={status} />;
}

/**
 * «Агуулах → Нийлүүлэгчийн буцаалт» (ADR-0328): the returns being recorded and the approved ones.
 * Each person sets their own location in «Тохиргоо»; the lines they add leave from it.
 */
export function SupplierReturnsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const navigate = useNavigate();
  const filterParam = params.get('filter');
  const filter = isFilter(filterParam) ? filterParam : 'OPEN';
  const context = useSupplierReturnContext();
  const returns = useSupplierReturns(filter);
  const rows = returns.data?.pages.flatMap((page) => page.data) ?? [];
  const [settings, setSettings] = useState(false);
  const creating = params.get('new') === '1';
  const location = locationName(context.data);

  return (
    <div>
      <PageHeader
        title={t('inventory.supplierReturns.title')}
        description={
          context.data
            ? location
              ? t('inventory.supplierReturns.myLocation', { name: location })
              : t('inventory.supplierReturns.noLocation')
            : undefined
        }
        actions={
          <>
            <Button type="button" variant="outline" onClick={() => setSettings(true)}>
              <Settings />
              {t('inventory.supplierReturns.settings')}
            </Button>
            <Button
              type="button"
              onClick={() => (location ? setParam('new', '1') : setSettings(true))}
            >
              <Plus />
              {t('inventory.supplierReturns.create')}
            </Button>
          </>
        }
      />
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.status')}
          value={filter}
          active={filter !== 'OPEN'}
          onChange={(event) => setParam('filter', event.target.value)}
        >
          {FILTERS.map((value) => (
            <option key={value} value={value}>
              {t(`inventory.supplierReturns.filters.${value}`)}
            </option>
          ))}
        </NativeSelect>
      </FilterBar>
      <ProblemAlert
        problem={problemFromError(returns.error ?? context.error)}
        onRetry={returns.refetch}
      />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.number')}</TableHead>
              <TableHead>{t('inventory.date')}</TableHead>
              <TableHead>{t('inventory.supplierReturns.supplier')}</TableHead>
              <TableHead>{t('inventory.supplierReturns.location')}</TableHead>
              <TableHead>{t('inventory.supplierReturns.maker')}</TableHead>
              <TableHead className="text-right">{t('inventory.lines')}</TableHead>
              <TableHead className="text-right">{t('inventory.supplierReturns.total')}</TableHead>
              <TableHead>{t('inventory.status')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {returns.isPending ? <SkeletonRows columns={9} /> : null}
            {rows.map((row) => (
              <LinkRow key={row.id} to={`/inventory/supplier-returns/${row.id}`}>
                <TableCell className="font-mono">
                  <Link
                    to={`/inventory/supplier-returns/${row.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {row.number ?? unnumberedTitle(t, row.status, row.id)}
                  </Link>
                </TableCell>
                <TableCell className="font-mono">{row.issuedOn}</TableCell>
                <TruncateCell text={row.supplierName} />
                <TruncateCell text={row.warehouseName} />
                <TruncateCell text={row.createdByName ?? ''} />
                <TableCell className="text-right font-mono">{row.lineCount}</TableCell>
                <TableCell className="text-right font-mono">{formatMnt(row.total)}</TableCell>
                <TableCell>
                  <ReturnStatus status={row.status} />
                </TableCell>
              </LinkRow>
            ))}
          </TableBody>
        </ListTable>
        {!returns.isPending && rows.length === 0 ? (
          <EmptyState icon={PackageMinus} title={t('inventory.supplierReturns.empty')} />
        ) : null}
        <LoadMore query={returns} />
      </ListCard>
      <LocationDialog open={settings} context={context.data} onClose={() => setSettings(false)} />
      <CreateDialog
        open={creating && location !== null}
        onClose={() => setParam('new', '')}
        onCreated={(id) => void navigate(`/inventory/supplier-returns/${id}`)}
      />
    </div>
  );
}

function locationName(context: SupplierReturnContext | undefined): string | null {
  if (!context || context.locationId === null) return null;
  return context.locations.find((row) => row.id === context.locationId)?.name ?? null;
}

/** «Тохиргоо»: the person's own location; their lines leave from it. */
function LocationDialog(props: {
  open: boolean;
  context: SupplierReturnContext | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useSupplierReturnMutations();
  const action = useAction();
  const [chosen, setChosen] = useState<string>('');
  const current = props.context?.locationId;
  const value = chosen || (current ? String(current) : '');
  const save = (event: FormEvent) => {
    event.preventDefault();
    const id = Number.parseInt(value, 10);
    if (!(id > 0)) return;
    void action.run(async () => {
      await mutations.setLocation.mutateAsync(id);
      toast.success(t('inventory.supplierReturns.locationSaved'));
      setChosen('');
      props.onClose();
    });
  };
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="sm" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('inventory.supplierReturns.settings')}</DialogTitle>
          <DialogDescription>{t('inventory.supplierReturns.locationHint')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <FormField label={t('inventory.supplierReturns.location')} htmlFor="sr-location">
            <NativeSelect
              id="sr-location"
              value={value}
              onChange={(event) => setChosen(event.target.value)}
            >
              <option value="">{t('inventory.supplierReturns.chooseLocation')}</option>
              {(props.context?.locations ?? []).map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {props.context && props.context.locations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('inventory.supplierReturns.noLocations')}
            </p>
          ) : null}
          <ProblemAlert problem={action.problem} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={value === '' || mutations.setLocation.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Буцаалт үүсгэх»: the supplier and the transaction's text; the lines come on its page. */
function CreateDialog(props: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const { t } = useTranslation();
  const mutations = useSupplierReturnMutations();
  const action = useAction();
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [note, setNote] = useState('');
  const [key] = useState(() => randomUuid());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!supplier) return;
    void action.run(async () => {
      const made = await mutations.create.mutateAsync({
        key,
        supplierId: supplier.id,
        note: note.trim() === '' ? null : note.trim(),
      });
      props.onCreated(made.id);
    });
  };
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="md" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('inventory.supplierReturns.create')}</DialogTitle>
          <DialogDescription>{t('inventory.supplierReturns.createHint')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FormField label={t('inventory.supplierReturns.supplier')} htmlFor="sr-supplier">
            <SupplierPicker id="sr-supplier" value={supplier} onChange={setSupplier} />
          </FormField>
          <FormField label={t('inventory.supplierReturns.note')} htmlFor="sr-note">
            <Input
              id="sr-note"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
            />
          </FormField>
          <ProblemAlert problem={action.problem} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!supplier || mutations.create.isPending}>
              {t('inventory.supplierReturns.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface Entry {
  productUnitId: number;
  productName: string;
  unitName: string;
}

/**
 * One supplier return (ADR-0328): while it is recorded each person adds goods from their own
 * location (the price starts from the supplier's last receipt); the accountant and the floor
 * organiser change any line's quantity and price and approve it; an approved one is printed.
 */
export function SupplierReturnPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const auth = useAuthState();
  const me = auth.status === 'authenticated' ? auth.me.id : null;
  const context = useSupplierReturnContext();
  const detail = useSupplierReturn(id);
  const mutations = useSupplierReturnMutations();
  const action = useAction();
  const lookup = useBarcodeLookup();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [qty, setQty] = useState('1');
  const [editing, setEditing] = useState<SupplierReturnLine | null>(null);
  const [asking, setAsking] = useState<'approve' | 'cancel' | null>(null);
  const [approveKey, setApproveKey] = useState(() => randomUuid());
  const [noteText, setNoteText] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [reviseKey, setReviseKey] = useState(() => randomUuid());
  const price = useSupplierReturnPrice(id, entry?.productUnitId ?? null);
  const data = detail.data;
  const mayApprove = context.data?.mayApprove ?? false;
  const location = locationName(context.data);
  // A return sent through «Зарлага» before ADR-0328 (SENT, RETURNED) is still finished here.
  const open = data?.status === 'DRAFT' || data?.status === 'SENT' || data?.status === 'RETURNED';
  const title = data ? (data.number ?? unnumberedTitle(t, data.status, data.id)) : '';

  const entryPrice = price.data?.unitPrice ?? null;
  const entryAmount =
    entryPrice !== null && QTY.test(qty.trim())
      ? new Decimal(entryPrice).times(qty.trim()).toDecimalPlaces(2).toString()
      : null;

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!entry || !QTY.test(qty.trim()) || new Decimal(qty.trim()).isZero()) return;
    void action.run(async () => {
      await mutations.addLine.mutateAsync({
        id,
        productUnitId: entry.productUnitId,
        enteredQty: qty.trim(),
      });
      toast.success(t('inventory.supplierReturns.added', { product: entry.productName }));
      setEntry(null);
      setQty('1');
    });
  };
  const onScan = (code: string) => {
    void action.run(async () => {
      const found = await lookup.mutateAsync(code);
      setEntry({
        productUnitId: found.unit.id,
        productName: found.product.name,
        unitName: found.unit.uomName,
      });
    });
  };
  const approve = () =>
    void action.run(async () => {
      await mutations.approve.mutateAsync({ id, key: approveKey });
      setAsking(null);
      setApproveKey(randomUuid());
      toast.success(t('inventory.supplierReturns.approved'));
    });
  const cancel = () =>
    void action.run(async () => {
      await mutations.cancel.mutateAsync(id);
      setAsking(null);
      toast.success(t('inventory.supplierReturns.cancelled'));
    });
  const saveNote = () => {
    if (noteText === null) return;
    void action.run(async () => {
      await mutations.update.mutateAsync({
        id,
        body: { note: noteText.trim() === '' ? null : noteText.trim() },
      });
      setNoteText(null);
    });
  };

  if (!data) {
    return (
      <div>
        <PageHeader
          title={t('inventory.supplierReturns.title')}
          crumbs={[
            { label: t('inventory.supplierReturns.title'), to: '/inventory/supplier-returns' },
          ]}
        />
        <ProblemAlert problem={problemFromError(detail.error)} onRetry={detail.refetch} />
      </div>
    );
  }

  // The maker may drop a return nobody else added to; the approver any.
  const mayCancel =
    mayApprove || (data.createdById === me && data.lines.every((line) => line.createdById === me));
  const canRemove = (line: SupplierReturnLine) => open && (mayApprove || line.createdById === me);

  return (
    <div>
      <PageHeader
        title={title}
        meta={
          <>
            <ReturnStatus status={data.status} />
            <NextStep step={supplierReturnNextStep(t, data)} />
          </>
        }
        crumbs={[
          { label: t('inventory.supplierReturns.title'), to: '/inventory/supplier-returns' },
        ]}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to={`/inventory/supplier-returns/${data.id}/print`} target="_blank">
                <Printer />
                {t('inventory.supplierReturns.printButton')}
              </Link>
            </Button>
            {data.status === 'POSTED' && mayApprove && data.correctedByIssueId === null ? (
              <Button type="button" onClick={() => setRevising(true)}>
                <Pencil />
                {t('inventory.revision.edit')}
              </Button>
            ) : null}
            {open && mayCancel ? (
              <Button type="button" variant="outline" onClick={() => setAsking('cancel')}>
                <X />
                {t('inventory.supplierReturns.cancel')}
              </Button>
            ) : null}
            {open && mayApprove ? (
              <Button
                type="button"
                disabled={data.lines.length === 0}
                onClick={() => setAsking('approve')}
              >
                <Check />
                {t('inventory.supplierReturns.approve')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <ProblemAlert problem={action.problem} />
        <Card>
          <CardContent className="@container">
            <FieldList
              columns={2}
              items={[
                { label: t('inventory.supplierReturns.supplier'), value: data.supplierName },
                { label: t('inventory.supplierReturns.createdOn'), value: data.issuedOn },
                {
                  label: t('inventory.supplierReturns.account'),
                  value: t('inventory.supplierReturns.accountValue'),
                },
                { label: t('inventory.supplierReturns.maker'), value: data.createdByName },
                {
                  label: t('inventory.supplierReturns.note'),
                  value:
                    open && noteText !== null ? (
                      <span className="flex gap-2">
                        <Input
                          aria-label={t('inventory.supplierReturns.note')}
                          value={noteText}
                          maxLength={500}
                          onChange={(event) => setNoteText(event.target.value)}
                        />
                        <Button type="button" size="sm" onClick={saveNote}>
                          {t('common.save')}
                        </Button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <span>{data.note ?? ''}</span>
                        {open ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={t('common.edit')}
                            onClick={() => setNoteText(data.note ?? '')}
                          >
                            <Pencil />
                          </Button>
                        ) : null}
                      </span>
                    ),
                },
                ...(data.status === 'POSTED'
                  ? [
                      {
                        label: t('inventory.supplierReturns.approvedBy'),
                        value: [
                          data.postedByName,
                          data.postedAt ? formatUbDateTime(Date.parse(data.postedAt)) : null,
                        ]
                          .filter(Boolean)
                          .join(', '),
                      },
                    ]
                  : []),
              ]}
            />
          </CardContent>
        </Card>

        {open ? (
          <Card>
            <CardHeader>
              <CardTitle>{t('inventory.supplierReturns.addTitle')}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {location ? (
                <p className="text-sm text-muted-foreground">
                  {t('inventory.supplierReturns.addFrom', { name: location })}
                </p>
              ) : (
                <p className="text-sm text-warning">{t('inventory.supplierReturns.noLocation')}</p>
              )}
              {location ? (
                <form onSubmit={add} className="flex flex-wrap items-end gap-3">
                  {entry ? (
                    <div className="flex min-w-60 flex-1 items-center gap-2 rounded-md border px-3 py-2">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {entry.productName}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={t('common.clear')}
                        onClick={() => setEntry(null)}
                      >
                        <X />
                      </Button>
                    </div>
                  ) : (
                    <ProductSearch
                      className="min-w-60 flex-1"
                      pickLabel={t('inventory.supplierReturns.choose')}
                      onScan={onScan}
                      onPick={(product) =>
                        setEntry({
                          productUnitId: product.baseUnit.id,
                          productName: product.name,
                          unitName: product.baseUnit.uomName,
                        })
                      }
                    />
                  )}
                  <FormField
                    label={entry ? `${t('inventory.qty')} (${entry.unitName})` : t('inventory.qty')}
                    htmlFor="sr-qty"
                  >
                    <Input
                      id="sr-qty"
                      inputMode="decimal"
                      className="w-28 text-right font-mono"
                      value={qty}
                      onChange={(event) => setQty(event.target.value)}
                    />
                  </FormField>
                  <div className="flex min-w-40 flex-col gap-1 text-sm">
                    <span className="text-muted-foreground">
                      {t('inventory.supplierReturns.unitPrice')}
                      {': '}
                      <span className="font-mono text-foreground">
                        {entry === null
                          ? ''
                          : entryPrice === null
                            ? t('inventory.supplierReturns.noPrice')
                            : formatMnt(entryPrice)}
                      </span>
                    </span>
                    <span className="text-muted-foreground">
                      {t('inventory.supplierReturns.lineTotal')}
                      {': '}
                      <span className="font-mono font-semibold text-foreground">
                        {entryAmount ? formatMnt(entryAmount) : ''}
                      </span>
                    </span>
                  </div>
                  <Button type="submit" disabled={!entry || mutations.addLine.isPending}>
                    <Plus />
                    {t('inventory.add')}
                  </Button>
                </form>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-right">{t('inventory.receipt.form.lineNo')}</TableHead>
                  <TableHead>{t('inventory.product')}</TableHead>
                  <TableHead>{t('inventory.supplierReturns.location')}</TableHead>
                  <TableHead className="text-right">{t('inventory.qty')}</TableHead>
                  <TableHead className="text-right">
                    {t('inventory.supplierReturns.unitPrice')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('inventory.supplierReturns.amount')}
                  </TableHead>
                  <TableHead>{t('inventory.supplierReturns.enteredBy')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.lines.map((line, index) => (
                  <TableRow key={line.id}>
                    <TableCell className="text-right font-mono">{index + 1}</TableCell>
                    <TableCell>
                      <span className="block font-medium">{line.productName}</span>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {line.productSku}
                      </span>
                    </TableCell>
                    <TableCell>{line.warehouseName}</TableCell>
                    <TableCell className="text-right font-mono">
                      {`${formatQty(line.enteredQty)} ${line.unitName}`}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      <span className="block">
                        {line.unitPrice === null ? '' : formatMnt(line.unitPrice)}
                      </span>
                      <span className="block font-sans text-xs text-muted-foreground">
                        {line.lastReceiptPrice
                          ? t('inventory.supplierReturns.lastPrice', {
                              price: formatMnt(line.lastReceiptPrice),
                            })
                          : ''}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {line.amount === null ? '' : formatMnt(line.amount)}
                    </TableCell>
                    <TableCell>
                      <span className="block">{line.createdByName ?? ''}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatUbDateTime(Date.parse(line.createdAt))}
                      </span>
                    </TableCell>
                    <TableCell>
                      <RowActions>
                        {open && mayApprove ? (
                          <RowAction
                            label={t('inventory.supplierReturns.editLine', {
                              product: line.productName,
                            })}
                            icon={Pencil}
                            onClick={() => setEditing(line)}
                          />
                        ) : null}
                        {canRemove(line) ? (
                          <RowAction
                            label={t('inventory.supplierReturns.removeLine', {
                              product: line.productName,
                            })}
                            icon={Trash2}
                            onClick={() =>
                              void action.run(() => mutations.removeLine.mutateAsync(line.id))
                            }
                          />
                        ) : null}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={5} className="text-right font-semibold">
                    {t('inventory.supplierReturns.total')}
                  </TableCell>
                  <TableCell className="text-right font-mono font-semibold">
                    {formatMnt(data.total)}
                  </TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              </TableFooter>
            </Table>
            {data.lines.length === 0 ? (
              <EmptyState icon={PackageMinus} title={t('inventory.supplierReturns.noLines')} />
            ) : null}
          </CardContent>
        </Card>

        <LineDialog line={editing} onClose={() => setEditing(null)} />
        <RevisionHistory revisions={data.revisions} />
        {revising ? (
          <RevisionDialog
            open
            onClose={() => setRevising(false)}
            withPrice
            pending={mutations.revise.isPending}
            lines={data.lines.map((line) => ({
              lineId: line.id,
              productUnitId: line.productUnitId,
              productName: line.productName,
              productSku: line.productSku,
              unitName: line.unitName,
              warehouseId: line.warehouseId,
              qty: line.enteredQty,
              price: line.unitPrice ?? '',
            }))}
            onSave={async (body) => {
              await mutations.revise.mutateAsync({ id, key: reviseKey, body });
              setReviseKey(randomUuid());
            }}
          />
        ) : null}
        <ConfirmDialog
          open={asking === 'approve'}
          variant="default"
          title={t('inventory.supplierReturns.approveTitle')}
          description={t('inventory.supplierReturns.approveHintEditable', {
            supplier: data.supplierName,
            total: formatMnt(data.total),
          })}
          confirmLabel={t('inventory.supplierReturns.approve')}
          pending={mutations.approve.isPending}
          problem={action.problem}
          onConfirm={approve}
          onClose={() => setAsking(null)}
        />
        <ConfirmDialog
          open={asking === 'cancel'}
          title={t('inventory.supplierReturns.cancelTitle')}
          confirmLabel={t('inventory.supplierReturns.cancel')}
          pending={mutations.cancel.isPending}
          problem={action.problem}
          onConfirm={cancel}
          onClose={() => setAsking(null)}
        />
      </div>
    </div>
  );
}

/** The approver's change of one line: its quantity and its price per unit. */
function LineDialog(props: { line: SupplierReturnLine | null; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useSupplierReturnMutations();
  const action = useAction();
  const line = props.line;
  const [qty, setQty] = useState<string | null>(null);
  const [price, setPrice] = useState<string | null>(null);
  const qtyText = qty ?? (line ? line.enteredQty : '');
  const priceText = price ?? line?.unitPrice ?? '';
  const valid =
    QTY.test(qtyText.trim()) && (priceText.trim() === '' || PRICE.test(priceText.trim()));
  const close = () => {
    setQty(null);
    setPrice(null);
    action.clear();
    props.onClose();
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!line || !valid) return;
    void action.run(async () => {
      await mutations.updateLine.mutateAsync({
        lineId: line.id,
        body: {
          enteredQty: qtyText.trim(),
          unitPrice: priceText.trim() === '' ? null : priceText.trim(),
        },
      });
      close();
    });
  };
  return (
    <Dialog open={line !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent size="sm" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{line?.productName ?? ''}</DialogTitle>
          <DialogDescription>
            {line?.lastReceiptPrice
              ? t('inventory.supplierReturns.lastPrice', {
                  price: formatMnt(line.lastReceiptPrice),
                })
              : t('inventory.supplierReturns.noPrice')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <FormField
            label={`${t('inventory.qty')} (${line?.unitName ?? ''})`}
            htmlFor="sr-line-qty"
          >
            <Input
              id="sr-line-qty"
              inputMode="decimal"
              className="text-right font-mono"
              value={qtyText}
              onChange={(event) => setQty(event.target.value)}
            />
          </FormField>
          <FormField label={t('inventory.supplierReturns.unitPrice')} htmlFor="sr-line-price">
            <Input
              id="sr-line-price"
              inputMode="decimal"
              className="text-right font-mono"
              value={priceText}
              onChange={(event) => setPrice(event.target.value)}
            />
          </FormField>
          <ProblemAlert problem={action.problem} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || mutations.updateLine.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
