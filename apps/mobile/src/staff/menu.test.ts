import { describe, expect, it } from 'vitest';
import type { Me } from '../api/session';
import { favouritesOf, menuOf, quickStripOf, toggledFavourites } from './menu';

const person = (permissions: string[]) => ({ permissions }) as unknown as Me;

const keysOf = (permissions: string[]) =>
  menuOf(person(permissions)).flatMap((group) => group.items.map((item) => item.key));

describe('the staff menu', () => {
  it('gives a person without work rights expiry, attendance, the company side and their profile', () => {
    const groups = menuOf(person([]));
    expect(groups.map((group) => group.key)).toEqual(['work', 'attendance', 'community', 'me']);
    const keys = keysOf([]);
    expect(keys[0]).toBe('expiry');
    expect(keys).toContain('attendance');
    expect(keys).toContain('payroll');
    expect(keys).toContain('community');
    expect(keys).not.toContain('rep');
    expect(keys).not.toContain('picking');
    expect(keys).not.toContain('transfers');
    expect(keys).not.toContain('repSettings');
  });

  it('shows «ХТ захиалга» and the order settings only to a rep', () => {
    const keys = keysOf(['sales.orders.rep']);
    expect(keys[0]).toBe('rep');
    expect(keys).toContain('repNotifications');
    expect(keys).toContain('repSettings');
    expect(keys).not.toContain('picking');
  });

  it('opens each person their own profile', () => {
    const hrefOf = (permissions: string[]) =>
      menuOf(person(permissions))
        .flatMap((group) => group.items)
        .find((item) => item.key === 'profile')?.href;
    expect(hrefOf(['sales.orders.rep'])).toBe('/profile');
    expect(hrefOf([])).toBe('/me');
  });

  it('shows picking and transfers by their own rights', () => {
    expect(keysOf(['sales.orders.pick'])).toContain('picking');
    expect(keysOf(['sales.orders.pick'])).not.toContain('transfers');
    expect(keysOf(['inventory.transfers.manage'])).toContain('transfers');
    expect(keysOf(['inventory.transfers.manage'])).not.toContain('picking');
    expect(keysOf(['inventory.transfers.manage'])).toContain('moves');
    expect(keysOf(['sales.orders.pick'])).not.toContain('moves');
  });

  it('shows «KPI-ийн үнэлгээ» to whoever a KPI item names, whatever their rights (ADR-0385)', () => {
    expect(keysOf([])).not.toContain('kpiRatings');
    const items = menuOf(person([]), { kpiEvaluator: true }).flatMap((group) => group.items);
    expect(items).toContainEqual({ key: 'kpiRatings', href: '/ratings' });
  });

  it('shows «KPI-ийн үнэлгээ» to HR, who rates in anyone’s place, and not to a payroll reader', () => {
    expect(keysOf(['hr.payroll.manage'])).toContain('kpiRatings');
    expect(keysOf(['hr.payroll.view', 'hr.payroll.score'])).not.toContain('kpiRatings');
  });

  it('shows «Борлуулалтын биелэлт» to whoever a sales plan concerns (ADR-0394)', () => {
    expect(keysOf([])).not.toContain('salesProgress');
    const groups = menuOf(person([]), { salesPlan: true });
    expect(groups.flatMap((group) => group.items)).toContainEqual({
      key: 'salesProgress',
      href: '/sales-progress',
    });
    expect(favouritesOf(null, groups).map((item) => item.key)).toContain('salesProgress');
  });

  it('opens the camera operator’s own equipment sheet, and the organiser’s list of them (ADR-0393)', () => {
    const itemOf = (permissions: string[]) =>
      menuOf(person(permissions))
        .flatMap((group) => group.items)
        .find((item) => item.key === 'equipmentCheck');
    expect(itemOf([])).toBeUndefined();
    expect(itemOf(['facility.equipment.check'])?.href).toBe('/equipment/mine');
    expect(itemOf(['facility.checks.record'])?.href).toBe('/equipment');
    expect(itemOf(['facility.checks.record', 'facility.equipment.check'])?.href).toBe('/equipment');
  });

  it('shows «Миний ээлж» to everyone and «Хүсэлт шийдэх» to who leads people (ADR-0391)', () => {
    expect(keysOf([])).toContain('roster');
    expect(keysOf([])).not.toContain('teamRequests');
    expect(keysOf(['hr.team.manage'])).toContain('teamRequests');
    expect(keysOf(['hr.attendance.manage'])).toContain('teamRequests');
  });

  it('shows «Үлдэгдэл» to a store seller and to who sees every warehouse', () => {
    expect(keysOf([])).not.toContain('stock');
    expect(keysOf(['sales.orders.pick'])).not.toContain('stock');
    const item = menuOf(person(['inventory.transfers.manage']))
      .flatMap((group) => group.items)
      .find((one) => one.key === 'stock');
    expect(item).toEqual({ key: 'stock', href: '/stock' });
    expect(keysOf(['inventory.stock.all'])).toContain('stock');
    expect(keysOf(['inventory.stock.all'])).not.toContain('transfers');
  });

  it('shows «Бараа нэмэх» only to who may register products (ADR-0199)', () => {
    const item = menuOf(person(['catalog.products.register']))
      .flatMap((group) => group.items)
      .find((one) => one.key === 'productNew');
    expect(item).toEqual({ key: 'productNew', href: '/products/new' });
    expect(keysOf([])).not.toContain('productNew');
    expect(keysOf(['catalog.products.manage'])).not.toContain('productNew');
  });

  it('shows «Хөрвүүлэлт» only to who may convert (ADR-0309)', () => {
    expect(keysOf([])).not.toContain('conversions');
    expect(keysOf(['pos.conversions.manage'])).toContain('conversions');
  });

  it('shows «Асуудалтай бараа» only to who may count the stock problems (ADR-0230)', () => {
    expect(keysOf([])).not.toContain('stockProblems');
    expect(keysOf(['problems.count'])).toContain('stockProblems');
  });

  it('shows «Бараа хүлээн авалт» to the store sellers and the floor organizer (ADR-0272)', () => {
    expect(keysOf([])).not.toContain('receivings');
    expect(keysOf(['inventory.store_receivings.manage'])).toContain('receivings');
    expect(keysOf(['inventory.store_receivings.approve'])).toContain('receivings');
    expect(keysOf(['inventory.store_receivings.price_alerts'])).not.toContain('receivings');
  });

  it('shows «Засварын код» and «Касс засвар» only to who holds their rights (ADR-0270)', () => {
    expect(keysOf([])).not.toContain('approvalCode');
    expect(keysOf([])).not.toContain('voidReviews');
    expect(keysOf(['pos.approval.codes'])).toContain('approvalCode');
    expect(keysOf(['pos.voids.review'])).toContain('voidReviews');
  });

  it('gives a driver «Ачилт» (ADR-0179), first among their favourites', () => {
    expect(keysOf(['sales.orders.load'])).toContain('loading');
    expect(keysOf(['sales.orders.pick'])).not.toContain('loading');
    const driver = menuOf(person(['sales.orders.load']));
    expect(favouritesOf(null, driver).map((item) => item.key)).toEqual(['loading', 'community']);
  });
});

