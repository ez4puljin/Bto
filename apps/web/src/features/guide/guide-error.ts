import { problemFromError } from '@/lib/problem';
import mn from '@tugeel/shared/i18n/mn.json';

export function guideError(error: unknown) {
  const p = problemFromError(error);
  const t = mn.guideHelp;
  if (p?.code === 'AI_BUDGET_REACHED') return t.guideLimit;
  if (p?.code === 'AI_NOT_CONFIGURED') return t.offline;
  if (p?.code === 'AI_USER_LIMIT_REACHED' || p?.params?.status === 429) return t.errorRate;
  if ([401, 403, 404].includes(Number(p?.params?.status))) return t.modelError;
  if (p?.params?.reason === 'BUSY') return t.busy;
  if (p?.params?.reason === 'INCOMPLETE') return t.short;
  return t.providerDown;
}
