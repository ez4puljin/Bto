import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckboxGroup } from '@/components/checkbox-group';
import { DialogFormFooter, FormField } from '@/components/form';
import { SearchField } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type StockOutPeakWindow,
  useStockOutMutations,
  useStockOutRules,
  useStockOutStaff,
} from './stock-outs-api';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/**
 * «Оргил цаг» (ADR-0337): a hall's peak windows (weekdays and hours) and the hours a product may
 * stay out before it is late. One hall at a time.
 */
export function StockOutRulesDialog(props: { onClose: () => void }) {
  const { t } = useTranslation();
  const rules = useStockOutRules();
  const mutations = useStockOutMutations();
  const action = useAction();
  const halls = rules.data ?? [];
  const [hallId, setHallId] = useState<number | null>(null);
  const hall = halls.find((item) => item.warehouseId === hallId) ?? halls[0];
  const [draft, setDraft] = useState<{
    hallId: number;
    windows: StockOutPeakWindow[];
    restock: string;
  } | null>(null);
  const current =
    hall === undefined
      ? null
      : draft !== null && draft.hallId === hall.warehouseId
        ? draft
        : {
            hallId: hall.warehouseId,
            windows: hall.peakWindows,
            restock: hall.restockHours === null ? '' : String(hall.restockHours),
          };
  const edit = (patch: Partial<{ windows: StockOutPeakWindow[]; restock: string }>) => {
    if (current) setDraft({ ...current, ...patch });
  };
  const setWindow = (index: number, patch: Partial<StockOutPeakWindow>) =>
    edit({
      windows: (current?.windows ?? []).map((window, at) =>
        at === index ? { ...window, ...patch } : window,
      ),
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!current) return;
    const restock = current.restock.trim();
    void action.run(async () => {
      await mutations.setRules.mutateAsync({
        warehouseId: current.hallId,
        body: {
          peakWindows: current.windows,
          restockHours: restock === '' ? null : Number.parseInt(restock, 10),
        },
      });
      setDraft(null);
      toast.success(t('inventory.stockOuts.rules.saved'));
    });
  };
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('inventory.stockOuts.rules.title')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('inventory.stockOuts.rules.intro')}</p>
        <ProblemAlert problem={action.problem} />
        <FormField label={t('inventory.stockOuts.rules.hall')} htmlFor="stock-out-hall">
          <NativeSelect
            id="stock-out-hall"
            value={hall ? String(hall.warehouseId) : ''}
            onChange={(event) => {
              setDraft(null);
              setHallId(Number.parseInt(event.target.value, 10));
            }}
          >
            {halls.map((item) => (
              <option key={item.warehouseId} value={item.warehouseId}>
                {item.warehouseName}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        {current ? (
          <>
            <div className="flex flex-col gap-3">
              <span className="text-sm font-medium">{t('inventory.stockOuts.rules.peak')}</span>
              {current.windows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('inventory.stockOuts.rules.noPeak')}
                </p>
              ) : null}
              {current.windows.map((window, index) => (
                <div key={index} className="flex flex-col gap-2 rounded-md border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="time"
                      aria-label={t('inventory.stockOuts.rules.from')}
                      className="w-32"
                      value={window.from}
                      onChange={(event) => setWindow(index, { from: event.target.value })}
                    />
                    <span aria-hidden>–</span>
                    <Input
                      type="time"
                      aria-label={t('inventory.stockOuts.rules.to')}
                      className="w-32"
                      value={window.to}
                      onChange={(event) => setWindow(index, { to: event.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('inventory.stockOuts.rules.remove')}
                      onClick={() =>
                        edit({ windows: current.windows.filter((_, at) => at !== index) })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  <CheckboxGroup
                    name={`peak-days-${index}`}
                    options={WEEKDAYS.map((day) => ({
                      value: day,
                      label: t(`inventory.stockOuts.rules.weekdays.${day}`),
                    }))}
                    value={window.days}
                    onChange={(days) => setWindow(index, { days })}
                  />
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() =>
                  edit({
                    windows: [
                      ...current.windows,
                      { days: [...WEEKDAYS], from: '17:00', to: '20:00' },
                    ],
                  })
                }
              >
                <Plus />
                {t('inventory.stockOuts.rules.add')}
              </Button>
            </div>
            <FormField
              label={t('inventory.stockOuts.rules.restock')}
              htmlFor="stock-out-restock"
              hint={t('inventory.stockOuts.rules.restockHint')}
            >
              <Input
                id="stock-out-restock"
                inputMode="numeric"
                className="w-32"
                value={current.restock}
                onChange={(event) => edit({ restock: event.target.value.replace(/\D/g, '') })}
              />
            </FormField>
          </>
        ) : null}
        <DialogFormFooter
          pending={mutations.setRules.isPending}
          disabled={!current || current.windows.some((window) => window.days.length === 0)}
          submitLabel={t('common.save')}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}

/**
 * «Хариуцлага тооцох» (ADR-0337): the floor organiser picks the staff a hall's outage is held
 * against, by hand, with an optional note.
 */
export function StockOutChargeDialog(props: {
  warehouseId: number;
  warehouseName: string;
  productId: number;
  productName: string;
  outAt: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const staff = useStockOutStaff(true);
  const mutations = useStockOutMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const [chosen, setChosen] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const needle = q.trim().toLowerCase();
  const people = (staff.data ?? []).filter(
    (person) => chosen.includes(person.id) || person.fullName.toLowerCase().includes(needle),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await mutations.charge.mutateAsync({
        key,
        body: {
          warehouseId: props.warehouseId,
          productId: props.productId,
          outAt: props.outAt,
          userIds: chosen,
          note: note.trim() === '' ? null : note.trim(),
        },
      });
      toast.success(t('inventory.stockOuts.charge.done'));
      props.onClose();
    });
  };
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('inventory.stockOuts.charge.title')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('inventory.stockOuts.charge.what', {
            hall: props.warehouseName,
            product: props.productName,
            at: formatUbMinute(props.outAt),
          })}
        </p>
        <ProblemAlert problem={action.problem ?? null} />
        <SearchField
          aria-label={t('inventory.stockOuts.charge.search')}
          placeholder={t('inventory.stockOuts.charge.search')}
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
        <div className="max-h-72 overflow-y-auto">
          <CheckboxGroup
            name="stock-out-staff"
            options={people.map((person) => ({ value: person.id, label: person.fullName }))}
            value={chosen}
            onChange={setChosen}
          />
        </div>
        <FormField label={t('inventory.stockOuts.charge.note')} htmlFor="stock-out-note">
          <Textarea
            id="stock-out-note"
            value={note}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <DialogFormFooter
          pending={mutations.charge.isPending}
          disabled={chosen.length === 0}
          submitLabel={t('inventory.stockOuts.charge.submit', { count: chosen.length })}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}
