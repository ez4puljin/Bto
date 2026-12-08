import { Decimal } from '@tugeel/shared/money';
import { CONVERSION_LIMITS } from '@tugeel/shared/pos';
import { Plus, Repeat, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection } from '@/components/record-sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ProductSearch } from '@/features/inventory/shared';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { ConversionStatusBadge } from './conversions-page';
import {
  type ConversionDetail,
  type ConversionInput,
  useConversion,
  useConversionMutations,
} from './conversions-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

interface DraftOutput {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  price: string | null;
  qty: string;
}

interface DraftGroup {
  key: number;
  productIds: number[];
  outputs: DraftOutput[];
}

const draftOf = (detail: ConversionDetail): DraftGroup[] =>
  detail.groups.map((group) => ({
    key: group.id,
    productIds: group.productIds,
    outputs: group.outputs.map((output) => ({
      productId: output.productId,
      sku: output.sku,
      name: output.name,
      unitName: output.unitName,
      price: output.price,
      qty: output.qty,
    })),
  }));

const amount = (qty: string, price: string | null) =>
  price === null || !QTY.test(qty) ? null : new Decimal(qty).times(price).toFixed(0);

/**
 * One conversion order (ADR-0309): the goods it ordered with what the warehouse changed, what each
 * was converted into (several goods may make one product, a good may stay as it is), the balance at
 * the hall's prices, and «Хөрвүүлэлт батлах» once the goods are in the hall.
 */
export function PosConversionDetailPage() {
  const { t } = useTranslation();
  const { id: idParam } = useParams();
  const id = Number.parseInt(idParam ?? '', 10);
  const entry = useConversion(id > 0 ? id : null);
  const detail = entry.data;
  return (
    <div>
      <PageHeader
        title={t('pos.conversions.detailTitle', { id: idParam ?? '' })}
        crumbs={[{ label: t('pos.conversions.title'), to: '/pos/conversions' }]}
        meta={detail ? <ConversionStatusBadge status={detail.status} /> : undefined}
      />
      <ProblemAlert problem={problemFromError(entry.error)} onRetry={entry.refetch} />
      {detail ? <ConversionBody key={detail.updatedAt} detail={detail} /> : null}
    </div>
  );
}

