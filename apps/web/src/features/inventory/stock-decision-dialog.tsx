import { Decimal } from '@tugeel/shared/money';
import type { StockDecisionKind } from '@tugeel/shared/pos';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter, FormField } from '@/components/form';
import { SkeletonRows } from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { ProblemAlert } from '@/components/problem-alert';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Table, TableBody } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type StockLiablePerson,
  useStockDecisionMutations,
  useStockLiablePeople,
} from './stock-decisions-api';

export interface StockDecisionTarget {
  kind: StockDecisionKind;
  warehouseId: number;
  warehouseName: string;
  productId: number;
  productName: string;
  outAt?: string;
  /** What is known of it, a line each: how long it was out, whether it had been ordered … */
  facts: string[];
}

const positive = (amount: string) => amount !== '' && new Decimal(amount).gt(0);

/**
 * «Хариуцлага» (ADR-0395): the floor organiser ticks who answers for one product's outage or
 * overstock and types what each loses. With nobody ticked it is closed as nobody's.
 */
export function StockDecisionDialog(props: { target: StockDecisionTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const { target } = props;
  const people = useStockLiablePeople();
  const { decide } = useStockDecisionMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [amounts, setAmounts] = useState<ReadonlyMap<number, string>>(new Map());
  const [note, setNote] = useState('');
  const set = (userId: number, amount: string | null) =>
    setAmounts((current) => {
      const next = new Map(current);
      if (amount === null) next.delete(userId);
      else next.set(userId, amount);
      return next;
    });
  const chosen = [...amounts];
  const total = chosen.reduce(
    (sum, [, amount]) => (positive(amount) ? sum.plus(amount) : sum),
    new Decimal(0),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await decide.mutateAsync({
        key,
        body: {
          kind: target.kind,
          items: [
            {
              warehouseId: target.warehouseId,
              productId: target.productId,
              ...(target.outAt === undefined ? {} : { outAt: target.outAt }),
            },
          ],
          charges: chosen.map(([userId, amount]) => ({ userId, amount })),
          note: note.trim() || null,
        },
      });
      toast.success(
        t(
          chosen.length > 0
            ? 'inventory.stockDecisions.dialog.charged'
            : 'inventory.stockDecisions.dialog.closed',
        ),
      );
      props.onClose();
    });
  };
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('inventory.stockDecisions.dialog.title')}</DialogTitle>
          <DialogDescription>
            {t('inventory.stockDecisions.dialog.what', {
              product: target.productName,
              hall: target.warehouseName,
            })}
          </DialogDescription>
        </DialogHeader>
        <ul className="rounded-lg bg-muted px-3 py-2 text-sm">
          {target.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
        <ProblemAlert problem={action.problem ?? problemFromError(people.error)} />
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('inventory.stockDecisions.dialog.who')}</span>
          <div className="max-h-72 divide-y overflow-y-auto rounded-lg border">
            {people.isPending ? (
              <Table>
                <TableBody>
                  <SkeletonRows columns={2} rows={4} />
                </TableBody>
              </Table>
            ) : null}
            {people.data?.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">
                {t('inventory.stockDecisions.dialog.nobody')}
              </p>
            ) : null}
            {people.data?.map((person) => (
              <PersonRow
                key={person.userId}
                person={person}
                amount={amounts.get(person.userId) ?? null}
                onChange={(amount) => set(person.userId, amount)}
              />
            ))}
          </div>
        </div>
        <FormField label={t('inventory.stockDecisions.dialog.note')} htmlFor="stock-decision-note">
          <Textarea
            id="stock-decision-note"
            rows={2}
            value={note}
            maxLength={300}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <DialogFormFooter
          pending={decide.isPending}
          disabled={chosen.some(([, amount]) => !positive(amount))}
          submitLabel={
            chosen.length > 0
              ? t('inventory.stockDecisions.dialog.charge', {
                  total: formatTugrik(total.toFixed(2)),
                })
              : t('inventory.stockDecisions.nobody')
          }
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}

/** A person to tick, what is left of their KPI this month, and the amount once ticked. */
function PersonRow(props: {
  person: StockLiablePerson;
  amount: string | null;
  onChange: (amount: string | null) => void;
}) {
  const { t } = useTranslation();
  const { person, amount } = props;
  const id = `stock-liable-${person.userId}`;
  const left = Decimal.max(
    new Decimal(person.atStake).minus(person.charged),
    new Decimal(0),
  ).floor();
  const over = amount !== null && positive(amount) && left.lt(amount);
  return (
    <div className="flex min-h-13 items-center gap-3 px-3 py-1.5">
      <Checkbox
        id={id}
        checked={amount !== null}
        onCheckedChange={(checked) => props.onChange(checked === true ? '' : null)}
      />
      <Label
        htmlFor={id}
        className="min-w-0 flex-1 flex-col items-start justify-center gap-0 self-stretch leading-snug font-normal"
      >
        <span className="max-w-full truncate">{person.fullName}</span>
        <span className={over ? 'text-xs text-warning' : 'text-xs text-muted-foreground'}>
          {t(
            over ? 'inventory.stockDecisions.dialog.over' : 'inventory.stockDecisions.dialog.left',
            { left: formatTugrik(left.toFixed()) },
          )}
        </span>
      </Label>
      {amount === null ? null : (
        <div className="w-32 shrink-0">
          <MoneyInput
            aria-label={t('inventory.stockDecisions.dialog.amountOf', { name: person.fullName })}
            autoFocus
            suffix="₮"
            value={amount}
            onValueChange={props.onChange}
          />
        </div>
      )}
    </div>
  );
}
