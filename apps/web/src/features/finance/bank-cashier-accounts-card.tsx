import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useCashiers } from '@/features/pos/api';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useMoneyAccounts } from './api';
import { type BankCashierAccount, useBankCashierAccounts, useBankMutations } from './bank-api';

/**
 * ADR-0348 (owner 2026-12-12): for one company bank account, the account each cashier sends their
 * till takings from. A money-in line of that account's statement from such an account fills the
 * cashier's «Тушаасан шилжүүлэг» in «Посын борлуулалт».
 */
export function BankCashierAccountsCard() {
  const { t } = useTranslation();
  const money = useMoneyAccounts();
  const banks = (money.data ?? []).filter((row) => row.kind === 'BANK' && row.status === 'ACTIVE');
  const [chosen, setChosen] = useState<number | null>(null);
  const bankId = chosen ?? banks[0]?.id ?? null;
  const saved = useBankCashierAccounts(bankId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('finance.bankStatements.cashierAccounts.title')}</CardTitle>
        <CardDescription>{t('finance.bankStatements.cashierAccounts.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <FormField
          htmlFor="bank-cashier-bank"
          label={t('finance.bankStatements.cashierAccounts.bank')}
        >
          <NativeSelect
            id="bank-cashier-bank"
            className="max-w-[28rem]"
            value={bankId ?? ''}
            onChange={(event) => setChosen(Number.parseInt(event.target.value, 10) || null)}
          >
            {banks.map((bank) => (
              <option key={bank.id} value={bank.id}>
                {[bank.name, bank.bankAccountNo].filter(Boolean).join(' · ')}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        {bankId !== null && saved.data ? (
          <RowsEditor
            key={`${bankId}:${JSON.stringify(saved.data)}`}
            moneyAccountId={bankId}
            initial={saved.data}
          />
        ) : null}
        <ProblemAlert problem={problemFromError(saved.error)} />
      </CardContent>
    </Card>
  );
}

interface Row {
  key: number;
  cashierUserId: string;
  senderAccount: string;
}

function RowsEditor(props: { moneyAccountId: number; initial: readonly BankCashierAccount[] }) {
  const { t } = useTranslation();
  const canEdit = useHasPermission('finance.journal.manage');
  const cashiers = useCashiers();
  const mutations = useBankMutations();
  const [rows, setRows] = useState<Row[]>(() =>
    props.initial.map((row, index) => ({
      key: index,
      cashierUserId: String(row.cashierUserId),
      senderAccount: row.senderAccount,
    })),
  );
  const [nextKey, setNextKey] = useState(props.initial.length);
  const options = (cashiers.data ?? [])
    .filter(
      (cashier) =>
        cashier.userStatus === 'ACTIVE' ||
        rows.some((row) => row.cashierUserId === String(cashier.userId)),
    )
    .map((cashier) => ({
      value: String(cashier.userId),
      label: cashier.fullName,
      keys: [cashier.username, cashier.phone ?? ''].filter(Boolean),
    }));
  const update = (key: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const digits = (value: string) => value.replace(/\D/g, '');
  const complete = rows.every(
    (row) => row.cashierUserId !== '' && /^[0-9]{6,30}$/.test(digits(row.senderAccount)),
  );

  return (
    <div className="space-y-2">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('finance.bankStatements.cashierAccounts.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <SearchSelect
                aria-label={t('finance.bankStatements.cashierAccounts.cashier')}
                className="w-[16rem]"
                value={row.cashierUserId}
                options={options}
                placeholder={t('finance.bankStatements.cashierAccounts.cashier')}
                onChange={(value) => update(row.key, { cashierUserId: value })}
              />
              <Input
                aria-label={t('finance.bankStatements.cashierAccounts.sender')}
                className="w-[14rem] tabular-nums"
                inputMode="numeric"
                value={row.senderAccount}
                placeholder={t('finance.bankStatements.cashierAccounts.senderPlaceholder')}
                disabled={!canEdit}
                onChange={(event) => update(row.key, { senderAccount: event.target.value })}
              />
              {canEdit ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('finance.bankStatements.cashierAccounts.remove')}
                  onClick={() =>
                    setRows((current) => current.filter((other) => other.key !== row.key))
                  }
                >
                  <Trash2 />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ProblemAlert problem={problemFromError(mutations.saveCashierAccounts.error)} />
      {canEdit ? (
        <div className="flex flex-wrap justify-between gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setRows((current) => [
                ...current,
                { key: nextKey, cashierUserId: '', senderAccount: '' },
              ]);
              setNextKey(nextKey + 1);
            }}
          >
            <Plus />
            {t('finance.bankStatements.cashierAccounts.add')}
          </Button>
          <Button
            pending={mutations.saveCashierAccounts.isPending}
            disabled={!complete}
            onClick={() =>
              mutations.saveCashierAccounts.mutate(
                {
                  moneyAccountId: props.moneyAccountId,
                  rows: rows.map((row) => ({
                    cashierUserId: Number.parseInt(row.cashierUserId, 10),
                    senderAccount: digits(row.senderAccount),
                  })),
                },
                {
                  onSuccess: () => toast.success(t('finance.bankStatements.cashierAccounts.saved')),
                },
              )
            }
          >
            {t('finance.bankStatements.cashierAccounts.save')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
