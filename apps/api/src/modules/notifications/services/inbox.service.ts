import { Inject, Injectable } from '@nestjs/common';
import {
  NOTICE_LIMITS,
  PRICE_LABELS_KEY_PREFIX,
  priceChangeSummaryOf,
  type PriceChangeSummary,
  priceLabelsSummaryOf,
  type PriceLabelsSummary,
  receivingPriceSummaryOf,
  type ReceivingPriceSummary,
  type NoticeAudience,
  type NoticeKind,
  type UserNotificationKind,
} from '@tugeel/shared/notifications';
import { businessDate } from '@tugeel/shared/time';
import { and, count, desc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { idIn } from '../../../common/db/days';
import { decodeCursor, DEFAULT_PAGE_LIMIT, toPage } from '../../../common/pagination/page';
import { type AuthContext, StorageService } from '../../identity';
import { CustomersService } from '../../partners';
import { appNoticeReads, appNotices, userNotifications, userPriceNotifications } from '../schema';
import { NoticesService, RECIPIENT_PERMISSION } from './notices.service';

export interface MyNotice {
  id: number;
  kind: NoticeKind;
  title: string;
  body: string;
  imageUrl: string | null;
  popup: boolean;
  validFrom: string;
  validTo: string | null;
  productIds: number[];
  read: boolean;
  createdAt: Date;
}

export interface MyNotification {
  id: number;
  kind: UserNotificationKind;
  priceChange?: PriceChangeSummary | null;
  /** A RECEIVING_PRICE's store receiving and its changed prices (ADR-0272). */
  receivingPrice?: ReceivingPriceSummary | null;
  /** A PRICE_LABELS' day and counts (ADR-0288). */
  priceLabels?: PriceLabelsSummary | null;
  orderId: number | null;
  /** Empty for a PHONE_CALLBACK. */
  orderNumber: string;
  customerName: string;
  orderTotal: string | null;
  invoiceNumber: string | null;
  /** The phone call a PHONE_ORDER or PHONE_CALLBACK came from (ADR-0232 #9). */
  callId: number | null;
  callbackId: number | null;
  /** The number to ring back, on a PHONE_CALLBACK. */
  phone: string | null;
  read: boolean;
  createdAt: Date;
}

/** What the sale (ADR-0062 #4) or the phone line (ADR-0232 #9) stored, read back defensively. */
interface SoldPayload {
  orderNumber: string;
  customerId: number | null;
  /** The store's name by value, on the phone line's rows. */
  customerName: string | null;
  orderTotal: string | null;
  invoiceNumber: string | null;
  callId: number | null;
  phone: string | null;
}

function soldPayload(value: unknown): SoldPayload {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const text = (key: string): string | null => {
    const field = record[key];
    return typeof field === 'string' ? field : null;
  };
  return {
    orderNumber: text('orderNumber') ?? '',
    customerId: typeof record.customerId === 'number' ? record.customerId : null,
    customerName: text('customerName'),
    orderTotal: text('orderTotal'),
    invoiceNumber: text('invoiceNumber'),
    callId: typeof record.callId === 'number' ? record.callId : null,
    phone: text('phone'),
  };
}

/**
 * The signed-in user's notices and notifications (ADR-0062 #3): the running notices addressed to
 * the sales reps for holders of `sales.orders.rep`, and the notifications addressed to the user.
 * Reading is idempotent.
 */
@Injectable()
export class InboxService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly notices: NoticesService,
    private readonly storage: StorageService,
    private readonly customers: CustomersService,
  ) {}

  /** The running notices (newest first, capped) and the unread count over both kinds. */
  async summary(ctx: AuthContext): Promise<{ unread: number; notices: MyNotice[] }> {
    const notices = ctx.permissions.has(RECIPIENT_PERMISSION) ? await this.running(ctx) : [];
    const own = await this.db
      .select({ unread: count() })
      .from(userNotifications)
      .where(and(eq(userNotifications.userId, ctx.userId), isNull(userNotifications.readAt)))
      .unionAll(
        this.db
          .select({ unread: count() })
          .from(userPriceNotifications)
          .where(
            and(
              eq(userPriceNotifications.userId, ctx.userId),
              isNull(userPriceNotifications.readAt),
            ),
          ),
      );
    return {
      unread:
        notices.filter((notice) => !notice.read).length +
        own.reduce((sum, row) => sum + row.unread, 0),
      notices,
    };
  }

  /** The user's own notifications, newest first. */
  async list(
    ctx: AuthContext,
    query: { cursor?: string; limit?: number },
  ): Promise<{ data: MyNotification[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = decodeCursor(query.cursor);
    const after = typeof cursor?.id === 'number' ? cursor.id : null;
    // One statement/snapshot merges both positive-ID streams before the cursor and page limit.
    const rows = await this.db
      .select({
        id: userNotifications.id,
        kind: sql<UserNotificationKind>`${userNotifications.kind}`.as('kind'),
        orderId: userNotifications.orderId,
        callbackId: userNotifications.callbackId,
        payload: userNotifications.payload,
        createdAt: userNotifications.createdAt,
        readAt: userNotifications.readAt,
      })
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.userId, ctx.userId),
          after === null ? undefined : lt(userNotifications.id, after),
        ),
      )
      .unionAll(
        this.db
          .select({
            id: userPriceNotifications.id,
            // The morning label notice shares the table under its own key prefix (ADR-0288).
            kind: sql<UserNotificationKind>`CASE WHEN ${userPriceNotifications.priceChangeKey} LIKE ${PRICE_LABELS_KEY_PREFIX + '%'} THEN 'PRICE_LABELS' ELSE 'PRICE_CHANGED' END`.as(
              'kind',
            ),
            orderId: sql<number | null>`NULL::bigint`.as('order_id'),
            callbackId: sql<number | null>`NULL::bigint`.as('callback_id'),
            payload: userPriceNotifications.payload,
            createdAt: userPriceNotifications.createdAt,
            readAt: userPriceNotifications.readAt,
          })
          .from(userPriceNotifications)
          .where(
            and(
              eq(userPriceNotifications.userId, ctx.userId),
              after === null ? undefined : lt(userPriceNotifications.id, after),
            ),
          ),
      )
      .orderBy(desc(sql`id`))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const payloads = new Map(page.data.map((row) => [row.id, soldPayload(row.payload)]));
    const customerIds = [...payloads.values()].flatMap((payload) =>
      payload.customerId === null ? [] : [payload.customerId],
    );
    const names = new Map(
      (await this.customers.getMany([...new Set(customerIds)])).map((customer) => [
        customer.id,
        customer.name,
      ]),
    );
    return {
      data: page.data.map((row) => {
        const payload = payloads.get(row.id) ?? soldPayload(null);
        return {
          id: row.id,
          kind: row.kind,
          ...(row.kind === 'PRICE_CHANGED'
            ? { priceChange: priceChangeSummaryOf(row.payload) }
            : {}),
          ...(row.kind === 'RECEIVING_PRICE'
            ? { receivingPrice: receivingPriceSummaryOf(row.payload) }
            : {}),
          ...(row.kind === 'PRICE_LABELS'
            ? { priceLabels: priceLabelsSummaryOf(row.payload) }
            : {}),
          orderId: row.orderId,
          orderNumber: payload.orderNumber,
          customerName:
            payload.customerId === null
              ? (payload.customerName ?? '')
              : (names.get(payload.customerId) ?? payload.customerName ?? ''),
          orderTotal: payload.orderTotal,
          invoiceNumber: payload.invoiceNumber,
          callId: payload.callId,
          callbackId: row.callbackId,
          phone: payload.phone,
          read: row.readAt !== null,
          createdAt: row.createdAt,
        };
      }),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Marks notices (closed or opened on the phone) and own notifications as read; ids that are not
   * running or not the user's are ignored. Answers the unread count afterwards.
   */
  async read(
    ctx: AuthContext,
    ids: { noticeIds?: readonly number[]; notificationIds?: readonly number[] },
  ): Promise<{ unread: number }> {
    const noticeIds = ids.noticeIds ?? [];
    if (noticeIds.length > 0 && ctx.permissions.has(RECIPIENT_PERMISSION)) {
      const today = businessDate();
      const running = await this.db
        .select({ id: appNotices.id })
        .from(appNotices)
        .where(and(idIn(appNotices.id, noticeIds), runningOn(today, 'SALES_REPS')));
      if (running.length > 0) {
        await this.db
          .insert(appNoticeReads)
          .values(running.map((row) => ({ noticeId: row.id, userId: ctx.userId })))
          .onConflictDoNothing();
      }
    }
    const notificationIds = ids.notificationIds ?? [];
    if (notificationIds.length > 0) {
      await this.db
        .update(userNotifications)
        .set({ readAt: sql`now()` })
        .where(
          and(
            eq(userNotifications.userId, ctx.userId),
            idIn(userNotifications.id, notificationIds),
            isNull(userNotifications.readAt),
          ),
        );
      await this.db
        .update(userPriceNotifications)
        .set({ readAt: sql`now()` })
        .where(
          and(
            eq(userPriceNotifications.userId, ctx.userId),
            idIn(userPriceNotifications.id, notificationIds),
            isNull(userPriceNotifications.readAt),
          ),
        );
    }
    return { unread: (await this.summary(ctx)).unread };
  }

  private async running(ctx: AuthContext): Promise<MyNotice[]> {
    const today = businessDate();
    const rows = await this.db
      .select({ notice: appNotices, readAt: appNoticeReads.readAt })
      .from(appNotices)
      .leftJoin(
        appNoticeReads,
        and(eq(appNoticeReads.noticeId, appNotices.id), eq(appNoticeReads.userId, ctx.userId)),
      )
      .where(runningOn(today, 'SALES_REPS'))
      .orderBy(desc(appNotices.id))
      .limit(NOTICE_LIMITS.summaryMax);
    const productIds = await this.notices.productIdsOf(rows.map((row) => row.notice.id));
    const images = await this.storage.publicUrls(
      rows.flatMap((row) => (row.notice.imageFileId === null ? [] : [row.notice.imageFileId])),
    );
    return rows.map(({ notice, readAt }) => ({
      id: notice.id,
      kind: notice.kind,
      title: notice.title,
      body: notice.body,
      imageUrl: notice.imageFileId === null ? null : (images.get(notice.imageFileId) ?? null),
      popup: notice.popup,
      validFrom: notice.validFrom,
      validTo: notice.validTo,
      productIds: productIds.get(notice.id) ?? [],
      read: readAt !== null,
      createdAt: notice.createdAt,
    }));
  }
}

/**
 * Not withdrawn, started and not ended on `today` (Ulaanbaatar, ADR-0062 #1), for one audience
 * (ADR-0079 #8: a customers' notice never reaches the reps' app, nor the other way round).
 */
export function runningOn(today: string, audience: NoticeAudience) {
  return and(
    eq(appNotices.audience, audience),
    isNull(appNotices.withdrawnAt),
    lte(appNotices.validFrom, today),
    or(isNull(appNotices.validTo), gt(appNotices.validTo, today)),
  );
}
