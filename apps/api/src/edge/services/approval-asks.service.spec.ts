import type { EdgeCashier } from '@tugeel/shared/pos';
import { ApprovalAsksService } from './approval-asks.service';

const cashier: EdgeCashier = { userId: 1, fullName: 'Кассчин', supervisor: false };
const senior: EdgeCashier = {
  userId: 2,
  fullName: 'Ахлах',
  supervisor: true,
  approvalCodes: true,
};
const item = { name: 'Сүү 1л', qty: '1', uomName: 'ш' };

describe('ApprovalAsksService (owner 2026-12-08)', () => {
  it('lets a senior cashier approve a void once, on the till that asked, for what it asked', () => {
    const asks = new ApprovalAsksService();
    const ask = asks.create('К2', cashier, { purpose: 'LINE_REMOVED', items: [item] });
    expect(asks.pending(senior).map((one) => one.id)).toEqual([ask.id]);
    expect(asks.decide(ask.id, senior, true).status).toBe('APPROVED');
    expect(asks.pending(senior)).toEqual([]);
    expect(() => asks.consume(ask.id, 'К1', 'LINE_REMOVED')).toThrow();
    expect(() => asks.consume(ask.id, 'К2', 'CART_CANCELLED')).toThrow();
    expect(asks.consume(ask.id, 'К2', 'LINE_REMOVED')).toEqual({ userId: 2, fullName: 'Ахлах' });
    expect(() => asks.consume(ask.id, 'К2', 'LINE_REMOVED')).toThrow();
  });

  it('refuses a cashier without the senior right, their own void, and a declined one', () => {
    const asks = new ApprovalAsksService();
    const ask = asks.create('К2', senior, { purpose: 'QTY_REDUCED', items: [item] });
    expect(() => asks.pending(cashier)).toThrow();
    expect(() => asks.decide(ask.id, senior, true)).toThrow();
    expect(asks.pending(senior)).toEqual([]);
    const other = asks.create('К3', cashier, { purpose: 'QTY_REDUCED', items: [item] });
    asks.decide(other.id, senior, false);
    expect(asks.one(other.id, 'К3').approverName).toBe('Ахлах');
    expect(() => asks.consume(other.id, 'К3', 'QTY_REDUCED')).toThrow();
  });

  it('keeps one open request per till', () => {
    const asks = new ApprovalAsksService();
    asks.create('К2', cashier, { purpose: 'LINE_REMOVED', items: [item] });
    const second = asks.create('К2', cashier, { purpose: 'LINE_REMOVED', items: [item] });
    expect(asks.pending(senior).map((one) => one.id)).toEqual([second.id]);
  });

  it('shows a till senior cashier only their own tills, the floor organiser every till (ADR-0332)', () => {
    const asks = new ApprovalAsksService();
    const main = asks.create('К1', cashier, { purpose: 'LINE_REMOVED', items: [item] });
    const drinks = asks.create('К2', cashier, { purpose: 'LINE_REMOVED', items: [item] });
    const onlyK1 = (till: string) => till === 'К1';
    expect(asks.pending(senior, onlyK1).map((one) => one.id)).toEqual([main.id]);
    expect(() => asks.decide(drinks.id, senior, true, onlyK1)).toThrow();
    expect(asks.pending(senior).map((one) => one.id)).toEqual([main.id, drinks.id]);
    expect(asks.decide(drinks.id, senior, true).status).toBe('APPROVED');
  });
});
