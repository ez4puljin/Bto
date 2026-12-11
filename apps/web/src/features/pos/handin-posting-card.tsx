import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DetailCard, FieldList } from '@/components/detail';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Button } from '@/components/ui/button';
import { useGlAccounts, useMoneyAccounts } from '@/features/finance/api';
import { accountOption } from '@/features/finance/account-option';
import type { PickedCustomer } from '@/features/partners/customer-picker';
import { CustomerSelect } from '@/features/partners/party-select';
import { ubTodayDate } from '@/lib/dayjs';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PosSettings, usePosMutations, useTills } from './api';

/**
 * «Тушаасан бэлэн мөнгөний бичилт» (ADR-0339, owner 2026-12-11): how a till's handed-in cash is
 * written into the cash journal: the box it is received into (the store's, a till's own on its
 * page), the account on the other side (POS_CASH's unless chosen), the party and the text; a
 * shift's cash is written when it is confirmed, a cashier's typed by hand at once.
 */
export function HandinPostingCard({ settings }: { settings: PosSettings }) {
  const { t } = useTranslation();
  return (
    <DetailCard
      title={t('pos.handinPosting.title')}
      canEdit
      view={<HandinPostingView settings={settings} />}
      edit={(close) => <HandinPostingForm settings={settings} onClose={close} />}
    />
  );
}

function HandinPostingView({ settings }: { settings: PosSettings }) {
  const { t } = useTranslation();
  const accounts = useGlAccounts();
  const boxes = useMoneyAccounts();
  const tills = useTills();
  const posCash = (accounts.data ?? []).find((account) => account.role === 'POS_CASH');
  const counter =
    settings.handinGlAccountId !== null
      ? `${settings.handinGlAccountCode ?? ''} · ${settings.handinGlAccountName ?? ''}`
      : posCash
        ? t('pos.handinPosting.roleAccount', { account: `${posCash.code} · ${posCash.name}` })
        : t('pos.handinPosting.roleMissing');
  const boxName = (id: number | null) =>
    (boxes.data ?? []).find((account) => account.id === id)?.name ?? null;
  const ownBoxes = (tills.data ?? []).filter((till) => till.handoverMoneyAccountId !== null);
  return (
    <div className="flex flex-col gap-3">
      <FieldList
        items={[
          {
            label: t('pos.handinPosting.box'),
            value: settings.handoverMoneyAccountName,
          },
          ...ownBoxes.map((till) => ({
            label: t('pos.handinPosting.tillBox', { till: till.name }),
            value: boxName(till.handoverMoneyAccountId),
          })),
          { label: t('pos.handinPosting.counter'), value: counter },
          { label: t('pos.handinPosting.party'), value: settings.tillPartyCustomerName },
          {
            label: t('pos.handinPosting.text'),
            value: t('pos.handinPosting.textExample', { day: ubTodayDate() }),
          },
        ]}
      />
      <p className="text-xs text-muted-foreground">{t('pos.handinPosting.when')}</p>
    </div>
  );
}

function HandinPostingForm({ settings, onClose }: { settings: PosSettings; onClose: () => void }) {
  const { t } = useTranslation();
  const accounts = useGlAccounts();
  const boxes = useMoneyAccounts();
  const mutations = usePosMutations();
  const action = useAction();
  const [box, setBox] = useState(settings.handoverMoneyAccountId);
  const [counter, setCounter] = useState(settings.handinGlAccountId);
  const [party, setParty] = useState<PickedCustomer | null>(
    settings.tillPartyCustomerId === null
      ? null
      : {
          id: settings.tillPartyCustomerId,
          code: settings.tillPartyCustomerCode ?? '',
          name: settings.tillPartyCustomerName ?? '',
        },
  );
  const cashBoxes = (boxes.data ?? []).filter(
    (account) => account.kind === 'CASH' && account.status === 'ACTIVE',
  );
  const options = (accounts.data ?? []).filter((account) => account.status === 'ACTIVE');
  const posCash = options.find((account) => account.role === 'POS_CASH');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action
      .run(async () => {
        await mutations.saveSettings.mutateAsync({
          handoverMoneyAccountId: box,
          handinGlAccountId: counter,
          tillPartyCustomerId: party?.id ?? null,
        });
        toast.success(t('pos.settings.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection>
        <FormRow
          label={t('pos.handinPosting.box')}
          htmlFor="handin-box"
          hint={t('pos.handinPosting.boxHint')}
        >
          <NativeSelect
            id="handin-box"
            value={box ?? ''}
            onChange={(event) => setBox(Number.parseInt(event.target.value, 10) || null)}
          >
            <option value="">{t('pos.settings.chooseAccount')}</option>
            {cashBoxes.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </NativeSelect>
        </FormRow>
        <FormRow
          label={t('pos.handinPosting.counter')}
          htmlFor="handin-counter"
          hint={t('pos.handinPosting.counterHint', {
            account: posCash ? `${posCash.code} · ${posCash.name}` : '—',
          })}
        >
          <SearchSelect
            id="handin-counter"
            value={counter === null ? '' : String(counter)}
            options={options.map(accountOption)}
            placeholder={t('pos.handinPosting.roleDefault')}
            onChange={(value) => setCounter(Number.parseInt(value, 10) || null)}
            onClear={() => setCounter(null)}
          />
        </FormRow>
        <FormRow
          label={t('pos.handinPosting.party')}
          htmlFor="handin-party"
          hint={t('pos.settings.tillPartyHint')}
        >
          <CustomerSelect id="handin-party" value={party} onChange={setParty} />
        </FormRow>
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={mutations.saveSettings.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}
