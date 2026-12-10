import { CLASSIFICATION_CODE_PATTERN, DISTRICT_CODE_PATTERN } from '@tugeel/shared/mn';
import { POS_LIMITS, tillTransferCode } from '@tugeel/shared/pos';
import { QrCode, ShieldCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { DetailCard, FieldList } from '@/components/detail';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useMoneyAccounts } from '@/features/finance/api';
import { formatUbDateTime } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import {
  type PaymentType,
  type PosSettings,
  type Till,
  useEdgeNodes,
  usePaymentTypes,
  usePosMutations,
  usePosSettings,
  useTill,
} from './api';
import { ActiveBadge } from './badges';
import { OneTimeCodeDialog } from './one-time-code-dialog';
import { useReceiptTemplates } from './receipt-templates-api';
import { TillAccessDialog } from './till-access-dialog';
import { accessSummary, tillPath } from './till-helpers';
import { TillLocationSelect } from './tills-page';

/**
 * One till's own page (ADR-0289), opened from its card on «Посын тохиргоо»: its main facts, its
 * receipt templates, its cashiers, the store's rules it sets for itself (each one inherits the
 * store's value until it is switched off) and the payment types it offers. The printer is chosen on
 * the till's own PC.
 */
export function PosTillSettingsPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const till = useTill(id);
  const settings = usePosSettings();
  const mutations = usePosMutations();
  const action = useAction();
  const [shown, setShown] = useState<{ description: string; code: string } | null>(null);

  const pairingCode = (record: Till) => {
    void action.run(async () => {
      const issued = await mutations.pairingCode.mutateAsync(record.id);
      setShown({
        description: t('pos.tills.pairingDescription', {
          code: record.code,
          time: formatUbDateTime(Date.parse(issued.expiresAt)),
        }),
        code: issued.code,
      });
    });
  };

  const data = till.data;
  return (
    <div>
      <PageHeader
        title={data ? `${data.code} · ${data.name}` : t('pos.fields.till')}
        meta={data ? <ActiveBadge status={data.status} /> : null}
        actions={
          data ? (
            <Button variant="outline" size="sm" onClick={() => pairingCode(data)}>
              <QrCode />
              {t('pos.actions.pairingCode')}
            </Button>
          ) : null
        }
      />
      <ProblemAlert
        problem={problemFromError(till.error ?? settings.error) ?? action.problem}
        onRetry={till.error ? till.refetch : settings.error ? settings.refetch : undefined}
      />
      {data && settings.data ? (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <MainCard till={data} />
            <TemplatesCard till={data} />
            <CashiersCard till={data} />
            <Card>
              <CardHeader>
                <CardTitle>{t('pos.fields.printer')}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-[0.8125rem] text-muted-foreground">
                  {t('pos.tillSettings.printerNote')}
                </p>
              </CardContent>
            </Card>
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <DetailCard
              title={t('pos.tillSettings.rules')}
              canEdit
              view={<RulesView till={data} store={settings.data} />}
              edit={(close) => <RulesForm till={data} store={settings.data} onClose={close} />}
            />
            <TillPaymentTypesCard till={data} />
          </div>
        </div>
      ) : null}
      <OneTimeCodeDialog
        open={shown !== null}
        title={t('pos.tills.pairingTitle')}
        description={shown?.description ?? ''}
        code={shown?.code ?? ''}
        onClose={() => setShown(null)}
      />
    </div>
  );
}

/** «Үндсэн»: the code (fixed once saved), the name, the server, the place it sells from, its state. */
function MainCard({ till }: { till: Till }) {
  const { t } = useTranslation();
  const nodes = useEdgeNodes();
  const node = nodes.data?.find((entry) => entry.id === till.edgeNodeId);
  return (
    <DetailCard
      title={t('pos.tillSettings.main')}
      canEdit
      view={
        <FieldList
          columns={1}
          items={[
            { label: t('pos.fields.code'), value: <span className="font-mono">{till.code}</span> },
            { label: t('pos.fields.name'), value: till.name },
            { label: t('pos.fields.node'), value: node ? `${node.code} · ${node.name}` : null },
            { label: t('pos.tills.location'), value: till.warehouseName },
            {
              label: t('pos.tills.address'),
              value: <span className="font-mono">{tillPath(till.code)}</span>,
              hint: t('pos.tills.addressHint', { path: tillPath(till.code) }),
            },
            {
              label: t('pos.tills.transferCode'),
              value: (
                <span className="font-mono font-semibold tracking-widest">
                  {tillTransferCode(till.id)}
                </span>
              ),
              hint: t('pos.tills.transferCodeHint'),
            },
            { label: t('pos.fields.status'), value: t(`pos.statuses.${till.status}`) },
          ]}
        />
      }
      edit={(close) => <MainForm till={till} onClose={close} />}
    />
  );
}

