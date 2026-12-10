import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter, FormField } from '@/components/form';
import { MoneyInput } from '@/components/money-input';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import type { PickedCustomer } from '@/features/partners/customer-picker';
import { CustomerSelect, SupplierSelect } from '@/features/partners/party-select';
import type { PickedSupplier } from '@/features/partners/supplier-picker';
import { formatMnt } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type GlAccount,
  type JournalEntryDetail,
  type MoneyAccount,
  useFinanceMutations,
  useGlAccounts,
  useMoneyAccounts,
} from './api';
import { DateInput } from '@/components/date-input';
import { accountOption } from './account-option';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

interface LineDraft {
  id: number;
  accountId: number | null;
  /** The cash box or bank account of a line on a cash or bank account (ADR-0090). */
  moneyAccountId: number | null;
  /** The customer of a line on the receivables account (role AR, ADR-0090). */
  customer: PickedCustomer | null;
  /** The supplier of a line on the payables account (role AP, F3 ADR-0091). */
  supplier: PickedSupplier | null;
  debit: string;
  credit: string;
  description: string;
  /**
   * The party a corrected entry's line already names (ADR-0323), whatever its account usually asks:
   * kept until another account is chosen for the line.
   */
  partyKind?: 'customer' | 'supplier' | null;
}

/** An amount as the field shows it: nothing for zero, no «.00». */
const typedAmount = (value: string) =>
  /^0+(\.0+)?$/.test(value) ? '' : value.replace(/\.00$/, '');

/** A posted entry's lines as the form's, for «Гүйлгээ засах» (ADR-0323). */
function draftsOf(entry: JournalEntryDetail): LineDraft[] {
  return entry.lines.map((line) => {
    // A party that is both (a supplier that buys from us, ADR-0306) is first of all a supplier.
    const supplier = line.supplierId !== null;
    const customer = line.customerId !== null && !supplier;
    return {
      id: nextId++,
      accountId: line.accountId,
      moneyAccountId: line.moneyAccountId,
      customer: customer
        ? { id: line.customerId ?? 0, code: '', name: line.customerName ?? '' }
        : null,
      supplier: supplier
        ? { id: line.supplierId ?? 0, code: '', name: line.supplierName ?? '' }
        : null,
      debit: typedAmount(line.debit),
      credit: typedAmount(line.credit),
      description: line.description ?? '',
      partyKind: customer ? 'customer' : supplier ? 'supplier' : null,
    };
  });
}

let nextId = 1;
const emptyLine = (): LineDraft => ({
  id: nextId++,
  accountId: null,
  moneyAccountId: null,
  customer: null,
  supplier: null,
  debit: '',
  credit: '',
  description: '',
});

/** The lines' box in rem under which a line's note stands under its account, not beside it. */
const NOTE_COLUMN_FROM = 52;

/**
 * Whether a box is narrower than `rem` wide, kept current as it resizes (its own width, not the
 * window's: ADR-0201). False until measured, and in jsdom, whose boxes have no size.
 */
function useNarrowerThan(box: HTMLElement | null, rem: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(box.clientWidth > 0 && box.clientWidth < rem * root);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    return () => observer?.disconnect();
  }, [box, rem]);
  return narrow;
}

/**
 * «Гараар бичилт» (ADR-0060 #7): a dated, described entry of at least two lines that balance. A
 * line on a cash or bank account names its cash box or bank account (the money accounts that point
 * at it), a line on the receivables account names its customer (ADR-0090: the core refuses either
 * without it), a line on the payables account its supplier (F3, ADR-0091: a supplier's payment or
 * a service bill is such an entry).
 *
 * The amounts keep 10rem («9,999,999,999») and the account takes the rest. Where the dialog is
 * narrower than a till PC's (a tablet upright), a line's note stands under its account, like the
 * line's cash box or customer, and the account keeps about 260px (ADR-0201).
 */
