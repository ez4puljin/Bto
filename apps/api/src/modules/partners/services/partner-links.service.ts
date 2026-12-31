import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, notFound } from '../../../common/errors/app-error';
import { normalizeName } from '@tugeel/shared/text';
import { type Actor, type AuthContext, AuditService } from '../../identity';
import { customers, suppliers } from '../schema';
import { type CustomerDetail, type CustomerPatch, CustomersService } from './customers.service';
import { SuppliersService } from './suppliers.service';

/** Whoever may change a supplier. */
const SUPPLIER_RIGHT = 'partners.suppliers.manage';

/**
 * One partner is a customer or a supplier, never both (ADR-0306, owner 2026-12-09). A supplier that
 * also buys from us keeps a customer card linked to it (`customers.supplier_id`), ACTIVE while its
 * «Бараа худалдан авагч» is on: sales reps see it, its credit sales go to the receivables, the
 * supplier's deliveries to the payables, and the accountant sets one against the other (barter)
 * with a manual entry. A supplier never turns into a plain customer (owner 2026-12-09). Nothing
 * here moves a posted line: a card changes list by link and status.
 */
@Injectable()
export class PartnerLinksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * «Бараа худалдан авагч» on or off. On: the linked card turns ACTIVE; without one, the customer
   * with the supplier's code is linked (the cards Erkhet's one list made twice), or a new card is
   * made under that code. Off: the linked card turns INACTIVE; its balance and history stay.
   * Returns the linked customer's id, or null when it was off and none existed.
   */
  setBuyer(actor: Actor, supplierId: number, on: boolean): Promise<number | null> {
    return inTransaction(this.db, (tx) => this.setBuyerInTx(tx, actor, supplierId, on));
  }

  async setBuyerInTx(
    tx: Tx,
    actor: Actor,
    supplierId: number,
    on: boolean,
  ): Promise<number | null> {
    const supplier = await this.lockSupplier(tx, supplierId);
    const linked = await this.linkedCustomer(tx, supplierId);
    if (linked) {
      const status = on ? 'ACTIVE' : 'INACTIVE';
      if (linked.status !== status) {
        await this.customers.updateInTx(tx, actor, linked.id, { status });
      }
      return linked.id;
    }
    if (!on) return null;
    const [twin] = await tx
      .select({ id: customers.id, status: customers.status })
      .from(customers)
      .where(and(eq(customers.code, supplier.code), isNull(customers.supplierId)))
      .for('no key update');
    if (twin) {
      await this.link(tx, actor, twin.id, supplierId);
      if (twin.status !== 'ACTIVE') {
        await this.customers.updateInTx(tx, actor, twin.id, { status: 'ACTIVE' });
      }
      return twin.id;
    }
    return this.customers.createInTx(tx, actor, {
      code: supplier.code,
      kind: 'COMPANY',
      name: supplier.name,
      regNo: supplier.regNo,
      tin: supplier.tin,
      phone: supplier.phone,
      settlementGroup: 'DAY_20',
      supplierId,
    });
  }

  /**
   * Changes a customer. A supplier's buying side bears the supplier's name (ADR-0431): a new name on
   * it is the supplier's new name, which the card then follows, and takes the right to change
   * suppliers (403 FORBIDDEN without it).
   */
  updateCustomer(ctx: AuthContext, id: number, patch: CustomerPatch): Promise<CustomerDetail> {
    return inTransaction(this.db, async (tx) => {
      const [card] = await tx
        .select({ name: customers.name, supplierId: customers.supplierId })
        .from(customers)
        .where(eq(customers.id, id));
      if (
        card &&
        card.supplierId !== null &&
        patch.name !== undefined &&
        normalizeName(patch.name) !== card.name
      ) {
        if (!ctx.permissions.has(SUPPLIER_RIGHT)) {
          throw new AppError('FORBIDDEN', "a supplier's buyer card is renamed with the supplier", {
            permission: SUPPLIER_RIGHT,
          });
        }
        // The supplier first, then its card: the order `setBuyer` locks them in.
        await this.suppliers.updateInTx(tx, ctx, card.supplierId, { name: patch.name });
        const { name: _renamed, ...rest } = patch;
        if (Object.values(rest).some((value) => value !== undefined)) {
          await this.customers.updateInTx(tx, ctx, id, rest);
        }
      } else {
        await this.customers.updateInTx(tx, ctx, id, patch);
      }
      return this.customers.get(id, tx);
    });
  }

  /**
   * «Нийлүүлэгч болгох»: the customer becomes a supplier under its own code; the customer card stays
   * as the supplier's buying side, ACTIVE («Бараа худалдан авагч» on), so its receivable and orders
   * are untouched. A supplier with the same code (Erkhet's one list) is linked instead of made.
   * Returns the supplier's id.
   */
  toSupplier(actor: Actor, customerId: number): Promise<number> {
    return inTransaction(this.db, async (tx) => {
      const [customer] = await tx
        .select()
        .from(customers)
        .where(eq(customers.id, customerId))
        .for('no key update');
      if (!customer) throw notFound('customer', customerId);
      if (customer.supplierId !== null) return customer.supplierId;
      const [twin] = await tx
        .select({ id: suppliers.id, status: suppliers.status })
        .from(suppliers)
        .where(eq(suppliers.code, customer.code));
      const supplierId =
        twin?.id ??
        (await this.suppliers.createInTx(
          tx,
          actor,
          {
            code: customer.code,
            name: customer.name,
            regNo: customer.regNo,
            tin: customer.tin,
            phone: customer.phone,
          },
          true,
        ));
      if (twin) {
        const [taken] = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.supplierId, twin.id));
        if (taken) {
          throw new AppError('PARTNER_CODE_TAKEN', `supplier ${twin.id} has a buyer card`, {
            code: customer.code,
          });
        }
        if (twin.status !== 'ACTIVE') {
          await this.suppliers.updateInTx(tx, actor, twin.id, { status: 'ACTIVE' });
        }
      }
      await this.link(tx, actor, customerId, supplierId);
      return supplierId;
    });
  }

  private async lockSupplier(tx: Tx, id: number) {
    const [row] = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, id))
      .for('no key update');
    if (!row) throw notFound('supplier', id);
    return row;
  }

  private async linkedCustomer(tx: Tx, supplierId: number) {
    const [row] = await tx
      .select({ id: customers.id, status: customers.status })
      .from(customers)
      .where(eq(customers.supplierId, supplierId))
      .for('no key update');
    return row ?? null;
  }

  private async link(tx: Tx, actor: Actor, customerId: number, supplierId: number): Promise<void> {
    const [before] = await tx
      .select({ supplierId: customers.supplierId })
      .from(customers)
      .where(eq(customers.id, customerId));
    await tx.update(customers).set({ supplierId }).where(eq(customers.id, customerId));
    await this.audit.record(tx, actor, {
      action: 'LINK_SUPPLIER',
      entity: 'customers',
      entityId: customerId,
      before: { supplierId: before?.supplierId ?? null },
      after: { supplierId },
    });
  }
}
