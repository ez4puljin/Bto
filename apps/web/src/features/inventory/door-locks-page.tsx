import { DoorOpen, KeyRound, Pencil } from 'lucide-react';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  LoadMore,
  RowAction,
  RowActions,
  SkeletonRows,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useWarehouses } from '@/features/identity/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useSearchParams } from 'react-router';
import {
  type DoorDevice,
  type DoorDeviceWithToken,
  useDoorDevices,
  useDoorLog,
  useDoorMutations,
} from './door-locks-api';

// «Агуулах → Хаалганы цоож» (ADR-0381): the warehouses' door locks, their tokens (shown once) and
// every attempt to open a door, let in or refused.

const DEVICE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'name', kind: 'text', weight: 2 },
  { key: 'warehouse', kind: 'text', weight: 2 },
  { key: 'token', kind: 'code' },
  { key: 'valid', kind: 'count', width: 8 },
  { key: 'open', kind: 'count', width: 6 },
  { key: 'seen', kind: 'datetime' },
  { key: 'status', kind: 'status', width: 8 },
  { key: 'actions', kind: 'actions', width: 5 },
];

const LOG_COLUMNS: readonly ColumnSpec[] = [
  { key: 'time', kind: 'datetime' },
  { key: 'device', kind: 'text', weight: 1 },
  { key: 'code', kind: 'code' },
  { key: 'doc', kind: 'text', weight: 1, drop: 1 },
  { key: 'result', kind: 'status', width: 7 },
  { key: 'reason', kind: 'text', weight: 2 },
];

