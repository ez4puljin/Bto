import { useTranslation } from 'react-i18next';
import type { TimeRequest } from '../api/attendance';
import { shortDate, ubTime } from '../dates/dates';

/** «11-04 – 11-06», «11-04 09:00–12:00» or «11-04 Ирсэн 08:55». */
export function useRequestWhen() {
  const { t } = useTranslation();
  return (request: TimeRequest): string => {
    if (request.punchKind && request.startsAt) {
      return `${shortDate(request.fromDate)} ${t(`mobile.requests.punch.${request.punchKind}`)} ${ubTime(request.startsAt)}`;
    }
    if (request.startsAt && request.endsAt) {
      return `${shortDate(request.fromDate)} ${ubTime(request.startsAt)}–${ubTime(request.endsAt)}`;
    }
    return request.fromDate === request.toDate
      ? shortDate(request.fromDate)
      : `${shortDate(request.fromDate)} – ${shortDate(request.toDate)}`;
  };
}
