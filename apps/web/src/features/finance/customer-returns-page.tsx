import type { ProblemDetails } from '@tugeel/api-client';
import { CUSTOMER_RETURN_FILTERS } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import { Check, PackagePlus, PackageX, Plus, Printer, Search, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FieldList } from '@/components/detail';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { CustomerPicker, type PickedCustomer } from '@/features/partners/customer-picker';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type CustomerReturnFilter,
  type CustomerReturnLine,
  type CustomerReturnPart,
  type CustomerReturnStatus,
  type ReturnableSale,
  useCustomerReturn,
  useCustomerReturnMutations,
  useCustomerReturns,
  useReturnableSale,
  useReturnableSales,
} from './customer-returns-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const K = 'inventory.customerReturns';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'date', kind: 'date' },
  { key: 'sale', kind: 'number' },
  { key: 'customer', kind: 'text', weight: 2 },
  { key: 'warehouse', kind: 'text', weight: 2 },
  { key: 'maker', kind: 'text' },
  { key: 'lines', kind: 'count' },
  { key: 'amount', kind: 'money' },
  { key: 'status', kind: 'status' },
  { key: 'chevron', kind: 'chevron' },
];

const isFilter = (value: string | null): value is CustomerReturnFilter =>
  CUSTOMER_RETURN_FILTERS.some((one) => one === value);

/** A sold line's money for `qty` of it, in whole MNT, as the server shares it. */
const shareOf = (total: string, soldQty: string, qty: Decimal): Decimal =>
  qty.gte(soldQty)
    ? new Decimal(total)
    : new Decimal(total).times(qty).div(soldQty).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

function ReturnStatus({ status }: { status: CustomerReturnStatus }) {
  const { t } = useTranslation();
  const variant =
    status === 'CONFIRMED'
      ? 'success'
      : status === 'PENDING' || status === 'PARTIAL'
        ? 'warning'
        : 'secondary';
  return <Badge variant={variant}>{t(`${K}.status.${status}`)}</Badge>;
}

function PartStatus({ status }: { status: CustomerReturnPart['status'] }) {
  const { t } = useTranslation();
  const variant =
    status === 'CONFIRMED' ? 'success' : status === 'PENDING' ? 'warning' : 'secondary';
  return <Badge variant={variant}>{t(`${K}.partStatus.${status}`)}</Badge>;
}

/**
 * «Агуулах → Агуулахын буцаалт» (ADR-0351): goods a wholesale customer sends back against their
 * sale. The accountant records one return for the sale; it waits until every warehouse's keeper
 * has closed their own part. A keeper sees only their own warehouses' returns. Supplier returns
 * are another menu and never show here.
 */