export function DoorLocksPage() {
  const { t } = useTranslation();
  const devices = useDoorDevices();
  const mutations = useDoorMutations();
  const [editing, setEditing] = useState<DoorDevice | 'new' | null>(null);
  const [renewing, setRenewing] = useState<DoorDevice | null>(null);
  const [shown, setShown] = useState<DoorDeviceWithToken | null>(null);
  const renewAction = useAction();

  return (
    <div>
      <PageHeader
        title={t('doorLocks.title')}
        description={t('doorLocks.description')}
        actions={<Button onClick={() => setEditing('new')}>{t('doorLocks.add')}</Button>}
      />
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t('doorLocks.devices')}</h2>
          <ProblemAlert problem={problemFromError(devices.error)} onRetry={devices.refetch} />
          <ListCard>
            <ListTable columns={DEVICE_COLUMNS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('doorLocks.name')}</TableHead>
                  <TableHead>{t('doorLocks.warehouse')}</TableHead>
                  <TableHead>{t('doorLocks.token')}</TableHead>
                  <TableHead className="text-right">{t('doorLocks.validHours')}</TableHead>
                  <TableHead className="text-right">{t('doorLocks.openSeconds')}</TableHead>
                  <TableHead>{t('doorLocks.lastSeen')}</TableHead>
                  <TableHead>{t('inventory.status')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {devices.isPending ? <SkeletonRows columns={8} /> : null}
                {(devices.data ?? []).map((device) => (
                  <TableRow key={device.id}>
                    <TableCell className="font-medium">{device.name}</TableCell>
                    <TableCell>{device.warehouseName}</TableCell>
                    <TableCell className="font-mono text-muted-foreground">
                      {`${device.tokenHint}…`}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {t('doorLocks.hours', { n: device.validHours })}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {t('doorLocks.seconds', { n: device.openSeconds })}
                    </TableCell>
                    <TableCell className="font-mono">
                      {device.lastSeenAt
                        ? formatUbDateTime(Date.parse(device.lastSeenAt))
                        : t('doorLocks.never')}
                    </TableCell>
                    <TableCell>
                      <Badge variant={device.active ? 'success' : 'secondary'}>
                        {device.active ? t('doorLocks.active') : t('doorLocks.inactive')}
                      </Badge>
                    </TableCell>
                    <RowActions>
                      <RowAction
                        label={t('doorLocks.edit')}
                        icon={Pencil}
                        onClick={() => setEditing(device)}
                      />
                      <RowAction
                        label={t('doorLocks.renew')}
                        icon={KeyRound}
                        onClick={() => setRenewing(device)}
                      />
                    </RowActions>
                  </TableRow>
                ))}
              </TableBody>
            </ListTable>
            {devices.data?.length === 0 ? (
              <EmptyState
                icon={DoorOpen}
                title={t('doorLocks.empty')}
                action={<Button onClick={() => setEditing('new')}>{t('doorLocks.add')}</Button>}
              />
            ) : null}
          </ListCard>
        </section>
        <DoorLog devices={devices.data ?? []} />
      </div>
      {editing !== null ? (
        <DeviceDialog
          device={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onMade={(made) => {
            setEditing(null);
            setShown(made);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={renewing !== null}
        title={t('doorLocks.renewTitle')}
        description={t('doorLocks.renewDescription')}
        confirmLabel={t('doorLocks.renew')}
        pending={mutations.renew.isPending}
        problem={renewAction.problem}
        onConfirm={() => {
          const device = renewing;
          if (!device) return;
          void renewAction.run(async () => {
            const made = await mutations.renew.mutateAsync(device.id);
            setRenewing(null);
            setShown(made);
          });
        }}
        onClose={() => {
          renewAction.clear();
          setRenewing(null);
        }}
      />
      <TokenDialog made={shown} onClose={() => setShown(null)} />
    </div>
  );
}

function DoorLog({ devices }: { devices: readonly DoorDevice[] }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const deviceParam = Number.parseInt(params.get('door') ?? '', 10);
  const deviceId = deviceParam > 0 ? deviceParam : undefined;
  const result = params.get('result');
  const ok = result === 'ok' ? true : result === 'no' ? false : undefined;
  const log = useDoorLog(deviceId, ok);
  const rows = log.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('doorLocks.log')}</h2>
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('doorLocks.device')}
          value={deviceId ?? ''}
          onChange={(event) => setParam('door', event.target.value)}
        >
          <option value="">{t('doorLocks.allDevices')}</option>
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          variant="filter"
          aria-label={t('doorLocks.result')}
          value={result ?? ''}
          onChange={(event) => setParam('result', event.target.value)}
        >
          <option value="">{t('doorLocks.allResults')}</option>
          <option value="ok">{t('doorLocks.opened')}</option>
          <option value="no">{t('doorLocks.refused')}</option>
        </NativeSelect>
      </FilterBar>
      <ProblemAlert problem={problemFromError(log.error)} onRetry={log.refetch} />
      <ListCard scroll>
        <ListTable columns={LOG_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('doorLocks.time')}</TableHead>
              <TableHead>{t('doorLocks.device')}</TableHead>
              <TableHead>{t('doorLocks.code')}</TableHead>
              <TableHead>{t('doorLocks.document')}</TableHead>
              <TableHead>{t('doorLocks.result')}</TableHead>
              <TableHead>{t('doorLocks.reasonTitle')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {log.isPending ? <SkeletonRows columns={6} /> : null}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-mono">
                  {formatUbDateTime(Date.parse(row.createdAt))}
                </TableCell>
                <TableCell>{row.deviceName ?? t('doorLocks.unknownDevice')}</TableCell>
                <TableCell className="font-mono">{row.code || t('common.none')}</TableCell>
                <TableCell className="whitespace-normal">
                  {row.docKind ? (
                    <span className="text-muted-foreground">
                      {t(`doorLocks.docKinds.${row.docKind}`)}{' '}
                    </span>
                  ) : null}
                  <span className="font-mono">{row.docNumber ?? ''}</span>
                </TableCell>
                <TableCell>
                  <Badge variant={row.ok ? 'success' : 'destructive'}>
                    {row.ok ? t('doorLocks.opened') : t('doorLocks.refused')}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-normal text-sm">
                  {reasonLabel(t, row.reason)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!log.isPending && rows.length === 0 ? (
          <EmptyState icon={DoorOpen} title={t('doorLocks.logEmpty')} />
        ) : null}
        <LoadMore query={log} />
      </ListCard>
    </section>
  );
}

const REASONS = [
  'TOKEN_INVALID',
  'DEVICE_INACTIVE',
  'CODE_EMPTY',
  'NOT_FOUND',
  'NOT_CONFIRMED',
  'CANCELLED',
  'OTHER_WAREHOUSE',
  'EXPIRED',
  'USED',
] as const;

function reasonLabel(t: TFunction, reason: string | null): string {
  switch (reasonOf(reason)) {
    case 'TOKEN_INVALID':
      return t('doorLocks.reasons.TOKEN_INVALID');
    case 'DEVICE_INACTIVE':
      return t('doorLocks.reasons.DEVICE_INACTIVE');
    case 'CODE_EMPTY':
      return t('doorLocks.reasons.CODE_EMPTY');
    case 'NOT_FOUND':
      return t('doorLocks.reasons.NOT_FOUND');
    case 'NOT_CONFIRMED':
      return t('doorLocks.reasons.NOT_CONFIRMED');
    case 'CANCELLED':
      return t('doorLocks.reasons.CANCELLED');
    case 'OTHER_WAREHOUSE':
      return t('doorLocks.reasons.OTHER_WAREHOUSE');
    case 'EXPIRED':
      return t('doorLocks.reasons.EXPIRED');
    case 'USED':
      return t('doorLocks.reasons.USED');
    case undefined:
      return reason ?? '';
  }
}

function reasonOf(reason: string | null) {
  return REASONS.find((value) => value === reason);
}

function DeviceDialog({
  device,
  onClose,
  onMade,
}: {
  device: DoorDevice | null;
  onClose: () => void;
  onMade: (made: DoorDeviceWithToken) => void;
}) {
  const { t } = useTranslation();
  const warehouses = useWarehouses();
  const mutations = useDoorMutations();
  const action = useAction();
  const [name, setName] = useState(device?.name ?? '');
  const [warehouseId, setWarehouseId] = useState(device ? String(device.warehouseId) : '');
  const [validHours, setValidHours] = useState(String(device?.validHours ?? 24));
  const [openSeconds, setOpenSeconds] = useState(String(device?.openSeconds ?? 5));
  const [active, setActive] = useState(device?.active ?? true);
  const pending = mutations.create.isPending || mutations.update.isPending;
  const save = () => {
    const body = {
      name: name.trim(),
      warehouseId: Number.parseInt(warehouseId, 10),
      validHours: Number.parseInt(validHours, 10),
      openSeconds: Number.parseInt(openSeconds, 10),
      active,
    };
    void action.run(async () => {
      if (device) {
        await mutations.update.mutateAsync({ id: device.id, body });
        toast.success(t('doorLocks.saved'));
        onClose();
      } else {
        onMade(await mutations.create.mutateAsync(body));
      }
    });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{device ? device.name : t('doorLocks.add')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <ProblemAlert problem={action.problem} />
          <FormField label={t('doorLocks.name')} htmlFor="door-name">
            <Input
              id="door-name"
              value={name}
              maxLength={60}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          <FormField label={t('doorLocks.warehouse')} htmlFor="door-warehouse">
            <NativeSelect
              id="door-warehouse"
              value={warehouseId}
              required
              onChange={(event) => setWarehouseId(event.target.value)}
            >
              <option value="" />
              {(warehouses.data ?? [])
                .filter(
                  (warehouse) =>
                    warehouse.status === 'ACTIVE' || String(warehouse.id) === warehouseId,
                )
                .map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.name}
                  </option>
                ))}
            </NativeSelect>
          </FormField>
          <div className="grid grid-cols-2 gap-4">
            <FormField
              label={t('doorLocks.validHours')}
              htmlFor="door-valid"
              hint={t('doorLocks.validHoursHint')}
            >
              <Input
                id="door-valid"
                type="number"
                inputMode="numeric"
                min={1}
                max={720}
                required
                value={validHours}
                onChange={(event) => setValidHours(event.target.value)}
              />
            </FormField>
            <FormField label={t('doorLocks.openSeconds')} htmlFor="door-open">
              <Input
                id="door-open"
                type="number"
                inputMode="numeric"
                min={1}
                max={60}
                required
                value={openSeconds}
                onChange={(event) => setOpenSeconds(event.target.value)}
              />
            </FormField>
          </div>
          {device ? (
            <div className="flex items-center gap-2">
              <Checkbox
                id="door-active"
                checked={active}
                onCheckedChange={(value) => setActive(value === true)}
              />
              <Label htmlFor="door-active">{t('doorLocks.active')}</Label>
            </div>
          ) : null}
          <DialogFooter closeLabel={t('common.cancel')}>
            <Button type="submit" pending={pending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The token, shown once, with the address the device calls. */
function TokenDialog({ made, onClose }: { made: DoorDeviceWithToken | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/api/door/verify?code=`;
  const copy = async () => {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.token);
      setCopied(true);
    } catch {
      // Clipboard refused: the token stays on screen and selectable.
    }
  };
  return (
    <Dialog
      open={made !== null}
      onOpenChange={(open) => {
        if (open) return;
        setCopied(false);
        onClose();
      }}
    >
      <DialogContent size="lg" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('doorLocks.tokenTitle')}</DialogTitle>
          <DialogDescription>
            {t('doorLocks.tokenDescription', { name: made?.device.name ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <p className="rounded-md bg-muted p-3 text-center font-mono text-base break-all select-all">
          {made?.token}
        </p>
        <p className="text-sm text-muted-foreground">{t('doorLocks.tokenUrl')}</p>
        <p className="font-mono text-sm break-all select-all">{url}</p>
        <DialogFooter closeLabel={t('common.close')}>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? t('common.copied') : t('common.copy')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