describe('the favourites', () => {
  const rep = menuOf(person(['sales.orders.rep']));

  it('starts with the person’s work and «Хамт олон»', () => {
    expect(favouritesOf(null, rep).map((item) => item.key)).toEqual(['rep', 'visits', 'community']);
    expect(favouritesOf(null, menuOf(person([]))).map((item) => item.key)).toEqual(['community']);
  });

  it('keeps an empty choice empty', () => {
    expect(favouritesOf([], rep)).toEqual([]);
  });

  it('keeps the chosen order and drops what the person may no longer open', () => {
    const keys = favouritesOf(['thanks', 'picking', 'rep', 'gone', 7], rep).map((item) => item.key);
    expect(keys).toEqual(['thanks', 'rep']);
  });

  it('shows each saved favourite once in the order it was first chosen', () => {
    const keys = favouritesOf(['thanks', 'rep', 'thanks', 'community', 'rep'], rep).map(
      (item) => item.key,
    );
    expect(keys).toEqual(['thanks', 'rep', 'community']);
  });

  it('adds at the end and takes out', () => {
    expect(toggledFavourites(['rep'], 'thanks')).toEqual(['rep', 'thanks']);
    expect(toggledFavourites(['rep', 'thanks'], 'rep')).toEqual(['thanks']);
  });
});

describe('the quick-access strip', () => {
  const groups = menuOf(person([]));

  it('shows the chosen favourites in their order', () => {
    const favourites = favouritesOf(['attendance', 'expiry'], groups);
    expect(quickStripOf(favourites, '').map((item) => item.key)).toEqual(['attendance', 'expiry']);
  });

  it('is hidden while a search text is present', () => {
    const favourites = favouritesOf(['attendance'], groups);
    expect(quickStripOf(favourites, 'ирц')).toEqual([]);
    expect(quickStripOf(favourites, '   ')).toHaveLength(1);
  });
});