export function CustomerReturnsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const navigate = useNavigate();
  const mayEnter = useHasPermission('inventory.customer_returns.enter');
  const filterParam = params.get('filter');
  const filter = isFilter(filterParam) ? filterParam : 'WAITING';
  const keeperError = params.get('keeperError') === '1';
  const returns = useCustomerReturns(filter, keeperError);
  const rows = returns.data?.pages.flatMap((page) => page.data) ?? [];
  const creating = params.get('new') === '1';

  return (
    <div>
      <PageHeader
        title={t(`${K}.title`)}
        description={t(`${K}.description`)}
        actions={
          mayEnter ? (
            <Button type="button" onClick={() => setParam('new', '1')}>
              <Plus />
              {t(`${K}.create`)}
            </Button>
          ) : undefined
        }
      />
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.status')}
          value={filter}
          active={filter !== 'WAITING'}
          onChange={(event) => setParam('filter', event.target.value)}
        >
          {CUSTOMER_RETURN_FILTERS.map((value) => (
            <option key={value} value={value}>
              {t(`${K}.filters.${value}`)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          variant="filter"
          aria-label={t(`${K}.cause`)}
          value={keeperError ? '1' : ''}
          active={keeperError}
          onChange={(event) => setParam('keeperError', event.target.value)}
        >
          <option value="">{t(`${K}.causeAny`)}</option>
          <option value="1">{t(`${K}.keeperError`)}</option>
        </NativeSelect>
      </FilterBar>
      <ProblemAlert problem={problemFromError(returns.error)} onRetry={returns.refetch} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.date')}</TableHead>
              <TableHead>{t(`${K}.sale`)}</TableHead>
              <TableHead>{t(`${K}.customer`)}</TableHead>
              <TableHead>{t(`${K}.warehouse`)}</TableHead>
              <TableHead>{t(`${K}.maker`)}</TableHead>
              <TableHead className="text-right">{t('inventory.lines')}</TableHead>
              <TableHead className="text-right">{t(`${K}.amount`)}</TableHead>
              <TableHead>{t('inventory.status')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {returns.isPending ? <SkeletonRows columns={9} /> : null}
            {rows.map((row) => (
              <LinkRow key={row.id} to={`/inventory/customer-returns/${row.id}`}>
                <TableCell className="font-mono">
                  {formatUbDateTime(Date.parse(row.createdAt)).slice(0, 10)}
                </TableCell>
                <TableCell className="font-mono">
                  <Link
                    to={`/inventory/customer-returns/${row.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {row.orderNumber ?? row.invoiceNumber}
                  </Link>
                </TableCell>
                <TruncateCell text={row.customerName} />
                <TruncateCell
                  text={row.parts
                    .map((part) =>
                      part.status === 'PENDING'
                        ? part.warehouseName
                        : `${part.warehouseName} (${t(`${K}.partStatus.${part.status}`)})`,
                    )
                    .join(', ')}
                />
                <TruncateCell text={row.createdByName ?? ''} />
                <TableCell className="text-right font-mono">{row.lineCount}</TableCell>
                <TableCell className="text-right font-mono">{formatMnt(row.amount)}</TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-1">
                    <ReturnStatus status={row.status} />
                    {row.keeperErrorCount > 0 ? (
                      <Badge variant="destructive">{t(`${K}.keeperError`)}</Badge>
                    ) : null}
                  </span>
                </TableCell>
              </LinkRow>
            ))}
          </TableBody>
        </ListTable>
        {!returns.isPending && rows.length === 0 ? (
          <EmptyState icon={PackagePlus} title={t(`${K}.empty`)} />
        ) : null}
        <LoadMore query={returns} />
      </ListCard>
      {creating && mayEnter ? (
        <CreateDialog
          onClose={() => setParam('new', '')}
          onCreated={(id) => void navigate(`/inventory/customer-returns/${id}`)}
        />
      ) : null}
    </div>
  );
}

type Wanted = { number: string } | { invoiceId: number } | null;
type NewLine = { invoiceLineId: number; qty: string; keeperError: boolean };

/**
 * «Буцаалт бүртгэх»: the sale by its number (its own or its order's) or from the customer's latest
 * sales, then how much of each sold line comes back, which lines are the keeper's own mistake, and
 * why. Saving moves nothing: the return waits for the keepers.
 */
function CreateDialog(props: { onClose: () => void; onCreated: (id: number) => void }) {
  const { t } = useTranslation();
  const mutations = useCustomerReturnMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [number, setNumber] = useState('');
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [wanted, setWanted] = useState<Wanted>(null);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [errors, setErrors] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const found = useReturnableSale(wanted);
  const recent = useReturnableSales(wanted === null ? (customer?.id ?? null) : null);
  const sale = wanted === null ? undefined : found.data;

  const choose = (next: Wanted) => {
    setWanted(next);
    setQuantities({});
    setErrors({});
    setChecked(false);
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (number.trim() === '') return;
    choose({ number: number.trim() });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="2xl" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t(`${K}.create`)}</DialogTitle>
          <DialogDescription>{t(`${K}.createHint`)}</DialogDescription>
        </DialogHeader>
        {sale ? (
          <SaleForm
            sale={sale}
            quantities={quantities}
            setQuantities={setQuantities}
            errors={errors}
            setErrors={setErrors}
            reason={reason}
            setReason={setReason}
            checked={checked}
            pending={mutations.create.isPending}
            problem={action.problem}
            onBack={() => choose(null)}
            onCancel={props.onClose}
            onSubmit={(lines) => {
              setChecked(true);
              if (reason.trim() === '' || lines === null) return;
              void action.run(async () => {
                const made = await mutations.create.mutateAsync({
                  key,
                  body: { invoiceId: sale.invoiceId, reason: reason.trim(), lines },
                });
                toast.success(t(`${K}.created`));
                props.onCreated(made.id);
              });
            }}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <form onSubmit={search} className="flex items-end gap-2">
              <div className="flex-1">
                <FormField label={t(`${K}.saleNumber`)} htmlFor="cr-number">
                  <Input
                    id="cr-number"
                    autoFocus
                    className="font-mono"
                    placeholder={t(`${K}.saleNumberHint`)}
                    value={number}
                    onChange={(event) => setNumber(event.target.value)}
                  />
                </FormField>
              </div>
              <Button type="submit" disabled={number.trim() === '' || found.isFetching}>
                <Search />
                {t(`${K}.find`)}
              </Button>
            </form>
            <ProblemAlert problem={wanted === null ? null : problemFromError(found.error)} />
            <FormField label={t(`${K}.byCustomer`)} htmlFor="cr-customer">
              <CustomerPicker
                id="cr-customer"
                value={customer}
                onChange={setCustomer}
                searchFirst
              />
            </FormField>
            {customer ? (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('inventory.date')}</TableHead>
                      <TableHead>{t(`${K}.sale`)}</TableHead>
                      <TableHead className="text-right">{t(`${K}.amount`)}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(recent.data?.data ?? []).map((row) => (
                      <TableRow key={row.invoiceId}>
                        <TableCell className="font-mono">{row.saleDate}</TableCell>
                        <TableCell className="font-mono">{row.orderNumber ?? row.number}</TableCell>
                        <TableCell className="text-right font-mono">
                          {formatMnt(row.total)}
                        </TableCell>
                        <TableCell className="text-right">
                          {row.block === null ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => choose({ invoiceId: row.invoiceId })}
                            >
                              {t(`${K}.choose`)}
                            </Button>
                          ) : (
                            <span className="text-sm text-muted-foreground">
                              {t(`${K}.block.${row.block}`)}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {recent.data?.data.length === 0 ? (
                  <p className="p-3 text-sm text-muted-foreground">{t(`${K}.noRecentSales`)}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SaleForm(props: {
  sale: ReturnableSale;
  quantities: Record<number, string>;
  setQuantities: (next: Record<number, string>) => void;
  errors: Record<number, boolean>;
  setErrors: (next: Record<number, boolean>) => void;
  reason: string;
  setReason: (value: string) => void;
  checked: boolean;
  pending: boolean;
  problem: ProblemDetails | null;
  onBack: () => void;
  onCancel: () => void;
  onSubmit: (lines: NewLine[] | null) => void;
}) {
  const { t } = useTranslation();
  const { sale } = props;
  // One return holds the lines of every warehouse of the sale: each keeper answers for their own.
  const lines = sale.lines
    .filter((line) => line.warehouseId !== null)
    .map((line) => {
      const typed = (props.quantities[line.invoiceLineId] ?? '').trim();
      const qty = QTY.test(typed) ? new Decimal(typed) : null;
      const valid = qty === null ? typed === '' : qty.lte(line.available);
      return { line, typed, qty, valid };
    });
  const severalWarehouses = new Set(lines.map((entry) => entry.line.warehouseId)).size > 1;
  const chosen = lines.flatMap((entry) =>
    entry.qty !== null && entry.qty.gt(0) && entry.valid ? [{ ...entry, qty: entry.qty }] : [],
  );
  const allValid = lines.every((entry) => entry.valid);
  const allMarked =
    chosen.length > 0 && chosen.every((entry) => props.errors[entry.line.invoiceLineId]);
  const total = chosen.reduce(
    (sum, entry) => sum.plus(shareOf(entry.line.total, entry.line.qty, entry.qty)),
    new Decimal(0),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onSubmit(
      chosen.length === 0 || !allValid
        ? null
        : chosen.map((entry) => ({
            invoiceLineId: entry.line.invoiceLineId,
            qty: entry.qty.toFixed(),
            keeperError: props.errors[entry.line.invoiceLineId] === true,
          })),
    );
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FieldList
        columns={2}
        items={[
          { label: t(`${K}.sale`), value: sale.orderNumber ?? sale.number },
          { label: t(`${K}.customer`), value: sale.customerName },
          { label: t(`${K}.saleDate`), value: sale.saleDate },
          { label: t(`${K}.deadline`), value: sale.deadline },
        ]}
      />
      {sale.block !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {t(`${K}.block.${sale.block}`)}
        </p>
      ) : (
        <>
          <div className="max-h-[50vh] overflow-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.product')}</TableHead>
                  {severalWarehouses ? <TableHead>{t(`${K}.warehouse`)}</TableHead> : null}
                  <TableHead className="text-right">{t(`${K}.sold`)}</TableHead>
                  <TableHead className="text-right">{t(`${K}.available`)}</TableHead>
                  <TableHead className="text-right">{t(`${K}.unitPrice`)}</TableHead>
                  <TableHead>{t(`${K}.qtyToReturn`)}</TableHead>
                  <TableHead>{t(`${K}.keeperError`)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map(({ line, typed, qty, valid }) => (
                  <TableRow key={line.invoiceLineId}>
                    <TableCell className="min-w-40 whitespace-normal">
                      <div>{line.productName}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {line.productSku}
                      </div>
                    </TableCell>
                    {severalWarehouses ? <TableCell>{line.warehouseName}</TableCell> : null}
                    <TableCell className="text-right font-mono">
                      <div>
                        {formatQty(line.qty)} {line.uomName}
                      </div>
                      {line.factor === '1' ? null : (
                        <div className="text-xs text-muted-foreground">
                          {t(`${K}.soldAs`, {
                            qty: formatQty(line.soldQty),
                            unit: line.soldUomName,
                            factor: formatQty(line.factor),
                          })}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {formatQty(line.available)} {line.uomName}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {formatMnt(line.unitPrice)}
                    </TableCell>
                    <TableCell>
                      <Input
                        aria-label={`${t(`${K}.qtyToReturn`)}: ${line.productName}`}
                        inputMode="decimal"
                        className="w-28 text-right font-mono"
                        value={typed}
                        aria-invalid={!valid || undefined}
                        disabled={new Decimal(line.available).lte(0)}
                        onChange={(event) =>
                          props.setQuantities({
                            ...props.quantities,
                            [line.invoiceLineId]: event.target.value,
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Checkbox
                        aria-label={`${t(`${K}.keeperError`)}: ${line.productName}`}
                        checked={props.errors[line.invoiceLineId] === true}
                        disabled={qty === null || !qty.gt(0)}
                        onCheckedChange={(value) =>
                          props.setErrors({ ...props.errors, [line.invoiceLineId]: value === true })
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              {t(`${K}.amount`)}
              {': '}
              <span className="font-mono font-semibold">{formatMnt(total.toFixed(2))}</span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={chosen.length === 0}
              onClick={() =>
                props.setErrors(
                  allMarked
                    ? {}
                    : Object.fromEntries(chosen.map((entry) => [entry.line.invoiceLineId, true])),
                )
              }
            >
              {t(allMarked ? `${K}.unmarkAll` : `${K}.markAll`)}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{t(`${K}.keeperErrorHint`)}</p>
          {props.checked && (chosen.length === 0 || !allValid) ? (
            <p role="alert" className="text-sm text-destructive">
              {t(allValid ? `${K}.nothingChosen` : `${K}.tooMany`)}
            </p>
          ) : null}
          <FormField
            label={t(`${K}.reason`)}
            htmlFor="cr-reason"
            error={props.checked && props.reason.trim() === '' ? 'validation.required' : undefined}
          >
            <Textarea
              id="cr-reason"
              value={props.reason}
              maxLength={500}
              onChange={(event) => props.setReason(event.target.value)}
            />
          </FormField>
          <p className="text-sm text-muted-foreground">{t(`${K}.saveHint`)}</p>
        </>
      )}
      <ProblemAlert problem={props.problem} />
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" onClick={props.onBack}>
          {t(`${K}.otherSale`)}
        </Button>
        {sale.block === null ? (
          <DialogFormFooter
            pending={props.pending}
            onCancel={props.onCancel}
            submitLabel={t('common.save')}
          />
        ) : (
          <Button type="button" variant="outline" onClick={props.onCancel}>
            {t('common.close')}
          </Button>
        )}
      </div>
    </form>
  );
}

type Asking =
  | { kind: 'cancel' }
  | { kind: 'confirm'; warehouseId: number }
  | { kind: 'notArrived'; warehouseId: number }
  | null;

/**
 * One warehouse return (ADR-0351), a card for each warehouse's part. A keeper sees their own: they
 * lower a line's quantity to what arrived and confirm (the goods are in that warehouse's stock at
 * once), or mark the part «Ирээгүй». The customer's receivable falls once, when every part is
 * closed. The accountant sees every part and may cancel while nobody has answered.
 */
export function CustomerReturnPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const detail = useCustomerReturn(id);
  const mutations = useCustomerReturnMutations();
  const action = useAction();
  const mayEnter = useHasPermission('inventory.customer_returns.enter');
  const [received, setReceived] = useState<Record<number, string>>({});
  const [asking, setAsking] = useState<Asking>(null);
  const [writeKey, setWriteKey] = useState(randomUuid);
  const data = detail.data;
  const crumbs = [{ label: t(`${K}.title`), to: '/inventory/customer-returns' }];

  if (!data) {
    return (
      <div>
        <PageHeader title={t(`${K}.title`)} crumbs={crumbs} />
        <ProblemAlert problem={problemFromError(detail.error)} onRetry={detail.refetch} />
      </div>
    );
  }

  const open = data.status === 'PENDING' || data.status === 'PARTIAL';
  const mine = data.parts.some((part) => part.mayClose);
  /** A line as the keeper has typed it, while its part is theirs to close. */
  const typedOf = (line: CustomerReturnLine, editing: boolean) => {
    const typed = (received[line.id] ?? line.qty).trim();
    const qty = QTY.test(typed) ? new Decimal(typed) : null;
    const valid = qty !== null && qty.lte(line.qty);
    // While the keeper types, the line's money follows the typed quantity; otherwise the server's.
    const amount = !editing
      ? new Decimal(line.amount)
      : qty === null || !valid
        ? null
        : qty.eq(line.qty)
          ? new Decimal(line.amount)
          : new Decimal(line.amount)
              .times(qty)
              .div(line.qty)
              .toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    return { line, typed, qty, valid, amount };
  };
  const partsView = data.parts.map((part) => {
    const lines = data.lines
      .filter((line) => line.warehouseId === part.warehouseId)
      .map((line) => typedOf(line, part.mayClose));
    return {
      part,
      lines,
      allValid: lines.every((entry) => entry.valid),
      anything: lines.some((entry) => entry.qty?.gt(0)),
      total: part.mayClose
        ? lines.reduce((sum, entry) => sum.plus(entry.amount ?? 0), new Decimal(0)).toFixed(2)
        : part.amount,
    };
  });
  const asked =
    asking === null || asking.kind === 'cancel'
      ? undefined
      : partsView.find((entry) => entry.part.warehouseId === asking.warehouseId);

  const finish = (message: string) => {
    setAsking(null);
    setWriteKey(randomUuid());
    setReceived({});
    toast.success(message);
  };
  const confirm = () => {
    if (!asked) return;
    void action.run(async () => {
      const after = await mutations.confirm.mutateAsync({
        id,
        warehouseId: asked.part.warehouseId,
        key: writeKey,
        lines: asked.lines.map((entry) => ({
          lineId: entry.line.id,
          qty: entry.qty?.toFixed() ?? '0',
        })),
      });
      finish(t(after.status === 'CONFIRMED' ? `${K}.closedAll` : `${K}.confirmed`));
    });
  };
  const notArrived = () => {
    if (!asked) return;
    void action.run(async () => {
      await mutations.notArrived.mutateAsync({
        id,
        warehouseId: asked.part.warehouseId,
        key: writeKey,
      });
      finish(t(`${K}.markedNotArrived`));
    });
  };
  const cancel = () =>
    void action.run(async () => {
      await mutations.cancel.mutateAsync(id);
      setAsking(null);
      toast.success(t(`${K}.cancelled`));
    });
  const stamp = (at: string | null, by: string | null) =>
    [by, at ? formatUbDateTime(Date.parse(at)) : null].filter(Boolean).join(', ');

  return (
    <div>
      <PageHeader
        title={`${t(`${K}.one`)} ${data.orderNumber ?? data.invoiceNumber}`}
        meta={<ReturnStatus status={data.status} />}
        crumbs={crumbs}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to={`/inventory/customer-returns/${data.id}/print`} target="_blank">
                <Printer />
                {t(`${K}.print.button`)}
              </Link>
            </Button>
            {data.status === 'PENDING' && mayEnter ? (
              <Button type="button" variant="outline" onClick={() => setAsking({ kind: 'cancel' })}>
                <X />
                {t(`${K}.cancel`)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <ProblemAlert problem={asking === null ? action.problem : null} />
        {open ? (
          <p className="text-sm text-muted-foreground">
            {t(mine ? `${K}.confirmHint` : `${K}.waitingHint`)}
          </p>
        ) : null}
        <Card>
          <CardContent className="@container">
            <FieldList
              columns={2}
              items={[
                { label: t(`${K}.customer`), value: data.customerName },
                { label: t(`${K}.sale`), value: data.orderNumber ?? data.invoiceNumber },
                { label: t(`${K}.saleDate`), value: data.saleDate },
                { label: t(`${K}.amount`), value: formatMnt(data.amount) },
                { label: t(`${K}.reason`), value: data.reason },
                { label: t(`${K}.maker`), value: stamp(data.createdAt, data.createdByName) },
                ...(data.closedAt
                  ? [{ label: t(`${K}.closedAt`), value: stamp(data.closedAt, null) }]
                  : []),
                ...(data.status === 'CANCELLED'
                  ? [
                      {
                        label: t(`${K}.cancelledBy`),
                        value: stamp(data.cancelledAt, data.cancelledByName),
                      },
                    ]
                  : []),
              ]}
            />
          </CardContent>
        </Card>
        {partsView.map(({ part, lines, allValid, anything, total }) => (
          <Card key={part.warehouseId}>
            <CardContent className="flex flex-col gap-3 px-0">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">{part.warehouseName}</h2>
                  <PartStatus status={part.status} />
                  {part.closedAt ? (
                    <span className="text-sm text-muted-foreground">
                      {stamp(part.closedAt, part.closedByName)}
                    </span>
                  ) : null}
                </div>
                {part.mayClose ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setAsking({ kind: 'notArrived', warehouseId: part.warehouseId })
                      }
                    >
                      <PackageX />
                      {t(`${K}.notArrived`)}
                    </Button>
                    <Button
                      type="button"
                      disabled={!allValid || !anything}
                      onClick={() => setAsking({ kind: 'confirm', warehouseId: part.warehouseId })}
                    >
                      <Check />
                      {t(`${K}.confirm`)}
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('inventory.product')}</TableHead>
                      <TableHead>{t(`${K}.cause`)}</TableHead>
                      <TableHead className="text-right">{t(`${K}.recorded`)}</TableHead>
                      <TableHead className="text-right">{t(`${K}.received`)}</TableHead>
                      <TableHead className="text-right">{t(`${K}.unitPrice`)}</TableHead>
                      <TableHead className="text-right">{t(`${K}.amount`)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map(({ line, typed, valid, amount }) => (
                      <TableRow key={line.id}>
                        <TableCell>
                          <div>{line.productName}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {line.productSku}
                          </div>
                        </TableCell>
                        <TableCell>
                          {line.keeperError ? (
                            <Badge variant="destructive">{t(`${K}.keeperError`)}</Badge>
                          ) : (
                            <span className="text-sm text-muted-foreground">
                              {t(`${K}.complaint`)}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {formatQty(line.qty)} {line.uomName}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {part.mayClose ? (
                            <Input
                              aria-label={`${t(`${K}.received`)}: ${line.productName}`}
                              inputMode="decimal"
                              className="ml-auto w-28 text-right font-mono"
                              value={typed}
                              aria-invalid={!valid || undefined}
                              onChange={(event) =>
                                setReceived((previous) => ({
                                  ...previous,
                                  [line.id]: event.target.value,
                                }))
                              }
                            />
                          ) : line.qtyReceived === null ? (
                            ''
                          ) : (
                            formatQty(line.qtyReceived)
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {formatMnt(line.unitPrice)}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {amount === null ? '' : formatMnt(amount.toFixed(2))}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow>
                      <TableCell colSpan={5} className="text-right font-medium">
                        {t(`${K}.amount`)}
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold">
                        {formatMnt(total)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
              {part.mayClose && !allValid ? (
                <p role="alert" className="px-4 text-sm text-destructive">
                  {t(`${K}.receivedTooMany`)}
                </p>
              ) : null}
              {part.mayClose && allValid && !anything ? (
                <p className="px-4 text-sm text-muted-foreground">{t(`${K}.nothingReceived`)}</p>
              ) : null}
            </CardContent>
          </Card>
        ))}
        <ConfirmDialog
          open={asking?.kind === 'confirm'}
          variant="default"
          title={t(`${K}.confirmTitle`)}
          description={t(`${K}.confirmAsk`, {
            warehouse: asked?.part.warehouseName ?? '',
            total: formatMnt(asked?.total ?? '0'),
          })}
          confirmLabel={t(`${K}.confirm`)}
          pending={mutations.confirm.isPending}
          problem={action.problem}
          onConfirm={confirm}
          onClose={() => setAsking(null)}
        />
        <ConfirmDialog
          open={asking?.kind === 'notArrived'}
          title={t(`${K}.notArrivedTitle`)}
          description={t(`${K}.notArrivedAsk`, { warehouse: asked?.part.warehouseName ?? '' })}
          confirmLabel={t(`${K}.notArrived`)}
          pending={mutations.notArrived.isPending}
          problem={action.problem}
          onConfirm={notArrived}
          onClose={() => setAsking(null)}
        />
        <ConfirmDialog
          open={asking?.kind === 'cancel'}
          title={t(`${K}.cancelTitle`)}
          description={t(`${K}.cancelAsk`)}
          confirmLabel={t(`${K}.cancel`)}
          pending={mutations.cancel.isPending}
          problem={action.problem}
          onConfirm={cancel}
          onClose={() => setAsking(null)}
        />
      </div>
    </div>
  );
}
