import { zodResolver } from '@hookform/resolvers/zod';
import { SETTLEMENT_GROUPS } from '@tugeel/shared/finance';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Ban, CircleCheck, TriangleAlert } from 'lucide-react';
import { useParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DetailCard, FieldList } from '@/components/detail';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { CustomerBalanceCard } from '@/features/finance/customer-balance-card';
import { AddressesCard } from './addresses-card';
import {
  type CustomerDetail,
  useCustomer,
  useCustomerCategories,
  usePartnersMutations,
} from './api';
import { CustomerAppCard } from './customer-app-card';
import { ContactsCard } from './contacts-card';
import { CustomerFacts, CustomerForm } from './customer-form';
import { CustomerHistoryCard } from './customer-history-card';
import { PartnerAvatar, PartnerMeta } from './partner-header';
import { PartnerNameEdit } from './partner-name-edit';
import { CustomerSupplierAction } from './partner-link-cards';
import { StatusSwitch } from './status-switch';
import {
  type CreditFormValues,
  type CustomerFormValues,
  creditBody,
  creditSchema,
  creditValues,
  customerUpdateBody,
  customerValues,
} from './partner-schema';

/**
 * One customer (redesigned 2026-12-08, owner): a header with the kind's square, the code, kind and
 * category as quiet text and the states as badges; data, delivery addresses and the change history
 * («Өөрчлөлтийн түүх»), then from `lg` on a side column with the credit and the customer app
 * («Апп», ADR-0079 #11), each opened or closed by a switch at once, the balance («Тооцоо», finance)
 * and the contacts (SPEC §5.3, ADR-0066). The side is 22rem on a till PC and 26rem from the laptops: in one column
 * at 1024px three quarters of every row stood empty and the credit was far under the fold
 * (ADR-0201).
 */
