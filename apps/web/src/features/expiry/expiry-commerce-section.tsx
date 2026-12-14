import {
  EXPIRY_PERCENT_STEPS,
  EXPIRY_QTY_PATTERN,
  type ExpiryCommerceView,
  expiryPercentPrice,
} from '@tugeel/shared/expiry';
import { Decimal, roundHalfUp } from '@tugeel/shared/money';
import { bonusSplit } from '@tugeel/shared/pricing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { MonthInput } from '@/components/date-input';
import { FormField } from '@/components/form';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection } from '@/components/record-sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CheckboxGroup } from '@/components/checkbox-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { PayrollSourceDeductions } from '@/features/payroll/source-deductions';
import { formatUbMinute } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type ExpiryItem, useExpiryLiabilityOptions } from './api';
import { type ApprovalBasis, approvalBasisOf, sameApprovalBasis } from './approval-basis';
import {
  type ExpiryPriceContext,
  useExpiryCommerce,
  useExpiryCommerceMutations,
  useExpiryPrices,
} from './commerce-api';
import { LossBreakdown, PercentComparison } from './expiry-loss-breakdown';
import { decimalOrNull } from './helpers';

const positiveQty = (value: string) => EXPIRY_QTY_PATTERN.test(value) && new Decimal(value).gt(0);
const moneyOrUnknown = (value: string | null | undefined, unknown: string) =>
  value == null ? unknown : formatMnt(value);
const PRICE_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;
const PERCENT_PATTERN = /^[1-9]\d?$/;
/** Adds who the record already names but the options no longer list (a person who has left). */
function withNamed<T extends { id: number }>(options: readonly T[], named: readonly T[]): T[] {
  return [...options, ...named.filter((one) => !options.some((option) => option.id === one.id))];
}

/** The public prices never fetch acquisition amounts on behalf of an ordinary shelf user. */
export function ExpiryCommerceSection(props: {
  item: ExpiryItem;
  today: string | undefined;
  onDirty: (dirty: boolean) => void;
  recordDirty: boolean;
  reloadItem: () => Promise<ExpiryItem | undefined>;
}) {
  const { t } = useTranslation();
  const canCosts = useHasPermission('inventory.costs.manage');
  const prices = useExpiryPrices(props.item.id);
  const commerce = useExpiryCommerce(props.item.id, canCosts);
  return (
    <>
      <PanelSection title={t('expiry.commerce.prices')}>
        <p className="mb-2 text-xs text-muted-foreground">
          {t('expiry.commerce.pricesHint', { unit: props.item.product.baseUomName })}
        </p>
        <ProblemAlert problem={problemFromError(prices.error)} onRetry={prices.refetch} />
        <div className="flex flex-col divide-y">
          {(prices.data?.data ?? []).map((price) => (
            <div
              key={`${price.channel}:${price.contextId}:${price.warehouseId}`}
              className="flex justify-between gap-3 py-2 text-sm"
            >
              <span>
                {price.name}
                <span className="ml-2 text-xs text-muted-foreground">
                  {t(`expiry.commerce.channels.${price.channel}`)}
                </span>
              </span>
              <span className="font-mono">
                {moneyOrUnknown(price.unitPrice, t('expiry.commerce.unknown'))}
              </span>
            </div>
          ))}
          {prices.data?.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('expiry.commerce.noPrices')}</p>
          ) : null}
        </div>
      </PanelSection>
      {canCosts ? (
        <PanelSection title={t('expiry.commerce.title')}>
          <ProblemAlert problem={problemFromError(commerce.error)} onRetry={commerce.refetch} />
          {commerce.data ? (
            <CommerceBody
              key={props.item.id}
              {...props}
              commerce={commerce.data}
              reload={async () => {
                const [detail, item] = await Promise.all([commerce.refetch(), props.reloadItem()]);
                return detail.data && item ? { commerce: detail.data, item } : undefined;
              }}
              prices={prices.data?.data ?? []}
              catalogUnitPrice={prices.data?.catalogUnitPrice ?? null}
            />
          ) : null}
        </PanelSection>
      ) : null}
    </>
  );
}

