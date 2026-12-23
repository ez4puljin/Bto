import type { CustomerPrincipal, Me, SessionState } from '../api/session';

/** Which screens the phone may show now (ADR-0061, ADR-0085). */
export type Phase = 'boot' | 'server' | 'login' | 'offline' | 'notRep' | 'app';

/** The rep's right (ADR-0061 #5) and the store seller's (ADR-0116: transfer requests). */
export const REP_RIGHT = 'sales.orders.rep';
export const TRANSFER_RIGHT = 'inventory.transfers.manage';
/** The warehouse keeper's right (ADR-0126 #2): «Бэлтгэл» on the phone (ADR-0132). */
export const PICK_RIGHT = 'sales.orders.pick';
export const PICK_LEAD_RIGHT = 'sales.orders.pickLead';
/** The driver's right (ADR-0179): «Ачилт», the picked orders loaded onto their truck. */
export const LOAD_RIGHT = 'sales.orders.load';
/** Status and archive of an expiry record (ADR-0172 #4); recording and correcting are everyone's. */
export const EXPIRY_MANAGE_RIGHT = 'expiry.items.manage';
/** Registering a new product (ADR-0044 #5), on the phone since ADR-0199. */
export const PRODUCT_REGISTER_RIGHT = 'catalog.products.register';

/** «Асуудалтай бараа» (ADR-0230): the product specialist counts the morning sheet on the phone. */
export const STOCK_PROBLEMS_COUNT_RIGHT = 'problems.count';

/** Store receivings (ADR-0272): the seller records a delivery note, the floor organizer approves it. */
export const STORE_RECEIVE_RIGHT = 'inventory.store_receivings.manage';
export const STORE_RECEIVE_APPROVE_RIGHT = 'inventory.store_receivings.approve';

/** «Орчны хяналт» (ADR-0271): the floor organiser's day sheet and ratings; the cleaner's photos. */
export const FACILITY_RECORD_RIGHT = 'facility.checks.record';
export const FACILITY_PHOTO_RIGHT = 'facility.photos.take';
/** «Лангууны зураг» (ADR-0273): the seller's evening photos and their own handover reviews. */
export const FACILITY_SHELF_RIGHT = 'facility.shelf.photos';

/** «Төхөөрөмжийн шалгалт» (ADR-0393): the camera operator's weekly check of the store's equipment. */
export const FACILITY_EQUIPMENT_RIGHT = 'facility.equipment.check';

export function mayCheckEquipment(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(FACILITY_EQUIPMENT_RIGHT);
}

export function mayRecordFacility(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(FACILITY_RECORD_RIGHT);
}

export function mayTakeCleaningPhotos(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(FACILITY_PHOTO_RIGHT);
}

/** ADR-0270: «Засварын код» (head cashier, floor organizer) and «Касс засвар» (camera operator). */
export const APPROVAL_CODES_RIGHT = 'pos.approval.codes';
export const VOID_REVIEW_RIGHT = 'pos.voids.review';

/** ADR-0270: who shows the one-minute code a till's correction is approved with. */
export function mayShowApprovalCode(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(APPROVAL_CODES_RIGHT);
}

/** ADR-0391: who decides the time requests and shift swaps of the people they lead; HR, everybody's. */
export function mayDecideForTeam(me: Pick<Me, 'permissions'>): boolean {
  return (
    me.permissions.includes('hr.team.manage') || me.permissions.includes('hr.attendance.manage')
  );
}

/** ADR-0270: who checks the tills' corrections against the cameras. */
export function mayReviewVoids(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(VOID_REVIEW_RIGHT);
}

/** «Хөрвүүлэлт» (ADR-0309): the hall's orders to the warehouse and their conversions. */
export const CONVERSIONS_RIGHT = 'pos.conversions.manage';

export function mayConvert(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(CONVERSIONS_RIGHT);
}

export function mayTakeShelfPhotos(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(FACILITY_SHELF_RIGHT);
}

/** A sales rep: the shop, the cart and the orders are theirs. */
export function isRep(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(REP_RIGHT);
}

/** A store's seller (ADR-0116 #1): «Шилжүүлэг» is theirs; a rep may hold it too. */
export function mayRequestTransfers(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(TRANSFER_RIGHT);
}

/** «Үлдэгдэл» over every warehouse and hall (owner 2026-12-23: the warehouse lead). */
export function maySeeAllStock(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes('inventory.stock.all');
}

