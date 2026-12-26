import { type FormEvent, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckboxGroup } from '@/components/checkbox-group';
import { DialogFormFooter, FormField } from '@/components/form';
import { SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { RoleName } from '@/components/role-name';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TableCell, TableHead } from '@/components/ui/table';
import { type PickedSupplier, SupplierPicker } from '@/features/partners/supplier-picker';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type Ticks, useNoteLabel } from './receiving-notes';
import {
  type StoreReceivingBatchDetail,
  type StoreReceivingBatchSummary,
  type StoreReceivingDetail,
  type StoreReceivingHalls,
  useStoreReceivingBatch,
  useStoreReceivingBatches,
  useStoreReceivingBatchMutations,
  useStoreReceivingContext,
  useStoreReceivingHalls,
  useStoreReceivingMutations,
} from './receivings-api';

const tidy = (value: string): string | null => (value.trim() === '' ? null : value.trim());

/** The whole cell ticks, so a finger beside the box does not open the row. */
function TickBox(props: {
  label: string;
  checked: boolean | 'indeterminate';
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center justify-center px-3 touch:min-h-11">
      <Checkbox
        aria-label={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(on) => props.onChange(on === true)}
      />
    </label>
  );
}

export function TickHead(props: { label: string; ticks: Ticks; disabled?: boolean }) {
  const { ticks } = props;
  return (
    <TableHead className="w-10 p-0">
      <TickBox
        label={props.label}
        checked={ticks.all ? true : ticks.ids.length > 0 ? 'indeterminate' : false}
        disabled={props.disabled}
        onChange={ticks.toggleAll}
      />
    </TableHead>
  );
}

export function TickCell(props: {
  label: string;
  id: number;
  ticks: Ticks;
  /** Nothing to tick in this row (a matched note): the cell stays empty. */
  tickable?: boolean;
}) {
  return (
    <TableCell className="w-10 p-0">
      {props.tickable === false ? null : (
        <TickBox
          label={props.label}
          checked={props.ticks.has(props.id)}
          onChange={(on) => props.ticks.toggle(props.id, on)}
        />
      )}
    </TableCell>
  );
}

/** The other open days, those of the same date first: where goods received in the wrong one go. */
function useOtherDays(batchId: number, businessDate: string | undefined) {
  const list = useStoreReceivingBatches({ status: 'OPEN' });
  const days = (list.data?.pages.flatMap((page) => page.data) ?? []).filter(
    (day) => day.id !== batchId,
  );
  const same = (day: StoreReceivingBatchSummary) => (day.businessDate === businessDate ? 0 : 1);
  return { list, days: [...days].sort((a, b) => same(a) - same(b)) };
}

function DaySelect(props: {
  id: string;
  days: readonly StoreReceivingBatchSummary[];
  value: number | null;
  onChange: (id: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <NativeSelect
      id={props.id}
      value={props.value ?? ''}
      onChange={(event) => props.onChange(Number.parseInt(event.target.value, 10))}
    >
      {props.days.map((day) => (
        <option key={day.id} value={day.id}>
          {day.note
            ? t('pos.receivingDays.move.dayOptionNote', {
                date: day.businessDate,
                place: day.warehouseName,
                note: day.note,
              })
            : t('pos.receivingDays.move.dayOption', {
                date: day.businessDate,
                place: day.warehouseName,
              })}
        </option>
      ))}
    </NativeSelect>
  );
}

function DocNoField(props: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <FormField label={t('pos.receivingDays.notes.docNo')} htmlFor={props.id}>
      <Input
        id={props.id}
        value={props.value}
        maxLength={50}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </FormField>
  );
}

function FormDialog(props: {
  title: string;
  hint?: string;
  submitLabel: string;
  pending: boolean;
  disabled?: boolean;
  problem: Parameters<typeof ProblemAlert>[0]['problem'];
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onSubmit();
  };
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
        </DialogHeader>
        {props.hint ? <p className="text-sm text-muted-foreground">{props.hint}</p> : null}
        <ProblemAlert problem={props.problem} />
        {props.children}
        <DialogFormFooter
          pending={props.pending}
          disabled={props.disabled ?? false}
          submitLabel={props.submitLabel}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}

const WHERE = ['toNote', 'toSupplier', 'toDay'] as const;