function MainForm({ till, onClose }: { till: Till; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePosMutations();
  const action = useAction();
  const [name, setName] = useState(till.name);
  const [warehouseId, setWarehouseId] = useState<number | null>(till.warehouseId);
  const [active, setActive] = useState(till.status === 'ACTIVE');
  const [checked, setChecked] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!name.trim() || warehouseId === null) return;
    void action
      .run(async () => {
        await mutations.updateTill.mutateAsync({
          id: till.id,
          name: name.trim(),
          warehouseId,
          status: active ? 'ACTIVE' : 'INACTIVE',
        });
        toast.success(t('pos.tills.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection>
        <FormRow label={t('pos.fields.code')} htmlFor="till-code">
          <Input id="till-code" className="w-32 font-mono" value={till.code} disabled />
        </FormRow>
        <FormRow
          label={t('pos.fields.name')}
          htmlFor="till-name"
          error={checked && !name.trim() ? 'validation.required' : undefined}
        >
          <Input
            id="till-name"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
          />
        </FormRow>
        <FormRow
          label={t('pos.tills.location')}
          htmlFor="till-warehouse"
          hint={t('pos.tills.warehouseHint')}
          error={checked && warehouseId === null ? 'validation.required' : undefined}
        >
          <TillLocationSelect id="till-warehouse" value={warehouseId} onChange={setWarehouseId} />
        </FormRow>
        <FormRow label={t('pos.tillSettings.status')} htmlFor="till-status" align="center">
          <Switch id="till-status" checked={active} onCheckedChange={setActive} />
        </FormRow>
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" pending={mutations.updateTill.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}

/** «Баримтын загвар» (ADR-0141): the templates the till prints with; none: the kind's default. */
function TemplatesCard({ till }: { till: Till }) {
  const { t } = useTranslation();
  const templates = useReceiptTemplates();
  const nameOf = (kind: 'SALE' | 'RETURN') => {
    const id = kind === 'SALE' ? till.saleTemplateId : till.returnTemplateId;
    const list = (templates.data ?? []).filter((entry) => entry.kind === kind);
    const chosen = list.find((entry) => entry.id === id);
    if (chosen) return chosen.name;
    return t('pos.tills.template.default', {
      name: list.find((entry) => entry.isDefault)?.name ?? '',
    });
  };
  return (
    <DetailCard
      title={t('pos.tillSettings.templates')}
      canEdit
      view={
        <FieldList
          columns={1}
          items={(['SALE', 'RETURN'] as const).map((kind) => ({
            label: t(`pos.tills.template.${kind}`),
            value: nameOf(kind),
          }))}
        />
      }
      edit={(close) => <TemplatesForm till={till} onClose={close} />}
    />
  );
}

function TemplatesForm({ till, onClose }: { till: Till; onClose: () => void }) {
  const { t } = useTranslation();
  const templates = useReceiptTemplates();
  const mutations = usePosMutations();
  const action = useAction();
  const [saleTemplateId, setSaleTemplateId] = useState<number | null>(till.saleTemplateId);
  const [returnTemplateId, setReturnTemplateId] = useState<number | null>(till.returnTemplateId);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action
      .run(async () => {
        await mutations.updateTill.mutateAsync({ id: till.id, saleTemplateId, returnTemplateId });
        toast.success(t('pos.tills.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection>
        {(['SALE', 'RETURN'] as const).map((kind) => {
          const value = kind === 'SALE' ? saleTemplateId : returnTemplateId;
          const set = kind === 'SALE' ? setSaleTemplateId : setReturnTemplateId;
          const options = (templates.data ?? []).filter((entry) => entry.kind === kind);
          const fallback = options.find((entry) => entry.isDefault);
          return (
            <FormRow
              key={kind}
              label={t(`pos.tills.template.${kind}`)}
              htmlFor={`till-template-${kind}`}
            >
              <NativeSelect
                id={`till-template-${kind}`}
                value={value ?? ''}
                onChange={(event) => set(Number.parseInt(event.target.value, 10) || null)}
              >
                <option value="">
                  {t('pos.tills.template.default', { name: fallback?.name ?? '' })}
                </option>
                {options
                  .filter((entry) => !entry.isDefault || entry.id === value)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
              </NativeSelect>
            </FormRow>
          );
        })}
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" pending={mutations.updateTill.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}

/** «Кассчид ба эрх» (ADR-0124): read here, changed in the dialog both pages share. */
function CashiersCard({ till }: { till: Till }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const count = (
    ids: number[],
    label:
      | 'pos.tills.access.cashierCount'
      | 'pos.tills.access.supervisorCount'
      | 'pos.tills.access.categoryCount',
  ) => (ids.length ? t(label, { count: ids.length }) : t('pos.tills.access.everyone'));
  return (
    <DetailCard
      title={t('pos.tills.access.action')}
      canEdit={false}
      actions={
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          <ShieldCheck />
          {t('pos.tills.cashiersButton')}
        </Button>
      }
      view={
        <>
          <FieldList
            columns={1}
            description={accessSummary(till, t)}
            items={[
              {
                label: t('pos.tills.access.cashiers'),
                value: count(till.cashierUserIds, 'pos.tills.access.cashierCount'),
              },
              {
                label: t('pos.tills.access.supervisors'),
                value: count(till.supervisorUserIds, 'pos.tills.access.supervisorCount'),
              },
              {
                label: t('pos.tills.access.categories'),
                value: count(till.categoryIds, 'pos.tills.access.categoryCount'),
              },
            ]}
          />
          {open ? <TillAccessDialog till={till} onClose={() => setOpen(false)} /> : null}
        </>
      }
      edit={() => null}
    />
  );
}

/** The seven store settings a till may set for itself (ADR-0289), in the store card's order. */
type RuleKey =
  | 'handoverMoneyAccountId'
  | 'returnWindowDays'
  | 'supervisorRequired'
  | 'receiptTitle'
  | 'receiptFooter'
  | 'ebarimtDistrictCode'
  | 'ebarimtClassificationCode';

const RULE_LABELS = {
  handoverMoneyAccountId: 'pos.fields.handoverMoneyAccount',
  returnWindowDays: 'pos.fields.returnWindowDays',
  supervisorRequired: 'pos.fields.supervisorRequired',
  receiptTitle: 'pos.fields.receiptTitle',
  receiptFooter: 'pos.fields.receiptFooter',
  ebarimtDistrictCode: 'pos.fields.ebarimtDistrictCode',
  ebarimtClassificationCode: 'pos.fields.ebarimtClassificationCode',
} as const satisfies Record<RuleKey, string>;

/** Each rule's own value or, greyed, the store's it inherits. */
function RulesView({ till, store }: { till: Till; store: PosSettings }) {
  const { t } = useTranslation();
  const accounts = useMoneyAccounts();
  const boxName = (id: number | null) =>
    id === null ? null : (accounts.data?.find((account) => account.id === id)?.name ?? `#${id}`);
  const yesNo = (value: boolean) => (value ? t('common.yes') : t('common.no'));
  const row = (key: RuleKey, own: ReactNode, inherited: ReactNode) => {
    const isOwn = till[key] !== null;
    return {
      label: t(RULE_LABELS[key]),
      value: isOwn ? (
        own
      ) : (
        <span className="text-muted-foreground">{inherited ?? t('common.none')}</span>
      ),
      hint: isOwn ? t('pos.tillSettings.own') : t('pos.tillSettings.fromStore'),
    };
  };
  return (
    <FieldList
      columns={1}
      items={[
        row(
          'handoverMoneyAccountId',
          boxName(till.handoverMoneyAccountId),
          store.handoverMoneyAccountName,
        ),
        row('returnWindowDays', String(till.returnWindowDays), String(store.returnWindowDays)),
        row(
          'supervisorRequired',
          yesNo(till.supervisorRequired ?? false),
          yesNo(store.supervisorRequired),
        ),
        row('receiptTitle', till.receiptTitle, store.receiptTitle),
        row('receiptFooter', till.receiptFooter, store.receiptFooter),
        row('ebarimtDistrictCode', till.ebarimtDistrictCode, store.ebarimtDistrictCode),
        row(
          'ebarimtClassificationCode',
          till.ebarimtClassificationCode,
          store.ebarimtClassificationCode,
        ),
      ]}
    />
  );
}

/**
 * The rules' form: each row's switch «Дэлгүүрийн утга» keeps the store's value (shown greyed in
 * the disabled field, sent as null); switched off, the till's own value is checked as the store
 * card checks it (settings-page.tsx).
 */
function RulesForm({
  till,
  store,
  onClose,
}: {
  till: Till;
  store: PosSettings;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accounts = useMoneyAccounts();
  const mutations = usePosMutations();
  const action = useAction();
  const [inherit, setInherit] = useState<Record<RuleKey, boolean>>(() => ({
    handoverMoneyAccountId: till.handoverMoneyAccountId === null,
    returnWindowDays: till.returnWindowDays === null,
    supervisorRequired: till.supervisorRequired === null,
    receiptTitle: till.receiptTitle === null,
    receiptFooter: till.receiptFooter === null,
    ebarimtDistrictCode: till.ebarimtDistrictCode === null,
    ebarimtClassificationCode: till.ebarimtClassificationCode === null,
  }));
  const [boxId, setBoxId] = useState<number | null>(till.handoverMoneyAccountId);
  const [returnWindowDays, setReturnWindowDays] = useState(
    String(till.returnWindowDays ?? store.returnWindowDays),
  );
  const [supervisorRequired, setSupervisorRequired] = useState(
    till.supervisorRequired ?? store.supervisorRequired,
  );
  const [receiptTitle, setReceiptTitle] = useState(till.receiptTitle ?? '');
  const [receiptFooter, setReceiptFooter] = useState(till.receiptFooter ?? '');
  const [districtCode, setDistrictCode] = useState(till.ebarimtDistrictCode ?? '');
  const [classificationCode, setClassificationCode] = useState(
    till.ebarimtClassificationCode ?? '',
  );
  const [checked, setChecked] = useState(false);
  const cashBoxes = (accounts.data ?? []).filter(
    (account) => account.kind === 'CASH' && account.status === 'ACTIVE',
  );

  const days = Number.parseInt(returnWindowDays, 10);
  const errors: Partial<Record<RuleKey, string>> = {};
  if (!inherit.handoverMoneyAccountId && boxId === null) {
    errors.handoverMoneyAccountId = 'validation.required';
  }
  if (
    !inherit.returnWindowDays &&
    !(Number.isInteger(days) && days >= 0 && days <= POS_LIMITS.maxReturnWindowDays)
  ) {
    errors.returnWindowDays = 'validation.integerRange';
  }
  if (!inherit.receiptTitle && !receiptTitle.trim()) errors.receiptTitle = 'validation.required';
  if (!inherit.receiptFooter && !receiptFooter.trim()) errors.receiptFooter = 'validation.required';
  if (!inherit.ebarimtDistrictCode && !DISTRICT_CODE_PATTERN.test(districtCode)) {
    errors.ebarimtDistrictCode = 'validation.districtCode';
  }
  if (!inherit.ebarimtClassificationCode && !CLASSIFICATION_CODE_PATTERN.test(classificationCode)) {
    errors.ebarimtClassificationCode = 'validation.classificationCode';
  }
  const errorOf = (key: RuleKey) => (checked ? errors[key] : undefined);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(errors).length) return;
    void action
      .run(async () => {
        await mutations.updateTill.mutateAsync({
          id: till.id,
          handoverMoneyAccountId: inherit.handoverMoneyAccountId ? null : boxId,
          returnWindowDays: inherit.returnWindowDays ? null : days,
          supervisorRequired: inherit.supervisorRequired ? null : supervisorRequired,
          receiptTitle: inherit.receiptTitle ? null : receiptTitle.trim(),
          receiptFooter: inherit.receiptFooter ? null : receiptFooter.trim(),
          ebarimtDistrictCode: inherit.ebarimtDistrictCode ? null : districtCode,
          ebarimtClassificationCode: inherit.ebarimtClassificationCode ? null : classificationCode,
        });
        toast.success(t('pos.tills.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };

  /** One rule's row: its control, then the switch that keeps the store's value. */
  const rule = (key: RuleKey, control: ReactNode, hint?: string) => (
    <FormRow label={t(RULE_LABELS[key])} htmlFor={`till-${key}`} hint={hint} error={errorOf(key)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className={cn('min-w-0 flex-1', inherit[key] && 'text-muted-foreground')}>
          {control}
        </div>
        <label className="flex min-h-9 items-center gap-2 text-[0.8125rem] text-muted-foreground touch:min-h-11">
          <Switch
            checked={inherit[key]}
            aria-label={t('pos.tillSettings.inheritField', { field: t(RULE_LABELS[key]) })}
            onCheckedChange={(on) => setInherit((current) => ({ ...current, [key]: on }))}
          />
          <span aria-hidden>{t('pos.tillSettings.inherit')}</span>
        </label>
      </div>
    </FormRow>
  );
  const storeBox = store.handoverMoneyAccountId;

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <p className="px-1 text-[0.8125rem] text-muted-foreground">
        {t('pos.tillSettings.rulesHint')}
      </p>
      <FormSection title={t('pos.settings.rules')}>
        {rule(
          'handoverMoneyAccountId',
          <NativeSelect
            id="till-handoverMoneyAccountId"
            disabled={inherit.handoverMoneyAccountId}
            value={inherit.handoverMoneyAccountId ? (storeBox ?? '') : (boxId ?? '')}
            onChange={(event) => setBoxId(Number.parseInt(event.target.value, 10) || null)}
          >
            <option value="">{t('pos.settings.chooseAccount')}</option>
            {inherit.handoverMoneyAccountId &&
            storeBox !== null &&
            !cashBoxes.some((account) => account.id === storeBox) ? (
              <option value={storeBox}>{store.handoverMoneyAccountName}</option>
            ) : null}
            {cashBoxes.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </NativeSelect>,
          t('pos.settings.accountHint'),
        )}
        {rule(
          'returnWindowDays',
          <Input
            id="till-returnWindowDays"
            inputMode="numeric"
            className="w-32 font-mono"
            disabled={inherit.returnWindowDays}
            value={inherit.returnWindowDays ? String(store.returnWindowDays) : returnWindowDays}
            onChange={(event) => setReturnWindowDays(event.target.value.trim())}
          />,
        )}
        {rule(
          'supervisorRequired',
          <Switch
            id="till-supervisorRequired"
            disabled={inherit.supervisorRequired}
            checked={inherit.supervisorRequired ? store.supervisorRequired : supervisorRequired}
            onCheckedChange={setSupervisorRequired}
          />,
        )}
      </FormSection>
      <FormSection title={t('pos.settings.receipt')}>
        {rule(
          'receiptTitle',
          <Input
            id="till-receiptTitle"
            maxLength={POS_LIMITS.maxReceiptText}
            disabled={inherit.receiptTitle}
            value={inherit.receiptTitle ? (store.receiptTitle ?? '') : receiptTitle}
            onChange={(event) => setReceiptTitle(event.target.value)}
          />,
          t('pos.settings.receiptTitleHint'),
        )}
        {rule(
          'receiptFooter',
          <Input
            id="till-receiptFooter"
            maxLength={POS_LIMITS.maxReceiptText}
            disabled={inherit.receiptFooter}
            value={inherit.receiptFooter ? (store.receiptFooter ?? '') : receiptFooter}
            onChange={(event) => setReceiptFooter(event.target.value)}
          />,
          t('pos.settings.receiptFooterHint'),
        )}
        {rule(
          'ebarimtDistrictCode',
          <Input
            id="till-ebarimtDistrictCode"
            inputMode="numeric"
            maxLength={4}
            className="w-32 font-mono"
            disabled={inherit.ebarimtDistrictCode}
            value={inherit.ebarimtDistrictCode ? (store.ebarimtDistrictCode ?? '') : districtCode}
            onChange={(event) => setDistrictCode(event.target.value.trim())}
          />,
          t('pos.settings.districtHint'),
        )}
        {rule(
          'ebarimtClassificationCode',
          <Input
            id="till-ebarimtClassificationCode"
            inputMode="numeric"
            maxLength={7}
            className="w-32 font-mono"
            disabled={inherit.ebarimtClassificationCode}
            value={
              inherit.ebarimtClassificationCode
                ? (store.ebarimtClassificationCode ?? '')
                : classificationCode
            }
            onChange={(event) => setClassificationCode(event.target.value.trim())}
          />,
          t('pos.settings.classificationHint'),
        )}
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" pending={mutations.updateTill.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}

/**
 * The payment types the till offers (ADR-0289): every active store type, or the ticked ones; a
 * list always holds the cash type (without it the till could not take cash).
 */
function TillPaymentTypesCard({ till }: { till: Till }) {
  const { t } = useTranslation();
  const types = usePaymentTypes();
  const active = (types.data ?? []).filter((type) => type.status === 'ACTIVE');
  const chosen = active.filter((type) => till.paymentTypeIds.includes(type.id));
  const names = (list: PaymentType[]) => list.map((type) => type.name).join(', ');
  return (
    <DetailCard
      title={t('pos.paymentTypes.title')}
      canEdit={types.data !== undefined}
      view={
        <>
          <ProblemAlert problem={problemFromError(types.error)} onRetry={types.refetch} />
          <FieldList
            columns={1}
            items={[
              chosen.length
                ? {
                    label: t('pos.tillSettings.own'),
                    value: names(chosen),
                  }
                : {
                    label: t('pos.tillSettings.allTypes'),
                    value: <span className="text-muted-foreground">{names(active)}</span>,
                  },
            ]}
          />
        </>
      }
      edit={(close) => <TillPaymentTypesForm till={till} types={active} onClose={close} />}
    />
  );
}

function TillPaymentTypesForm({
  till,
  types,
  onClose,
}: {
  till: Till;
  types: PaymentType[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePosMutations();
  const action = useAction();
  const offered = types.filter((type) => till.paymentTypeIds.includes(type.id));
  const [all, setAll] = useState(offered.length === 0);
  const [ids, setIds] = useState<ReadonlySet<number>>(
    () => new Set((offered.length ? offered : types).map((type) => type.id)),
  );
  const [checked, setChecked] = useState(false);
  const cashMissing = !all && !types.some((type) => type.kind === 'CASH' && ids.has(type.id));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (cashMissing) return;
    void action
      .run(async () => {
        await mutations.setTillPaymentTypes.mutateAsync({
          id: till.id,
          // In the store's order; an empty list offers every active type.
          paymentTypeIds: all
            ? []
            : types.filter((type) => ids.has(type.id)).map((type) => type.id),
        });
        toast.success(t('pos.tillSettings.paymentTypesSaved', { code: till.code }));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection>
        <FormRow
          label={t('pos.tillSettings.allTypesSwitch')}
          htmlFor="till-all-types"
          align="center"
        >
          <Switch id="till-all-types" checked={all} onCheckedChange={setAll} />
        </FormRow>
        <FormRow label={t('pos.paymentTypes.title')} hint={t('pos.tillSettings.typesHint')}>
          <div className="flex flex-col gap-1">
            {checked && cashMissing ? (
              <p role="alert" className="text-sm text-destructive">
                {t('pos.tillSettings.cashRequired')}
              </p>
            ) : null}
            {types.map((type) => (
              <label
                key={type.id}
                htmlFor={`till-type-${type.id}`}
                className={cn(
                  'flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm hover:bg-accent touch:min-h-11',
                  all && 'cursor-default text-muted-foreground',
                )}
              >
                <Checkbox
                  id={`till-type-${type.id}`}
                  disabled={all}
                  checked={all || ids.has(type.id)}
                  onCheckedChange={(on) => {
                    const next = new Set(ids);
                    if (on === true) next.add(type.id);
                    else next.delete(type.id);
                    setIds(next);
                  }}
                />
                <span className="min-w-0 truncate">{type.name}</span>
                <span className="text-xs text-muted-foreground">
                  {t(`pos.tenderKinds.${type.kind}`)}
                </span>
              </label>
            ))}
          </div>
        </FormRow>
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" pending={mutations.setTillPaymentTypes.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}