/** «Хөдөлгөөн тулгах» (ADR-0375): the hall's check of a transfer order, or the keeper's confirm. */
export function mayCheckTransfers(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes('sales.transfers.check');
}

/** Price labels at every till's prices (owner 2026-12-12: every seller prints them). */
export function mayPrintLabels(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes('pricing.labels.print');
}

/** A warehouse keeper (ADR-0132): «Бэлтгэл» is theirs; a rep or a seller may hold it too. */
export function mayPick(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(PICK_RIGHT);
}

/** A driver (ADR-0179): «Ачилт» is theirs. */
export function mayLoad(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(LOAD_RIGHT);
}

/** Who reads the office's boards (owner 2026-12-10): «Захиалгын шат» moves a card a stage on. */
export const BOARD_RIGHT = 'sales.orders.read';

export function mayMoveStages(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(BOARD_RIGHT);
}

/** Who may register products (ADR-0199): «Бараа нэмэх» is theirs. */
export function mayRegisterProducts(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(PRODUCT_REGISTER_RIGHT);
}

/** The warehouse lead (ADR-0126 #2): sees and confirms every warehouse's part. */
export function isPickLead(me: Me): boolean {
  return me.permissions.includes(PICK_LEAD_RIGHT);
}

/** «Хугацаа илрүүлэлт» (ADR-0172 #9): who changes a record's status and archives it on the phone. */
export function mayManageExpiry(me: Me): boolean {
  return me.permissions.includes(EXPIRY_MANAGE_RIGHT);
}

/** «Асуудалтай бараа» (ADR-0230): who counts the morning sheet of red and cut products. */
export function mayCountStockProblems(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(STOCK_PROBLEMS_COUNT_RIGHT);
}

/** «Нийлүүлэгчийн буцаалт» (ADR-0328): who puts goods on a supplier return, or approves one. */
export const SUPPLIER_RETURN_RIGHT = 'inventory.supplier_returns.enter';
export const SUPPLIER_RETURN_APPROVE_RIGHT = 'inventory.supplier_returns.approve';

export function maySupplierReturn(me: Pick<Me, 'permissions'>): boolean {
  return (
    me.permissions.includes(SUPPLIER_RETURN_RIGHT) ||
    me.permissions.includes(SUPPLIER_RETURN_APPROVE_RIGHT)
  );
}

/**
 * «Агуулахын буцаалт» (ADR-0351): the accountant records a wholesale customer's return, each
 * warehouse's keeper confirms their own part.
 */
export const CUSTOMER_RETURN_ENTER_RIGHT = 'inventory.customer_returns.enter';
export const CUSTOMER_RETURN_CONFIRM_RIGHT = 'inventory.customer_returns.confirm';

export function mayCustomerReturn(me: Pick<Me, 'permissions'>): boolean {
  return (
    me.permissions.includes(CUSTOMER_RETURN_ENTER_RIGHT) ||
    me.permissions.includes(CUSTOMER_RETURN_CONFIRM_RIGHT)
  );
}

/** «Бараа хүлээн авалт» (ADR-0272): a seller who records notes or a floor organizer who approves them. */
export function mayStoreReceive(me: Pick<Me, 'permissions'>): boolean {
  return (
    me.permissions.includes(STORE_RECEIVE_RIGHT) ||
    me.permissions.includes(STORE_RECEIVE_APPROVE_RIGHT)
  );
}

/** The floor organizer (ADR-0272): approves or returns the sellers' notes. */
export function mayApproveReceivings(me: Pick<Me, 'permissions'>): boolean {
  return me.permissions.includes(STORE_RECEIVE_APPROVE_RIGHT);
}

/**
 * Every signed-in staff member may use the staff app since «Ирц» (ADR-0131: the attendance is for
 * all staff; a rep, a seller or a picker gets their screens besides it, ADR-0116, ADR-0132); every signed-in store may
 * use «Bto300».
 */
export function mayUseApp(_me: Me | CustomerPrincipal): boolean {
  return true;
}

/** The server, the sign-in, the offline page, «not a rep» (staff only) or the app itself. */
export function phaseOf(
  server: string | null | undefined,
  state: SessionState<Me | CustomerPrincipal>,
): Phase {
  if (server === undefined) return 'boot';
  if (server === null) return 'server';
  switch (state.status) {
    case 'loading':
      return 'boot';
    case 'anonymous':
      return 'login';
    case 'offline':
      return 'offline';
    case 'signedIn':
      return mayUseApp(state.me) ? 'app' : 'notRep';
  }
}
