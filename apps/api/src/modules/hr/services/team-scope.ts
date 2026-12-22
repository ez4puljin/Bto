import type { Permission } from '@tugeel/shared/auth';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../../identity';
import { ATTENDANCE_MANAGE, ATTENDANCE_VIEW } from './work-sites.service';

/** ADR-0391: the roster, the swaps and the time requests of the people one leads. */
export const TEAM_MANAGE = 'hr.team.manage' satisfies Permission;

/** A person as the rule reads them: the leader is their card's «Шууд дарга». */
export interface Led {
  userId: number;
  managerUserId: number | null;
}

/**
 * Who decides for a person (ADR-0391): HR for everybody, a leader for the people whose cards name
 * them as «Шууд дарга». Nobody but HR decides for themselves.
 */
export function leads(ctx: AuthContext, person: Led): boolean {
  if (ctx.permissions.has(ATTENDANCE_MANAGE)) return true;
  return ctx.permissions.has(TEAM_MANAGE) && person.managerUserId === ctx.userId;
}

/** Who sees a person's roster and requests: whoever reads attendance, and the person's leader. */
export function seesTeamOf(ctx: AuthContext, person: Led): boolean {
  return ctx.permissions.has(ATTENDANCE_VIEW) || leads(ctx, person);
}

/** Refuses a caller who neither reads attendance nor leads anybody. */
export function assertTeamReader(ctx: AuthContext): void {
  if (
    ctx.permissions.has(ATTENDANCE_VIEW) ||
    ctx.permissions.has(ATTENDANCE_MANAGE) ||
    ctx.permissions.has(TEAM_MANAGE)
  ) {
    return;
  }
  throw new AppError('FORBIDDEN', `this needs ${ATTENDANCE_VIEW} or ${TEAM_MANAGE}`, {
    permission: TEAM_MANAGE,
  });
}

export function assertLeads(ctx: AuthContext, person: Led): void {
  if (leads(ctx, person)) return;
  throw new AppError('FORBIDDEN', `user ${person.userId} is led by someone else`, {
    permission: ATTENDANCE_MANAGE,
  });
}
