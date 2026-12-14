import { CONVERSION_LIMITS, CONVERSION_STATUSES } from '@tugeel/shared/pos';
import { STOCK_OUT_DAYS } from '@tugeel/shared/sales';
import { Repeat, Settings2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { FormRow } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ProductSearch } from '@/features/inventory/shared';
import type { PickedCustomer } from '@/features/partners/customer-picker';
import { CustomerSelect } from '@/features/partners/party-select';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type ConversionSettings,
  type ConversionStatus,
  useConversionMutations,
  useConversions,
  useConversionSettings,
} from './conversions-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

const isStatus = (value: string | null): value is ConversionStatus =>
  CONVERSION_STATUSES.some((entry) => entry === value);

const STATUS_BADGE: Record<ConversionStatus, 'default' | 'success' | 'outline'> = {
  OPEN: 'default',
  POSTED: 'success',
  CANCELLED: 'outline',
};

export function ConversionStatusBadge({ status }: { status: ConversionStatus }) {
  const { t } = useTranslation();
  return <Badge variant={STATUS_BADGE[status]}>{t(`pos.conversions.statuses.${status}`)}</Badge>;
}

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'id', kind: 'code', width: 5 },
  { key: 'createdAt', kind: 'datetime', width: 11 },
  { key: 'warehouse', kind: 'text', weight: 2, min: 9 },
  { key: 'order', kind: 'code', width: 10 },
  { key: 'stage', kind: 'text', weight: 2, min: 10, drop: 2 },
  { key: 'createdBy', kind: 'text', weight: 2, min: 9, drop: 1 },
  { key: 'progress', kind: 'count', width: 6 },
  { key: 'status', kind: 'status', width: 9 },
  { key: 'spacer', kind: 'spacer' },
  { key: 'chevron', kind: 'chevron' },
];

/**
 * «Хөрвүүлэлт» (ADR-0309): the hall's orders to the warehouse, each with what its goods were
 * turned into. «Шинэ захиалга» (`?new=1`) sends an order onto the board's hall pipeline; a row
 * opens the order's conversion page.
 */