/**
 * Where the ticked goods of one note go (owner 2026-12-26, ADR-0403): another note of the supplier,
 * another supplier, or another open day.
 */
export function MoveLinesDialog(props: {
  detail: StoreReceivingDetail;
  batchId: number;
  lineIds: readonly number[];
  onClose: (moved: boolean) => void;
}) {
  const { detail, batchId, lineIds } = props;
  const { t } = useTranslation();
  const noteLabel = useNoteLabel();
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const day = useStoreReceivingBatch(batchId);
  const { days } = useOtherDays(batchId, day.data?.businessDate);
  const [key] = useState(() => randomUuid());
  const unassigned = detail.supplierId === null;
  const [where, setWhere] = useState<(typeof WHERE)[number]>(unassigned ? 'toSupplier' : 'toNote');
  const [noteId, setNoteId] = useState<number | 'new' | null>(null);
  const [docNo, setDocNo] = useState('');
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [dayId, setDayId] = useState<number | null>(null);
  const open = (day.data?.suppliers ?? []).filter(
    (note) => note.status === 'OPEN' && note.receivingId !== detail.id,
  );
  const siblings = open.filter((note) => note.supplierId === detail.supplierId);
  const note = noteId ?? siblings[0]?.receivingId ?? 'new';
  const targetDay = dayId ?? days[0]?.id ?? null;
  const ready =
    where === 'toNote' ? true : where === 'toSupplier' ? supplier !== null : targetDay !== null;

  const target = () => {
    if (where === 'toNote') {
      return note === 'new' ? { supplierDocNo: tidy(docNo) } : { toReceivingId: note };
    }
    if (where === 'toDay')
      return { toBatchId: targetDay ?? 0, supplierDocNo: detail.supplierDocNo };
    // A supplier already in the day takes the goods on its open note.
    const theirs = open.find((row) => row.supplierId === supplier?.id);
    return theirs ? { toReceivingId: theirs.receivingId } : { supplierId: supplier?.id ?? 0 };
  };
  const submit = () =>
    void action.run(async () => {
      await mutations.moveLines.mutateAsync({
        id: batchId,
        key,
        lineIds: [...lineIds],
        ...target(),
      });
      toast.success(t('pos.receivingDays.move.moved', { count: lineIds.length }));
      props.onClose(true);
    });

  return (
    <FormDialog
      title={t('pos.receivingDays.move.title', { count: lineIds.length })}
      submitLabel={t('pos.receivingDays.move.open')}
      pending={mutations.moveLines.isPending}
      disabled={!ready}
      problem={action.problem}
      onSubmit={submit}
      onClose={() => props.onClose(false)}
    >
      <SegmentedControl
        size="field"
        name={t('pos.receivingDays.move.where')}
        options={unassigned ? (['toSupplier'] as const) : WHERE}
        value={where}
        label={(value) => t(`pos.receivingDays.move.${value}`)}
        onChange={setWhere}
      />
      <div className="flex min-h-40 flex-col gap-4">
        {where === 'toNote' ? (
          <>
            <FormField label={t('pos.receivingDays.move.note')} htmlFor="move-note">
              <NativeSelect
                id="move-note"
                value={note}
                onChange={(event) =>
                  setNoteId(
                    event.target.value === 'new' ? 'new' : Number.parseInt(event.target.value, 10),
                  )
                }
              >
                {siblings.map((row) => (
                  <option key={row.receivingId} value={row.receivingId}>
                    {noteLabel(row) || row.supplierName}
                  </option>
                ))}
                <option value="new">{t('pos.receivingDays.move.newNote')}</option>
              </NativeSelect>
            </FormField>
            {note === 'new' ? (
              <DocNoField id="move-doc-no" value={docNo} onChange={setDocNo} />
            ) : null}
          </>
        ) : where === 'toSupplier' ? (
          <FormField label={t('pos.receivingDays.moveSupplier')} htmlFor="move-lines-supplier">
            <SupplierPicker id="move-lines-supplier" value={supplier} onChange={setSupplier} />
          </FormField>
        ) : days.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('pos.receivingDays.move.noDays')}</p>
        ) : (
          <>
            <FormField label={t('pos.receivingDays.move.day')} htmlFor="move-day">
              <DaySelect id="move-day" days={days} value={targetDay} onChange={setDayId} />
            </FormField>
            <p className="text-sm text-muted-foreground">{t('pos.receivingDays.move.dayHint')}</p>
          </>
        )}
      </div>
    </FormDialog>
  );
}

