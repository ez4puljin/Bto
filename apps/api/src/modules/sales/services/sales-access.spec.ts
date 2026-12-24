import type { Permission } from '@tugeel/shared/auth';
import type { AuthContext } from '../../identity';
import { Access, type PipelineView, type StageView } from './sales-access.service';

const KEEPER = 5;
const OFFICE = 3;
const CONTRACT_WAREHOUSE = 40;

const ctx = (
  roleIds: number[],
  writable: number[] | null = null,
  permissions: Permission[] = ['sales.orders.read', 'sales.orders.manage', 'sales.boards.manage'],
): AuthContext => ({
  kind: 'STAFF',
  userId: 1,
  sessionId: 's',
  username: 'keeper',
  fullName: 'Keeper',
  phone: null,
  permissions: new Set(permissions),
  roleIds,
  writableWarehouseIds: writable === null ? null : new Set(writable),
  companyPermissions: new Map(),
});

const stage = (id: number, hide: number[]): StageView => ({
  id,
  pipelineId: 1,
  name: `S${id}`,
  position: id,
  action: 'NONE',
  printPickList: false,
  printDeliveryNote: false,
  ebarimt: false,
  ebarimtBuyer: 'CUSTOMER',
  cardSort: 'NEWEST',
  archivedAt: null,
  roles: { VIEW: [], EDIT: [], MOVE: [], HIDE: hide },
});
const hidden = stage(10, [KEEPER]);
const open = stage(11, []);

const pipeline = (keeperWarehouseId: number | null = null): PipelineView => ({
  id: 1,
  boardId: 1,
  name: 'P',
  position: 0,
  kind: 'SALES',
  transferWarehouseId: null,
  pickListTemplateId: null,
  deliveryNoteTemplateId: null,
  loadedStageId: null,
  printedStageId: null,
  pickingStageId: null,
  preparedStageId: null,
  keeperWarehouseId,
  visibility: 'PUBLIC',
  ownOrdersOnly: false,
  archivedAt: null,
  createdBy: null,
  createdAt: new Date(),
  roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
  stages: [hidden, open],
});

const sees = (who: AuthContext | null, of: PipelineView = pipeline(), stageId = hidden.id) => {
  const access = new Access(who, [of]);
  const place = { pipelineId: 1, stageId, createdBy: null };
  const rights = access.stageRights(of, stageId === hidden.id ? hidden : open);
  expect(access.canSee(place)).toBe(rights.view);
  expect(access.canEdit(place)).toBe(rights.edit);
  expect(rights.move).toBe(rights.view);
  return rights.view;
};

describe('a stage hidden from a role (ADR-0387)', () => {
  it('is closed to that role, with sales.boards.manage and without it', () => {
    expect(sees(ctx([KEEPER]))).toBe(false);
    expect(sees(ctx([KEEPER], null, ['sales.orders.read', 'sales.orders.manage']))).toBe(false);
    expect(sees(ctx([KEEPER]), pipeline(), open.id)).toBe(true);
  });

  it('stays open to other roles, to whoever holds another role too, and to the system', () => {
    expect(sees(ctx([OFFICE]))).toBe(true);
    expect(sees(ctx([KEEPER, OFFICE]))).toBe(true);
    expect(sees(null)).toBe(true);
  });

  it('opens to the keepers of the pipeline’s own warehouse only', () => {
    const own = pipeline(CONTRACT_WAREHOUSE);
    expect(sees(ctx([KEEPER], [CONTRACT_WAREHOUSE]), own)).toBe(true);
    expect(sees(ctx([KEEPER], [41]), own)).toBe(false);
    expect(sees(ctx([KEEPER], null), own)).toBe(false);
    expect(sees(ctx([KEEPER], [CONTRACT_WAREHOUSE]))).toBe(false);
  });
});
