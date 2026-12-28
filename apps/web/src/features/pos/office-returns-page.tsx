import { Decimal } from '@tugeel/shared/money';
import { OFFICE_RETURN_LIMITS } from '@tugeel/shared/pos';
import { Banknote, Printer, Repeat, Search, Settings2, Trash2, Undo2 } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, ListCard, LoadMore, SkeletonRows } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useMoneyAccounts } from '@/features/finance/api';
import { ProductSearch } from '@/features/inventory/shared';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type OfficeReturn,
  type OfficeReturnMode,
  type OfficeReturnReceipt,
  type OfficeReturnRequest,
  type OfficeReturnableSale,
  useOfficeReturnMutations,
  useOfficeReturnQuote,
  useOfficeReturnSettings,
  useOfficeReturns,
  useReturnableSale,
} from './office-returns-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/** What is typed for one sold line: chosen, how many, damaged. */
interface Pick {
  qty: string;
  damaged: boolean;
}

interface GivenLine {
  productUnitId: number;
  sku: string;
  name: string;
  unitName: string;
  qty: string;
}

const validQty = (value: string) => QTY.test(value) && new Decimal(value).gt(0);

/**
 * «Супермаркет → Супермаркетын буцаалт» (ADR-0350): the floor organiser finds a till's receipt by
 * its number (`?number=`), chooses what comes back and how many, and presses «Буцаалт хийх»: the
 * money back from the cash box, or other goods with the difference shown at once. A receipt sold
 * on credit has no such choice (ADR-0364): its goods come off the customer's debt. One partly on
 * credit, paid by a voucher or with a bonus card is taken back for money alone (ADR-0417), and the
 * list below shows what became of the sale's VAT receipt.
 */
export function PosOfficeReturnsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const number = params.get('number')?.trim() ?? '';
  const [typed, setTyped] = useState(number);
  const sale = useReturnableSale(number);
  const mayConfigure = useHasPermission('pos.manage');
  const [configuring, setConfiguring] = useState(false);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setParam('number', typed.trim() || null);
  };

  return (
    <div>
      <PageHeader
        title={t('pos.officeReturns.title')}
        description={t('pos.officeReturns.description')}
        actions={
          mayConfigure ? (
            <Button variant="outline" onClick={() => setConfiguring(true)}>
              <Settings2 />
              {t('pos.officeReturns.settings.open')}
            </Button>
          ) : null
        }
      />
      <div className="flex flex-col gap-4">
        <form onSubmit={search} className="flex max-w-xl items-end gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Label htmlFor="return-number">{t('pos.officeReturns.fields.number')}</Label>
            <Input
              id="return-number"
              autoFocus
              className="font-mono"
              value={typed}
              maxLength={40}
              placeholder={t('pos.officeReturns.numberPlaceholder')}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <Button type="submit" pending={sale.isFetching}>
            <Search />
            {t('pos.officeReturns.search')}
          </Button>
        </form>
        {number !== '' ? <ProblemAlert problem={problemFromError(sale.error)} /> : null}
        {number !== '' && sale.data && sale.data.others.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('pos.officeReturns.others')}</span>
            {sale.data.others.map((other) => (
              <Button
                key={other}
                variant="outline"
                size="sm"
                className="font-mono"
                onClick={() => {
                  setTyped(other);
                  setParam('number', other);
                }}
              >
                {other}
              </Button>
            ))}
          </div>
        ) : null}
        {number !== '' && sale.data ? (
          <SaleCard
            key={`${sale.data.saleId}:${sale.dataUpdatedAt}`}
            sale={sale.data}
            onDone={() => {
              setTyped('');
              setParam('number', null);
            }}
          />
        ) : null}
        <RecentReturns />
      </div>
      {configuring ? <SettingsDialog onClose={() => setConfiguring(false)} /> : null}
    </div>
  );
}

