# HR positions (ADR-0243, ADR-0275)

> **ADR-0359 (phase 1 on branch `feat/payroll-one-window`, not on main yet):** a position carries rights only. The monthly salary lives in payroll's `payroll_salaries` per employee. `hr_position_salaries` stays as read-only history (`REVOKE INSERT, UPDATE` from `app`); `baseSalary` sent on a position is ignored (deprecated), the position's salary fields read the old history, and the position screens show no salary. The salary text below describes main.

Since ADR-0275 a position is a person's access: `hr_positions.role_id` (NOT NULL, UNIQUE) is the position's own role, named as the position, and `hr_position_roles` holds it plus ADMIN when the position grants admin. Roles are no longer edited on their own page or on a person's card. Migration `0144_positions_own_access` mapped every person to the position of exactly the roles they held, keeping effective rights identical (old text and roles in the audit log). `syncSystemRolePositions` (boot) gives each new system role a position by its label unless the name is taken.

Migration `0124_hr_positions` adds `hr_positions`, `hr_position_roles`, `hr_position_salaries`, `hr_employee_position_assignments`, nullable `hr_employees.position_id`, identity's nullable `users.roles_managed_by`, and the payroll legacy salary marker. It does not infer mappings from existing text, roles or amounts.

## API

| Route | Access | Body/result |
|---|---|---|
| `GET /hr/positions?includeArchived=true` | HR attendance view/manage or ADMIN | `HrPosition[]` |
| `GET /hr/positions/:id` | same | `HrPosition` |
| `POST /hr/positions` | actual ADMIN | `{ name, baseSalary: string \| null, permissions: string[], grantsAdmin: boolean }` → 201 `HrPosition` |
| `PUT /hr/positions/:id` | actual ADMIN | same body → `HrPosition` |
| `PUT /hr/positions/:id/archived` | actual ADMIN | `{ archived: boolean }` → `HrPosition` |

`HrPosition` = `{ id, name, roleId, permissions, adminPosition, roleIds, roles: {id,code,name,permissions}[], baseSalary, nextBaseSalary, nextEffectiveMonth, salaryHistory: {effectiveMonth,baseSalary}[], archivedAt, employeeCount, grantsAdmin, canAssign }`. Money is a two-decimal string. Without payroll view or ADMIN, monetary fields are null and history is empty. `canAssign` is true only for actual ADMIN and non-archived positions. Only ADMIN registers staff or assigns/moves positions. HR can edit an unchanged staff card without assignment/access writes. All self-position moves, including an ADMIN's, require another ADMIN.

`POST /hr/staff` requires a positive `positionId`. On update it may be omitted to retain the current position. An unassigned legacy employee may remain unassigned; only ADMIN maps them. A bound employee cannot clear `positionId`. Legacy `position` text remains for compatibility and imports; bound readers use the catalog's current label. The staff DTO adds `positionId`, `positionSalaryEffectiveMonth`, `positionBaseSalary`, `positionNextBaseSalary`, `positionNextEffectiveMonth`. Monetary values are masked in every HR staff HTTP response without payroll view/ADMIN.

## Time and access

The current card position grants roles immediately. Salary assignments are dated independently: a new employee starts this month; an existing employee's binding/reassignment starts next month. Repeated changes replace that next-month assignment. Initial catalog salary is this month and edits are next month. Current/past salary/assignment rows are immutable; SQL rejects backdated and arbitrary future writes. Approved payroll snapshots remain unchanged.

`PositionsService.baseSalariesForUsers(executor, userIds, month)` returns a map from user ID to `{ positionId, position, baseSalary, nextBaseSalary, nextEffectiveMonth }`, omitting users without a salary assignment/rate applicable to the target month. `salarySchedulesForUsers` returns `{ current: {positionId,position,baseSalary}|null, next: {positionId,position,baseSalary,effectiveMonth}|null }`; this exposes an upcoming mapping even when current salary remains a legacy individual term. Both use an explicit caller transaction when supplied.

Identity owns role validation/writes through `StaffAccountsService`; HR never writes identity tables. The shared access lock serializes position edits, assignments and identity account edits. A position configuration updates all bound users and company mirrors in one transaction, preserving scopes/passwords. Self-access, ADMIN assignment and last-admin guards apply. `/users/:id` refuses manual `roleIds` writes for a managed account. Deferred SQL checks require the final position, marker and exact role set to agree. Role references are restrictive foreign keys. Archived positions retain existing members' access and salary lookup.

An ADMIN cannot change the rights (permissions, admin grant) of their own bound position; the API returns an explicit field validation message before any writes. Its name and next-month salary remain editable. The position owning ADMIN cannot have its rights edited. A salary may be null only while the position has no rate; the first rate starts the current month. The staff form disables position selection for non-ADMIN and self edits, and only ADMIN sees registration.

## Verification

`hr-positions.int-spec.ts`: ADMIN configuration, required registration, existing role IDs and company mirror, password guard, next-month rate upsert, legacy mapping, dated reassignment, ADMIN/self-access, canonical labels and monetary privacy. Existing workforce/directory registration fixtures select explicit catalog positions. `hr-position-guards.spec.ts`: current/past rate/assignment immutability, insert month limits, deferred direct-role drift guards and table truncation refusal. Payroll's position integration suite covers resulting runs and the explicit legacy fallback.

## Direct manager and the positions' catalogue (ADR-0378)

`hr_employees.manager_user_id` is the employee's «Шууд дарга»: another staff user, never the person themselves (a CHECK) and never someone who reports to them (`WorkforceService.setManager` walks the chain). `PUT /hr/staff/:userId/manager` (`hr.attendance.manage`) `{ managerUserId: number | null }` → `HrStaff`, which adds `managerUserId` and `managerName`. Payroll reads it to name who scores a manager-scored KPI item. `PositionsService.catalog(executor)` lists every position's id, name, `archivedAt` and head count without its rights, for payroll's «Албан тушаалын KPI»; the caller checks its own right.
