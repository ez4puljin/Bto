import { isSystemRole } from '@tugeel/shared/auth';
import { useTranslation } from 'react-i18next';

/**
 * A role's name: since ADR-0275 a role is a position's rights and carries the position's name; a
 * system role whose position was never renamed is labelled by its code.
 */
export function RoleName({ role }: { role: { code: string | null; name: string | null } }) {
  const { t } = useTranslation();
  if (role.name && !(role.code && role.name === role.code)) return <>{role.name}</>;
  if (role.code && isSystemRole(role.code)) return <>{t(`roles.system.${role.code}`)}</>;
  return <>{role.name ?? role.code ?? ''}</>;
}
