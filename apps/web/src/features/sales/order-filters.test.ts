import { describe, expect, it } from 'vitest';
import {
  activeOrderFilters,
  boardFilters,
  orderFilterQuery,
  readOrderFilters,
  withoutField,
  writeOrderFilters,
} from './order-filters';

describe('order filters', () => {
  it('keep themselves in short URL keys and read back what is valid only', () => {
    const params = writeOrderFilters(new URLSearchParams('pipeline=10&view=list'), {
      customer: 9,
      warehouse: 3,
      deliveryFrom: '2026-10-16',
      mine: true,
      channel: 'SALES_REP',
      payment: 'CREDIT',
    });
    expect(params.toString()).toBe(
      'pipeline=10&view=list&c=9&w=3&df=2026-10-16&m=1&ch=SALES_REP&p=CREDIT',
    );
    expect(readOrderFilters(params)).toEqual({
      customer: 9,
      warehouse: 3,
      deliveryFrom: '2026-10-16',
      mine: true,
      channel: 'SALES_REP',
      payment: 'CREDIT',
    });
    expect(readOrderFilters(new URLSearchParams('c=x&df=16/10&m=yes&ch=PHONE&f=DELIVERY'))).toEqual(
      {
        fulfilment: 'DELIVERY',
      },
    );
  });

  it('name the active fields, drop one, and become the API query', () => {
    const filters = {
      warehouse: 10,
      deliveryTo: '2026-10-20',
      mine: true,
      fulfilment: 'PICKUP' as const,
    };
    expect(activeOrderFilters(filters)).toEqual(['warehouse', 'delivery', 'mine', 'fulfilment']);
    expect(withoutField(filters, 'delivery')).toEqual({
      warehouse: 10,
      mine: true,
      fulfilment: 'PICKUP',
    });
    expect(orderFilterQuery(filters, '  номин ')).toEqual({
      q: 'номин',
      warehouseId: 10,
      mine: true,
      fulfilment: 'PICKUP',
      deliveryTo: '2026-10-20',
    });
    expect(orderFilterQuery({}, ' ')).toEqual({});
  });

  it('carry who entered the order apart from the filter menu: it stands on the bar itself', () => {
    const filters = readOrderFilters(new URLSearchParams('pipeline=6&a=8&m=1'));
    expect(filters).toEqual({ author: 8, mine: true });
    expect(activeOrderFilters(filters)).toEqual(['mine']);
    expect(orderFilterQuery(filters, '')).toEqual({ createdById: 8, mine: true });
    expect(writeOrderFilters(new URLSearchParams('pipeline=6&a=8'), {}).toString()).toBe(
      'pipeline=6',
    );
  });

  it('narrow a transfer board by who entered the orders, a sales board by how they are paid', () => {
    const filters = { warehouse: 3, author: 8, payment: 'CREDIT' as const };
    expect(boardFilters(filters, 'TRANSFER')).toEqual({ warehouse: 3, author: 8 });
    expect(boardFilters(filters, 'SALES')).toEqual({ warehouse: 3, payment: 'CREDIT' });
    expect(boardFilters({ mine: true }, 'TRANSFER')).toEqual({ mine: true });
  });
});
