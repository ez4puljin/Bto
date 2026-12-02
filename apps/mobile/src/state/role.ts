import { isSystemRole } from '@tugeel/shared/auth';
import { useTranslation } from 'react-i18next';
import { useSignedIn } from './session';

/** The signed-in user's role as the app names it: a system role's Mongolian name, else its own. */
export function useRoleName(): string {
  const { t } = useTranslation();
  const { me } = useSignedIn();
  // ADR-0275: the role is the position's rights and carries its name; ADMIN rides along on a few.
  const role = me.roles.find((held) => held.code !== 'ADMIN') ?? me.roles[0];
  if (!role) return '';
  if (role.name) return role.name;
  return isSystemRole(role.code) ? t(`roles.system.${role.code}`) : '';
}
