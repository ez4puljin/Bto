import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
const ROLE: Schemas['Role'] = {
  id: 4,
  code: 'WAREHOUSE',
  name: null,
  isSystem: true,
  permissions: ['inventory.receipts.manage'],
  customized: false,
  userCount: 1,
};
const POSITION: Schemas['HrPosition'] = {
  id: 1,
  name: 'Warehouse',
  roleId: 4,
  permissions: ['inventory.receipts.manage'],
  adminPosition: false,
  roleIds: [4],
  roles: [ROLE],
  baseSalary: '1000000.00',
  nextBaseSalary: '1200000.00',
  nextEffectiveMonth: '2026-12',
  salaryHistory: [
    { effectiveMonth: '2026-11', baseSalary: '1000000.00' },
    { effectiveMonth: '2026-12', baseSalary: '1200000.00' },
  ],
  archivedAt: null,
  employeeCount: 2,
  grantsAdmin: false,
  canAssign: true,
};
const HR: Me = {
  ...ADMIN_ME,
  id: 20,
  roles: [],
  permissions: ['hr.attendance.view', 'hr.attendance.manage'],
};
const routes = {
  'GET /api/v1/hr/positions': () => json([POSITION]),
  'GET /api/v1/hr/staff': () => json([]),
  'GET /api/v1/roles': () => json({ data: [ROLE], nextCursor: null }),
  'GET /api/v1/permissions': () =>
    json({
      data: [
        { code: 'inventory.receipts.manage', assignable: true },
        { code: 'inventory.moves.manage', assignable: true },
        { code: 'identity.roles.manage', assignable: false },
      ],
    }),
};
const HOLDER = {
  userId: 7,
  fullName: 'Holder Person',
  status: 'ACTIVE',
  positionId: 1,
  position: POSITION.name,
} as unknown as Schemas['HrStaff'];
const receipts = mn.permissions.inventory.receipts.manage;
const moves = mn.permissions.inventory.moves.manage;