function SaleCard({ sale, onDone }: { sale: OfficeReturnableSale; onDone: () => void }) {
  const { t } = useTranslation();
  const [picks, setPicks] = useState<Record<number, Pick>>({});
  const [asking, setAsking] = useState(false);
  const blocked = !sale.withinWindow;
  const setPick = (id: number, pick: Pick | null) =>
    setPicks((current) => {
      const next = { ...current };
      if (pick === null) delete next[id];
      else next[id] = pick;
      return next;
    });
  const chosen = sale.lines.flatMap((line) => {
    const pick = picks[line.saleLineId];
    return pick ? [{ line, pick }] : [];
  });
  const allValid =
    chosen.length > 0 &&
    chosen.every(
      ({ line, pick }) => validQty(pick.qty) && new Decimal(pick.qty).lte(line.returnableQty),
    );
  const lines = chosen.map(({ line, pick }) => ({
    saleLineId: line.saleLineId,
    qty: pick.qty,
    damaged: pick.damaged,
  }));

  return (
    <ListCard>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-4 py-3 text-sm">
        <span className="font-mono text-base font-semibold">{sale.number}</span>
        <span className="text-muted-foreground">{formatUbDateTime(Date.parse(sale.soldAt))}</span>
        <span>{sale.tillName}</span>
        <span>{sale.warehouseName ?? ''}</span>
        <span className="font-mono font-medium">{formatTugrik(sale.total)}</span>
      </div>
      {blocked ? (
        <p className="border-t border-border px-4 py-3 text-sm text-destructive">
          {t('pos.officeReturns.outsideWindow', { days: sale.windowDays })}
        </p>
      ) : sale.kinds.length > 0 && !sale.creditOnly ? (
        <ul className="flex flex-col gap-1 border-t border-border px-4 py-3 text-sm text-muted-foreground">
          {sale.kinds.map((kind) => (
            <li key={kind}>
              {t(`pos.officeReturns.kinds.${kind}`, { customer: sale.creditCustomerName ?? '' })}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="overflow-auto border-t border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead className="w-full">{t('pos.officeReturns.fields.product')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.fields.sold')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.fields.price')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.fields.left')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.fields.qty')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.damaged')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sale.lines.map((line) => {
              const pick = picks[line.saleLineId];
              const none = !new Decimal(line.returnableQty).gt(0);
              const bad =
                pick !== undefined &&
                (!validQty(pick.qty) || new Decimal(pick.qty).gt(line.returnableQty));
              const label = `${line.sku} ${line.name}`;
              return (
                <TableRow key={line.saleLineId}>
                  <TableCell>
                    <Checkbox
                      aria-label={label}
                      checked={pick !== undefined}
                      disabled={blocked || none}
                      onCheckedChange={(checked) =>
                        setPick(
                          line.saleLineId,
                          checked === true
                            ? { qty: new Decimal(line.returnableQty).toString(), damaged: false }
                            : null,
                        )
                      }
                    />
                  </TableCell>
                  <TableCell className="min-w-48 whitespace-normal">
                    <span className="font-mono text-muted-foreground">{line.sku}</span> {line.name}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(line.qty)} {line.uomName}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.unitPrice)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(line.returnableQty)}
                  </TableCell>
                  <TableCell className="text-right">
                    {pick ? (
                      <Input
                        aria-label={t('pos.officeReturns.fields.qty')}
                        aria-invalid={bad}
                        inputMode="decimal"
                        className="ml-auto w-24 text-right font-mono"
                        value={pick.qty}
                        onChange={(event) =>
                          setPick(line.saleLineId, { ...pick, qty: event.target.value.trim() })
                        }
                      />
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {pick ? (
                      <Checkbox
                        aria-label={t('pos.officeReturns.fields.damaged')}
                        checked={pick.damaged}
                        onCheckedChange={(checked) =>
                          setPick(line.saleLineId, { ...pick, damaged: checked === true })
                        }
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <div className="flex justify-end border-t border-border px-4 py-3">
        <Button disabled={blocked || !allValid} onClick={() => setAsking(true)}>
          <Undo2 />
          {t('pos.officeReturns.start')}
        </Button>
      </div>
      {asking ? (
        <ReturnDialog
          sale={sale}
          lines={lines}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            onDone();
          }}
        />
      ) : null}
    </ListCard>
  );
}

/**
 * «Буцаалт хийх»: the two ways, then the sums of the chosen one and its confirmation. A sale on
 * credit (ADR-0364) shows neither way nor goods to give: only what comes off the debt. One whose
 * goods are not exchanged (ADR-0417) opens on the money, split as it will be paid.
 */
function ReturnDialog(props: {
  sale: OfficeReturnableSale;
  lines: OfficeReturnRequest['lines'];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const settings = useOfficeReturnSettings();
  const mutations = useOfficeReturnMutations();
  const action = useAction();
  const onCredit = props.sale.creditOnly;
  const [mode, setMode] = useState<OfficeReturnMode | null>(
    onCredit ? 'CREDIT' : props.sale.moneyOnly ? 'CASH' : null,
  );
  const [given, setGiven] = useState<GivenLine[]>([]);
  const [note, setNote] = useState('');
  // One key per dialog: pressing again after a lost answer repeats the same return, not a second.
  const [key] = useState(randomUuid);

  const givenValid = given.every((line) => validQty(line.qty));
  const body = useMemo<OfficeReturnRequest | null>(() => {
    if (mode === null) return null;
    if (mode === 'EXCHANGE' && (given.length === 0 || !givenValid)) return null;
    return {
      saleId: props.sale.saleId,
      mode,
      lines: props.lines,
      given:
        mode === 'EXCHANGE'
          ? given.map((line) => ({ productUnitId: line.productUnitId, qty: line.qty }))
          : [],
    };
  }, [mode, given, givenValid, props.sale.saleId, props.lines]);
  // Cash needs no goods; the returned sum of an exchange shows before any goods are chosen.
  const preview = useMemo<OfficeReturnRequest>(
    () => ({
      saleId: props.sale.saleId,
      mode: onCredit ? 'CREDIT' : 'CASH',
      lines: props.lines,
      given: [],
    }),
    [props.sale.saleId, props.lines, onCredit],
  );
  const quote = useOfficeReturnQuote(body ?? preview);
  const exact = body !== null && !quote.isPlaceholderData && !quote.isFetching;
  const returnedTotal = quote.data?.returnedTotal ?? null;
  const givenTotal = body !== null && mode === 'EXCHANGE' ? (quote.data?.givenTotal ?? null) : null;
  const difference =
    returnedTotal !== null && givenTotal !== null
      ? new Decimal(returnedTotal).minus(givenTotal)
      : null;

  // What the debt and the bonus card take of a money return (ADR-0417); absent when nothing.
  const part = (value: string | undefined) =>
    value !== undefined && new Decimal(value).gt(0) ? value : null;
  const split = { credit: part(quote.data?.creditTotal), points: part(quote.data?.pointsTotal) };

  const add = (line: Omit<GivenLine, 'qty'>) =>
    setGiven((current) =>
      current.some((entry) => entry.productUnitId === line.productUnitId)
        ? current
        : [...current, { ...line, qty: '1' }],
    );
  const confirm = () =>
    void action.run(async () => {
      if (body === null) return;
      const created = await mutations.create.mutateAsync({
        key,
        body: { ...body, note: note.trim() || null },
      });
      toast.success(t('pos.officeReturns.done', { number: created.number }));
      props.onDone();
    });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size={mode === 'EXCHANGE' ? 'xl' : 'md'} closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('pos.officeReturns.start')}</DialogTitle>
          <DialogDescription>
            <span className="block">
              {onCredit
                ? t('pos.officeReturns.creditHint', {
                    number: props.sale.number,
                    customer: props.sale.creditCustomerName ?? '',
                  })
                : props.sale.moneyOnly
                  ? props.sale.number
                  : t('pos.officeReturns.startHint', { number: props.sale.number })}
            </span>
            <span className="mt-1 block">
              {t('pos.officeReturns.stockBackHint', { warehouse: props.sale.warehouseName ?? '' })}
            </span>
          </DialogDescription>
        </DialogHeader>
        <ProblemAlert
          problem={
            action.problem ?? problemFromError(quote.error) ?? problemFromError(settings.error)
          }
        />
        {onCredit || props.sale.moneyOnly ? null : (
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant={mode === 'EXCHANGE' ? 'default' : 'outline'}
              className="h-auto min-h-14 whitespace-normal"
              onClick={() => setMode('EXCHANGE')}
            >
              <Repeat />
              {t('pos.officeReturns.modes.EXCHANGE')}
            </Button>
            <Button
              variant={mode === 'CASH' ? 'default' : 'outline'}
              className="h-auto min-h-14 whitespace-normal"
              onClick={() => setMode('CASH')}
            >
              <Banknote />
              {t('pos.officeReturns.modes.CASH')}
            </Button>
          </div>
        )}
        {mode === 'EXCHANGE' ? (
          <div className="flex flex-col gap-3">
            <ProductSearch
              className="max-w-none"
              autoFocus
              onPick={(product) =>
                add({
                  productUnitId: product.baseUnit.id,
                  sku: product.sku,
                  name: product.name,
                  unitName: product.baseUnit.uomName,
                })
              }
            />
            {given.length > 0 ? (
              <div className="max-h-[35vh] overflow-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-full">
                        {t('pos.officeReturns.fields.given')}
                      </TableHead>
                      <TableHead className="text-right">
                        {t('pos.officeReturns.fields.qty')}
                      </TableHead>
                      <TableHead className="text-right">
                        {t('pos.officeReturns.fields.amount')}
                      </TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {given.map((line, index) => {
                      const total = exact
                        ? quote.data?.given
                            .filter((entry) => entry.sku === line.sku)
                            .reduce((sum, entry) => sum.plus(entry.total), new Decimal(0))
                        : undefined;
                      return (
                        <TableRow key={line.productUnitId}>
                          <TableCell className="min-w-48 whitespace-normal">
                            <span className="font-mono text-muted-foreground">{line.sku}</span>{' '}
                            {line.name}
                          </TableCell>
                          <TableCell className="text-right">
                            <span className="inline-flex items-center gap-2">
                              <Input
                                aria-label={t('pos.officeReturns.fields.qty')}
                                aria-invalid={!validQty(line.qty)}
                                inputMode="decimal"
                                className="w-24 text-right font-mono"
                                value={line.qty}
                                onChange={(event) =>
                                  setGiven((current) =>
                                    current.map((entry, at) =>
                                      at === index
                                        ? { ...entry, qty: event.target.value.trim() }
                                        : entry,
                                    ),
                                  )
                                }
                              />
                              <span className="text-muted-foreground">{line.unitName}</span>
                            </span>
                          </TableCell>
                          <TableCell className="text-right font-mono">
                            {total ? formatTugrik(total.toFixed(2)) : ''}
                          </TableCell>
                          <TableCell>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t('common.delete')}
                              onClick={() =>
                                setGiven((current) => current.filter((_, at) => at !== index))
                              }
                            >
                              <Trash2 />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </div>
        ) : null}
        {mode !== null ? (
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 rounded-lg border border-border px-4 py-3 text-sm">
            <dt>{t('pos.officeReturns.sums.returned')}</dt>
            <dd className="text-right font-mono">
              {returnedTotal === null ? '' : formatTugrik(returnedTotal)}
            </dd>
            {mode === 'EXCHANGE' ? (
              <>
                <dt>{t('pos.officeReturns.sums.given')}</dt>
                <dd className="text-right font-mono">
                  {givenTotal === null ? '' : formatTugrik(givenTotal)}
                </dd>
                <dt className="font-semibold">
                  {difference === null || difference.isZero()
                    ? t('pos.officeReturns.sums.difference')
                    : difference.gt(0)
                      ? t('pos.officeReturns.sums.payOut')
                      : t('pos.officeReturns.sums.takeIn')}
                </dt>
                <dd className="text-right font-mono text-base font-semibold">
                  {difference === null ? '' : formatTugrik(difference.abs().toFixed(2))}
                </dd>
              </>
            ) : (
              <>
                {mode === 'CASH' && split.credit ? (
                  <>
                    <dt>{t('pos.officeReturns.sums.offDebt')}</dt>
                    <dd className="text-right font-mono">{formatTugrik(split.credit)}</dd>
                  </>
                ) : null}
                {mode === 'CASH' && split.points ? (
                  <>
                    <dt>{t('pos.officeReturns.sums.points')}</dt>
                    <dd className="text-right font-mono">{formatTugrik(split.points)}</dd>
                  </>
                ) : null}
                <dt className="font-semibold">
                  {mode === 'CREDIT'
                    ? t('pos.officeReturns.sums.offDebt')
                    : t('pos.officeReturns.sums.payOut')}
                </dt>
                <dd className="text-right font-mono text-base font-semibold">
                  {quote.data === undefined
                    ? ''
                    : formatTugrik(
                        mode === 'CREDIT' ? quote.data.returnedTotal : quote.data.difference,
                      )}
                </dd>
              </>
            )}
            {mode === 'CREDIT' ? null : (
              <>
                <dt className="text-muted-foreground">{t('pos.officeReturns.sums.cashBox')}</dt>
                <dd className="text-right text-muted-foreground">
                  {settings.data?.moneyAccountName
                    ? `${settings.data.moneyAccountCode ?? ''} ${settings.data.moneyAccountName}`
                    : t('pos.officeReturns.sums.noCashBox')}
                </dd>
              </>
            )}
          </dl>
        ) : null}
        {mode === 'CASH' && props.sale.ebarimtStatus !== 'NONE' ? (
          <p className="text-sm text-muted-foreground">{t('pos.officeReturns.receipt.hint')}</p>
        ) : null}
        {mode !== null ? (
          <Textarea
            aria-label={t('pos.officeReturns.fields.note')}
            placeholder={t('pos.officeReturns.fields.note')}
            rows={2}
            maxLength={OFFICE_RETURN_LIMITS.maxNote}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={!exact || quote.isError}
            pending={mutations.create.isPending}
            onClick={confirm}
          >
            {t('pos.officeReturns.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecentReturns() {
  const { t } = useTranslation();
  const list = useOfficeReturns();
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{t('pos.officeReturns.recent')}</h2>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ListCard scroll>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.officeReturns.fields.returnNumber')}</TableHead>
              <TableHead>{t('pos.officeReturns.receipt.title')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.createdAt')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.number')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.mode')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.sums.returned')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.sums.given')}</TableHead>
              <TableHead className="text-right">{t('pos.officeReturns.fields.money')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.document')}</TableHead>
              <TableHead>{t('pos.officeReturns.fields.createdBy')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={10} /> : null}
            {rows.map((row) => {
              const money = new Decimal(row.difference);
              return (
                <TableRow key={row.id}>
                  <TableCell className="font-mono font-medium">{row.number}</TableCell>
                  <TableCell>
                    {row.receipt ? <ReceiptCell row={row} receipt={row.receipt} /> : null}
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatUbDateTime(Date.parse(row.createdAt))}
                  </TableCell>
                  <TableCell className="font-mono">{row.saleNumber}</TableCell>
                  <TableCell>
                    <Badge variant={row.mode === 'CASH' ? 'default' : 'outline'}>
                      {t(`pos.officeReturns.modes.${row.mode}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(row.returnedTotal)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.mode === 'EXCHANGE' ? formatTugrik(row.givenTotal) : ''}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {money.isZero()
                      ? ''
                      : t(
                          money.gt(0) ? 'pos.officeReturns.moneyOut' : 'pos.officeReturns.moneyIn',
                          { amount: formatTugrik(money.abs().toFixed(2)) },
                        )}
                  </TableCell>
                  <TableCell className="font-mono">
                    {[row.creditNoteNumber, row.paymentNumber].filter(Boolean).join(' · ')}
                  </TableCell>
                  <TableCell>{row.createdByName ?? ''}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {!list.isPending && rows.length === 0 ? (
          <EmptyState icon={Undo2} title={t('pos.officeReturns.empty')} />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
    </section>
  );
}

const RECEIPT_TONE = {
  MANUAL: 'outline',
  WAITING: 'secondary',
  ISSUED: 'success',
  CANCELLED: 'outline',
  REPLACED: 'outline',
  ERROR: 'destructive',
  CHECK: 'warning',
} as const satisfies Record<OfficeReturnReceipt['view'], string>;

/** What became of the sale's VAT receipt: its state, the new one to print, a refusal to send again. */
function ReceiptCell({ row, receipt }: { row: OfficeReturn; receipt: OfficeReturnReceipt }) {
  const { t } = useTranslation();
  const { retryReceipt } = useOfficeReturnMutations();
  const action = useAction();
  const retry = () =>
    void action.run(async () => {
      await retryReceipt.mutateAsync(row.id);
      toast.success(t('pos.officeReturns.receipt.retried'));
    });
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="flex items-center gap-2">
        <Badge variant={RECEIPT_TONE[receipt.view]}>
          {t(`pos.officeReturns.receipt.views.${receipt.view}`)}
        </Badge>
        {receipt.printable ? (
          <Button asChild variant="outline" size="sm">
            <Link
              to={`/pos/office-returns/${row.id}/receipt/print`}
              target="_blank"
              aria-label={`${t('pos.officeReturns.receipt.print')} ${row.number}`}
            >
              <Printer />
              {t('pos.officeReturns.receipt.print')}
            </Link>
          </Button>
        ) : null}
        {receipt.view === 'ERROR' ? (
          <Button variant="outline" size="sm" pending={retryReceipt.isPending} onClick={retry}>
            {t('pos.officeReturns.receipt.retry')}
          </Button>
        ) : null}
      </span>
      {receipt.message ? (
        <span className="max-w-80 text-xs whitespace-normal text-destructive">
          {receipt.message}
        </span>
      ) : null}
      <ProblemAlert problem={action.problem} />
    </div>
  );
}

/** «Тохиргоо» (pos.manage): the cash box the money moves through and the days a receipt stays returnable. */
function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const settings = useOfficeReturnSettings();
  const money = useMoneyAccounts();
  const mutations = useOfficeReturnMutations();
  const action = useAction();
  const [accountId, setAccountId] = useState<string | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const account = accountId ?? String(settings.data?.moneyAccountId ?? '');
  const window =
    days ?? String(settings.data?.windowDays ?? OFFICE_RETURN_LIMITS.defaultWindowDays);
  const windowDays = /^\d{1,3}$/.test(window) ? Number.parseInt(window, 10) : null;
  const boxes = (money.data ?? []).filter(
    (entry) => entry.kind === 'CASH' && entry.status === 'ACTIVE',
  );
  const save = () =>
    void action.run(async () => {
      if (windowDays === null) return;
      await mutations.saveSettings.mutateAsync({
        moneyAccountId: account === '' ? null : Number.parseInt(account, 10),
        windowDays,
      });
      toast.success(t('pos.officeReturns.settings.saved'));
      onClose();
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('pos.officeReturns.settings.title')}</DialogTitle>
          <DialogDescription>{t('pos.officeReturns.settings.description')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert
          problem={
            action.problem ?? problemFromError(settings.error) ?? problemFromError(money.error)
          }
        />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="return-cash-box">{t('pos.officeReturns.settings.cashBox')}</Label>
          <NativeSelect
            id="return-cash-box"
            value={account}
            onChange={(event) => setAccountId(event.target.value)}
          >
            <option value="">{t('pos.officeReturns.settings.noCashBox')}</option>
            {boxes.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.code} {entry.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="return-window">{t('pos.officeReturns.settings.windowDays')}</Label>
          <Input
            id="return-window"
            inputMode="numeric"
            className="w-28 font-mono"
            aria-invalid={windowDays === null || windowDays > OFFICE_RETURN_LIMITS.maxWindowDays}
            value={window}
            onChange={(event) => setDays(event.target.value.trim())}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={
              !settings.data ||
              windowDays === null ||
              windowDays > OFFICE_RETURN_LIMITS.maxWindowDays
            }
            pending={mutations.saveSettings.isPending}
            onClick={save}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
