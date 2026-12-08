import { businessDate } from '@tugeel/shared/time';
import { ArrowLeftRight, Store, Truck } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DateInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import { MoneyInput } from '@/components/money-input';
import { ProblemAlert } from '@/components/problem-alert';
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
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useFinanceMutations, useGlAccounts } from '@/features/finance/api';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { usePartnersMutations } from './api';

/** Moving a partner between the lists is the accountant's (ADR-0306). */
const LINK = 'partners.credit.manage';
/** The owner's two accounts of a barter (ADR-0306): the payables and the receivables. */
const PAYABLE_CODE = '310101';
const RECEIVABLE_CODE = '120101';
const MONEY = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;

/**
 * A supplier's buying side (ADR-0306): «Бараа худалдан авагч» turns its customer card on (sales
 * reps see it, its credit sales go to the receivables) or off; «Бартер» sets the payable against
 * the receivable. A supplier never becomes a plain customer (owner 2026-12-09).
 */
export function SupplierBuyerCard({
  supplierId,
  name,
  buyer,
}: {
  supplierId: number;
  name: string;
  buyer: { customerId: number; active: boolean } | null;
}) {
  const { t } = useTranslation();
  const canLink = useHasPermission(LINK);
  const canBarter = useHasPermission('finance.journal.manage');
  const mutations = usePartnersMutations();
  const action = useAction();
  const [barter, setBarter] = useState(false);
  const on = buyer?.active ?? false;

  const toggle = (next: boolean) =>
    action.run(async () => {
      await mutations.setSupplierBuyer.mutateAsync({ id: supplierId, on: next });
      toast.success(t(next ? 'partners.links.buyerOn' : 'partners.links.buyerOff'));
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('partners.links.title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor="supplier-buyer">{t('partners.links.buyer')}</Label>
            <p className="text-xs text-muted-foreground">{t('partners.links.buyerHint')}</p>
          </div>
          <Switch
            id="supplier-buyer"
            checked={on}
            disabled={!canLink || mutations.setSupplierBuyer.isPending}
            onCheckedChange={(next) => void toggle(next)}
          />
        </div>
        {buyer ? (
          <Button variant="link" size="sm" className="self-start px-0" asChild>
            <Link to={`/partners/customers/${buyer.customerId}`}>
              <Store aria-hidden />
              {t('partners.links.openCustomer')}
            </Link>
          </Button>
        ) : null}
        <ProblemAlert problem={action.problem} />
        <div className="flex flex-wrap gap-2">
          {on && canBarter && buyer ? (
            <Button variant="outline" size="sm" onClick={() => setBarter(true)}>
              <ArrowLeftRight aria-hidden />
              {t('partners.links.barter')}
            </Button>
          ) : null}
        </div>
      </CardContent>
      {buyer ? (
        <BarterDialog
          open={barter}
          name={name}
          supplierId={supplierId}
          customerId={buyer.customerId}
          onClose={() => setBarter(false)}
        />
      ) : null}
    </Card>
  );
}

/** «Нийлүүлэгч болгох» on a customer, or the way to its supplier card when it is one's buying side. */
export function CustomerSupplierAction({
  customerId,
  name,
  supplierId,
}: {
  customerId: number;
  name: string;
  supplierId: number | null;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canLink = useHasPermission(LINK);
  const mutations = usePartnersMutations();
  const action = useAction();
  const [open, setOpen] = useState(false);

  if (supplierId !== null) {
    return (
      <Button variant="outline" size="sm" asChild>
        <Link to={`/partners/suppliers/${supplierId}`}>
          <Truck aria-hidden />
          {t('partners.links.openSupplier')}
        </Link>
      </Button>
    );
  }
  if (!canLink) return null;
  const move = async () => {
    const done = await action.run(async () => {
      const result = await mutations.customerToSupplier.mutateAsync(customerId);
      toast.success(t('partners.links.movedToSupplier', { name }));
      void navigate(`/partners/suppliers/${result.id}`);
    });
    if (done) setOpen(false);
  };
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Truck aria-hidden />
        {t('partners.links.toSupplier')}
      </Button>
      <ConfirmDialog
        open={open}
        title={t('partners.links.toSupplierTitle', { name })}
        description={t('partners.links.toSupplierDescription')}
        confirmLabel={t('partners.links.toSupplier')}
        pending={mutations.customerToSupplier.isPending}
        problem={action.problem}
        onConfirm={() => void move()}
        onClose={() => {
          action.clear();
          setOpen(false);
        }}
      />
    </>
  );
}

function BarterDialog(props: {
  open: boolean;
  name: string;
  supplierId: number;
  customerId: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={(next) => (next ? undefined : props.onClose())}>
      {props.open ? <BarterForm {...props} /> : <DialogContent closeLabel={t('common.close')} />}
    </Dialog>
  );
}

/**
 * A barter (ADR-0306) is a manual entry of two lines: the supplier's payable (310101) debited and
 * its buying side's receivable (120101) credited by the same amount.
 */
function BarterForm({
  name,
  supplierId,
  customerId,
  onClose,
}: {
  name: string;
  supplierId: number;
  customerId: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accounts = useGlAccounts();
  const mutations = useFinanceMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(businessDate());
  const [note, setNote] = useState('');
  const payable = accounts.data?.find((account) => account.code === PAYABLE_CODE);
  const receivable = accounts.data?.find((account) => account.code === RECEIVABLE_CODE);
  const missing = accounts.data !== undefined && (!payable || !receivable);
  const valid = MONEY.test(amount) && Number.parseFloat(amount) > 0 && Boolean(date);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!payable || !receivable || !valid) return;
    const description = note.trim() || t('partners.links.barterDescription', { name });
    const done = await action.run(() =>
      mutations.postEntry.mutateAsync({
        key,
        body: {
          entryDate: date,
          description,
          lines: [
            { accountId: payable.id, debit: amount, supplierId },
            { accountId: receivable.id, credit: amount, customerId },
          ],
        },
      }),
    );
    if (done) {
      toast.success(t('partners.links.barterDone'));
      onClose();
    }
  };

  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>{t('partners.links.barterTitle', { name })}</DialogTitle>
        <DialogDescription>{t('partners.links.barterIntro')}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <ProblemAlert problem={problemFromError(accounts.error)} />
        {missing ? (
          <p role="alert" className="text-sm text-destructive">
            {t('partners.links.barterAccountsMissing')}
          </p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <FormField label={t('partners.links.barterDate')} htmlFor="barter-date">
            <DateInput
              id="barter-date"
              className="font-mono"
              value={date}
              max={businessDate()}
              onChange={(value) => setDate(value)}
            />
          </FormField>
          <FormField label={t('partners.links.barterAmount')} htmlFor="barter-amount">
            <MoneyInput id="barter-amount" value={amount} suffix="₮" onValueChange={setAmount} />
          </FormField>
        </div>
        <FormField label={t('partners.links.barterNote')} htmlFor="barter-note">
          <Input
            id="barter-note"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={mutations.postEntry.isPending}
          disabled={!valid || !payable || !receivable}
          onCancel={onClose}
          submitLabel={t('partners.links.barterSubmit')}
        />
      </form>
    </DialogContent>
  );
}