describe('position salary and access catalog', () => {
  it("creates a position from another one's rights and archives it (ADR-0275)", async () => {
    const created = { ...POSITION, id: 3, name: 'New warehouse', employeeCount: 0 };
    let list: Schemas['HrPosition'][] = [POSITION];
    const fetchMock = signedIn(ADMIN_ME, {
      ...routes,
      'GET /api/v1/hr/positions': () => json(list),
      'POST /api/v1/hr/positions': () => {
        list = [POSITION, created];
        return json(created, 201);
      },
      'PUT /api/v1/hr/positions/3/archived': () =>
        json({ ...created, archivedAt: '2026-11-22T00:00:00.000Z' }),
    });
    renderApp('/hr/positions?new=1', fetchMock);
    const user = userEvent.setup();
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText(mn.hr.positions.name), 'New warehouse');
    // ADR-0359: a position carries no salary; the dialog says where salaries are set.
    expect(dialog.queryByLabelText(mn.hr.positions.salary)).toBeNull();
    expect(dialog.getByText(mn.hr.positions.salaryInPayroll)).toBeInTheDocument();
    await user.selectOptions(dialog.getByLabelText(mn.hr.positions.copyFrom), '1');
    await user.click(dialog.getByRole('button', { name: mn.common.create }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/hr/positions')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/hr/positions')[0])).toEqual({
      name: 'New warehouse',
      permissions: ['inventory.receipts.manage'],
      grantsAdmin: false,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The new position is the one shown.
    expect(await screen.findByRole('heading', { name: 'New warehouse' })).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: mn.hr.positions.archiveFor.replace('{{name}}', 'New warehouse'),
      }),
    );
    const confirm = within(await screen.findByRole('dialog'));
    await user.click(confirm.getByRole('button', { name: mn.hr.positions.archive }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/hr/positions/3/archived')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/hr/positions/3/archived')[0])).toEqual({
      archived: true,
    });
  });

  it('ticks rights in place, finds one by search and saves from the bar (ADR-0359)', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...routes,
      'GET /api/v1/hr/staff': () => json([HOLDER]),
      'PUT /api/v1/hr/positions/1': () => json(POSITION),
    });
    renderApp('/hr/positions', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { name: POSITION.name })).toBeInTheDocument();
    expect(screen.queryByText('1,000,000')).toBeNull();
    // Who holds the position, linked to their card.
    expect(await screen.findByRole('link', { name: HOLDER.fullName })).toHaveAttribute(
      'href',
      '/hr/staff/7',
    );
    // Only the rights an admin may give are offered; the admin-only ones come with «Админ».
    expect(await screen.findByRole('checkbox', { name: receipts })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: moves })).toBeNull();
    await user.click(screen.getByRole('tab', { name: /^Бүх эрх/ }));
    expect(
      screen.queryByRole('checkbox', { name: mn.permissions.identity.roles.manage }),
    ).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: mn.hr.positions.searchRights }), moves);
    expect(screen.queryByRole('checkbox', { name: receipts })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: moves }));
    await user.click(screen.getByRole('checkbox', { name: mn.hr.positions.grantsAdmin }));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/hr/positions/1')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/hr/positions/1')[0])).toEqual({
      name: POSITION.name,
      permissions: ['inventory.receipts.manage', 'inventory.moves.manage'],
      grantsAdmin: true,
    });
  });

  it('finds a position by the name of a person who holds it', async () => {
    const other = { ...POSITION, id: 2, name: 'Cashier' };
    renderApp(
      '/hr/positions',
      signedIn(ADMIN_ME, {
        ...routes,
        'GET /api/v1/hr/positions': () => json([other, POSITION]),
        'GET /api/v1/hr/staff': () => json([HOLDER]),
      }),
    );
    const user = userEvent.setup();
    const list = within(await screen.findByRole('navigation', { name: mn.hr.positions.title }));
    expect(await list.findByRole('button', { name: /Cashier/ })).toBeInTheDocument();
    const box = screen.getByRole('searchbox', { name: mn.hr.positions.searchPositions });
    await user.type(box, 'holder');
    // The staff list may arrive after the first letters: wait for the person's name.
    await user.click(await list.findByRole('button', { name: /Warehouse.*Holder Person/ }));
    expect(list.queryByRole('button', { name: /Cashier/ })).toBeNull();
    expect(await screen.findByRole('heading', { name: POSITION.name })).toBeInTheDocument();
    // A position's own name still finds it, without naming anyone.
    await user.clear(box);
    await user.type(box, 'warehouse');
    expect(list.getByRole('button', { name: /Warehouse/ })).not.toHaveTextContent('Holder Person');
    await user.clear(box);
    await user.type(box, 'nobody');
    expect(list.getByText(mn.hr.positions.noPositionMatch)).toBeInTheDocument();
  });

  it('explains an own-position rights refusal without exposing the raw field path', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...routes,
      'PUT /api/v1/hr/positions/1': () =>
        json(
          {
            type: 'about:blank',
            title: 'Validation failed',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [
              {
                path: 'permissions',
                constraint: 'ownPositionRoles',
                message: 'another ADMIN must change the rights of your own position',
              },
            ],
          },
          422,
        ),
    });
    renderApp('/hr/positions', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: receipts }));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(
      await screen.findByText(mn.errors.fields.permissions.ownPositionRoles),
    ).toBeInTheDocument();
    expect(screen.queryByText(/permissions:/)).toBeNull();
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/hr/positions/1')[0])).toMatchObject({
      permissions: [],
    });
  });

  it('keeps HR readers read-only even when create is requested in the URL', async () => {
    renderApp(
      '/hr/positions?new=1',
      signedIn(HR, {
        ...routes,
        'GET /api/v1/hr/positions': () =>
          json([
            {
              ...POSITION,
              baseSalary: null,
              nextBaseSalary: null,
              nextEffectiveMonth: null,
              salaryHistory: [],
            },
          ]),
      }),
    );
    expect(await screen.findByRole('heading', { name: POSITION.name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: mn.hr.positions.create })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('1,000,000')).toBeNull();
    expect(await screen.findByRole('checkbox', { name: receipts })).toBeDisabled();
    expect(
      screen.queryByRole('button', {
        name: mn.hr.positions.editFor.replace('{{name}}', POSITION.name),
      }),
    ).toBeNull();
  });

  it('does not expose staff registration to HR even through the create URL', async () => {
    const fetchMock = signedIn(HR, {
      ...routes,
      'GET /api/v1/hr/staff': () => json([]),
      'GET /api/v1/hr/divisions': () => json([]),
      'GET /api/v1/hr/schedules': () => json([]),
      'GET /api/v1/hr/requests': () => json([]),
    });
    renderApp('/hr/staff?new=1', fetchMock);
    await waitFor(() => expect(calls(fetchMock, 'GET', '/api/v1/hr/staff')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: mn.hr.staff.create })).toBeNull();
    expect(calls(fetchMock, 'POST', '/api/v1/hr/staff')).toHaveLength(0);
  });

  it('requires a position to register and excludes positions the caller cannot assign', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...routes,
      'GET /api/v1/hr/staff': () => json([]),
      'GET /api/v1/hr/divisions': () => json([]),
      'GET /api/v1/hr/schedules': () => json([]),
      'GET /api/v1/hr/requests': () => json([]),
      'GET /api/v1/hr/positions': () =>
        json([
          POSITION,
          { ...POSITION, id: 2, name: 'Admin only', grantsAdmin: true, canAssign: false },
        ]),
    });
    renderApp('/hr/staff?new=1', fetchMock);
    const user = userEvent.setup();
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText(mn.hr.staff.dialog.lastName), 'Last');
    await user.type(dialog.getByLabelText(mn.hr.staff.dialog.firstName), 'First');
    await user.type(dialog.getByLabelText(mn.hr.staff.dialog.phone), '99112233');
    await user.type(dialog.getByLabelText(mn.hr.staff.dialog.passwordNew), 'Password-2026');
    await user.click(dialog.getByRole('button', { name: mn.common.create }));
    expect(calls(fetchMock, 'POST', '/api/v1/hr/staff')).toHaveLength(0);
    expect(dialog.getByLabelText(mn.hr.staff.dialog.position)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(dialog.queryByRole('option', { name: 'Admin only' })).toBeNull();
    await user.selectOptions(dialog.getByLabelText(mn.hr.staff.dialog.position), '1');
    // The position's preview shows its rights only: salaries are set in Payroll (ADR-0359).
    expect(dialog.queryByText(/1,000,000/)).toBeNull();
  });
});
