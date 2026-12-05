import {
  CARD_TERMINALS,
  type CardTerminal,
  DEFAULT_HANDOVER_REFERENCE,
  PAYMENT_TYPE_KINDS,
  POS_LIMITS,
  type PaymentTypeKind,
} from '@tugeel/shared/pos';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { DetailCard } from '@/components/detail';
import { FormFooter } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PaymentType, usePaymentTypes, usePosMutations } from './api';

interface Draft {
  key: string;
  id: number | null;
  name: string;
  kind: PaymentTypeKind;
  active: boolean;
  /** ADR-0208: the bank terminal the till drives for a card type; null: keyed by hand. */
  terminal: CardTerminal | null;
  /** A transfer type: where the cashier hands its money on (owner 2026-12-04). */
  bank: string;
  account: string;
  holder: string;
  reference: string;
}

const HANDOVER_FIELDS = ['bank', 'account', 'holder', 'reference'] as const;

/**
 * «Төлбөрийн хэлбэрүүд» (ADR-0111): the ways to pay the till lists, in its order — a name, its kind
 * (cash, card terminal, bank transfer, credit), on or off the till. Saved as a whole list; a type is
 * never deleted, only taken off, and keeps its kind once saved. One cash type stays on. A card
 * type may drive the bank's terminal on the till PC (ADR-0208): the till then sends the amount
 * itself and records the payment only after the terminal approved. A transfer type names the bank
 * account its money is handed on to and the description to write (owner 2026-12-04): the shift
 * close reminds the cashier of it and prints it.
 */
export function PaymentTypesCard() {
  const { t } = useTranslation();
  const types = usePaymentTypes();
  const canManage = useHasPermission('pos.manage');
  if (types.error)
    return <ProblemAlert problem={problemFromError(types.error)} onRetry={types.refetch} />;
  if (!types.data) return null;
  const data = types.data;
  return (
    <DetailCard
      title={t('pos.paymentTypes.title')}
      canEdit={canManage}
      view={<PaymentTypesView types={data} />}
      edit={(close) => <PaymentTypesForm types={data} onClose={close} />}
    />
  );
}