export function CustomerPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const canManage = useHasPermission('partners.customers.manage');
  const canCredit = useHasPermission('partners.credit.manage');
  const canSuppliers = useHasPermission('partners.suppliers.manage');
  const customer = useCustomer(id);
  const mutations = usePartnersMutations();
  const categories = useCustomerCategories();

  const loadProblem = problemFromError(customer.error);
  if (loadProblem) return <ProblemAlert problem={loadProblem} />;
  if (!customer.data) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  const detail = customer.data;
  // A supplier's buying side bears the supplier's name (ADR-0431): the supplier's right renames it.
  const ofSupplier = detail.supplierId !== null;
  const canRename = canManage && (!ofSupplier || canSuppliers);
  const category = categories.data?.find((entry) => entry.id === detail.categoryId);

  const save = async (values: CustomerFormValues, close: () => void) => {
    try {
      await mutations.updateCustomer.mutateAsync({ id, body: customerUpdateBody(values, detail) });
      toast.success(t('partners.customer.saved'));
      close();
      return null;
    } catch (error) {
      return problemFromError(error);
    }
  };

  return (
    <div>
      <PageHeader
        title={detail.name}
        titleAction={
          canRename ? (
            <PartnerNameEdit of="customer" id={id} name={detail.name} both={ofSupplier} />
          ) : null
        }
        media={<PartnerAvatar kind={detail.kind} active={detail.status === 'ACTIVE'} />}
        actions={
          <CustomerSupplierAction
            customerId={detail.id}
            name={detail.name}
            supplierId={detail.supplierId}
          />
        }
        meta={
          <PartnerMeta
            code={detail.code}
            codeLabel={t('partners.customer.code')}
            kind={t(`partners.kinds.${detail.kind}`)}
            category={category?.path ?? null}
            badges={
              <>
                <Badge variant={detail.status === 'ACTIVE' ? 'success' : 'secondary'}>
                  <CircleCheck aria-hidden />
                  {t(`partners.status.${detail.status}`)}
                </Badge>
                {detail.creditHold ? (
                  <Badge variant="destructive">
                    <Ban aria-hidden />
                    {t('partners.credit.held')}
                  </Badge>
                ) : null}
                {detail.tinPending ? (
                  <Badge variant="warning">
                    <TriangleAlert aria-hidden />
                    {t('partners.customer.tinPending')}
                  </Badge>
                ) : null}
              </>
            }
          />
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <DetailCard
            title={t('partners.customer.info')}
            canEdit={canManage}
            view={<CustomerFacts customer={detail} />}
            edit={(close) => (
              <CustomerForm
                mode="edit"
                customer={detail}
                nameReadOnly={!canRename}
                defaultValues={customerValues(detail)}
                submitLabel={t('common.save')}
                onCancel={close}
                onSubmit={(values) => save(values, close)}
              />
            )}
          />
          <AddressesCard customer={detail} canManage={canManage} />
          <CustomerHistoryCard customerId={id} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <CreditCard customer={detail} canEdit={canCredit} />
          <CustomerAppCard customerId={id} />
          <CustomerBalanceCard customerId={id} />
          <ContactsCard
            contacts={detail.contacts}
            canManage={canManage}
            onAdd={(body) => mutations.addCustomerContact.mutateAsync({ ownerId: id, body })}
            onUpdate={(contactId, body) =>
              mutations.updateCustomerContact.mutateAsync({ id: contactId, body })
            }
            onDelete={(contactId) => mutations.deleteCustomerContact.mutateAsync(contactId)}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Credit terms (SPEC §5.3, §6): the limit (empty = not decided yet), the settlement group its
 * invoices fall due by (ADR-0101) and the hold. The hold is a switch that saves at once (owner
 * 2026-12-08); the limit, the group and a hold's reason change with «Засах» (ADR-0042).
 * Accountants and admins change them, others only read them.
 */
function CreditCard(props: { customer: CustomerDetail; canEdit: boolean }) {
  const { t } = useTranslation();
  const { customer } = props;
  const mutations = usePartnersMutations();
  const action = useAction();
  const open = !customer.creditHold;
  // The switch keeps the limit and the group; closing leaves no reason, «Засах» adds one.
  const turn = (next: boolean) =>
    void action.run(async () => {
      await mutations.setCredit.mutateAsync({
        id: customer.id,
        body: {
          creditLimit: customer.creditLimit,
          settlementGroup: customer.settlementGroup,
          creditHold: !next,
          creditHoldReason: null,
        },
      });
      toast.success(next ? t('partners.credit.openedToast') : t('partners.credit.closedToast'));
    });
  return (
    <DetailCard
      title={t('partners.credit.title')}
      canEdit={props.canEdit}
      view={
        <div className="flex flex-col gap-3">
          <StatusSwitch
            label={t('partners.credit.switchLabel')}
            checked={open}
            onLabel={t('partners.credit.open')}
            offLabel={t('partners.credit.closed')}
            hint={
              open
                ? t('partners.credit.switchOnHint')
                : (customer.creditHoldReason ?? t('partners.credit.switchOffHint'))
            }
            canChange={props.canEdit}
            pending={mutations.setCredit.isPending}
            onChange={turn}
          />
          <ProblemAlert problem={action.problem} />
          <FieldList
            items={[
              {
                // The value carries «₮» and «хоног»: the read view drops the form's units.
                label: t('partners.customers.columns.creditLimit'),
                value:
                  customer.creditLimit === null ? (
                    t('partners.credit.limitUndecided')
                  ) : (
                    <span className="font-mono">{formatTugrik(customer.creditLimit)}</span>
                  ),
              },
              {
                label: t('partners.settlement.group'),
                value: t(`partners.settlement.groups.${customer.settlementGroup}`),
                hint: t(`partners.settlement.rules.${customer.settlementGroup}`),
              },
            ]}
          />
          {props.canEdit ? null : (
            <p className="text-xs text-muted-foreground">{t('partners.credit.readOnly')}</p>
          )}
        </div>
      }
      edit={(close) => <CreditForm customer={customer} onClose={close} />}
    />
  );
}

function CreditForm(props: { customer: CustomerDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { customer } = props;
  const mutations = usePartnersMutations();
  const action = useAction();
  const form = useForm<CreditFormValues>({
    resolver: zodResolver(creditSchema),
    defaultValues: creditValues(customer),
  });
  const { errors, isSubmitting } = form.formState;
  const held = form.watch('creditHold');
  const submit = form.handleSubmit(async (values) => {
    const ok = await action.run(() =>
      mutations.setCredit.mutateAsync({ id: customer.id, body: creditBody(values) }),
    );
    if (ok) {
      toast.success(t('common.saved'));
      props.onClose();
    }
  });

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(event) => void submit(event)}>
      <ProblemAlert problem={action.problem} />
      <FormSection>
        <FormRow
          label={t('partners.credit.limit')}
          htmlFor="credit-limit"
          hint={t('partners.credit.limitHint')}
          error={errors.creditLimit?.message}
        >
          <Input
            id="credit-limit"
            inputMode="decimal"
            autoComplete="off"
            className="font-mono sm:w-44"
            placeholder={t('partners.credit.limitUndecided')}
            {...form.register('creditLimit')}
          />
        </FormRow>
        <FormRow
          label={t('partners.settlement.group')}
          htmlFor="credit-settlement-group"
          hint={t(`partners.settlement.rules.${form.watch('settlementGroup')}`)}
        >
          <NativeSelect
            id="credit-settlement-group"
            className="sm:w-56"
            {...form.register('settlementGroup')}
          >
            {SETTLEMENT_GROUPS.map((value) => (
              <option key={value} value={value}>
                {t(`partners.settlement.groups.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </FormRow>
        <FormRow label={t('partners.credit.hold')} htmlFor="credit-hold" align="center">
          <Controller
            control={form.control}
            name="creditHold"
            render={({ field }) => (
              <Switch id="credit-hold" checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
        </FormRow>
        {held ? (
          <FormRow
            label={t('partners.credit.holdReason')}
            htmlFor="credit-hold-reason"
            error={errors.creditHoldReason?.message}
          >
            <Input
              id="credit-hold-reason"
              autoComplete="off"
              {...form.register('creditHoldReason')}
            />
          </FormRow>
        ) : null}
      </FormSection>
      <FormFooter>
        <Button type="button" variant="ghost" onClick={props.onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}