function CommerceBody(
  props: Parameters<typeof ExpiryCommerceSection>[0] & {
    commerce: ExpiryCommerceView;
    reload: () => Promise<{ commerce: ExpiryCommerceView; item: ExpiryItem } | undefined>;
    prices: ExpiryPriceContext[];
    catalogUnitPrice: string | null;
  },
) {
  const { t } = useTranslation();
  const { item, commerce, onDirty } = props;
  const canLiability = useHasPermission('expiry.liability.manage');
  const canPrices = useHasPermission('pricing.prices.manage');
  const canPayroll = useHasPermission('hr.payroll.view');
  const canPublish = canLiability && canPrices;
  const archived = item.status === 'ARCHIVED';
  const options = useExpiryLiabilityOptions(canLiability);
  const mutations = useExpiryCommerceMutations(item.id);
  const action = useAction();
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const [percent, setPercent] = useState('');
  const [picked, setPicked] = useState<number[] | null>(null);
  const [peopleFilter, setPeopleFilter] = useState('');
  const [buyQty, setBuyQty] = useState('');
  const [freeQty, setFreeQty] = useState('');
  const [contextKey, setContextKey] = useState('');
  const [chargeEmployees, setChargeEmployees] = useState(false);
  const [month, setMonth] = useState('');
  const [shown, setShown] = useState(false);
  const [approvalBasis, setApprovalBasis] = useState<ApprovalBasis | null>(null);
  const [approvalRefused, setApprovalRefused] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [exceptionDirty, setExceptionDirty] = useState<Record<number, boolean>>({});
  const key = useRef(randomUuid());
  const stopKeys = useRef(new Map<number, string>());
  const markdownDirty = Boolean(
    qty || price || percent || buyQty || freeQty || contextKey || chargeEmployees || picked,
  );
  const dirty = markdownDirty || Object.values(exceptionDirty).some(Boolean);
  const onExceptionDirty = useCallback((id: number, changed: boolean) => {
    setExceptionDirty((previous) => {
      if (Boolean(previous[id]) === changed) return previous;
      const next = { ...previous };
      if (changed) next[id] = true;
      else delete next[id];
      return next;
    });
  }, []);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  useEffect(() => {
    if (!markdownDirty) {
      setApprovalBasis(null);
      setApprovalRefused(false);
    }
  }, [markdownDirty]);
  const startApprovalEdit = () => {
    setApprovalBasis((read) => read ?? approvalBasisOf(item, commerce));
  };
  const approvalChanged =
    approvalRefused ||
    (approvalBasis !== null && !sameApprovalBasis(approvalBasis, item, commerce));
  const shownBasis = approvalBasis ?? approvalBasisOf(item, commerce);
  const context = props.prices.find(
    (row) => `${row.channel}:${row.contextId}:${row.warehouseId}` === contextKey,
  );
  const hasBonus = /^[1-9]\d{0,8}$/.test(buyQty) && /^[1-9]\d{0,8}$/.test(freeQty);
  const bonusValid =
    (!buyQty && !freeQty) ||
    (hasBonus && positiveQty(qty) && new Decimal(qty).gte(new Decimal(buyQty).plus(freeQty)));
  const preview =
    hasBonus && positiveQty(qty)
      ? bonusSplit(new Decimal(qty), new Decimal(buyQty), new Decimal(freeQty))
      : null;
  // ADR-0358 #5: a percent sets the price from the till's ordinary price; it takes no fixed price
  // and no buy/get.
  const percentValue = PERCENT_PATTERN.test(percent) ? Number(percent) : null;
  const percentValid = !percent || (percentValue !== null && !price && !buyQty && !freeQty);
  const ordinary = decimalOrNull(context?.unitPrice);
  const unitPrice = decimalOrNull(props.catalogUnitPrice);
  const priceValid = PRICE_PATTERN.test(price) && new Decimal(price || '0').gt(0);
  const charged = priceValid
    ? new Decimal(price)
    : percentValue !== null && ordinary
      ? expiryPercentPrice(ordinary, percentValue)
      : ordinary;
  // ADR-0358 #6: the record's people are ticked to start with; the pick replaces them.
  const peopleOptions = useMemo(
    () => withNamed(options.data?.users ?? [], shownBasis.liableUsers),
    [options.data, shownBasis.liableUsers],
  );
  const peopleIds = picked ?? shownBasis.liableUsers.map((person) => person.id);
  const needle = peopleFilter.trim().toLocaleLowerCase();
  const shownPeople = needle
    ? peopleOptions.filter(
        (person) =>
          peopleIds.includes(person.id) || person.fullName.toLocaleLowerCase().includes(needle),
      )
    : peopleOptions;
  const missingPeople = chargeEmployees && peopleIds.length === 0;
  const missingMonth = chargeEmployees && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const valid =
    positiveQty(qty) &&
    bonusValid &&
    percentValid &&
    (price ? priceValid : percentValue !== null || (hasBonus && ordinary !== null)) &&
    ordinary !== null &&
    unitPrice !== null &&
    !missingPeople &&
    !missingMonth;
  const peopleChanged =
    picked !== null &&
    [...picked].sort((a, b) => a - b).join() !==
      shownBasis.liableUsers
        .map((person) => person.id)
        .sort((a, b) => a - b)
        .join();
  const publish = async () => {
    setShown(true);
    const fingerprint = approvalBasis?.liabilityFingerprint;
    if (
      !valid ||
      !context ||
      !approvalBasis ||
      !fingerprint ||
      approvalChanged ||
      props.recordDirty
    )
      return;
    const ok = await action.run(async () => {
      try {
        await mutations.publish.mutateAsync({
          key: key.current,
          body: {
            expectedVersion: approvalBasis.itemVersion,
            expectedSourceVersion: approvalBasis.sourceVersion,
            expectedLiabilityFingerprint: fingerprint,
            qtyBase: qty,
            warehouseId: context.warehouseId,
            channel: context.channel,
            contextId: context.contextId,
            ...(price ? { unitPrice: price } : {}),
            ...(!price && percentValue !== null ? { discountPercent: percentValue } : {}),
            ...(hasBonus ? { buyQty, freeQty } : {}),
            chargeEmployees,
            ...(chargeEmployees && peopleChanged ? { liableUserIds: peopleIds } : {}),
            ...(chargeEmployees ? { payrollMonth: month } : {}),
          },
        });
      } catch (error) {
        if (problemFromError(error)?.status === 409) {
          setApprovalRefused(true);
          await props.reload();
        }
        throw error;
      }
    });
    if (ok) {
      key.current = randomUuid();
      setQty('');
      setPrice('');
      setPercent('');
      setPicked(null);
      setPeopleFilter('');
      setBuyQty('');
      setFreeQty('');
      setContextKey('');
      setChargeEmployees(false);
      setMonth('');
      setShown(false);
      toast.success(t('expiry.commerce.published'));
    }
  };
  const reviewCurrentBasis = async () => {
    setReviewing(true);
    await action.run(async () => {
      const latest = await props.reload();
      if (!latest || latest.item.editVersion !== latest.commerce.itemVersion) return;
      setApprovalBasis(approvalBasisOf(latest.item, latest.commerce));
      setApprovalRefused(false);
      key.current = randomUuid();
    });
    setReviewing(false);
  };
  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert problem={action.problem} />
      <section aria-label={t('expiry.commerce.approvalBasis')} className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{t('expiry.commerce.priceLossHint')}</p>
        {canPublish ? <ApprovalFacts basis={shownBasis} showPeople={chargeEmployees} /> : null}
      </section>
      {canPublish && !archived ? (
        <form
          className="flex flex-col gap-3 rounded-xl border p-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void publish();
          }}
        >
          {approvalChanged ? (
            <section
              aria-label={t('expiry.commerce.currentBasis')}
              className="flex flex-col gap-3 rounded-xl border border-warning p-3"
            >
              <p role="alert" className="text-sm text-warning">
                {t('expiry.commerce.approvalChanged')}
              </p>
              <ApprovalFacts basis={approvalBasisOf(item, commerce)} showPeople={chargeEmployees} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-end"
                pending={reviewing}
                onClick={() => void reviewCurrentBasis()}
              >
                {t('expiry.commerce.reviewCurrentBasis')}
              </Button>
            </section>
          ) : null}
          <FormField
            label={t('expiry.commerce.context')}
            htmlFor="expiry-sale-context"
            hint={t('expiry.commerce.autoPriceHint')}
          >
            <NativeSelect
              id="expiry-sale-context"
              value={contextKey}
              onChange={(e) => {
                startApprovalEdit();
                setContextKey(e.target.value);
              }}
            >
              <option value="">{t('expiry.commerce.chooseContext')}</option>
              {props.prices.map((row) => (
                <option
                  key={`${row.channel}:${row.contextId}:${row.warehouseId}`}
                  value={`${row.channel}:${row.contextId}:${row.warehouseId}`}
                >
                  {row.name} · {t(`expiry.commerce.channels.${row.channel}`)}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              label={t('expiry.commerce.markdownQty', { unit: item.product.baseUomName })}
              htmlFor="expiry-markdown-qty"
            >
              <Input
                id="expiry-markdown-qty"
                inputMode="decimal"
                value={qty}
                onChange={(e) => {
                  startApprovalEdit();
                  setQty(e.target.value);
                }}
              />
            </FormField>
            <FormField
              label={t('expiry.buyGet.optionalPrice', { unit: item.product.baseUomName })}
              htmlFor="expiry-markdown-price"
              hint={t('expiry.buyGet.priceHint')}
            >
              <MoneyInput
                id="expiry-markdown-price"
                value={price}
                onValueChange={(value) => {
                  startApprovalEdit();
                  setPrice(value);
                  if (value) setPercent('');
                }}
                suffix="₮"
              />
            </FormField>
          </div>
          <FormField
            label={t('expiry.loss.percentField')}
            htmlFor="expiry-markdown-percent"
            hint={t('expiry.loss.percentHint')}
          >
            <Input
              id="expiry-markdown-percent"
              inputMode="numeric"
              value={percent}
              onChange={(e) => {
                startApprovalEdit();
                setPercent(e.target.value);
                if (e.target.value) setPrice('');
              }}
            />
          </FormField>
          {percent && !percentValid ? (
            <p className="text-sm text-warning" role="alert">
              {t('expiry.loss.percentInvalid')}
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t('expiry.buyGet.buyQty')} htmlFor="expiry-buy-qty">
              <Input
                id="expiry-buy-qty"
                inputMode="numeric"
                value={buyQty}
                onChange={(e) => {
                  startApprovalEdit();
                  setBuyQty(e.target.value);
                }}
              />
            </FormField>
            <FormField label={t('expiry.buyGet.freeQty')} htmlFor="expiry-free-qty">
              <Input
                id="expiry-free-qty"
                inputMode="numeric"
                value={freeQty}
                onChange={(e) => {
                  startApprovalEdit();
                  setFreeQty(e.target.value);
                }}
              />
            </FormField>
          </div>
          <p className="text-xs text-muted-foreground">{t('expiry.buyGet.budgetHint')}</p>
          {preview ? (
            <p className="rounded-lg bg-muted p-3 text-sm">
              {t('expiry.buyGet.preview', {
                total: formatQty(qty),
                paid: formatQty(preview.paid.toFixed()),
                free: formatQty(preview.free.toFixed()),
              })}
            </p>
          ) : null}
          {!price && hasBonus ? (
            <p className="text-sm text-muted-foreground">{t('expiry.buyGet.ordinaryPrice')}</p>
          ) : null}
          {ordinary && unitPrice && positiveQty(qty) && !price && !hasBonus ? (
            <PercentComparison
              ordinary={ordinary}
              unitPrice={unitPrice}
              qty={new Decimal(qty)}
              selected={percentValue}
              steps={EXPIRY_PERCENT_STEPS}
              onPick={(next) => {
                startApprovalEdit();
                setPercent(String(next));
              }}
            />
          ) : null}
          {charged && unitPrice && positiveQty(qty) && bonusValid && percentValid ? (
            <LossBreakdown
              title={t('expiry.loss.previewTitle')}
              unit={item.product.baseUomName}
              unitPrice={unitPrice}
              charged={charged}
              qty={new Decimal(qty)}
              buyQty={hasBonus ? new Decimal(buyQty) : null}
              freeQty={hasBonus ? new Decimal(freeQty) : null}
              ordinary={ordinary}
              percent={!price ? percentValue : null}
              people={chargeEmployees ? peopleIds.length : 0}
            />
          ) : null}
          {!price && percentValue === null && hasBonus ? (
            <p className="text-xs text-muted-foreground">{t('expiry.loss.ordinaryHint')}</p>
          ) : null}
          {unitPrice === null ? (
            <p className="text-sm text-warning" role="alert">
              {t('expiry.loss.noUnitPrice')}
            </p>
          ) : null}
          {context && context.unitPrice == null ? (
            <p className="text-sm text-warning">{t('expiry.commerce.noSystemPrice')}</p>
          ) : null}
          <div className="flex flex-col gap-2 border-t pt-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={chargeEmployees}
                disabled={mutations.publish.isPending}
                onCheckedChange={(next) => {
                  startApprovalEdit();
                  setChargeEmployees(next === true);
                  setMonth('');
                  setShown(false);
                }}
              />
              {t('expiry.commerce.chargeEmployees')}
            </label>
            {chargeEmployees ? (
              <>
                <p className="text-xs text-muted-foreground">{t('expiry.loss.rule')}</p>
                <FormField label={t('expiry.loss.people')} hint={t('expiry.loss.peopleHint')}>
                  <Input
                    type="search"
                    aria-label={t('expiry.liability.peopleFilter')}
                    placeholder={t('expiry.liability.peopleFilter')}
                    value={peopleFilter}
                    onChange={(event) => setPeopleFilter(event.target.value)}
                    // A search's Enter never publishes the form around the box.
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.preventDefault();
                    }}
                  />
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-border p-2">
                    {shownPeople.length > 0 ? (
                      <CheckboxGroup
                        name="expiry-markdown-person"
                        options={shownPeople.map((person) => ({
                          value: person.id,
                          label: person.fullName,
                        }))}
                        value={peopleIds}
                        disabled={mutations.publish.isPending}
                        onChange={(next) => {
                          startApprovalEdit();
                          setPicked(next);
                        }}
                      />
                    ) : (
                      <p className="text-[0.8125rem] text-muted-foreground">
                        {t('expiry.liability.noPeople')}
                      </p>
                    )}
                  </div>
                </FormField>
                {missingPeople ? (
                  <p className="text-sm text-warning" role="alert">
                    {t('expiry.loss.pickPeople')}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('expiry.commerce.liabilityFrozen')}
                  </p>
                )}
                <FormField
                  label={t('expiry.commerce.payrollMonth')}
                  htmlFor="expiry-markdown-month"
                  hint={t('expiry.commerce.monthHint')}
                >
                  <MonthInput id="expiry-markdown-month" value={month} onChange={setMonth} />
                </FormField>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('expiry.commerce.noEmployeeCharge')}
              </p>
            )}
          </div>
          {shown && !valid && !missingPeople ? (
            <p className="text-sm text-destructive" role="alert">
              {missingMonth ? t('expiry.commerce.needMonth') : t('expiry.commerce.checkOffer')}
            </p>
          ) : null}
          {props.recordDirty ? (
            <p className="text-sm text-warning">{t('expiry.commerce.saveFirst')}</p>
          ) : null}
          <Button
            type="submit"
            className="self-end"
            disabled={
              !shownBasis.liabilityFingerprint ||
              missingPeople ||
              approvalChanged ||
              props.recordDirty ||
              reviewing ||
              item.editVersion !== commerce.itemVersion
            }
            pending={mutations.publish.isPending}
          >
            {t('expiry.commerce.publishOffer')}
          </Button>
        </form>
      ) : null}
      {commerce.markdowns.map((offer) => (
        <div key={offer.id} className="flex flex-col gap-3 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {offer.priceMode === 'ORDINARY'
                ? t('expiry.buyGet.ordinaryPrice')
                : `${formatMnt(offer.unitPrice)} / ${item.product.baseUomName}`}
            </span>
            <Badge variant={offer.stoppedAt ? 'outline' : 'success'}>
              {t(offer.stoppedAt ? 'expiry.commerce.stopped' : 'expiry.commerce.active')}
            </Badge>
          </div>
          {offer.buyQty && offer.freeQty ? (
            <p className="font-medium">
              {t('expiry.buyGet.rule', {
                buy: formatQty(offer.buyQty),
                free: formatQty(offer.freeQty),
              })}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {
              props.prices.find(
                (row) =>
                  row.contextId === offer.contextId &&
                  row.channel === offer.channel &&
                  row.warehouseId === offer.warehouseId,
              )?.name
            }{' '}
            · {t(`expiry.commerce.channels.${offer.channel}`)} · {formatUbMinute(offer.startsAt)}
          </p>
          <FactChips
            facts={[
              { label: t('expiry.commerce.allowedQty'), value: formatQty(offer.qtyBudget) },
              { label: t('expiry.commerce.soldQty'), value: formatQty(offer.qtySold) },
              { label: t('expiry.commerce.remainingQty'), value: formatQty(offer.qtyAvailable) },
              ...(offer.lossBasis === 'PRICE'
                ? [
                    {
                      label: t('expiry.commerce.systemPrice', { unit: item.product.baseUomName }),
                      value: formatMnt(roundHalfUp(offer.accountingUnitCost, 0).toFixed()),
                    },
                  ]
                : []),
              ...(offer.lossBasis === 'UNIT_PRICE' && offer.lossUnitPrice
                ? [
                    {
                      label: t('expiry.loss.unitPrice', { unit: item.product.baseUomName }),
                      value: `${formatMnt(offer.lossUnitPrice)}₮`,
                    },
                  ]
                : []),
              ...(offer.discountPercent != null
                ? [{ label: t('expiry.loss.percent'), value: `${offer.discountPercent}%` }]
                : []),
              ...(canLiability && offer.chargeEmployees != null
                ? [
                    {
                      label: t('expiry.commerce.chargeEmployees'),
                      value: offer.chargeEmployees ? t('common.yes') : t('common.no'),
                    },
                  ]
                : []),
              ...(canLiability && offer.chargeEmployees !== false
                ? [
                    {
                      label: t('expiry.commerce.payrollMonth'),
                      value: offer.payrollMonth ?? t('expiry.commerce.noChargeMonth'),
                    },
                    {
                      label: t('expiry.commerce.frozenPeople'),
                      value:
                        offer.liableUserIds
                          .map(
                            (id) =>
                              options.data?.users.find((person) => person.id === id)?.fullName ??
                              `#${id}`,
                          )
                          .join(', ') || t('common.none'),
                    },
                  ]
                : []),
            ]}
          />
          {offer.lossBasis === 'UNIT_PRICE' &&
          offer.lossUnitPrice &&
          offer.priceMode === 'FIXED' &&
          new Decimal(offer.qtySold).gt(0) ? (
            <LossBreakdown
              title={t('expiry.loss.soldTitle')}
              unit={item.product.baseUomName}
              unitPrice={new Decimal(offer.lossUnitPrice)}
              charged={new Decimal(offer.unitPrice)}
              qty={new Decimal(offer.qtySold)}
              buyQty={decimalOrNull(offer.buyQty)}
              freeQty={decimalOrNull(offer.freeQty)}
              people={offer.chargeEmployees === false ? 0 : offer.liableUserIds.length}
            />
          ) : null}
          {canPayroll && offer.chargeEmployees !== false ? (
            <PayrollSourceDeductions sourceReference={`expiry:${item.id}/markdown:${offer.id}`} />
          ) : null}
          {canPublish && !offer.stoppedAt ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-end"
              pending={mutations.stop.isPending}
              onClick={() => {
                let stopKey = stopKeys.current.get(offer.id);
                if (!stopKey) {
                  stopKey = randomUuid();
                  stopKeys.current.set(offer.id, stopKey);
                }
                void action.run(() => mutations.stop.mutateAsync({ id: offer.id, key: stopKey }));
              }}
            >
              {t('expiry.commerce.stop')}
            </Button>
          ) : null}
        </div>
      ))}
      {(commerce.exceptions ?? []).map((exception) => (
        <SaleException
          key={exception.id}
          exception={exception}
          itemId={item.id}
          canResolve={canPublish}
          onDirty={onExceptionDirty}
        />
      ))}
    </div>
  );
}