function ConversionBody({ detail }: { detail: ConversionDetail }) {
  const { t } = useTranslation();
  const mutations = useConversionMutations();
  const action = useAction();
  const open = detail.status === 'OPEN';
  const [groups, setGroups] = useState<DraftGroup[]>(() => draftOf(detail));
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<'post' | 'cancel' | null>(null);
  const [nextKey, setNextKey] = useState(-1);
  const [stepKey, setStepKey] = useState(randomUuid);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const inputs = new Map(detail.inputs.map((input) => [input.productId, input]));
  const groupNo = new Map<number, number>();
  groups.forEach((group, index) => {
    for (const productId of group.productIds) groupNo.set(productId, index + 1);
  });
  const change = (update: (current: DraftGroup[]) => DraftGroup[]) => {
    setGroups(update);
    setDirty(true);
  };
  const newGroup = (productIds: number[]) => {
    const key = nextKey;
    setNextKey(key - 1);
    change((current) => [...current, { key, productIds, outputs: [] }]);
  };
  const badQty = groups.some((group) =>
    group.outputs.some((output) => !QTY.test(output.qty) || /^0+(\.0+)?$/.test(output.qty)),
  );
  const incomplete = groups.some(
    (group) => group.productIds.length === 0 || group.outputs.length === 0,
  );

  const save = () =>
    void action.run(async () => {
      await mutations.saveGroups.mutateAsync({
        id: detail.id,
        body: {
          groups: groups.map((group) => ({
            productIds: group.productIds,
            outputs: group.outputs.map((output) => ({
              productId: output.productId,
              qty: output.qty,
            })),
          })),
        },
      });
      setDirty(false);
      toast.success(t('pos.conversions.saved'));
    });
  const confirm = async () => {
    const ok = await action.run(async () => {
      const done = await mutations.step.mutateAsync({
        id: detail.id,
        step: asking ?? 'cancel',
        key: stepKey,
      });
      toast.success(
        asking === 'post'
          ? t('pos.conversions.posted', { number: done.number ?? '' })
          : t('pos.conversions.cancelled'),
      );
    });
    if (ok) setAsking(null);
  };

  const facts = [
    { label: t('pos.conversions.fields.warehouse'), value: detail.warehouseName },
    {
      label: t('pos.conversions.fields.order'),
      value: (
        <Link
          className="font-mono text-link underline-offset-2 hover:underline"
          to={`/sales/orders/${detail.salesOrderId}`}
        >
          {detail.orderNumber ?? String(detail.salesOrderId)}
        </Link>
      ),
    },
    { label: t('pos.conversions.fields.stage'), value: detail.stageName ?? '' },
    { label: t('pos.conversions.fields.createdBy'), value: detail.createdByName ?? '' },
    {
      label: t('pos.conversions.fields.createdAt'),
      value: formatUbDateTime(Date.parse(detail.createdAt)),
    },
    ...(detail.number ? [{ label: t('pos.conversions.fields.number'), value: detail.number }] : []),
    ...(detail.postedByName
      ? [{ label: t('pos.conversions.fields.postedBy'), value: detail.postedByName }]
      : []),
  ];
  const free = detail.inputs.filter((input) => !groupNo.has(input.productId));

  return (
    <div className="flex flex-col gap-5">
      <FactChips facts={facts} />
      {detail.note ? (
        <p className="text-sm text-muted-foreground">
          {t('pos.conversions.fields.note')}: {detail.note}
        </p>
      ) : null}
      {open && !detail.arrived ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('pos.conversions.notArrived', { stage: detail.stageName ?? '' })}
        </p>
      ) : null}
      <ProblemAlert problem={asking === null ? action.problem : null} />

      <PanelSection title={t('pos.conversions.orderedGoods', { count: detail.inputs.length })}>
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-full">{t('pos.conversions.fields.product')}</TableHead>
                <TableHead className="text-right">{t('pos.conversions.fields.ordered')}</TableHead>
                <TableHead className="text-right">{t('pos.conversions.fields.now')}</TableHead>
                <TableHead className="text-right">{t('pos.conversions.fields.price')}</TableHead>
                <TableHead className="text-right">{t('pos.conversions.fields.amount')}</TableHead>
                <TableHead>{t('pos.conversions.fields.conversion')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.inputs.map((input) => (
                <InputRow
                  key={input.productId}
                  input={input}
                  groupNo={groupNo.get(input.productId) ?? null}
                  onConvert={open ? () => newGroup([input.productId]) : null}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      </PanelSection>

      <PanelSection title={t('pos.conversions.groupsTitle')}>
        <div className="flex flex-col gap-3">
          {groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('pos.conversions.noGroups')}</p>
          ) : null}
          {groups.map((group, index) => (
            <GroupCard
              key={group.key}
              index={index}
              group={group}
              inputs={inputs}
              free={free}
              editable={open}
              onChange={(next) =>
                change((current) =>
                  current.map((entry) => (entry.key === group.key ? next : entry)),
                )
              }
              onRemove={() =>
                change((current) => current.filter((entry) => entry.key !== group.key))
              }
            />
          ))}
          {open ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={groups.length >= CONVERSION_LIMITS.maxGroups}
                onClick={() => newGroup([])}
              >
                <Plus />
                {t('pos.conversions.addGroup')}
              </Button>
              <span className="grow" />
              {dirty ? (
                <span className="text-sm text-warning">{t('pos.conversions.unsaved')}</span>
              ) : null}
              <Button
                variant={dirty ? 'default' : 'outline'}
                disabled={!dirty || badQty || incomplete}
                pending={mutations.saveGroups.isPending}
                onClick={save}
              >
                {t('common.save')}
              </Button>
            </div>
          ) : null}
        </div>
      </PanelSection>

      <PanelSection title={t('pos.conversions.balance.title')}>
        <div className="grid gap-3 @container sm:grid-cols-2 lg:grid-cols-4">
          <BalanceTile
            label={t('pos.conversions.balance.ordered')}
            value={detail.balance.ordered}
          />
          <BalanceTile
            label={t('pos.conversions.balance.converted')}
            value={detail.balance.converted}
          />
          <BalanceTile
            label={t('pos.conversions.balance.produced')}
            value={detail.balance.produced}
          />
          <BalanceTile
            label={t('pos.conversions.balance.difference')}
            value={detail.balance.difference}
            tone={
              detail.balance.difference.startsWith('-')
                ? 'text-destructive'
                : detail.balance.difference === '0'
                  ? ''
                  : 'text-success'
            }
            signed
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {dirty ? t('pos.conversions.balance.afterSave') : t('pos.conversions.balance.hint')}
        </p>
      </PanelSection>

      {open ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <Button variant="ghost" onClick={() => setAsking('cancel')}>
            {t('pos.conversions.cancel')}
          </Button>
          <span className="grow" />
          {dirty ? (
            <span className="text-sm text-muted-foreground">{t('pos.conversions.saveFirst')}</span>
          ) : null}
          <Button
            disabled={dirty || !detail.arrived || groups.length === 0}
            onClick={() => setAsking('post')}
          >
            <Repeat />
            {t('pos.conversions.post')}
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={asking !== null}
        title={
          asking === 'post' ? t('pos.conversions.postTitle') : t('pos.conversions.cancelTitle')
        }
        description={
          asking === 'post'
            ? t('pos.conversions.postHint', {
                warehouse: detail.warehouseName,
                difference: formatTugrik(detail.balance.difference),
              })
            : t('pos.conversions.cancelHint')
        }
        confirmLabel={asking === 'post' ? t('pos.conversions.post') : t('pos.conversions.cancel')}
        variant={asking === 'cancel' ? 'destructive' : 'default'}
        pending={mutations.step.isPending}
        problem={asking === null ? null : action.problem}
        onConfirm={() => void confirm()}
        onClose={() => {
          setAsking(null);
          setStepKey(randomUuid());
          action.clear();
        }}
      />
    </div>
  );
}

