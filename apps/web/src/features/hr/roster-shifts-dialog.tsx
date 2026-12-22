import { ROSTER_LIMITS, type RosterShift, shiftProblem } from '@tugeel/shared/hr';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TimeInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useRosterMutations } from './roster-api';

interface Row extends RosterShift {
  key: number;
}

/** «Ээлжийн цаг»: the named shifts the roster is painted with. */
export function RosterShiftsDialog(props: { shifts: readonly RosterShift[]; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useRosterMutations();
  const action = useAction();
  const [rows, setRows] = useState<Row[]>(() =>
    props.shifts.map((shift, key) => ({ ...shift, key })),
  );
  const [errors, setErrors] = useState<Record<number, { name?: string; end?: string }>>({});
  const set = (key: number, patch: Partial<Row>) =>
    setRows((previous) => previous.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: typeof errors = {};
    const names = new Set<string>();
    for (const row of rows) {
      const name = row.name.trim().toLocaleLowerCase('mn');
      if (name === '') found[row.key] = { name: 'validation.required' };
      else if (names.has(name)) found[row.key] = { name: 'hr.roster.shifts.sameName' };
      names.add(name);
      if (shiftProblem(row) !== null) {
        found[row.key] = { ...found[row.key], end: 'hr.roster.shifts.badHours' };
      }
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const ok = await action.run(() =>
      mutations.saveShifts.mutateAsync(
        rows.map(({ name, start, end, breakMinutes }) => ({
          name: name.trim(),
          start,
          end,
          breakMinutes,
        })),
      ),
    );
    if (!ok) return;
    toast.success(t('hr.roster.shifts.saved'));
    props.onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="lg">
        <DialogHeader>
          <DialogTitle>{t('hr.roster.shifts.title')}</DialogTitle>
          <DialogDescription>{t('hr.roster.shifts.description')}</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <ul className="flex flex-col gap-3">
            {rows.map((row) => (
              <li
                key={row.key}
                className="grid grid-cols-[minmax(0,1fr)_7rem_7rem_7rem_2.5rem] items-start gap-3"
              >
                <FormField
                  label={t('hr.roster.shifts.name')}
                  htmlFor={`shift-name-${row.key}`}
                  error={errors[row.key]?.name}
                >
                  <Input
                    id={`shift-name-${row.key}`}
                    maxLength={ROSTER_LIMITS.maxShiftName}
                    value={row.name}
                    onChange={(event) => set(row.key, { name: event.target.value })}
                  />
                </FormField>
                <FormField label={t('hr.roster.shifts.start')} htmlFor={`shift-start-${row.key}`}>
                  <TimeInput
                    id={`shift-start-${row.key}`}
                    required
                    value={row.start}
                    onChange={(start) => set(row.key, { start })}
                  />
                </FormField>
                <FormField
                  label={t('hr.roster.shifts.end')}
                  htmlFor={`shift-end-${row.key}`}
                  error={errors[row.key]?.end}
                >
                  <TimeInput
                    id={`shift-end-${row.key}`}
                    required
                    value={row.end}
                    onChange={(end) => set(row.key, { end })}
                  />
                </FormField>
                <FormField label={t('hr.roster.shifts.break')} htmlFor={`shift-break-${row.key}`}>
                  <Input
                    id={`shift-break-${row.key}`}
                    inputMode="numeric"
                    value={String(row.breakMinutes)}
                    onChange={(event) =>
                      set(row.key, {
                        breakMinutes: Number(event.target.value.replace(/\D/g, '').slice(0, 3)),
                      })
                    }
                  />
                </FormField>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="mt-6 text-destructive"
                  aria-label={t('hr.roster.shifts.removeFor', { name: row.name })}
                  onClick={() =>
                    setRows((previous) => previous.filter((entry) => entry.key !== row.key))
                  }
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
          {rows.length < ROSTER_LIMITS.maxShifts ? (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setRows((previous) => [
                    ...previous,
                    {
                      key: Math.max(-1, ...previous.map((row) => row.key)) + 1,
                      name: '',
                      start: '09:00',
                      end: '18:00',
                      breakMinutes: 0,
                    },
                  ])
                }
              >
                <Plus />
                {t('hr.roster.shifts.add')}
              </Button>
            </div>
          ) : null}
          <DialogFormFooter pending={mutations.saveShifts.isPending} onCancel={props.onClose} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