export function JournalEntryDialog({
  open,
  onClose,
  onPosted,
  correcting,
}: {
  open: boolean;
  onClose: () => void;
  onPosted: (entryId: number) => void;
  /**
   * «Гүйлгээ засах» (ADR-0323): the form opens with this posted entry's date, description and
   * lines and asks why; saving reverses the entry and writes what the form holds in its place.
   */
  correcting?: JournalEntryDetail;
}) {
  const { t } = useTranslation();
  const accounts = useGlAccounts();
  const moneyAccounts = useMoneyAccounts();
  const mutations = useFinanceMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [entryDate, setEntryDate] = useState(correcting?.entryDate ?? businessDate());
  const [description, setDescription] = useState(correcting?.description ?? '');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineDraft[]>(() =>
    correcting ? draftsOf(correcting) : [emptyLine(), emptyLine()],
  );
  const [checked, setChecked] = useState(false);
  // The dialog's content mounts after this component: the box is known once it is there.
  const [linesBox, setLinesBox] = useState<HTMLDivElement | null>(null);
  const stacked = useNarrowerThan(linesBox, NOTE_COLUMN_FROM);

  const accountOf = (id: number | null): GlAccount | undefined =>
    id === null ? undefined : accounts.data?.find((account) => account.id === id);
  // Every money account counts for whether a line needs one; only the active ones are offered.
  const boxesOf = (id: number | null): MoneyAccount[] =>
    id === null ? [] : (moneyAccounts.data ?? []).filter((box) => box.glAccountId === id);
  const needsBox = (line: LineDraft) => boxesOf(line.accountId).length > 0;
  // A party's account by its journal (ADR-0149): a customer's on the asset side, else a supplier's.
  const isPartyAccount = (id: number | null) => accountOf(id)?.journal === 'RECEIVABLE_PAYABLE';
  const needsCustomer = (line: LineDraft) =>
    line.partyKind
      ? line.partyKind === 'customer'
      : accountOf(line.accountId)?.role === 'AR' ||
        (isPartyAccount(line.accountId) && accountOf(line.accountId)?.kind !== 'LIABILITY');
  const needsSupplier = (line: LineDraft) =>
    line.partyKind
      ? line.partyKind === 'supplier'
      : accountOf(line.accountId)?.role === 'AP' ||
        (isPartyAccount(line.accountId) && accountOf(line.accountId)?.kind === 'LIABILITY');
  const detailsMissing = (line: LineDraft) =>
    (needsBox(line) && line.moneyAccountId === null) ||
    (needsCustomer(line) && line.customer === null) ||
    (needsSupplier(line) && line.supplier === null);

  // Money accounts that arrive after a line's account was chosen still fill a lone choice.
  useEffect(() => {
    const boxes = moneyAccounts.data;
    if (!boxes) return;
    setLines((previous) =>
      previous.map((line) => {
        if (line.accountId === null || line.moneyAccountId !== null) return line;
        const active = boxes.filter(
          (box) => box.glAccountId === line.accountId && box.status === 'ACTIVE',
        );
        return active.length === 1 ? { ...line, moneyAccountId: active[0]?.id ?? null } : line;
      }),
    );
  }, [moneyAccounts.data]);

  const sum = (side: 'debit' | 'credit') =>
    lines.reduce(
      (total, line) => (MONEY.test(line[side]) ? total.plus(line[side]) : total),
      new Decimal(0),
    );
  const debit = sum('debit');
  const credit = sum('credit');
  const balanced = debit.eq(credit) && debit.gt(0);
  const complete = lines.every(
    (line) =>
      line.accountId !== null &&
      ((MONEY.test(line.debit) && !line.credit) || (MONEY.test(line.credit) && !line.debit)),
  );
  const patch = (id: number, change: Partial<LineDraft>) =>
    setLines((previous) =>
      previous.map((line) => (line.id === id ? { ...line, ...change } : line)),
    );
  const chooseAccount = (id: number, accountId: number | null) => {
    const active = boxesOf(accountId).filter((box) => box.status === 'ACTIVE');
    patch(id, {
      accountId,
      partyKind: null,
      // A lone cash box or bank account of the chosen account is chosen already.
      moneyAccountId: active.length === 1 ? (active[0]?.id ?? null) : null,
      ...(accountOf(accountId)?.role === 'AR' ? {} : { customer: null }),
      ...(accountOf(accountId)?.role === 'AP' ? {} : { supplier: null }),
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!description.trim() || !complete || !balanced || lines.some(detailsMissing)) return;
    if (correcting && !reason.trim()) return;
    void action.run(async () => {
      const body = {
        entryDate,
        description: description.trim(),
        lines: lines.map((line) => ({
          accountId: line.accountId ?? 0,
          debit: line.debit || '0',
          credit: line.credit || '0',
          ...(needsBox(line) ? { moneyAccountId: line.moneyAccountId } : {}),
          ...(needsCustomer(line) ? { customerId: line.customer?.id ?? null } : {}),
          ...(needsSupplier(line) ? { supplierId: line.supplier?.id ?? null } : {}),
          description: line.description.trim() || null,
        })),
      };
      const entry = correcting
        ? await mutations.correctEntry.mutateAsync({
            id: correcting.id,
            key,
            body: { ...body, reason: reason.trim() },
          })
        : await mutations.postEntry.mutateAsync({ key, body });
      toast.success(
        correcting
          ? t('finance.journal.correct.done', { number: entry.number })
          : t('finance.journal.dialog.posted', { number: entry.number }),
      );
      // The page replaces the address with the new entry, which closes the dialog.
      onPosted(entry.id);
    });
  };

  const balanceLine = balanced ? (
    <span className="text-success">{t('finance.journal.dialog.balanced')}</span>
  ) : (
    <span className="text-destructive">
      {t('finance.journal.dialog.difference')}:{' '}
      <span className="font-mono">{formatMnt(debit.minus(credit).toFixed(2))}</span>
    </span>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent closeLabel={t('common.close')} size="xl">
        <DialogHeader>
          <DialogTitle>
            {correcting
              ? t('finance.journal.correct.title', { number: correcting.number })
              : t('finance.journal.dialog.title')}
          </DialogTitle>
          <DialogDescription>
            {correcting
              ? t('finance.journal.correct.description')
              : t('finance.journal.dialog.description')}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {correcting ? (
            <FormField
              label={t('finance.journal.correct.reason')}
              htmlFor="entry-correct-reason"
              error={checked && !reason.trim() ? 'validation.required' : undefined}
            >
              <Input
                id="entry-correct-reason"
                value={reason}
                maxLength={300}
                placeholder={t('finance.journal.correct.reasonHint')}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <FormField label={t('finance.journal.dialog.date')} htmlFor="entry-date">
              <DateInput
                id="entry-date"
                className="font-mono"
                value={entryDate}
                max={businessDate()}
                onChange={(value) => setEntryDate(value)}
              />
            </FormField>
            <FormField
              label={t('finance.journal.dialog.descriptionField')}
              htmlFor="entry-description"
              error={checked && !description.trim() ? 'validation.required' : undefined}
            >
              <Input
                id="entry-description"
                value={description}
                maxLength={300}
                onChange={(event) => setDescription(event.target.value)}
              />
            </FormField>
          </div>
          <div ref={setLinesBox} className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('finance.journal.dialog.account')}</TableHead>
                  <TableHead className="w-40 text-right">
                    {t('finance.journal.dialog.debit')}
                  </TableHead>
                  <TableHead className="w-40 text-right">
                    {t('finance.journal.dialog.credit')}
                  </TableHead>
                  {stacked ? null : (
                    <TableHead className="w-48">
                      {t('finance.journal.dialog.lineDescription')}
                    </TableHead>
                  )}
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((line, index) => {
                  const note = (
                    <Input
                      aria-label={`${t('finance.journal.dialog.lineDescription')} ${index + 1}`}
                      // Without its column's head the field says what it is.
                      placeholder={
                        stacked ? t('finance.journal.dialog.lineDescription') : undefined
                      }
                      value={line.description}
                      maxLength={300}
                      onChange={(event) => patch(line.id, { description: event.target.value })}
                    />
                  );
                  return (
                    <TableRow key={line.id}>
                      <TableCell className="align-top">
                        <div className="flex flex-col gap-2">
                          <SearchSelect
                            aria-label={`${t('finance.journal.dialog.account')} ${index + 1}`}
                            value={line.accountId === null ? '' : String(line.accountId)}
                            options={(accounts.data ?? [])
                              .filter((account) => account.status === 'ACTIVE')
                              .map(accountOption)}
                            placeholder={t('finance.journal.dialog.chooseAccount')}
                            invalid={checked && line.accountId === null}
                            onChange={(value) =>
                              chooseAccount(line.id, Number.parseInt(value, 10) || null)
                            }
                          />
                          {needsBox(line) ? (
                            <SearchSelect
                              aria-label={`${t('finance.journal.dialog.moneyAccount')} ${index + 1}`}
                              value={
                                line.moneyAccountId === null ? '' : String(line.moneyAccountId)
                              }
                              options={boxesOf(line.accountId)
                                .filter((box) => box.status === 'ACTIVE')
                                .map((box) => ({ value: String(box.id), label: box.name }))}
                              placeholder={t('finance.journal.dialog.chooseMoneyAccount')}
                              invalid={checked && line.moneyAccountId === null}
                              onChange={(value) =>
                                patch(line.id, {
                                  moneyAccountId: Number.parseInt(value, 10) || null,
                                })
                              }
                            />
                          ) : null}
                          {needsCustomer(line) ? (
                            <div className="flex flex-col gap-1">
                              <Label htmlFor={`entry-customer-${line.id}`} className="sr-only">
                                {`${t('finance.journal.dialog.customer')} ${index + 1}`}
                              </Label>
                              <CustomerSelect
                                id={`entry-customer-${line.id}`}
                                value={line.customer}
                                onChange={(customer) => patch(line.id, { customer })}
                                invalid={checked && line.customer === null}
                              />
                            </div>
                          ) : null}
                          {needsSupplier(line) ? (
                            <div className="flex flex-col gap-1">
                              <Label htmlFor={`entry-supplier-${line.id}`} className="sr-only">
                                {`${t('finance.journal.dialog.supplier')} ${index + 1}`}
                              </Label>
                              <SupplierSelect
                                id={`entry-supplier-${line.id}`}
                                value={line.supplier}
                                onChange={(supplier) => patch(line.id, { supplier })}
                                invalid={checked && line.supplier === null}
                              />
                            </div>
                          ) : null}
                          {stacked ? note : null}
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        <MoneyInput
                          aria-label={`${t('finance.journal.dialog.debit')} ${index + 1}`}
                          value={line.debit}
                          onValueChange={(raw) => patch(line.id, { debit: raw, credit: '' })}
                        />
                      </TableCell>
                      <TableCell className="align-top">
                        <MoneyInput
                          aria-label={`${t('finance.journal.dialog.credit')} ${index + 1}`}
                          value={line.credit}
                          onValueChange={(raw) => patch(line.id, { credit: raw, debit: '' })}
                        />
                      </TableCell>
                      {stacked ? null : <TableCell className="align-top">{note}</TableCell>}
                      <TableCell className="align-top">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`${t('finance.journal.dialog.removeLine')} ${index + 1}`}
                          disabled={lines.length <= 2}
                          onClick={() =>
                            setLines((previous) => previous.filter((entry) => entry.id !== line.id))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
                <TableRow className="font-semibold">
                  <TableCell>
                    {/* Without the note's column the difference stands before the sums. */}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setLines((previous) => [...previous, emptyLine()])}
                      >
                        {t('finance.journal.dialog.addLine')}
                      </Button>
                      {stacked ? balanceLine : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatMnt(debit.toFixed(2))}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatMnt(credit.toFixed(2))}
                  </TableCell>
                  {stacked ? <TableCell /> : <TableCell colSpan={2}>{balanceLine}</TableCell>}
                </TableRow>
              </TableBody>
            </Table>
          </div>
          {checked && lines.some(detailsMissing) ? (
            <p role="alert" className="text-sm text-destructive">
              {t('finance.journal.dialog.lineDetailsMissing')}
            </p>
          ) : null}
          {checked && !balanced ? (
            <p role="alert" className="text-sm text-destructive">
              {t('finance.journal.dialog.unbalanced')}
            </p>
          ) : null}
          <ProblemAlert problem={action.problem} />
          <DialogFormFooter
            pending={mutations.postEntry.isPending || mutations.correctEntry.isPending}
            onCancel={onClose}
            submitLabel={
              correcting ? t('finance.journal.correct.submit') : t('finance.journal.dialog.submit')
            }
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
