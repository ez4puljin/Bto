import { businessDate } from '@tugeel/shared/time';
import { useHasPermission } from '@/app/auth-context';
import { formatUbMinute } from '@/lib/dayjs';

/** Who orders the work: the warehouse lead, the office, who may move any card. */
export function useSetsPriority(): boolean {
  const lead = useHasPermission('sales.orders.pickLead');
  const office = useHasPermission('sales.orders.manage');
  const anywhere = useHasPermission('sales.orders.moveAny');
  return lead || office || anywhere;
}

/** «18:00» for today, «12-27 12:00» for another day of this year. */
export function promiseText(iso: string): string {
  const minute = formatUbMinute(iso);
  const today = businessDate();
  if (minute.startsWith(today)) return minute.slice(today.length + 1);
  return minute.startsWith(today.slice(0, 5)) ? minute.slice(5) : minute;
}
