import type { Permission } from '@tugeel/shared/auth';
import { describe, expect, it, vi } from 'vitest';
import { isLocked, navTrail, visibleModules } from '@/app/nav-items';

// The shelves on hold, as on the live screens (the other tests run with them on).
vi.mock('@/lib/features', () => ({
  BINS_SOON: true,
  EBARIMT_PER_PRODUCT: true,
  NEWS_DIALOG: false,
}));

const KEEPER: Permission[] = [
  'inventory.stocktakes.manage',
  'inventory.moves.manage',
  'inventory.setup.manage',
];
const SHELF_PAGES = ['/inventory/stocktakes', '/inventory/moves', '/inventory/bins'];

function soonSection(admin: boolean) {
  const inventory = visibleModules(KEEPER, admin).find((module) => module.key === 'inventory');
  return inventory?.sections.find((section) => section.label === 'nav.groups.inventorySoon');
}

describe('the shelf pages on hold («Тун удахгүй», owner 2026-12-10)', () => {
  it('sit in their own group of «Агуулах», greyed for everyone but the admin', () => {
    const locked = soonSection(false);
    expect(locked?.items.map((item) => item.to)).toEqual(SHELF_PAGES);
    expect(locked?.items.every((item) => item.locked)).toBe(true);
    const open = soonSection(true);
    expect(open?.items.map((item) => item.to)).toEqual(SHELF_PAGES);
    expect(open?.items.some((item) => item.locked)).toBe(false);
  });

  it('shut a page below them too (a stocktake opened by its address)', () => {
    const trail = navTrail('/inventory/stocktakes/12');
    expect(trail && isLocked(trail.item, false)).toBe(true);
    expect(trail && isLocked(trail.item, true)).toBe(false);
    const counts = navTrail('/inventory/counts');
    expect(counts && isLocked(counts.item, false)).toBe(false);
  });
});