export function PosConversionsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const setParam = useSetParam();
  const statusParam = params.get('status');
  const status = statusParam === 'ALL' ? undefined : isStatus(statusParam) ? statusParam : 'OPEN';
  const list = useConversions(status ? { status } : {});
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const mayConfigure = useHasPermission('pos.manage');
  const [configuring, setConfiguring] = useState(false);

  return (
    <div>
      <PageHeader
        title={t('pos.conversions.title')}
        description={t('pos.conversions.description')}
        actions={
          <>
            {mayConfigure ? (
              <Button variant="outline" onClick={() => setConfiguring(true)}>
                <Settings2 />
                {t('pos.conversions.settings.open')}
              </Button>
            ) : null}
            <Button onClick={() => setParam('new', '1')}>{t('pos.conversions.new')}</Button>
          </>
        }
      />
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('pos.conversions.fields.status')}
          value={statusParam === 'ALL' ? 'ALL' : (status ?? 'OPEN')}
          onChange={(event) => setParam('status', event.target.value)}
        >
          {CONVERSION_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`pos.conversions.statuses.${value}`)}
            </option>
          ))}
          <option value="ALL">{t('pos.conversions.allStatuses')}</option>
        </NativeSelect>
      </FilterBar>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.conversions.fields.id')}</TableHead>
              <TableHead>{t('pos.conversions.fields.createdAt')}</TableHead>
              <TableHead>{t('pos.conversions.fields.warehouse')}</TableHead>
              <TableHead>{t('pos.conversions.fields.order')}</TableHead>
              <TableHead>{t('pos.conversions.fields.stage')}</TableHead>
              <TableHead>{t('pos.conversions.fields.createdBy')}</TableHead>
              <TableHead className="text-right">{t('pos.conversions.fields.progress')}</TableHead>
              <TableHead>{t('pos.conversions.fields.status')}</TableHead>
              <SpacerHead />
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={10} /> : null}
            {rows.map((row) => {
              const href = `/pos/conversions/${row.id}`;
              return (
                <LinkRow key={row.id} to={href}>
                  <TableCell className="font-mono">
                    <Link to={href} className="font-medium underline-offset-4 hover:underline">
                      #{row.id}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatUbDateTime(Date.parse(row.createdAt))}
                  </TableCell>
                  <TruncateCell text={row.warehouseName}>{row.warehouseName}</TruncateCell>
                  <TableCell className="font-mono">{row.orderNumber ?? ''}</TableCell>
                  <TruncateCell text={row.stageName ?? ''}>{row.stageName ?? ''}</TruncateCell>
                  <TruncateCell text={row.createdByName ?? ''}>
                    {row.createdByName ?? ''}
                  </TruncateCell>
                  <TableCell className="text-right font-mono">
                    {t('pos.conversions.progress', {
                      done: formatCount(row.convertedCount),
                      total: formatCount(row.productCount),
                    })}
                  </TableCell>
                  <TableCell>
                    <ConversionStatusBadge status={row.status} />
                  </TableCell>
                  <SpacerCell />
                </LinkRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!list.isPending && rows.length === 0 ? (
          <EmptyState
            icon={Repeat}
            title={t('pos.conversions.empty')}
            action={
              <p className="text-sm text-muted-foreground">{t('pos.conversions.emptyHint')}</p>
            }
            {...(statusParam
              ? { onClearFilters: () => setParams(new URLSearchParams(), { replace: true }) }
              : {})}
          />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
      {params.get('new') === '1' ? <NewOrderDialog onClose={() => setParam('new', null)} /> : null}
      {configuring ? <SettingsDialog onClose={() => setConfiguring(false)} /> : null}
    </div>
  );
}

interface DraftLine {
  productUnitId: number;
  sku: string;
  name: string;
  unitName: string;
  qty: string;
}

/**
 * «Шинэ захиалга»: the hall, the goods and their quantities; «Захиалга илгээх» puts the order on
 * the board's hall pipeline in the sender's name and opens its conversion page.
 */
function NewOrderDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const settings = useConversionSettings();
  const mutations = useConversionMutations();
  const action = useAction();
  const locations = settings.data?.locations ?? [];
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const chosen = warehouseId ?? locations[0]?.warehouseId ?? null;
  const location = locations.find((entry) => entry.warehouseId === chosen);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [key] = useState(randomUuid);
  const bad = lines.some((line) => !QTY.test(line.qty) || /^0+(\.0+)?$/.test(line.qty));

  const add = (line: Omit<DraftLine, 'qty'>) =>
    setLines((current) =>
      current.some((entry) => entry.productUnitId === line.productUnitId)
        ? current
        : current.length >= CONVERSION_LIMITS.maxLines
          ? current
          : [...current, { ...line, qty: '1' }],
    );
  const send = () =>
    void action.run(async () => {
      if (chosen === null) return;
      const created = await mutations.create.mutateAsync({
        key,
        body: {
          warehouseId: chosen,
          note: note.trim() || null,
          lines: lines.map((line) => ({ productUnitId: line.productUnitId, qty: line.qty })),
        },
      });
      toast.success(t('pos.conversions.sent', { number: created.orderNumber ?? '' }));
      void navigate(`/pos/conversions/${created.id}`);
    });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="xl" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('pos.conversions.newTitle')}</DialogTitle>
          <DialogDescription>{t('pos.conversions.newDescription')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={action.problem ?? problemFromError(settings.error)} />
        {settings.data && locations.length === 0 ? (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
            {t('pos.conversions.noLocations')}
          </p>
        ) : null}
        <div className="flex flex-col gap-4">
          <FormRow label={t('pos.conversions.fields.warehouse')} htmlFor="conversion-warehouse">
            <NativeSelect
              id="conversion-warehouse"
              value={chosen === null ? '' : String(chosen)}
              onChange={(event) => setWarehouseId(Number(event.target.value))}
            >
              {locations.map((entry) => (
                <option key={entry.warehouseId} value={entry.warehouseId}>
                  {entry.warehouseName}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          {location ? (
            <p className="text-sm text-muted-foreground">
              {t('pos.conversions.goesTo', {
                pipeline: location.pipelineName,
                stage: location.stageName,
                customer: location.customerName,
              })}
            </p>
          ) : null}
          <ProductSearch
            className="max-w-none"
            autoFocus
            onPick={(product) =>
              add({
                productUnitId: product.baseUnit.id,
                sku: product.sku,
                name: product.name,
                unitName: product.baseUnit.uomName,
              })
            }
          />
          {lines.length > 0 ? (
            <div className="max-h-[45vh] overflow-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-full">{t('pos.conversions.fields.product')}</TableHead>
                    <TableHead className="text-right">{t('pos.conversions.fields.qty')}</TableHead>
                    <TableHead>{t('pos.conversions.fields.unit')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((line, index) => (
                    <TableRow key={line.productUnitId}>
                      <TableCell className="min-w-48 whitespace-normal">
                        <span className="font-mono text-muted-foreground">{line.sku}</span>{' '}
                        {line.name}
                      </TableCell>
                      <TableCell className="text-right">
                        <Input
                          inputMode="decimal"
                          aria-label={t('pos.conversions.fields.qty')}
                          aria-invalid={!QTY.test(line.qty)}
                          className="ml-auto w-24 text-right font-mono"
                          value={line.qty}
                          onChange={(event) => {
                            const qty = event.target.value.trim();
                            setLines((current) =>
                              current.map((entry, at) =>
                                at === index ? { ...entry, qty } : entry,
                              ),
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell>{line.unitName}</TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('pos.conversions.removeLine')}
                          onClick={() =>
                            setLines((current) => current.filter((_, at) => at !== index))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('pos.conversions.addGoods')}</p>
          )}
          <Textarea
            aria-label={t('pos.conversions.fields.note')}
            placeholder={t('pos.conversions.notePlaceholder')}
            maxLength={CONVERSION_LIMITS.maxNote}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {asking ? (
            <Button onClick={send} pending={mutations.create.isPending}>
              {t('pos.conversions.sendConfirm', { count: lines.length })}
            </Button>
          ) : (
            <Button
              disabled={chosen === null || lines.length === 0 || bad}
              onClick={() => setAsking(true)}
            >
              {t('pos.conversions.send', { count: lines.length })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Тохиргоо» (pos.manage): for each supermarket warehouse, the board's transfer pipeline that brings
 * the goods into it, the stage an order lands on and the customer its card names.
 */
function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const settings = useConversionSettings();
  const mutations = useConversionMutations();
  const action = useAction();
  // «Одоо шалгах» (ADR-0330): what the hourly check does, now; the result in one toast per hall.
  const runNow = () =>
    void action.run(async () => {
      const results = await mutations.runHallMin.mutateAsync(randomUuid());
      const nameOf = (id: number) =>
        settings.data?.warehouses.find((warehouse) => warehouse.id === id)?.name ?? String(id);
      if (results.length === 0) toast.success(t('pos.conversions.settings.runNone'));
      for (const result of results) {
        const location = settings.data?.locations.find(
          (entry) => entry.warehouseId === result.warehouseId,
        );
        const linesOf = (reason: 'HALL_MIN' | 'HALL_STOCK_OUT') =>
          result.orders
            .filter((order) => order.reason === reason)
            .reduce((sum, order) => sum + order.lines, 0);
        const texts: string[] = [];
        if (location?.autoMin ?? true)
          texts.push(
            t('pos.conversions.settings.runResult', {
              name: nameOf(result.warehouseId),
              low: formatCount(result.low),
              lines: formatCount(linesOf('HALL_MIN')),
              ordered: formatCount(result.alreadyOrdered),
              noStock: formatCount(result.nothingFree),
            }),
          );
        // ADR-0361: what sold and ran out, when the hall orders it.
        if (location?.autoStockOut)
          texts.push(
            t('pos.conversions.settings.runStockOutResult', {
              name: nameOf(result.warehouseId),
              soldOut: formatCount(result.soldOut),
              lines: formatCount(linesOf('HALL_STOCK_OUT')),
              ordered: formatCount(result.soldOutAlreadyOrdered),
              noStock: formatCount(result.soldOutNothingFree),
            }),
          );
        const text = texts.join(' ');
        if (result.error)
          toast.warning(`${text} ${t(`errors.${result.error}`, { defaultValue: result.error })}`);
        else toast.success(text);
      }
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('pos.conversions.settings.title')}</DialogTitle>
          <DialogDescription>{t('pos.conversions.settings.description')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={action.problem ?? problemFromError(settings.error)} />
        {settings.data ? (
          <div className="flex flex-col gap-5">
            {settings.data.warehouses.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('pos.conversions.settings.none')}</p>
            ) : null}
            {settings.data.warehouses.map((warehouse) => (
              <LocationForm key={warehouse.id} warehouse={warehouse} settings={settings.data} />
            ))}
          </div>
        ) : null}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={runNow}
            pending={mutations.runHallMin.isPending}
            title={t('pos.conversions.settings.runNowHint')}
          >
            {t('pos.conversions.settings.runNow')}
          </Button>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LocationForm(props: {
  warehouse: { id: number; name: string };
  settings: ConversionSettings;
}) {
  const { t } = useTranslation();
  const mutations = useConversionMutations();
  const action = useAction();
  const saved = props.settings.locations.find((entry) => entry.warehouseId === props.warehouse.id);
  const pipelines = props.settings.pipelines.filter(
    (pipeline) => pipeline.warehouseId === props.warehouse.id,
  );
  const [pipelineId, setPipelineId] = useState<number | null>(
    saved?.pipelineId ?? pipelines[0]?.id ?? null,
  );
  const pipeline = pipelines.find((entry) => entry.id === pipelineId);
  const [stageId, setStageId] = useState<number | null>(saved?.stageId ?? null);
  const stage =
    pipeline?.stages.find((entry) => entry.id === stageId) ??
    pipeline?.stages.find((entry) => entry.action === 'CONFIRM') ??
    pipeline?.stages[0];
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    saved ? { id: saved.customerId, code: '', name: saved.customerName } : null,
  );
  // ADR-0330: on unless the admin switched the hall off; a product orders only with a minimum.
  const [autoMin, setAutoMin] = useState<boolean>(saved?.autoMin ?? true);
  // ADR-0361: off unless the admin switches it on; «sold here» within the last 30 days unless set.
  const [autoStockOut, setAutoStockOut] = useState<boolean>(saved?.autoStockOut ?? false);
  const [stockOutDays, setStockOutDays] = useState<string>(
    String(saved?.stockOutDays ?? STOCK_OUT_DAYS.default),
  );
  const days = Number(stockOutDays);
  const daysValid =
    /^\d+$/.test(stockOutDays) && days >= STOCK_OUT_DAYS.min && days <= STOCK_OUT_DAYS.max;
  const save = () =>
    void action.run(async () => {
      if (!pipeline || !stage || !customer || !daysValid) return;
      await mutations.setLocation.mutateAsync({
        warehouseId: props.warehouse.id,
        body: {
          pipelineId: pipeline.id,
          stageId: stage.id,
          customerId: customer.id,
          autoMin,
          autoStockOut,
          stockOutDays: days,
        },
      });
      toast.success(t('pos.conversions.settings.saved', { name: props.warehouse.name }));
    });
  const idBase = `conversion-location-${props.warehouse.id}`;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h3 className="font-medium">{props.warehouse.name}</h3>
      <ProblemAlert problem={action.problem} />
      {pipelines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('pos.conversions.settings.noPipeline')}</p>
      ) : (
        <>
          <FormRow label={t('pos.conversions.settings.pipeline')} htmlFor={`${idBase}-pipeline`}>
            <NativeSelect
              id={`${idBase}-pipeline`}
              value={pipeline ? String(pipeline.id) : ''}
              onChange={(event) => {
                setPipelineId(Number(event.target.value));
                setStageId(null);
              }}
            >
              {pipelines.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label={t('pos.conversions.settings.stage')} htmlFor={`${idBase}-stage`}>
            <NativeSelect
              id={`${idBase}-stage`}
              value={stage ? String(stage.id) : ''}
              onChange={(event) => setStageId(Number(event.target.value))}
            >
              {(pipeline?.stages ?? []).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label={t('pos.conversions.settings.customer')} htmlFor={`${idBase}-customer`}>
            <CustomerSelect id={`${idBase}-customer`} value={customer} onChange={setCustomer} />
          </FormRow>
          <FormRow label={t('pos.conversions.settings.autoMin')} htmlFor={`${idBase}-auto-min`}>
            <div className="flex min-h-10 items-center gap-2.5">
              <Switch id={`${idBase}-auto-min`} checked={autoMin} onCheckedChange={setAutoMin} />
              <span className="text-sm text-muted-foreground">
                {t('pos.conversions.settings.autoMinHint')}
              </span>
            </div>
          </FormRow>
          <FormRow
            label={t('pos.conversions.settings.autoStockOut')}
            htmlFor={`${idBase}-auto-stock-out`}
          >
            <div className="flex min-h-10 items-center gap-2.5">
              <Switch
                id={`${idBase}-auto-stock-out`}
                checked={autoStockOut}
                onCheckedChange={setAutoStockOut}
              />
              <span className="text-sm text-muted-foreground">
                {t('pos.conversions.settings.autoStockOutHint')}
              </span>
            </div>
          </FormRow>
          {autoStockOut ? (
            <FormRow
              label={t('pos.conversions.settings.stockOutDays')}
              htmlFor={`${idBase}-stock-out-days`}
            >
              <div className="flex min-h-10 items-center gap-2.5">
                <Input
                  id={`${idBase}-stock-out-days`}
                  inputMode="numeric"
                  aria-invalid={!daysValid}
                  className="w-24 text-right font-mono"
                  value={stockOutDays}
                  onChange={(event) => setStockOutDays(event.target.value.trim())}
                />
                <span className="text-sm text-muted-foreground">
                  {t('pos.conversions.settings.stockOutDaysHint')}
                </span>
              </div>
            </FormRow>
          ) : null}
          <div>
            <Button
              onClick={save}
              disabled={!pipeline || !stage || !customer || !daysValid}
              pending={mutations.setLocation.isPending}
            >
              {t('common.save')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