/** Moves whole suppliers of a day to another open day, or to one opened for them (ADR-0403). */
export function MoveNotesDialog(props: {
  day: StoreReceivingBatchDetail;
  receivingIds: readonly number[];
  onClose: (movedTo: number | null) => void;
}) {
  const { day, receivingIds } = props;
  const { t } = useTranslation();
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const context = useStoreReceivingContext();
  const stores = context.data?.storeWarehouses ?? [];
  const { list, days } = useOtherDays(day.id, day.businessDate);
  const [key] = useState(() => randomUuid());
  const [picked, setPicked] = useState<'existing' | 'newDay' | null>(null);
  const [dayId, setDayId] = useState<number | null>(null);
  const [storeId, setStoreId] = useState<number | null>(null);
  const [date, setDate] = useState(day.businessDate);
  const mode = picked ?? (list.isPending || days.length > 0 ? 'existing' : 'newDay');
  const targetDay = dayId ?? days[0]?.id ?? null;
  // Goods are moved because they came in at the wrong place: another place is offered first.
  const store =
    storeId ?? stores.find((row) => row.id !== day.warehouseId)?.id ?? stores[0]?.id ?? null;
  const submit = () =>
    void action.run(async () => {
      const moved = await mutations.moveNotes.mutateAsync({
        id: day.id,
        key,
        receivingIds: [...receivingIds],
        ...(mode === 'existing'
          ? { toBatchId: targetDay ?? 0 }
          : { newBatch: { warehouseId: store ?? 0, businessDate: date } }),
      });
      toast.success(t('pos.receivingDays.moveNotes.done', { count: receivingIds.length }));
      props.onClose(moved.batchId);
    });
  return (
    <FormDialog
      title={t('pos.receivingDays.moveNotes.title', { count: receivingIds.length })}
      hint={t('pos.receivingDays.moveNotes.hint')}
      submitLabel={t('pos.receivingDays.move.open')}
      pending={mutations.moveNotes.isPending}
      disabled={mode === 'existing' ? targetDay === null : store === null || date === ''}
      problem={action.problem}
      onSubmit={submit}
      onClose={() => props.onClose(null)}
    >
      <SegmentedControl
        size="field"
        name={t('pos.receivingDays.moveNotes.target')}
        options={['existing', 'newDay'] as const}
        value={mode}
        label={(value) => t(`pos.receivingDays.moveNotes.${value}`)}
        onChange={setPicked}
      />
      <div className="flex min-h-40 flex-col gap-4">
        {mode === 'existing' ? (
          days.length === 0 && !list.isPending ? (
            <p className="text-sm text-muted-foreground">{t('pos.receivingDays.move.noDays')}</p>
          ) : (
            <FormField label={t('pos.receivingDays.move.day')} htmlFor="move-notes-day">
              <DaySelect id="move-notes-day" days={days} value={targetDay} onChange={setDayId} />
            </FormField>
          )
        ) : (
          <>
            <FormField label={t('pos.receivingDays.fields.place')} htmlFor="move-notes-place">
              <NativeSelect
                id="move-notes-place"
                value={store ?? ''}
                onChange={(event) => setStoreId(Number.parseInt(event.target.value, 10))}
              >
                {stores.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label={t('pos.receivingDays.fields.date')} htmlFor="move-notes-date">
              <Input
                id="move-notes-date"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </FormField>
          </>
        )}
      </div>
    </FormDialog>
  );
}

/** One more delivery note in the day: of a chosen supplier, or of the one the panel shows. */
export function NewNoteDialog(props: {
  batchId: number;
  supplier?: { id: number; name: string };
  onClose: (receivingId: number | null) => void;
}) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const [picked, setPicked] = useState<PickedSupplier | null>(null);
  const [docNo, setDocNo] = useState('');
  const supplierId = props.supplier?.id ?? picked?.id ?? null;
  const submit = () =>
    void action.run(async () => {
      if (supplierId === null) return;
      const made = await mutations.addNote.mutateAsync({
        id: props.batchId,
        supplierId,
        supplierDocNo: tidy(docNo),
      });
      toast.success(t('pos.receivingDays.notes.created'));
      props.onClose(made.receivingId);
    });
  return (
    <FormDialog
      title={t('pos.receivingDays.notes.newTitle')}
      hint={t('pos.receivingDays.notes.newHint')}
      submitLabel={t('pos.receivingDays.notes.create')}
      pending={mutations.addNote.isPending}
      disabled={supplierId === null}
      problem={action.problem}
      onSubmit={submit}
      onClose={() => props.onClose(null)}
    >
      {props.supplier ? (
        <p className="text-sm font-medium">{props.supplier.name}</p>
      ) : (
        <FormField label={t('pos.receivingDays.moveSupplier')} htmlFor="new-note-supplier">
          <SupplierPicker id="new-note-supplier" value={picked} onChange={setPicked} />
        </FormField>
      )}
      <DocNoField id="new-note-doc-no" value={docNo} onChange={setDocNo} />
    </FormDialog>
  );
}