function PaymentTypesView({ types }: { types: PaymentType[] }) {
  const { t } = useTranslation();
  return (
    <ol className="divide-y divide-border">
      {types.map((type, index) => (
        <li key={type.id} className="flex items-center gap-3 py-2 text-sm">
          <span className="w-6 font-mono text-muted-foreground">{String(index + 1)}</span>
          <span className="flex-1 font-medium">{type.name}</span>
          <span className="text-muted-foreground">
            {t(`pos.tenderKinds.${type.kind}`)}
            {type.terminal ? ` · ${t(`pos.paymentTypes.terminals.${type.terminal}`)}` : ''}
            {type.handover ? ` · ${type.handover.bank} ${type.handover.account}` : ''}
          </span>
          <span className={type.status === 'ACTIVE' ? 'text-success' : 'text-muted-foreground'}>
            {t(`pos.statuses.${type.status}`)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function PaymentTypesForm({ types, onClose }: { types: PaymentType[]; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePosMutations();
  const action = useAction();
  const [rows, setRows] = useState<Draft[]>(() =>
    types.map((type) => ({
      key: `id-${type.id}`,
      id: type.id,
      name: type.name,
      kind: type.kind,
      active: type.status === 'ACTIVE',
      terminal: type.terminal,
      bank: type.handover?.bank ?? '',
      account: type.handover?.account ?? '',
      holder: type.handover?.holder ?? '',
      reference: type.handover?.reference ?? '',
    })),
  );
  const [added, setAdded] = useState(0);
  const update = (key: string, patch: Partial<Draft>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const move = (index: number, by: -1 | 1) =>
    setRows((current) => {
      const next = [...current];
      const [row] = next.splice(index, 1);
      if (row) next.splice(index + by, 0, row);
      return next;
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action
      .run(async () => {
        await mutations.savePaymentTypes.mutateAsync({
          types: rows.map((row) => ({
            id: row.id,
            name: row.name.trim(),
            kind: row.kind,
            status: row.active ? 'ACTIVE' : 'INACTIVE',
            terminal: row.kind === 'CARD' ? row.terminal : null,
            handover:
              row.kind === 'TRANSFER' && (row.bank.trim() || row.account.trim())
                ? {
                    bank: row.bank.trim(),
                    account: row.account.trim(),
                    holder: row.holder.trim() || null,
                    reference: row.reference.trim() || null,
                  }
                : null,
          })),
        });
        toast.success(t('pos.paymentTypes.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };
  return (
    <form className="@container flex flex-col gap-4" onSubmit={submit} noValidate>
      <p className="text-sm text-muted-foreground">{t('pos.paymentTypes.hint')}</p>
      <p className="text-sm text-muted-foreground">{t('pos.paymentTypes.terminalHint')}</p>
      <ol className="space-y-2">
        {rows.map((row, index) => (
          <li key={row.key} className="flex flex-wrap items-center gap-2">
            <span className="w-6 font-mono text-sm text-muted-foreground">{String(index + 1)}</span>
            <Input
              aria-label={t('pos.paymentTypes.name', { place: index + 1 })}
              className="min-w-48 flex-1"
              maxLength={POS_LIMITS.maxPaymentTypeName}
              value={row.name}
              onChange={(event) => update(row.key, { name: event.target.value })}
            />
            <NativeSelect
              aria-label={t('pos.paymentTypes.kind', { place: index + 1 })}
              className="w-40"
              value={row.kind}
              disabled={row.id !== null}
              onChange={(event) => update(row.key, { kind: event.target.value as PaymentTypeKind })}
            >
              {PAYMENT_TYPE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`pos.tenderKinds.${kind}`)}
                </option>
              ))}
            </NativeSelect>
            {row.kind === 'CARD' ? (
              <NativeSelect
                aria-label={t('pos.paymentTypes.terminal', { place: index + 1 })}
                className="w-48"
                value={row.terminal ?? ''}
                onChange={(event) =>
                  update(row.key, {
                    terminal: CARD_TERMINALS.find((entry) => entry === event.target.value) ?? null,
                  })
                }
              >
                <option value="">{t('pos.paymentTypes.terminals.NONE')}</option>
                {CARD_TERMINALS.map((entry) => (
                  <option key={entry} value={entry}>
                    {t(`pos.paymentTypes.terminals.${entry}`)}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
            <Switch
              aria-label={t('pos.paymentTypes.active', { place: index + 1 })}
              checked={row.active}
              onCheckedChange={(active) => update(row.key, { active })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('pos.paymentTypes.up', { place: index + 1 })}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <ArrowUp />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('pos.paymentTypes.down', { place: index + 1 })}
              disabled={index === rows.length - 1}
              onClick={() => move(index, 1)}
            >
              <ArrowDown />
            </Button>
            {row.kind === 'TRANSFER' ? (
              <fieldset className="ml-8 grid basis-full grid-cols-1 gap-2 rounded-lg bg-muted/60 p-3 @lg:grid-cols-2">
                <legend className="sr-only">
                  {t('pos.paymentTypes.handover.title', { place: index + 1 })}
                </legend>
                <p className="text-sm text-muted-foreground @lg:col-span-2">
                  {t('pos.paymentTypes.handover.hint')}
                </p>
                {HANDOVER_FIELDS.map((field) => (
                  <label key={field} className="flex flex-col gap-1 text-sm">
                    <span>{t(`pos.paymentTypes.handover.${field}`)}</span>
                    <Input
                      maxLength={POS_LIMITS.maxHandoverField}
                      placeholder={field === 'reference' ? DEFAULT_HANDOVER_REFERENCE : undefined}
                      value={row[field]}
                      onChange={(event) => update(row.key, { [field]: event.target.value })}
                    />
                  </label>
                ))}
              </fieldset>
            ) : null}
            {row.kind === 'QPAY' ? (
              <p className="ml-8 basis-full rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
                {t('pos.paymentTypes.qpayHint')}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        disabled={rows.length >= POS_LIMITS.maxPaymentTypes}
        onClick={() => {
          setRows((current) => [
            ...current,
            {
              key: `new-${added}`,
              id: null,
              name: '',
              kind: 'CARD',
              active: true,
              terminal: null,
              bank: '',
              account: '',
              holder: '',
              reference: '',
            },
          ]);
          setAdded((count) => count + 1);
        }}
      >
        <Plus />
        {t('pos.paymentTypes.add')}
      </Button>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={mutations.savePaymentTypes.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}