function ApprovalFacts({ basis, showPeople }: { basis: ApprovalBasis; showPeople: boolean }) {
  const { t } = useTranslation();
  return (
    <FactChips
      facts={[
        { label: t('expiry.commerce.approvalExpiryDate'), value: basis.expiryDate },
        ...(showPeople
          ? [
              {
                label: t('expiry.commerce.approvalPeople'),
                value:
                  basis.liableUsers.map((person) => person.fullName).join(', ') || t('common.none'),
              },
            ]
          : []),
      ]}
    />
  );
}

function SaleException(props: {
  exception: ExpiryCommerceView['exceptions'][number];
  itemId: number;
  canResolve: boolean;
  onDirty: (id: number, dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const { exception, onDirty } = props;
  const [note, setNote] = useState('');
  const key = useRef(randomUuid());
  const mutations = useExpiryCommerceMutations(props.itemId);
  const action = useAction();
  const dirty = note !== '';
  useEffect(() => {
    onDirty(exception.id, dirty);
    return () => onDirty(exception.id, false);
  }, [onDirty, exception.id, dirty]);
  const cancel = () => {
    setNote('');
    key.current = randomUuid();
    action.clear();
  };
  const resolve = async () => {
    if (!note.trim()) return;
    const submitted = note;
    const ok = await action.run(() =>
      mutations.resolve.mutateAsync({ id: exception.id, key: key.current, note: note.trim() }),
    );
    if (ok) setNote((current) => (current === submitted ? '' : current));
  };
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-warning p-3">
      <p className="font-medium">{t('expiry.commerce.exceptionTitle')}</p>
      <p className="text-sm">
        {t(`expiry.commerce.exceptions.${exception.reason}`, {
          defaultValue: t('expiry.commerce.exceptionOther'),
        })}{' '}
        · {formatQty(exception.qtyBase)} · {formatUbMinute(exception.soldAt)}
      </p>
      <p className="text-xs text-muted-foreground">{t('expiry.commerce.exceptionHint')}</p>
      {exception.resolvedAt ? (
        <>
          <p className="text-sm">
            {t('expiry.commerce.exceptionResolved')} · {exception.resolutionNote}
          </p>
          {dirty ? (
            <>
              <p className="text-sm text-warning">{t('expiry.commerce.exceptionNoteHeld')}</p>
              <p className="text-sm whitespace-pre-wrap">{note}</p>
              <Button type="button" variant="outline" size="sm" onClick={cancel}>
                {t('common.cancel')}
              </Button>
            </>
          ) : null}
        </>
      ) : props.canResolve ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void resolve();
          }}
        >
          <ProblemAlert problem={action.problem} />
          <FormField
            label={t('expiry.commerce.resolutionNote')}
            htmlFor={`expiry-exception-${exception.id}`}
          >
            <Textarea
              id={`expiry-exception-${exception.id}`}
              maxLength={500}
              value={note}
              disabled={mutations.resolve.isPending}
              onChange={(event) => setNote(event.target.value)}
            />
          </FormField>
          <Button
            type="submit"
            variant="outline"
            size="sm"
            className="self-end"
            disabled={!note.trim()}
            pending={mutations.resolve.isPending}
          >
            {t('expiry.commerce.resolveException')}
          </Button>
          {dirty ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-end"
              disabled={mutations.resolve.isPending}
              onClick={cancel}
            >
              {t('common.cancel')}
            </Button>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
