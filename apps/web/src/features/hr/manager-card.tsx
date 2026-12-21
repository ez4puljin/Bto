import { isEmployeeLeft } from '@tugeel/shared/hr';
import { useTranslation } from 'react-i18next';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type HrStaff, useStaff, useWorkforceMutations } from './workforce-api';

/**
 * «Шууд дарга» (ADR-0378): the person who scores this employee's manager-scored KPI items. HR picks
 * another employee of the list, or nobody; the choice is saved at once.
 */
export function ManagerCard({ staff, canManage }: { staff: HrStaff; canManage: boolean }) {
  const { t } = useTranslation();
  const list = useStaff();
  const mutations = useWorkforceMutations();
  const action = useAction();
  const people = (list.data ?? [])
    .filter(
      (row) =>
        row.userId !== staff.userId && (!isEmployeeLeft(row) || row.userId === staff.managerUserId),
    )
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  const save = async (value: string) => {
    const managerUserId = value === '' ? null : Number.parseInt(value, 10);
    const ok = await action.run(() =>
      mutations.setManager.mutateAsync({ userId: staff.userId, managerUserId }),
    );
    if (ok) toast.success(t('hr.staff.manager.saved'));
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('hr.staff.manager.title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <ProblemAlert problem={action.problem} />
        {canManage ? (
          <NativeSelect
            aria-label={t('hr.staff.manager.title')}
            disabled={mutations.setManager.isPending}
            value={staff.managerUserId === null ? '' : String(staff.managerUserId)}
            onChange={(event) => void save(event.target.value)}
          >
            <option value="">{t('hr.staff.manager.none')}</option>
            {people.map((row) => (
              <option key={row.userId} value={row.userId}>
                {row.position ? `${row.fullName} · ${row.position}` : row.fullName}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <p className="text-sm">{staff.managerName ?? t('hr.staff.manager.none')}</p>
        )}
        <p className="text-[0.8125rem] text-muted-foreground">{t('hr.staff.manager.hint')}</p>
      </CardContent>
    </Card>
  );
}
