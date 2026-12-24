import { Decimal } from '@tugeel/shared/money';
import { kpiPaidMonthly } from '@tugeel/shared/payroll';
import { TriangleAlert } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PayrollPositionPay, type PayrollTerms, usePayrollMutations } from './payroll-api';
import { money } from './payroll-helpers';
import { importedItems, type PositionKpiFile, positionNamed } from './position-kpi-file';

/** «Файлаас оруулах»: which of the file's positions goes where; nothing is written before the press. */
export function PositionKpiImportDialog(props: {
  file: PositionKpiFile;
  positions: readonly PayrollPositionPay[];
  people: readonly PayrollTerms[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePayrollMutations();
  const action = useAction();
  const [targets, setTargets] = useState<string[]>(() =>
    props.file.positions.map((position) =>
      String(positionNamed(props.positions, position.name)?.positionId ?? ''),
    ),
  );
  const [twice, setTwice] = useState(false);
  const planned = useMemo(
    () =>
      props.file.positions.flatMap((from, index) => {
        const to = props.positions.find((one) => String(one.positionId) === targets[index]);
        return to ? [{ from, to, ...importedItems(from, to, props.people) }] : [];
      }),
    [props.file, props.positions, props.people, targets],
  );
  const unknown = [...new Set(planned.flatMap((entry) => entry.unknown))];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (new Set(planned.map((entry) => entry.to.positionId)).size !== planned.length) {
      setTwice(true);
      return;
    }
    const ok = await action.run(async () => {
      for (const { from, to, items } of planned) {
        await mutations.savePositionPay.mutateAsync({
          positionId: to.positionId,
          baseSalary: from.baseSalary,
          deductAttendance: from.deductAttendance ?? to.deductAttendance,
          monthlyRun: from.monthlyRun ?? to.monthlyRun,
          items,
        });
      }
    });
    if (ok) {
      toast.success(t('payroll.web.positions.importDone', { count: planned.length }));
      props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="xl">
        <DialogHeader>
          <DialogTitle>{t('payroll.web.positions.importTitle')}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('payroll.web.positions.importHint')}
          </p>
          <div className="overflow-hidden rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('payroll.web.positions.importInFile')}</TableHead>
                  <TableHead className="text-right">{t('payroll.web.positions.base')}</TableHead>
                  <TableHead className="text-right">{t('payroll.web.positions.kpi')}</TableHead>
                  <TableHead>{t('payroll.web.positions.importTo')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {props.file.positions.map((position, index) => (
                  <TableRow key={`${index}:${position.name}`}>
                    <TableCell className="whitespace-normal">
                      <span className="block font-medium">{position.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {position.items.map((item) => item.name).join(', ')}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {money(position.baseSalary)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {money(
                        position.items
                          .filter((item) => kpiPaidMonthly(item.frequency))
                          .reduce((sum, item) => sum.plus(item.amount), new Decimal(0))
                          .toFixed(2),
                      )}
                    </TableCell>
                    <TableCell>
                      <NativeSelect
                        aria-label={t('payroll.web.positions.importFor', { name: position.name })}
                        value={targets[index]}
                        onChange={(event) => {
                          setTwice(false);
                          setTargets((current) =>
                            current.map((one, at) => (at === index ? event.target.value : one)),
                          );
                        }}
                      >
                        <option value="">{t('payroll.web.positions.importSkip')}</option>
                        {props.positions.map((one) => (
                          <option key={one.positionId} value={one.positionId}>
                            {one.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {twice ? (
            <p role="alert" className="text-sm text-destructive">
              {t('payroll.web.positions.importTwice')}
            </p>
          ) : null}
          {unknown.length > 0 ? (
            <Alert>
              <TriangleAlert aria-hidden />
              <AlertDescription>
                {t('payroll.web.positions.importEvaluator', { names: unknown.join(', ') })}
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFormFooter
            pending={mutations.savePositionPay.isPending}
            disabled={planned.length === 0}
            onCancel={props.onClose}
            submitLabel={t('payroll.web.positions.importSubmit', { count: planned.length })}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
