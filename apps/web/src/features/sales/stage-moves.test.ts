import { describe, expect, it } from 'vitest';
import { stage } from '@/test/sales-fixtures';
import type { SalesStage } from './pipelines-api';
import {
  canMoveTo,
  canTakeBack,
  type MovingOrder,
  nextStages,
  printsOnArrival,
  unfinishedFor,
} from './stage-moves';

const ORDERED = stage(1, 'ХТ Захиалга');
const CANCELLED = stage(2, 'Цуцалсан', { action: 'CANCEL' });
const CHECKED = stage(3, 'Нярав хяналт', { action: 'CONFIRM' });
const PRINTED = stage(4, 'Бэлдэх падаан хэвлэх', { printPickList: true });
const PICKED = stage(5, 'Бэлдсэн', { action: 'PICK' });
const COMPANY = stage(6, 'Бай/РД борлуулалт', { action: 'SALE', ebarimt: true });
const CITIZEN = stage(7, 'Бэлэн НӨАТ-тэй', { action: 'SALE', ebarimt: true });
const LOADED = stage(8, 'Ачигдсан');
const LIVE = [ORDERED, CANCELLED, CHECKED, PRINTED, PICKED, COMPANY, CITIZEN, LOADED];

const names = (stages: readonly SalesStage[]) => stages.map((entry) => entry.name);
const next = (
  from: SalesStage,
  live: readonly SalesStage[] = LIVE,
  moveAny = true,
  draft = false,
) => names(nextStages(live, from, moveAny, draft));

const order = (
  status: MovingOrder['status'],
  ...picks: MovingOrder['picks'][number]['status'][]
): MovingOrder => ({
  status,
  picks: picks.map((entry, index) => ({ status: entry, warehouseName: `Агуулах ${index + 1}` })),
});

describe('nextStages: where one press takes a card (ADR-0404)', () => {
  it('goes to the stage after its own, past a cancelling one', () => {
    expect(next(ORDERED)).toEqual(['Нярав хяналт']);
    expect(next(CHECKED)).toEqual(['Бэлдэх падаан хэвлэх']);
    expect(next(LOADED)).toEqual([]);
    expect(next(CANCELLED)).toEqual([]);
  });

  it('offers both VAT receipts side by side, and goes past the other one after a sale', () => {
    expect(next(PICKED)).toEqual(['Бай/РД борлуулалт', 'Бэлэн НӨАТ-тэй']);
    expect(next(COMPANY)).toEqual(['Ачигдсан']);
    expect(next(CITIZEN)).toEqual(['Ачигдсан']);
  });

  it('never steps over a stage the user may not move cards into', () => {
    const live = LIVE.map((entry) => (entry.id === 3 ? { ...entry, canMove: false } : entry));
    expect(next(ORDERED, live)).toEqual([]);
  });

  it('sends a draft before the sale back to be confirmed, elsewhere on as any other', () => {
    expect(next(PICKED, LIVE, true, true)).toEqual(['Нярав хяналт']);
    expect(next(ORDERED, LIVE, true, true)).toEqual(['Нярав хяналт']);
    expect(next(PRINTED, LIVE, true, true)).toEqual(['Бэлдсэн']);
    // Without the right to jump, or without such a stage, it waits before the sale.
    expect(next(PICKED, LIVE, false, true)).toEqual(['Бай/РД борлуулалт', 'Бэлэн НӨАТ-тэй']);
    const plain = LIVE.filter((entry) => entry !== CHECKED);
    expect(next(PICKED, plain, true, true)).toEqual(['Бай/РД борлуулалт', 'Бэлэн НӨАТ-тэй']);
  });

  it('leaves a cancelling stage in between to who may jump stages (ADR-0129)', () => {
    expect(canMoveTo(LIVE, ORDERED, CHECKED, false)).toBe(false);
    expect(next(ORDERED, LIVE, false)).toEqual([]);
    expect(next(CHECKED, LIVE, false)).toEqual(['Бэлдэх падаан хэвлэх']);
  });
});

describe('unfinishedFor: who holds a sale', () => {
  it('names the warehouses still preparing, only where the goods leave', () => {
    const half = order('PICKING', 'DONE', 'OPEN', 'PICKING');
    expect(unfinishedFor(COMPANY, half)).toEqual(['Агуулах 2', 'Агуулах 3']);
    expect(unfinishedFor(PRINTED, half)).toBeNull();
  });

  it('lets a packed order be sold and a sold one move on', () => {
    expect(unfinishedFor(COMPANY, order('PACKED', 'DONE'))).toBeNull();
    expect(unfinishedFor(COMPANY, order('INVOICED', 'DONE'))).toBeNull();
    // Never sent to a warehouse: there is no name to give, and still nothing to sell.
    expect(unfinishedFor(COMPANY, order('DRAFT'))).toEqual([]);
  });
});

describe('canTakeBack: what «Буцаах» is offered for', () => {
  it('takes back a move that changed only the place of the card', () => {
    expect(canTakeBack(LIVE, CHECKED, PRINTED, false, order('CONFIRMED', 'OPEN'))).toBe(true);
    expect(canTakeBack(LIVE, PRINTED, PICKED, false, order('PICKING', 'OPEN'))).toBe(true);
  });

  it('does not take back what reserved, sold or cancelled', () => {
    expect(canTakeBack(LIVE, ORDERED, CHECKED, true, order('CONFIRMED', 'OPEN'))).toBe(false);
    expect(canTakeBack(LIVE, PICKED, CITIZEN, true, order('INVOICED', 'DONE'))).toBe(false);
    expect(canTakeBack(LIVE, ORDERED, CANCELLED, true, order('CANCELLED'))).toBe(false);
  });

  it('does not take back a draft that was reserved on the way (ADR-0129)', () => {
    expect(canTakeBack(LIVE, ORDERED, PRINTED, true, order('DRAFT'))).toBe(false);
    expect(canTakeBack(LIVE, ORDERED, PRINTED, true, order('CONFIRMED', 'OPEN'))).toBe(true);
    const plain = LIVE.filter((entry) => entry !== CHECKED);
    expect(canTakeBack(plain, ORDERED, PRINTED, true, order('DRAFT'))).toBe(true);
  });

  it('does not open again what a warehouse has confirmed', () => {
    expect(canTakeBack(LIVE, CHECKED, PRINTED, true, order('PACKED', 'DONE'))).toBe(false);
    expect(canTakeBack(LIVE, CITIZEN, LOADED, true, order('INVOICED', 'DONE'))).toBe(true);
  });
});

describe('printsOnArrival', () => {
  it('marks the stages that print, a VAT sale with its sales document', () => {
    expect(names(LIVE.filter(printsOnArrival))).toEqual([
      'Бэлдэх падаан хэвлэх',
      'Бай/РД борлуулалт',
      'Бэлэн НӨАТ-тэй',
    ]);
  });
});
