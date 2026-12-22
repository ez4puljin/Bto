import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type KpiSource, KPI_SOURCES } from '@tugeel/shared/payroll';
import type { Client } from 'pg';
import { PosCheckFiguresService } from '../../src/modules/pos';
import type { KpiMeasured, KpiMeasureRequest } from '../../src/modules/payroll';
import { RecordMeasuresService } from '../../src/modules/store-kpi/services/record-measures.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { type ProductJson, unitOf } from '../harness/catalog';
import { seedUser } from '../harness/identity';
import { partnersApi } from '../harness/partners';
import { posActors, posStore } from '../harness/pos';

// A month long over, that no other suite writes to: counted from the 21st, 20 of its 30 days whole.
const FROM = '2026-04-21';
const TO = '2026-04-30';
const at = (day: string, time = '12:00') => `${day}T${time}:00+08:00`;

/**
 * The KPI measures of the work itself (ADR-0392): what each counts, for whom and on which days, read
 * straight from the records. Synthetic data only.
 */
describe('store-kpi: scores read from what Bto records', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let measures: RecordMeasuresService;
  let hall: Awaited<ReturnType<typeof posStore>>;
  let soap: ProductJson;
  let supplierId: number;
  let anu: number;
  let bat: number;
  let organiser: number;

  const measure = async (
    source: KpiSource,
    userId: number,
    changes: Partial<KpiMeasureRequest> = {},
  ): Promise<KpiMeasured> => {
    const [found] = await measures.measure([
      {
        userId,
        positionId: 1,
        itemKey: 'item',
        source,
        amount: '90000',
        thresholdPercent: '0',
        prizes: [],
        unitCut: null,
        span: { from: FROM, to: TO, fullDays: 20, monthDays: 30 },
        share: null,
        ...changes,
      },
    ]);
    if (!found) throw new Error(`${source} was not measured`);
    return found;
  };
  const insert = async (text: string, values: unknown[]): Promise<number> => {
    const { rows } = await sql.query<{ id: number }>(`${text} RETURNING id::int AS id`, values);
    return rows[0]!.id;
  };
  const voided = (cashierId: number, day: string, approvedBy: number | null, time?: string) =>
    insert(
      `INSERT INTO pos_voids (client_id, edge_node_id, till_id, cashier_user_id, approved_by, reason,
                              voided_at, total)
       VALUES ($1, $2, $3, $4, $5, 'LINE_REMOVED', $6, 1000)`,
      [randomUUID(), hall.node.id, hall.till.id, cashierId, approvedBy, at(day, time)],
    );
  const punched = async (userId: number, day: string) => {
    for (const [kind, time] of [
      ['IN', '09:00'],
      ['OUT', '16:00'],
    ] as const) {
      await insert(
        `INSERT INTO hr_attendance_events (user_id, kind, at, business_date, source, created_by)
         VALUES ($1, $2, $3, $4, 'OFFICE', $5)`,
        [userId, kind, at(day, time), day, organiser],
      );
    }
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    measures = app.get(RecordMeasuresService);
    const { admin } = await posActors(app);
    hall = await posStore(app, admin, 'MSR');
    soap = await hall.product('9861', 'Саван', '1000', '0');
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Нийлүүлэгч MSR' })).id;
    [anu, bat, organiser] = (await Promise.all(
      [1, 2, 3].map(async () => (await seedUser(app, { roles: ['SELLER'] })).id),
    )) as [number, number, number];
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('answers only for its own measures, and gives days before the KPIs whole', async () => {
    const others = KPI_SOURCES.filter(
      (source) =>
        ![
          'TILL_VOIDS',
          'RECEIPT_EDITS',
          'RECEIVING_ACCURACY',
          'SHELF_REVIEW',
          'CAMERA_CHECKS',
          'EQUIPMENT_CHECKS',
          'STOCK_COUNTS',
          'STOCK_ORDERING',
        ].includes(source),
    );
    for (const source of others) await expect(measure(source, anu)).rejects.toThrow('not measured');
    const whole = await measure('TILL_VOIDS', anu, {
      unitCut: '10000',
      span: { from: null, to: TO, fullDays: 30, monthDays: 30 },
    });
    expect(whole.scorePercent?.toFixed(2)).toBe('100.00');
    expect(whole.basis).toMatchObject({ kind: 'UNIT_CUTS', from: null });
  });

  it('takes a fixed amount off for each void approved for the cashier, down to nothing', async () => {
    await voided(anu, '2026-04-20', organiser);
    await voided(anu, '2026-04-21', organiser, '00:10');
    await voided(anu, '2026-04-30', organiser, '23:50');
    await voided(anu, '2026-05-01', organiser, '00:10');
    // Nobody approved this one: it is not a void of the rule.
    await voided(anu, '2026-04-22', null);
    await voided(bat, '2026-04-22', organiser);

    // The ten counted days are worth 30,000 of the 90,000: two cuts leave 10,000 of them.
    const two = await measure('TILL_VOIDS', anu, { unitCut: '10000' });
    expect(two.basis.cuts).toEqual({ count: 2, each: '10000.00', total: '20000.00' });
    expect(two.scorePercent?.toFixed(2)).toBe('77.78');
    for (let extra = 0; extra < 4; extra += 1) await voided(anu, '2026-04-23', organiser);
    const six = await measure('TILL_VOIDS', anu, { unitCut: '10000' });
    expect(six.basis.cuts).toEqual({ count: 6, each: '10000.00', total: '30000.00' });
    expect(six.scorePercent?.toFixed(2)).toBe('66.67');
    expect((await measure('TILL_VOIDS', organiser, { unitCut: '10000' })).basis.cuts?.count).toBe(
      0,
    );
    // Nobody said what a void takes off: no score, rather than a whole one.
    const unset = await measure('TILL_VOIDS', anu);
    expect(unset.scorePercent).toBeNull();
    expect(unset.basis.cuts).toBeUndefined();
  });

  it('counts what of a booked receipt was edited later, for whoever booked it', async () => {
    const receipt = await insert(
      `INSERT INTO goods_receipts (supplier_id, status, number, posted_at, posted_by, effective_date,
                                   costing_status)
       VALUES ($1, 'POSTED', $2, $3, $4, '2026-04-10', 'PENDING')`,
      [supplierId, `MSR-${randomUUID().slice(0, 8)}`, at('2026-04-10'), organiser],
    );
    const revise = (revision: number, day: string, changes: object[]) =>
      sql.query(
        `INSERT INTO goods_receipt_revisions (receipt_id, revision, changes, created_by, created_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [receipt, revision, JSON.stringify(changes), bat, at(day)],
      );
    await revise(1, '2026-04-20', [{ kind: 'CHANGED', productSku: 'EARLY' }]);
    await revise(2, '2026-04-22', [
      { kind: 'CHANGED', productSku: 'MSR-1' },
      { kind: 'ADDED', productSku: 'MSR-2' },
      { kind: 'NOTE' },
    ]);
    // The same product again: still one.
    await revise(3, '2026-04-23', [{ kind: 'REMOVED', productSku: 'MSR-1' }]);

    const booked = await measure('RECEIPT_EDITS', organiser, { unitCut: '5000' });
    expect(booked.basis.cuts).toEqual({ count: 2, each: '5000.00', total: '10000.00' });
    expect(booked.scorePercent?.toFixed(2)).toBe('88.89');
    expect((await measure('RECEIPT_EDITS', bat, { unitCut: '5000' })).basis.cuts?.count).toBe(0);
  });

  it('scores a seller’s receiving by the lines the organiser left as they were', async () => {
    const receiving = async (day: string) => {
      const batch = await insert(
        `INSERT INTO store_receiving_batches (warehouse_id, business_date) VALUES ($1, $2)`,
        [hall.store.id, day],
      );
      const receipt = await insert(
        `INSERT INTO goods_receipts (supplier_id, origin) VALUES ($1, 'STORE')`,
        [supplierId],
      );
      return insert(
        `INSERT INTO store_receivings (warehouse_id, supplier_id, batch_id, status, receipt_id,
                                       approved_at, approved_by)
         VALUES ($1, $2, $3, 'APPROVED', $4, $5, $6)`,
        [hall.store.id, supplierId, batch, receipt, at(day), organiser],
      );
    };
    const products = [soap];
    for (let n = 2; n <= 4; n += 1) {
      products.push(await hall.product(`986${n}`, `Бараа ${n}`, '1000', '0'));
    }
    const line = (id: number, product: ProductJson, userId: number, corrections: number) =>
      insert(
        `INSERT INTO store_receiving_lines (receiving_id, product_id, product_unit_id, entered_qty,
                                            factor_snapshot, qty_base, unit_price, amount,
                                            entered_by, correction_count)
         VALUES ($1, $2, $3, 1, 1, 1, 100, 100, $4, $5)`,
        [id, product.id, unitOf(product, 'PCS').id, userId, corrections],
      );
    const deleted = (id: number, lineId: number, reason: string | null) =>
      sql.query(
        `INSERT INTO store_receiving_line_corrections (receiving_id, line_id, product_id, kind,
                                                       entered_by, corrected_by, before_qty,
                                                       before_unit_price, delete_reason)
         VALUES ($1, $2, $3, 'DELETE', $4, $5, 1, 100, $6)`,
        [id, lineId, soap.id, anu, organiser, reason],
      );
    const counted = await receiving('2026-04-22');
    await line(counted, products[0]!, anu, 0);
    await line(counted, products[1]!, anu, 0);
    // Corrected twice is one wrong line.
    await line(counted, products[2]!, anu, 2);
    await line(counted, products[3]!, bat, 0);
    await deleted(counted, 900001, 'SELLER_ERROR');
    await deleted(counted, 900002, 'NOT_DELIVERED');
    await deleted(counted, 900003, null);
    await line(await receiving('2026-04-20'), products[0]!, anu, 1);

    const own = await measure('RECEIVING_ACCURACY', anu);
    expect(own.basis.accuracy).toEqual({ right: 2, all: 4 });
    // 20 days whole, ten at half.
    expect(own.scorePercent?.toFixed(2)).toBe('83.33');
    expect((await measure('RECEIVING_ACCURACY', bat)).scorePercent?.toFixed(2)).toBe('100.00');
    const none = await measure('RECEIVING_ACCURACY', organiser);
    expect(none.basis.accuracy).toEqual({ right: 0, all: 0 });
    expect(none.scorePercent?.toFixed(2)).toBe('100.00');
  });

  it('scores a counter by the review on the spot and the video, a worked day without one as «Муу»', async () => {
    const [shown, dress] = await Promise.all(
      [true, false].map((inKpi) =>
        insert(
          `INSERT INTO facility_review_criteria (name, sort_order, in_kpi) VALUES ($1, 1, $2)`,
          [`Шалгуур ${randomUUID().slice(0, 8)}`, inKpi],
        ),
      ),
    );
    const reviewed = async (sellerId: number, day: string, rating: string) => {
      const review = await insert(
        `INSERT INTO facility_shift_reviews (review_date, seller_id, reviewed_by) VALUES ($1, $2, $3)`,
        [day, sellerId, organiser],
      );
      // The criterion outside the KPI never moves the score.
      for (const [criterion, given] of [
        [shown, rating],
        [dress, 'POOR'],
      ] as const) {
        await sql.query(
          `INSERT INTO facility_shift_review_scores (review_id, criterion_id, rating)
           VALUES ($1, $2, $3)`,
          [review, criterion, given],
        );
      }
    };
    const file = () =>
      insert(
        `INSERT INTO files (key, kind, content_type, size_bytes, sha256, status, uploaded_at)
         VALUES ($1, 'facility.shelf_video', 'video/mp4', 10, $2, 'READY', now())`,
        [`${randomUUID()}.mpeg`, 'a'.repeat(64)],
      );
    const filmed = async (sellerId: number, day: string, rating: string | null, purged = false) =>
      insert(
        `INSERT INTO facility_photos (check_date, kind, media, file_id, taken_at, taken_by, rating,
                                      rated_at, rated_by, purged_at)
         VALUES ($1, 'SHELF', 'VIDEO', $2, $3, $4, $5, $6, $7, $8)`,
        [
          day,
          await file(),
          at(day),
          sellerId,
          rating,
          rating ? at(day, '18:00') : null,
          rating ? organiser : null,
          purged ? at(day, '20:00') : null,
        ],
      );
    await reviewed(anu, '2026-04-20', 'POOR');
    await reviewed(anu, '2026-04-21', 'GOOD');
    await reviewed(anu, '2026-04-22', 'FAIR');
    await filmed(anu, '2026-04-21', 'GOOD');
    await filmed(anu, '2026-04-22', 'FAIR');
    // Worked, filmed nothing.
    await punched(anu, '2026-04-23');
    const scored = await measure('SHELF_REVIEW', anu);
    expect(scored.basis.shelf).toEqual({
      workedDays: 3,
      reviewedDays: 2,
      reviewPercent: '75',
      daysWithoutVideo: 1,
      ratedVideoDays: 2,
      videoPercent: '50',
    });
    // (75 + 50) ÷ 2 = 62.5 over the ten counted days, the twenty before them whole.
    expect(scored.scorePercent?.toFixed(2)).toBe('87.50');
    expect(scored.basis.missing).toBe(0);

    // A video nobody rated holds the month back; one cleared before anybody could does not.
    await filmed(anu, '2026-04-24', null);
    await filmed(anu, '2026-04-25', null, true);
    const waiting = await measure('SHELF_REVIEW', anu);
    expect(waiting.basis).toMatchObject({ missing: 1, shelf: { ratedVideoDays: 2 } });

    await filmed(bat, '2026-04-24', 'GOOD');
    const never = await measure('SHELF_REVIEW', bat);
    expect(never.scorePercent).toBeNull();
    expect(never.basis.shelf?.reviewPercent).toBeNull();
  });

  it('counts the days whose quota of receipts and every void were checked', async () => {
    const camera = (await seedUser(app, { roles: ['SELLER'] })).id;
    const shift = (await hall.openShift()).shift.id;
    const sold = (day: string) =>
      insert(
        `INSERT INTO pos_sales (client_id, edge_node_id, till_id, shift_id, cashier_user_id, number,
                                kind, sold_at, sold_day, subtotal, discount_total, total, vat_total)
         VALUES ($1, $2, $3, $4, $5, $6, 'SALE', $7, $8, 5000, 0, 5000, 0)`,
        [
          randomUUID(),
          hall.node.id,
          hall.till.id,
          shift,
          bat,
          randomUUID().slice(0, 18),
          at(day),
          day,
        ],
      );
    const checkSale = (saleId: number) =>
      sql.query(
        `INSERT INTO pos_sale_reviews (sale_id, reviewed_by, outcome, note) VALUES ($1, $2, 'OK', 'ok')`,
        [saleId, organiser],
      );
    const checkVoid = (voidId: number) =>
      sql.query(`INSERT INTO pos_void_reviews (void_id, reviewed_by) VALUES ($1, $2)`, [
        voidId,
        organiser,
      ]);
    // Everything checked, though by a colleague.
    await checkSale(await sold('2026-04-26'));
    await checkVoid(await voided(bat, '2026-04-26', organiser));
    // A void left unchecked.
    await checkSale(await sold('2026-04-27'));
    await voided(bat, '2026-04-27', organiser);
    // A receipt left unchecked, on the operator's day off.
    await sold('2026-04-28');
    const days = await app.get(PosCheckFiguresService).cameraDays({ from: FROM, to: TO });
    expect(days.filter(({ day }) => day >= '2026-04-26').map((day) => [day.day, day.done])).toEqual(
      [
        ['2026-04-26', true],
        ['2026-04-27', false],
        ['2026-04-28', false],
        ['2026-04-30', false],
      ],
    );
    await punched(camera, '2026-04-26');
    await punched(camera, '2026-04-27');
    const scored = await measure('CAMERA_CHECKS', camera);
    expect(scored.basis.days).toEqual({ done: 1, due: 2 });
    expect(scored.scorePercent?.toFixed(2)).toBe('83.33');
  });

  it('scores the weekly equipment checks by the weeks the organiser confirmed', async () => {
    const camera = (await seedUser(app, { roles: ['SELLER'] })).id;
    // The whole month, and its Saturdays the 4th, 11th, 18th and 25th.
    const span = { from: '2026-04-01', to: TO, fullDays: 0, monthDays: 30 };
    const checked = (day: string, status: string) =>
      insert(
        `INSERT INTO facility_equipment_checks (week_date, user_id, status, decided_at, decided_by,
                                                decision_note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          day,
          camera,
          status,
          status === 'SENT' ? null : at(day),
          status === 'SENT' ? null : organiser,
          status === 'RETURNED' ? 'Дутуу' : null,
        ],
      );
    const score = () => measure('EQUIPMENT_CHECKS', camera, { span });
    // Someone who never punches owes every week; someone who does, the weeks they came in.
    expect((await score()).basis.weeks).toEqual({ done: 0, due: 4 });
    for (const day of ['2026-04-02', '2026-04-07', '2026-04-24']) await punched(camera, day);
    expect((await score()).basis.weeks).toEqual({ done: 0, due: 3 });

    await checked('2026-04-04', 'CONFIRMED');
    await checked('2026-04-11', 'RETURNED');
    await checked('2026-04-25', 'SENT');
    const waiting = await score();
    expect(waiting.basis).toMatchObject({ missing: 1, weeks: { done: 1, due: 2 } });
    expect(waiting.scorePercent?.toFixed(2)).toBe('50.00');
    // The next month's first Saturday is the next month's week.
    await checked('2026-05-02', 'CONFIRMED');
    expect((await score()).basis.weeks).toEqual({ done: 1, due: 2 });
  });

  it('scores the stocktakes a person was called to by how they took part', async () => {
    const seller = (await seedUser(app, { roles: ['SELLER'] })).id;
    const count = (day: string) =>
      insert(
        `INSERT INTO stocktakes (warehouse_id, kind, status, scope_mode, started_at, created_by)
         VALUES ($1, 'PRODUCT', 'COUNTING', 'ALL', $2, $3)`,
        [hall.store.id, at(day), organiser],
      );
    const called = async (day: string, came: boolean | null, rating: string | null) =>
      sql.query(
        `INSERT INTO stock_count_participants (stocktake_id, user_id, came, rating, note, marked_at,
                                               marked_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          await count(day),
          seller,
          came,
          rating,
          rating === 'FAIR' ? 'Удаан' : null,
          came === null ? null : at(day),
          came === null ? null : organiser,
        ],
      );
    const none = await measure('STOCK_COUNTS', seller);
    expect(none.basis).toMatchObject({ kind: 'COUNTS', counts: { all: 0, absent: 0 } });
    expect(none.scorePercent?.toFixed(2)).toBe('100.00');

    await called('2026-04-20', false, null);
    await called('2026-04-22', true, 'GOOD');
    await called('2026-04-23', true, 'FAIR');
    await called('2026-04-24', false, null);
    await called('2026-04-25', null, null);
    const scored = await measure('STOCK_COUNTS', seller);
    expect(scored.basis).toMatchObject({
      good: 1,
      fair: 1,
      poor: 0,
      missing: 1,
      counts: { all: 3, absent: 1 },
    });
    // 150 of 300 points over the ten counted days, the twenty before them whole.
    expect(scored.scorePercent?.toFixed(2)).toBe('83.33');
  });
});