function InputRow(props: {
  input: ConversionInput;
  groupNo: number | null;
  onConvert: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { input } = props;
  const shown = input.postedQty ?? input.qty;
  const diff = input.orderedQty === null ? null : new Decimal(input.qty).minus(input.orderedQty);
  return (
    <TableRow className={props.groupNo === null ? '' : 'bg-muted/40'}>
      <TableCell className="min-w-48 whitespace-normal">
        <span className="font-mono text-muted-foreground">{input.sku}</span> {input.name}
      </TableCell>
      <TableCell className="text-right font-mono whitespace-nowrap">
        {input.orderedQty === null ? (
          <Badge variant="outline">{t('pos.conversions.added')}</Badge>
        ) : (
          `${formatQty(input.orderedQty)} ${input.unitName}`
        )}
      </TableCell>
      <TableCell className="text-right font-mono whitespace-nowrap">
        <div>
          {formatQty(shown)} {input.unitName}
        </div>
        {diff !== null && !diff.isZero() ? (
          <div className={cn('text-xs', diff.isNegative() ? 'text-destructive' : 'text-success')}>
            {diff.isNegative()
              ? t('pos.conversions.less', { qty: formatQty(diff.negated().toFixed()) })
              : t('pos.conversions.more', { qty: formatQty(diff.toFixed()) })}
          </div>
        ) : null}
      </TableCell>
      <TableCell className="text-right font-mono">
        {input.price === null ? '' : formatTugrik(input.price)}
      </TableCell>
      <TableCell className="text-right font-mono">
        {formatTugrik(amount(shown, input.price) ?? '0')}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {props.groupNo !== null ? (
          <Badge>{t('pos.conversions.groupNo', { no: props.groupNo })}</Badge>
        ) : props.onConvert ? (
          <Button variant="outline" size="sm" onClick={props.onConvert}>
            {t('pos.conversions.convert')}
          </Button>
        ) : (
          <span className="text-muted-foreground">{t('pos.conversions.notConverted')}</span>
        )}
      </TableCell>
    </TableRow>
  );
}

function GroupCard(props: {
  index: number;
  group: DraftGroup;
  inputs: ReadonlyMap<number, ConversionInput>;
  free: readonly ConversionInput[];
  editable: boolean;
  onChange: (group: DraftGroup) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const { group } = props;
  const setOutputs = (outputs: DraftOutput[]) => props.onChange({ ...group, outputs });
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex items-center gap-2">
        <h3 className="font-medium">{t('pos.conversions.groupNo', { no: props.index + 1 })}</h3>
        <span className="grow" />
        {props.editable ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('pos.conversions.removeGroup')}
            onClick={props.onRemove}
          >
            <Trash2 />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-muted-foreground uppercase">
          {t('pos.conversions.from')}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {group.productIds.map((productId) => {
            const input = props.inputs.get(productId);
            return (
              <span
                key={productId}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-sm"
              >
                {input?.name ?? productId}
                <span className="font-mono text-muted-foreground">
                  {formatQty(input?.postedQty ?? input?.qty ?? '0')} {input?.unitName ?? ''}
                </span>
                {props.editable ? (
                  <button
                    type="button"
                    className="ml-1 inline-flex size-6 items-center justify-center rounded-full hover:bg-background touch:size-9"
                    aria-label={t('pos.conversions.removeFrom', { name: input?.name ?? '' })}
                    onClick={() =>
                      props.onChange({
                        ...group,
                        productIds: group.productIds.filter((id) => id !== productId),
                      })
                    }
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </span>
            );
          })}
          {props.editable && props.free.length > 0 ? (
            <NativeSelect
              variant="filter"
              aria-label={t('pos.conversions.addFrom')}
              value=""
              onChange={(event) => {
                const productId = Number(event.target.value);
                if (productId > 0) {
                  props.onChange({ ...group, productIds: [...group.productIds, productId] });
                }
              }}
            >
              <option value="">{t('pos.conversions.addFrom')}</option>
              {props.free.map((input) => (
                <option key={input.productId} value={input.productId}>
                  {input.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-muted-foreground uppercase">
          {t('pos.conversions.into')}
        </span>
        {group.outputs.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-full">{t('pos.conversions.fields.product')}</TableHead>
                  <TableHead className="text-right">{t('pos.conversions.fields.qty')}</TableHead>
                  <TableHead>{t('pos.conversions.fields.unit')}</TableHead>
                  <TableHead className="text-right">{t('pos.conversions.fields.price')}</TableHead>
                  <TableHead className="text-right">{t('pos.conversions.fields.amount')}</TableHead>
                  {props.editable ? <TableHead /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {group.outputs.map((output, at) => {
                  const value = amount(output.qty, output.price);
                  return (
                    <TableRow key={output.productId}>
                      <TableCell className="min-w-48 whitespace-normal">
                        <span className="font-mono text-muted-foreground">{output.sku}</span>{' '}
                        {output.name}
                      </TableCell>
                      <TableCell className="text-right">
                        {props.editable ? (
                          <Input
                            inputMode="decimal"
                            aria-label={t('pos.conversions.fields.qty')}
                            aria-invalid={!QTY.test(output.qty)}
                            className="ml-auto w-24 text-right font-mono"
                            value={output.qty}
                            onChange={(event) =>
                              setOutputs(
                                group.outputs.map((entry, index) =>
                                  index === at
                                    ? { ...entry, qty: event.target.value.trim() }
                                    : entry,
                                ),
                              )
                            }
                          />
                        ) : (
                          <span className="font-mono">{formatQty(output.qty)}</span>
                        )}
                      </TableCell>
                      <TableCell>{output.unitName}</TableCell>
                      <TableCell className="text-right font-mono">
                        {output.price === null ? '' : formatTugrik(output.price)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {value === null ? '' : formatTugrik(value)}
                      </TableCell>
                      {props.editable ? (
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t('pos.conversions.removeLine')}
                            onClick={() =>
                              setOutputs(group.outputs.filter((_, index) => index !== at))
                            }
                          >
                            <Trash2 />
                          </Button>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}
        {props.editable && group.outputs.length < CONVERSION_LIMITS.maxOutputs ? (
          <ProductSearch
            className="max-w-none"
            pickLabel={t('pos.conversions.pickInto')}
            onPick={(product) => {
              if (group.outputs.some((output) => output.productId === product.id)) return;
              setOutputs([
                ...group.outputs,
                {
                  productId: product.id,
                  sku: product.sku,
                  name: product.name,
                  unitName: product.baseUnit.uomName,
                  price: null,
                  qty: '1',
                },
              ]);
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

function BalanceTile(props: { label: string; value: string; tone?: string; signed?: boolean }) {
  const text =
    props.signed && !props.value.startsWith('-') && props.value !== '0'
      ? `+${formatTugrik(props.value)}`
      : formatTugrik(props.value);
  return (
    <div className="rounded-lg border border-border px-4 py-3">
      <div className="text-xs text-muted-foreground">{props.label}</div>
      <div className={cn('mt-1 font-mono text-lg font-semibold', props.tone)}>{text}</div>
    </div>
  );
}