export function DocNoDialog(props: { detail: StoreReceivingDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const [docNo, setDocNo] = useState(props.detail.supplierDocNo ?? '');
  const submit = () =>
    void action.run(async () => {
      await mutations.setDocNo.mutateAsync({ id: props.detail.id, supplierDocNo: tidy(docNo) });
      toast.success(t('pos.receivingDays.notes.docNoSaved'));
      props.onClose();
    });
  return (
    <FormDialog
      title={t('pos.receivingDays.notes.editDocNo')}
      submitLabel={t('common.save')}
      pending={mutations.setDocNo.isPending}
      problem={action.problem}
      onSubmit={submit}
      onClose={props.onClose}
    >
      <DocNoField id="edit-doc-no" value={docNo} onChange={setDocNo} />
    </FormDialog>
  );
}

/** «Байршлын эрх» (ADR-0403): the positions whose people receive at each supermarket place. */
export function HallsDialog(props: { onClose: () => void }) {
  const { t } = useTranslation();
  const halls = useStoreReceivingHalls(true);
  if (halls.data) return <HallsForm halls={halls.data} onClose={props.onClose} />;
  return (
    <DialogContent size="lg" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('pos.receivingDays.halls.title')}</DialogTitle>
      </DialogHeader>
      <ProblemAlert problem={problemFromError(halls.error)} onRetry={halls.refetch} />
    </DialogContent>
  );
}

function HallsForm(props: { halls: StoreReceivingHalls; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  // What the dialog opened with: a later read does not change the boxes under the hand.
  const [before] = useState(props.halls);
  const [chosen, setChosen] = useState(
    () => new Map(before.halls.map((hall) => [hall.warehouseId, hall.roleIds])),
  );
  const submit = () =>
    void action.run(async () => {
      for (const hall of before.halls) {
        const roleIds = chosen.get(hall.warehouseId) ?? [];
        const same =
          roleIds.length === hall.roleIds.length &&
          roleIds.every((roleId) => hall.roleIds.includes(roleId));
        if (!same) {
          await mutations.setHallRoles.mutateAsync({ warehouseId: hall.warehouseId, roleIds });
        }
      }
      toast.success(t('pos.receivingDays.halls.saved'));
      props.onClose();
    });
  return (
    <FormDialog
      title={t('pos.receivingDays.halls.title')}
      hint={t('pos.receivingDays.halls.hint')}
      submitLabel={t('common.save')}
      pending={mutations.setHallRoles.isPending}
      problem={action.problem}
      onSubmit={submit}
      onClose={props.onClose}
    >
      {before.halls.map((hall) => {
        const roleIds = chosen.get(hall.warehouseId) ?? [];
        return (
          <fieldset key={hall.warehouseId} className="rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-medium">{hall.warehouseName}</legend>
            <CheckboxGroup
              name={`hall-${hall.warehouseId}`}
              options={before.roles.map((role) => ({
                value: role.id,
                label: <RoleName role={role} />,
              }))}
              value={roleIds}
              onChange={(next) => setChosen(new Map(chosen).set(hall.warehouseId, next))}
            />
            <p
              className="mt-2 text-xs text-muted-foreground aria-hidden:invisible"
              aria-hidden={roleIds.length > 0}
            >
              {t('pos.receivingDays.halls.everyone')}
            </p>
          </fieldset>
        );
      })}
    </FormDialog>
  );
}
