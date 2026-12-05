import { Decimal } from '@tugeel/shared/money';
import {
  pickSupplierRule,
  PRICE_ROUNDINGS,
  type PriceRounding,
  supplierRulePrices,
  type SupplierRuleScope,
  type SupplierRuleValues,
} from '@tugeel/shared/pricing';
import { CircleAlert, CircleCheck, CircleDashed, type LucideIcon, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import {
  ButtonRow,
  ChevronHead,
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  SearchField,
  SegmentedControl,
} from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import {
  type MarkupCategory,
  type MarkupProduct,
  type MarkupRule,
  type MarkupRuleInput,
  type SupplierSettings,
  type SupplierState,
  useRepriceSupplier,
  useSaveSupplierSettings,
  useSupplierDashboard,
  useSupplierSettings,
} from './supplier-settings-api';

const STATES = ['FULL', 'PARTIAL', 'NONE'] as const;
const STATE_LOOK: Record<
  SupplierState,
  { icon: LucideIcon; tone: string; badge: 'success' | 'warning' | 'secondary' }
> = {
  FULL: { icon: CircleCheck, tone: 'bg-success-soft text-success', badge: 'success' },
  PARTIAL: { icon: CircleAlert, tone: 'bg-warning-soft text-warning', badge: 'warning' },
  NONE: { icon: CircleDashed, tone: 'bg-fill text-muted-foreground', badge: 'secondary' },
};

/**
 * «Нийлүүлэгчийн үнийн тохиргоо» opens on its numbers (ADR-0286): how many suppliers have every
 * product covered by a markup line, how many lack some, how many have none. A number narrows the
 * list under it; a supplier opens its lines and products.
 */
export function SupplierDashboardView(props: {
  state: SupplierState | null;
  onState: (state: SupplierState | null) => void;
  onOpen: (supplierId: number) => void;
}) {
  const { t } = useTranslation();
  const query = useSupplierDashboard();
  const [search, setSearch] = useState('');
  const data = query.data;
  const needle = search.trim().toLocaleLowerCase('mn');
  const rows = (data?.suppliers ?? [])
    .filter((row) => props.state === null || row.state === props.state)
    .filter(
      (row) =>
        needle === '' ||
        row.supplierName.toLocaleLowerCase('mn').includes(needle) ||
        row.supplierCode.toLocaleLowerCase('mn').includes(needle),
    )
    .sort(
      (a, b) =>
        b.missingCount - a.missingCount || a.supplierName.localeCompare(b.supplierName, 'mn'),
    );
  const counts: Record<SupplierState, number> = {
    FULL: data?.full ?? 0,
    PARTIAL: data?.partial ?? 0,
    NONE: data?.none ?? 0,
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="@container">
        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3">
          {STATES.map((state) => {
            const look = STATE_LOOK[state];
            const Icon = look.icon;
            const chosen = props.state === state;
            return (
              <button
                key={state}
                type="button"
                aria-pressed={chosen}
                onClick={() => props.onState(chosen ? null : state)}
                className={cn(
                  'flex min-w-0 flex-col gap-1.5 rounded-xl bg-card px-4 py-3.5 text-left shadow-card ring-1 ring-black/[0.06] transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                  chosen && 'ring-2 ring-primary',
                )}
              >
                <span className="flex items-center gap-2.5">
                  <span
                    aria-hidden
                    className={cn('grid size-8 shrink-0 place-items-center rounded-lg', look.tone)}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="truncate text-[0.8125rem] font-medium text-muted-foreground">
                    {t(`pricing.supplierSettings.states.${state}`)}
                  </span>
                </span>
                <span className="font-mono text-[1.375rem] leading-tight font-semibold tracking-tight">
                  {query.isPending ? t('common.none') : formatCount(counts[state])}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {t(`pricing.supplierSettings.stateHints.${state}`)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <ProblemAlert problem={problemFromError(query.error)} onRetry={query.refetch} />
      <FilterBar>
        <SearchField
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('pricing.supplierSettings.searchSupplier')}
          aria-label={t('pricing.supplierSettings.searchSupplier')}
        />
        {props.state !== null ? (
          <Button variant="ghost" size="sm" onClick={() => props.onState(null)}>
            {t('pricing.supplierSettings.showAll')}
          </Button>
        ) : null}
      </FilterBar>
      <ListCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pricing.supplierSettings.supplier')}</TableHead>
              <TableHead className="text-right">
                {t('pricing.supplierSettings.productCount')}
              </TableHead>
              <TableHead className="text-right">
                {t('pricing.supplierSettings.missingCount')}
              </TableHead>
              <TableHead>{t('pricing.supplierSettings.state')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <ButtonRow key={row.supplierId} onOpen={() => props.onOpen(row.supplierId)}>
                <TableCell>
                  <button
                    type="button"
                    className="text-left font-medium hover:underline"
                    onClick={() => props.onOpen(row.supplierId)}
                  >
                    {row.supplierName}
                  </button>
                  <span className="ml-2 font-mono text-xs text-muted-foreground">
                    {row.supplierCode}
                  </span>
                </TableCell>
                <TableCell className="text-right font-mono">
                  {formatCount(row.productCount)}
                </TableCell>
                <TableCell
                  className={cn(
                    'text-right font-mono',
                    row.missingCount > 0 && 'font-semibold text-warning',
                  )}
                >
                  {formatCount(row.missingCount)}
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant={STATE_LOOK[row.state].badge}>
                      {t(`pricing.supplierSettings.stateBadges.${row.state}`)}
                    </Badge>
                    {row.state !== 'NONE' && !row.enabled ? (
                      <Badge variant="outline">{t('pricing.supplierSettings.switchedOff')}</Badge>
                    ) : null}
                  </span>
                </TableCell>
              </ButtonRow>
            ))}
          </TableBody>
        </Table>
        {query.isSuccess && rows.length === 0 ? (
          <EmptyState title={t('pricing.supplierSettings.noSuppliers')} />
        ) : null}
        {query.isPending ? (
          <p className="p-4 text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : null}
      </ListCard>
    </div>
  );
}

interface DraftRule {
  key: string;
  scope: SupplierRuleScope;
  categoryId: number | null;
  productId: number | null;
  name: string;
  markupPct: string;
  markupAmount: string;
  rounding: PriceRounding;
  retailOn: boolean;
  retailPct: string;
  retailAmount: string;
  retailRounding: PriceRounding;
  bulkOn: boolean;
  bulkMinQty: string;
  bulkPct: string;
}

const draftOf = (rule: MarkupRule): DraftRule => ({
  key: `saved-${rule.id}`,
  scope: rule.scope,
  categoryId: rule.categoryId,
  productId: rule.productId,
  name: rule.categoryName ?? rule.productName ?? '',
  markupPct: rule.markupPct,
  markupAmount: rule.markupAmount,
  rounding: rule.rounding,
  retailOn: rule.retail !== null,
  retailPct: rule.retail?.markupPct ?? '0',
  retailAmount: rule.retail?.markupAmount ?? '0',
  retailRounding: rule.retail?.rounding ?? 'WHOLE',
  bulkOn: rule.retail?.bulkMinQty != null,
  bulkMinQty: rule.retail?.bulkMinQty ?? '',
  bulkPct: rule.retail?.bulkMarkupPct ?? '',
});

const blank = (
  scope: SupplierRuleScope,
  target: { categoryId?: number; productId?: number; name?: string },
): DraftRule => ({
  key: `new-${scope}-${target.categoryId ?? target.productId ?? 0}`,
  scope,
  categoryId: target.categoryId ?? null,
  productId: target.productId ?? null,
  name: target.name ?? '',
  markupPct: '0',
  markupAmount: '0',
  rounding: 'WHOLE',
  retailOn: false,
  retailPct: '0',
  retailAmount: '0',
  retailRounding: 'WHOLE',
  bulkOn: false,
  bulkMinQty: '',
  bulkPct: '',
});

const isPct = (value: string) => /^\d{1,3}(\.\d{1,2})?$/.test(value.trim());
const isWhole = (value: string) => /^\d{1,12}$/.test(value.trim());
const isQty = (value: string) =>
  /^\d{1,9}(\.\d{1,3})?$/.test(value.trim()) && new Decimal(value.trim()).gt(0);

type RuleIssue = 'markup' | 'retail' | 'bulk' | 'bulkAbove';
function issueOf(rule: DraftRule): RuleIssue | null {
  if (!isPct(rule.markupPct) || !isWhole(rule.markupAmount)) return 'markup';
  if (!rule.retailOn) return null;
  if (!isPct(rule.retailPct) || !isWhole(rule.retailAmount)) return 'retail';
  if (!rule.bulkOn) return null;
  if (!isQty(rule.bulkMinQty) || !isPct(rule.bulkPct)) return 'bulk';
  return new Decimal(rule.bulkPct.trim()).lt(rule.retailPct.trim()) ? null : 'bulkAbove';
}

const inputOf = (rule: DraftRule): MarkupRuleInput => ({
  scope: rule.scope,
  categoryId: rule.categoryId,
  productId: rule.productId,
  markupPct: rule.markupPct.trim(),
  markupAmount: rule.markupAmount.trim(),
  rounding: rule.rounding,
  retail: rule.retailOn
    ? {
        markupPct: rule.retailPct.trim(),
        markupAmount: rule.retailAmount.trim(),
        rounding: rule.retailRounding,
        bulkMinQty: rule.bulkOn ? rule.bulkMinQty.trim() : null,
        bulkMarkupPct: rule.bulkOn ? rule.bulkPct.trim() : null,
        tillIds: null,
      }
    : null,
});

const valuesOf = (rule: DraftRule): SupplierRuleValues => ({
  markupPct: new Decimal(rule.markupPct.trim()),
  markupAmount: new Decimal(rule.markupAmount.trim()),
  rounding: rule.rounding,
  retail: rule.retailOn
    ? {
        markupPct: new Decimal(rule.retailPct.trim()),
        markupAmount: new Decimal(rule.retailAmount.trim()),
        rounding: rule.retailRounding,
        bulkMinQty: rule.bulkOn ? new Decimal(rule.bulkMinQty.trim()) : null,
        bulkMarkupPct: rule.bulkOn ? new Decimal(rule.bulkPct.trim()) : null,
      }
    : null,
});

const isPlain = (rule: DraftRule) =>
  isPct(rule.markupPct) &&
  isWhole(rule.markupAmount) &&
  new Decimal(rule.markupPct.trim()).isZero() &&
  new Decimal(rule.markupAmount.trim()).isZero();

/** A category's name with its ancestors' before it. */
function pathOf(id: number, categories: ReadonlyMap<number, MarkupCategory>): string {
  const names: string[] = [];
  let at: number | null = id;
  for (let depth = 0; at !== null && depth < 16; depth += 1) {
    const category = categories.get(at);
    if (!category) break;
    names.unshift(category.name);
    at = category.parentId;
  }
  return names.join(' › ');
}

/** One supplier's markup lines and its products with what each line makes of the last price. */
export function SupplierSettingsView(props: {
  supplierId: number;
  onBack: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const query = useSupplierSettings(props.supplierId);
  if (query.isPending)
    return <p className="p-4 text-sm text-muted-foreground">{t('common.loading')}</p>;
  if (!query.data)
    return (
      <div className="flex flex-col items-start gap-3">
        <Button variant="outline" onClick={props.onBack}>
          {t('pricing.supplierSettings.toDashboard')}
        </Button>
        <ProblemAlert problem={problemFromError(query.error)} onRetry={query.refetch} />
      </div>
    );
  return (
    <SettingsEditor
      key={`${query.data.supplierId}-${query.data.version}`}
      saved={query.data}
      onBack={props.onBack}
      onDirty={props.onDirty}
      reload={query.refetch}
    />
  );
}

function SettingsEditor(props: {
  saved: SupplierSettings;
  onBack: () => void;
  onDirty: (dirty: boolean) => void;
  reload: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const { saved, onDirty } = props;
  const canSave = useHasPermission('pricing.manage');
  const mutation = useSaveSupplierSettings(saved.supplierId);
  const reprice = useRepriceSupplier(saved.supplierId);
  const action = useAction();
  const [enabled, setEnabled] = useState(saved.version === 0 ? true : saved.enabled);
  const [rules, setRules] = useState<DraftRule[]>(() => saved.rules.map(draftOf));
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [view, setView] = useState<'products' | 'rules'>('rules');
  const baseline = useMemo(
    () => JSON.stringify({ enabled: saved.enabled, rules: saved.rules.map(draftOf).map(inputOf) }),
    [saved],
  );
  const issues = rules.map(issueOf);
  const invalid = issues.some((issue) => issue !== null);
  const dirty =
    canSave && (invalid || JSON.stringify({ enabled, rules: rules.map(inputOf) }) !== baseline);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const categories = useMemo(
    () => new Map(saved.categories.map((category) => [category.id, category])),
    [saved.categories],
  );
  const parentOf = useMemo(
    () => new Map(saved.categories.map((category) => [category.id, category.parentId])),
    [saved.categories],
  );
  const lookup = useMemo(
    () => ({
      all: rules.find((rule) => rule.scope === 'ALL') ?? null,
      byCategory: new Map(
        rules.flatMap((rule) => (rule.categoryId ? [[rule.categoryId, rule] as const] : [])),
      ),
      byProduct: new Map(
        rules.flatMap((rule) => (rule.productId ? [[rule.productId, rule] as const] : [])),
      ),
    }),
    [rules],
  );
  const rows = useMemo(
    () =>
      saved.products.map((product) => {
        const rule = pickSupplierRule(lookup, product.productId, product.categoryId, parentOf);
        return { product, rule, prices: rule ? pricesOf(product, rule, !dirty) : null };
      }),
    [saved.products, lookup, parentOf, dirty],
  );
  const missing = rows.filter((row) => row.rule === null).length;
  const countOf = (rule: DraftRule) => rows.filter((row) => row.rule?.key === rule.key).length;
  const groups = useMemo(() => {
    const byCategory = new Map<number, typeof rows>();
    for (const row of rows) {
      if (onlyMissing && row.rule !== null) continue;
      const list = byCategory.get(row.product.categoryId);
      if (list) list.push(row);
      else byCategory.set(row.product.categoryId, [row]);
    }
    return [...byCategory.entries()]
      .map(([categoryId, list]) => ({ categoryId, path: pathOf(categoryId, categories), list }))
      .sort((a, b) => a.path.localeCompare(b.path, 'mn'));
  }, [rows, onlyMissing, categories]);

  const patch = (key: string, change: Partial<DraftRule>) =>
    setRules((list) => list.map((rule) => (rule.key === key ? { ...rule, ...change } : rule)));
  const add = (rule: DraftRule) => {
    setRules((list) => (list.some((other) => other.key === rule.key) ? list : [...list, rule]));
    setView('rules');
  };
  const freeCategories = saved.categories
    .filter((category) => !lookup.byCategory.has(category.id))
    .map((category) => ({ id: category.id, path: pathOf(category.id, categories) }))
    .sort((a, b) => a.path.localeCompare(b.path, 'mn'));
  const pending = mutation.isPending;
  const save = () => {
    if (invalid || !canSave) return;
    void action.run(async () => {
      try {
        await mutation.mutateAsync({
          expectedVersion: saved.version,
          enabled,
          rules: rules.map(inputOf),
        });
        toast.success(t('pricing.settings.saved'));
      } catch (error) {
        if (problemFromError(error)?.status === 409) {
          toast.warning(t('pricing.supplierSettings.changedElsewhere'));
          await props.reload();
          return;
        }
        throw error;
      }
    });
  };
  const scopeLabel = (rule: DraftRule) =>
    rule.scope === 'ALL'
      ? t('pricing.supplierSettings.scopes.ALL')
      : rule.scope === 'CATEGORY'
        ? t('pricing.supplierSettings.scopeCategory', {
            name: rule.categoryId ? pathOf(rule.categoryId, categories) || rule.name : rule.name,
          })
        : t('pricing.supplierSettings.scopeProduct', { name: rule.name });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-4">
          <div className="min-w-56 flex-1">
            <h2 className="truncate text-lg font-semibold">{saved.supplierName}</h2>
            <p className="text-sm text-muted-foreground">
              {t('pricing.supplierSettings.coverage', {
                total: formatCount(rows.length),
                missing: formatCount(missing),
              })}
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm" htmlFor={`${ids}-enabled`}>
            <Switch
              id={`${ids}-enabled`}
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!canSave || pending}
            />
            {t('pricing.supplierSettings.enabled')}
          </label>
          {canSave && saved.version > 0 ? (
            <Button
              variant="outline"
              pending={reprice.isPending}
              disabled={dirty || pending || !saved.enabled}
              title={t('pricing.supplierSettings.repriceHint')}
              onClick={() => {
                reprice.mutate(undefined, {
                  onSuccess: (result) =>
                    toast.success(
                      t('pricing.supplierSettings.repriced', {
                        changed: formatCount(result.changed),
                      }),
                    ),
                  onError: () => toast.warning(t('pricing.supplierSettings.repriceFailed')),
                });
              }}
            >
              {t('pricing.supplierSettings.reprice')}
            </Button>
          ) : null}
          <Button variant="outline" onClick={props.onBack}>
            {t('pricing.supplierSettings.toDashboard')}
          </Button>
        </CardContent>
      </Card>
      {missing > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-xl bg-warning-soft p-3 text-sm"
        >
          <CircleAlert aria-hidden className="size-4 shrink-0 text-warning" />
          <span className="min-w-0 flex-1">
            {t('pricing.supplierSettings.missingAlert', { count: missing })}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setOnlyMissing(true);
              setView('products');
            }}
          >
            {t('pricing.supplierSettings.showMissing')}
          </Button>
        </div>
      ) : null}
      <SegmentedControl
        options={['rules', 'products'] as const}
        value={view}
        onChange={setView}
        label={(value) =>
          value === 'rules'
            ? t('pricing.supplierSettings.rulesTab', { count: rules.length })
            : t('pricing.supplierSettings.productsTab', { count: rows.length })
        }
      />
      {view === 'rules' ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('pricing.supplierSettings.rulesTitle')}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {t('pricing.supplierSettings.rulesHint')}
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {rules.length === 0 ? (
              <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
                {t('pricing.supplierSettings.noRules')}
              </p>
            ) : null}
            {rules.map((rule, index) => (
              <RuleCard
                key={rule.key}
                rule={rule}
                title={scopeLabel(rule)}
                count={countOf(rule)}
                issue={issues[index] ?? null}
                disabled={!canSave || pending}
                onChange={(change) => patch(rule.key, change)}
                onRemove={() => setRules((list) => list.filter((other) => other.key !== rule.key))}
              />
            ))}
            {canSave ? (
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                {lookup.all === null ? (
                  <Button variant="outline" onClick={() => add(blank('ALL', {}))}>
                    {t('pricing.supplierSettings.addAll')}
                  </Button>
                ) : null}
                <NativeSelect
                  aria-label={t('pricing.supplierSettings.addCategory')}
                  className="w-auto max-w-80"
                  value=""
                  disabled={pending || freeCategories.length === 0}
                  onChange={(event) => {
                    const id = Number.parseInt(event.target.value, 10);
                    const category = categories.get(id);
                    if (category) add(blank('CATEGORY', { categoryId: id, name: category.name }));
                  }}
                >
                  <option value="">{t('pricing.supplierSettings.addCategory')}</option>
                  {freeCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.path}
                    </option>
                  ))}
                </NativeSelect>
                <span className="text-xs text-muted-foreground">
                  {t('pricing.supplierSettings.addProductHint')}
                </span>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <>
          <FilterBar>
            <FilterToggle
              label={t('pricing.supplierSettings.onlyMissing', { count: missing })}
              checked={onlyMissing}
              onCheckedChange={setOnlyMissing}
            />
          </FilterBar>
          <ListCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.product')}</TableHead>
                  <TableHead className="text-right">
                    {t('pricing.supplierSettings.lastPrice')}
                  </TableHead>
                  <TableHead>{t('pricing.supplierSettings.rule')}</TableHead>
                  <TableHead className="text-right">
                    {t('pricing.supplierSettings.warehousePrice')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('pricing.supplierSettings.retailPrice')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('pricing.supplierSettings.currentPrice')}
                  </TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((group) => (
                  <Fragment key={group.categoryId}>
                    <TableRow className="bg-muted/50 hover:bg-muted/50">
                      <TableCell colSpan={6} className="py-2 text-[0.8125rem] font-semibold">
                        {group.path}
                        <span className="ml-2 font-normal text-muted-foreground">
                          {formatCount(group.list.length)}
                        </span>
                      </TableCell>
                      <TableCell className="py-1 text-right">
                        {canSave && !lookup.byCategory.has(group.categoryId) ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              add(
                                blank('CATEGORY', {
                                  categoryId: group.categoryId,
                                  name: categories.get(group.categoryId)?.name ?? '',
                                }),
                              )
                            }
                          >
                            {t('pricing.supplierSettings.ruleForCategory')}
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                    {group.list.map(({ product, rule, prices }) => (
                      <TableRow
                        key={product.productId}
                        className={rule === null ? 'bg-warning-soft/40' : undefined}
                      >
                        <TableCell className="max-w-80">
                          <span className="block truncate" title={product.name}>
                            {product.name}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {product.sku}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="block font-mono">
                            {product.lastPrice != null
                              ? formatTugrik(product.lastPrice)
                              : t('common.none')}
                          </span>
                          {product.lastReceivedAt ? (
                            <span className="text-xs text-muted-foreground">
                              {formatUbMinute(product.lastReceivedAt).slice(0, 10)}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('pricing.supplierSettings.neverReceived')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {rule === null ? (
                            <Badge variant="warning">{t('pricing.supplierSettings.noRule')}</Badge>
                          ) : (
                            <span className="flex flex-col items-start gap-0.5">
                              <Badge variant={rule.scope === 'PRODUCT' ? 'default' : 'secondary'}>
                                {t(`pricing.supplierSettings.scopes.${rule.scope}`)}
                              </Badge>
                              <span className="text-xs text-muted-foreground">
                                {formulaOf(rule, t('pricing.supplierSettings.plain'))}
                              </span>
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold">
                          {prices?.warehouse != null
                            ? formatTugrik(prices.warehouse)
                            : t('common.none')}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {prices?.retail != null ? (
                            <>
                              <span className="block">{formatTugrik(prices.retail)}</span>
                              {prices.retailBulk != null && rule?.bulkOn ? (
                                <span className="text-xs text-muted-foreground">
                                  {t('pricing.supplierSettings.bulkFrom', {
                                    qty: rule.bulkMinQty.trim(),
                                    price: formatTugrik(prices.retailBulk),
                                  })}
                                </span>
                              ) : null}
                            </>
                          ) : rule !== null && !rule.retailOn ? (
                            <span className="font-sans text-xs text-muted-foreground">
                              {t('pricing.supplierSettings.byProfile')}
                            </span>
                          ) : (
                            t('common.none')
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-muted-foreground">
                          {product.currentWarehousePrice != null
                            ? formatTugrik(product.currentWarehousePrice)
                            : t('common.none')}
                        </TableCell>
                        <TableCell className="text-right">
                          {canSave && !lookup.byProduct.has(product.productId) ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                add(
                                  blank('PRODUCT', {
                                    productId: product.productId,
                                    name: product.name,
                                  }),
                                )
                              }
                            >
                              {t('pricing.supplierSettings.ruleForProduct')}
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
            {groups.length === 0 ? (
              <EmptyState
                title={t(
                  onlyMissing
                    ? 'pricing.supplierSettings.allCovered'
                    : 'pricing.supplierSettings.noProducts',
                )}
              />
            ) : null}
          </ListCard>
        </>
      )}
      <ProblemAlert problem={action.problem} />
      {canSave ? (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-3 rounded-xl bg-background/95 px-1 py-3 backdrop-blur">
          {dirty ? (
            <span className="text-sm text-muted-foreground">
              {t('pricing.supplierSettings.unsaved')}
            </span>
          ) : null}
          <Button onClick={save} pending={pending} disabled={!dirty || invalid}>
            {t('common.save')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface ShownPrices {
  warehouse: string | null;
  retail: string | null;
  retailBulk: string | null;
}

/** The draft's line worked out on the exact last price; the server's figures without it. */
function pricesOf(product: MarkupProduct, rule: DraftRule, asSaved: boolean): ShownPrices | null {
  if (product.lastPriceAmount != null && product.lastPriceQtyBase != null && !issueOf(rule)) {
    try {
      const prices = supplierRulePrices(
        new Decimal(product.lastPriceAmount),
        new Decimal(product.lastPriceQtyBase),
        valuesOf(rule),
      );
      return {
        warehouse: prices.warehouse.gt(0) ? prices.warehouse.toFixed(0) : null,
        retail: prices.retail?.toFixed(0) ?? (asSaved ? product.ruleRetailPrice : null),
        retailBulk: prices.retailBulk?.toFixed(0) ?? null,
      };
    } catch {
      return null;
    }
  }
  return asSaved
    ? {
        warehouse: product.ruleWarehousePrice,
        retail: product.ruleRetailPrice,
        retailBulk: product.ruleRetailBulkPrice,
      }
    : null;
}

function formulaOf(rule: DraftRule, plain: string) {
  if (issueOf(rule) === 'markup') return '';
  if (isPlain(rule)) return plain;
  const amount = new Decimal(rule.markupAmount.trim());
  const pct = new Decimal(rule.markupPct.trim());
  return [
    pct.isZero() ? null : `+${pct.toFixed()}%`,
    amount.isZero() ? null : `+${formatTugrik(amount.toFixed(0))}`,
  ]
    .filter((part) => part !== null)
    .join(' ');
}

function RoundingSelect(props: {
  id: string;
  value: PriceRounding;
  disabled: boolean;
  onChange: (value: PriceRounding) => void;
}) {
  const { t } = useTranslation();
  return (
    <NativeSelect
      id={props.id}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => {
        const next = PRICE_ROUNDINGS.find((value) => value === event.target.value);
        if (next) props.onChange(next);
      }}
    >
      {PRICE_ROUNDINGS.map((value) => (
        <option key={value} value={value}>
          {t(`pricing.roundings.${value}`)}
        </option>
      ))}
    </NativeSelect>
  );
}

function RuleCard(props: {
  rule: DraftRule;
  title: string;
  count: number;
  issue: RuleIssue | null;
  disabled: boolean;
  onChange: (change: Partial<DraftRule>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const { rule, onChange, disabled } = props;
  return (
    <section
      aria-label={props.title}
      className="@container flex min-w-0 flex-col gap-3 rounded-xl border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold" title={props.title}>
          {props.title}
        </h3>
        {isPlain(rule) ? (
          <Badge variant="outline">{t('pricing.supplierSettings.plain')}</Badge>
        ) : null}
        <Badge variant="secondary">
          {t('pricing.supplierSettings.ruleProducts', { count: props.count })}
        </Badge>
        {!disabled ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('pricing.supplierSettings.removeRule', { name: props.title })}
            onClick={props.onRemove}
          >
            <Trash2 />
          </Button>
        ) : null}
      </div>
      <div className="grid gap-3 @2xl:grid-cols-2">
        <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/40 p-3">
          <legend className="float-left mb-1 w-full text-[0.8125rem] font-medium">
            {t('pricing.supplierSettings.warehousePart')}
          </legend>
          <div className="grid grid-cols-2 gap-2 @sm:grid-cols-3">
            <FormField label={t('pricing.supplierSettings.pct')} htmlFor={`${ids}-pct`}>
              <Input
                id={`${ids}-pct`}
                value={rule.markupPct}
                inputMode="decimal"
                disabled={disabled}
                onChange={(event) => onChange({ markupPct: event.target.value })}
              />
            </FormField>
            <FormField label={t('pricing.supplierSettings.amount')} htmlFor={`${ids}-amount`}>
              <MoneyInput
                id={`${ids}-amount`}
                value={rule.markupAmount}
                disabled={disabled}
                onValueChange={(value) => onChange({ markupAmount: value })}
              />
            </FormField>
            <FormField label={t('pricing.settings.rounding')} htmlFor={`${ids}-rounding`}>
              <RoundingSelect
                id={`${ids}-rounding`}
                value={rule.rounding}
                disabled={disabled}
                onChange={(value) => onChange({ rounding: value })}
              />
            </FormField>
          </div>
        </fieldset>
        <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/40 p-3">
          <legend className="float-left mb-1 w-full text-[0.8125rem] font-medium">
            {t('pricing.supplierSettings.retailPart')}
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={rule.retailOn}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ retailOn: checked === true })}
            />
            {t('pricing.supplierSettings.retailOn')}
          </label>
          {rule.retailOn ? (
            <>
              <div className="grid grid-cols-2 gap-2 @sm:grid-cols-3">
                <FormField label={t('pricing.supplierSettings.pct')} htmlFor={`${ids}-rpct`}>
                  <Input
                    id={`${ids}-rpct`}
                    value={rule.retailPct}
                    inputMode="decimal"
                    disabled={disabled}
                    onChange={(event) => onChange({ retailPct: event.target.value })}
                  />
                </FormField>
                <FormField label={t('pricing.supplierSettings.amount')} htmlFor={`${ids}-ramount`}>
                  <MoneyInput
                    id={`${ids}-ramount`}
                    value={rule.retailAmount}
                    disabled={disabled}
                    onValueChange={(value) => onChange({ retailAmount: value })}
                  />
                </FormField>
                <FormField label={t('pricing.settings.rounding')} htmlFor={`${ids}-rrounding`}>
                  <RoundingSelect
                    id={`${ids}-rrounding`}
                    value={rule.retailRounding}
                    disabled={disabled}
                    onChange={(value) => onChange({ retailRounding: value })}
                  />
                </FormField>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={rule.bulkOn}
                  disabled={disabled}
                  onCheckedChange={(checked) => onChange({ bulkOn: checked === true })}
                />
                {t('pricing.supplierSettings.bulkOn')}
              </label>
              {rule.bulkOn ? (
                <div className="grid grid-cols-2 gap-2">
                  <FormField label={t('pricing.supplierSettings.bulkMinQty')} htmlFor={`${ids}-bq`}>
                    <Input
                      id={`${ids}-bq`}
                      value={rule.bulkMinQty}
                      inputMode="decimal"
                      disabled={disabled}
                      onChange={(event) => onChange({ bulkMinQty: event.target.value })}
                    />
                  </FormField>
                  <FormField label={t('pricing.supplierSettings.bulkPct')} htmlFor={`${ids}-bp`}>
                    <Input
                      id={`${ids}-bp`}
                      value={rule.bulkPct}
                      inputMode="decimal"
                      disabled={disabled}
                      onChange={(event) => onChange({ bulkPct: event.target.value })}
                    />
                  </FormField>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('pricing.supplierSettings.retailOffHint')}
            </p>
          )}
        </fieldset>
      </div>
      {props.issue ? (
        <p role="alert" className="text-sm text-destructive">
          {t(`pricing.supplierSettings.issues.${props.issue}`)}
        </p>
      ) : null}
    </section>
  );
}
