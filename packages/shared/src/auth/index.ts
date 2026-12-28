/**
 * Access-control catalog (ADR-0005, ADR-0027). Permission codes are English dot paths
 * `<module>.<resource>.<action>`; each code is also the i18n key `permissions.<code>` in mn.json,
 * so no code may be a segment prefix of another (enforced by auth.test.ts). Every module session
 * appends its own codes here and extends SYSTEM_ROLE_PERMISSIONS. The API syncs this catalog into
 * the `permissions`, `roles` and `role_permissions` tables at boot.
 */
import { normalizeMnPhone } from '../phone';

export const PERMISSIONS = [
  'identity.users.read',
  'identity.users.manage',
  'identity.roles.manage',
  'identity.org.manage',
  'identity.settings.read',
  'identity.settings.manage',
  'identity.audit.read',
  'catalog.products.manage',
  'catalog.products.register',
  // ADR-0319: the base unit of a product that already has documents takes another unit of measure.
  'catalog.products.base_unit',
  'catalog.ebarimt.manage',
  // The product list's Excel export (ADR-0049 #6): warehouse prices and suppliers leave the system.
  'catalog.products.export',
  'partners.customers.read',
  'partners.customers.manage',
  'partners.credit.manage',
  'partners.suppliers.manage',
  // The customer app «Bto300» (ADR-0079 #11): linking a store's phone, one-time codes, closing it.
  'partners.customer_app.manage',
  'inventory.setup.manage',
  'inventory.locations.manage',
  'inventory.receipts.manage',
  'inventory.moves.manage',
  'inventory.adjustments.manage',
  'inventory.adjustments.approve',
  'inventory.stocktakes.manage',
  'inventory.stocktakes.approve',
  'inventory.costs.manage',
  'inventory.transfers.manage',
  // «Үлдэгдэл» of the staff app over every warehouse and hall (owner 2026-12-23, the warehouse
  // lead); a store seller sees their own halls with `inventory.transfers.manage`. No role holds it
  // by default: an admin ticks it on a position or a person.
  'inventory.stock.all',
  'inventory.issues.manage',
  // The keeper's side of a goods issue (ADR-0117): ticking, confirming and returning the lines of
  // the warehouses in the write scope.
  'inventory.issues.confirm',
  // Store receivings (ADR-0272): the supermarket seller enters a supplier's delivery note in the
  // staff app; the floor organizer reviews and approves it into a goods receipt; the holders of the
  // price alert are told when an approved price differs from the product's last receipt price.
  'inventory.store_receivings.manage',
  'inventory.store_receivings.approve',
  'inventory.store_receivings.price_alerts',
  // «Нийлүүлэгчийн буцаалт» (ADR-0328): entering lines of a supplier return being recorded, each from
  // the person's own location; changing any line's quantity and price and approving it.
  'inventory.supplier_returns.enter',
  'inventory.supplier_returns.approve',
  // «Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale. `enter`
  // records and cancels a return that waits; `confirm` is the keeper who received the goods: only
  // that posts the stock and reduces the receivable.
  'inventory.customer_returns.enter',
  'inventory.customer_returns.confirm',
  // Purchase orders (ADR-0115): read; type quantities (the supplier's orderer, or a keeper for the
  // own warehouse's products while «Бэлдэж»); every supplier, statuses and orderers; the last
  // receipt price and the estimated cost beside each line.
  'procurement.orders.read',
  'procurement.orders.edit',
  'procurement.orders.manage',
  'procurement.prices.read',
  // «Ebarimt» (ADR-0168): read the month's purchases against e-Barimt (cost data); import its file,
  // write the exempt amounts, notes and registers, link receipts; choose a supplier's employee on
  // this page; which accounts' receipts count, and taking a month's file away.
  'ebarimt.check.read',
  'ebarimt.check.edit',
  'ebarimt.check.assign',
  'ebarimt.check.settings',
  // «Эрхэт тулгалт» (ADR-0203): read a check of Erkhet's customers and items against Bto's; start a
  // check and bring Bto to Erkhet (new customers, names, warehouse prices); Erkhet's sign-in.
  'erkhet.sync.read',
  'erkhet.sync.manage',
  'erkhet.settings.manage',
  'imports.manage',
  'pricing.manage',
  'pricing.prices.manage',
  // «Үнийн өөрчлөлт» (ADR-0288): the products whose price changed with their labels' state, and
  // the morning notice of the labels nobody printed.
  'pricing.labels.followup',
  // Price labels at a till's prices, in the staff app and on the office's sheets, for every active
  // till (owner 2026-12-12: every seller prints them).
  'pricing.labels.print',
  // The AI assistant (ADR-0045): asking, within the data groups the holder's roles open (ADR-0162).
  'ai.ask',
  'ai.reports.manage',
  // The connection, the limits and the usage of the AI (ADR-0162).
  'ai.settings.manage',
  // What the assistant may read for the holder (ADR-0162, AI_DATA_GROUPS in `@tugeel/shared/ai`).
  'ai.data.catalog',
  'ai.data.stock',
  'ai.data.customers',
  'ai.data.suppliers',
  'ai.data.pricing',
  'ai.data.sales',
  'ai.data.finance',
  // «Маркетингийн зураг» (ADR-0261): making advertising pictures from the skills.
  'marketing.images.create',
  // Segments (ADR-0049): creating, changing and archiving them; everyone reads and uses them.
  'segments.manage',
  // Customer orders (ADR-0055): reading them, and entering, submitting and cancelling them.
  'sales.orders.read',
  'sales.orders.manage',
  // Boards and stages (ADR-0056): configuring them; confirming picked counts.
  'sales.boards.manage',
  // «Бэлтгэлийн хяналт» (ADR-0388): the preparation numbers of every board, for the warehouse lead
  // and the accountant. No role holds it by default: an admin ticks it on a position.
  'sales.boards.overview',
  'sales.orders.pick',
  // The warehouse lead (ADR-0126 #2): sees every warehouse's part of the orders with its picker,
  // hands a part to another picker and opens a picked part again.
  'sales.orders.pickLead',
  // ADR-0415: every warehouse's goods on the orders, prepared and confirmed whatever the holder's
  // write scope (the warehouse lead). A picker without it sees and picks only their own warehouses'.
  'sales.orders.pickAll',
  // «Хөдөлгөөний засвар» (ADR-0314): correcting the moved quantities of a transfer order after its
  // goods reached the store; the difference moves as a transfer of its own.
  'sales.transfers.correct',
  // «Хөдөлгөөн тулгах» (ADR-0375): the hall's seller checks a transfer order's goods by scan, the
  // source warehouse's keeper confirms a difference; the write scope says which side one is.
  'sales.transfers.check',
  // ADR-0129: moves a card over stages and into another pipeline's stage (the admin always).
  'sales.orders.moveAny',
  // ADR-0180: the accountant changes an order's customer and payment method before it leaves.
  'sales.orders.party',
  // The sales-rep app (ADR-0061 #5): the rep's own orders only, through /sales-rep/*.
  'sales.orders.rep',
  // ADR-0179: a driver marks the picked orders they loaded onto their truck in the staff app.
  'sales.orders.load',
  // ADR-0313: prints an order's sales document again from the quantities prepared for it now.
  'sales.orders.reprint',
  // Finance (ADR-0060): reading invoices, balances and books; recording money; voiding invoices
  // and crediting returns; manual journal entries and accounts; numbering, money accounts, roles.
  'finance.read',
  'finance.payments.record',
  'finance.invoices.manage',
  'finance.journal.manage',
  // «Гүйлгээ засах» (ADR-0323): correcting a posted manual entry; the books keep the original, its
  // reversal and the corrected entry.
  'finance.journal.correct',
  'finance.settings.manage',
  // Month close (ADR-0102): closing a month that has ended; reopening the latest closed one.
  'finance.periods.close',
  'finance.periods.reopen',
  // Settlement SMS (ADR-0216): sending the customers a text about their balance through WeSend.
  'finance.sms.send',
  // «НӨАТ хасуулах» (ADR-0240): reducing a customer's receivable by the discount of a sale they take
  // no VAT receipt for, and taking that back. No role holds it until an admin ticks it.
  'finance.vat_waiver.manage',
  // «НӨАТ-ын баримт» alone (ADR-0344): the wholesale e-Barimt receipts' list, one receipt and its
  // print, without the rest of «Санхүү». No role holds it until an admin ticks it.
  'finance.ebarimt.read',
  // The supermarket POS (ADR-0063): reading tills, shifts and sales; configuring tills, cashiers,
  // PINs and the store's edge node; working a till; approving returns and no-sale drawer opens.
  'pos.read',
  'pos.manage',
  'pos.till.operate',
  'pos.till.supervise',
  // ADR-0270: showing the one-minute code a till's void is approved with (the head cashier, the
  // floor organizer); checking each void against the cameras and marking it checked.
  'pos.approval.codes',
  'pos.voids.review',
  // ADR-0309: the hall's conversion orders (ordering goods from the warehouse and turning them
  // into other products in the hall).
  'pos.conversions.manage',
  // ADR-0310: confirming what a till handed in on a day: the shifts' cash (its hand-over voucher),
  // the card terminal's and the credit sales' amounts; reading the tills' sales and shifts with it.
  'pos.handins.confirm',
  // ADR-0339: typing by hand the cash a cashier handed in for a till and day where no shift of
  // theirs closed with a count; its cash receipt voucher is posted at once.
  'pos.handins.cash',
  // ADR-0337: charging a hall's outage («Тасарсан бараа») to the staff chosen by hand.
  'pos.stockouts.charge',
  // Owner 2026-12-11: ordering a hall's outages from «Тасарсан бараа» onto its transfer pipeline.
  'pos.stockouts.order',
  // ADR-0350: «Супермаркетын буцаалт»: taking a till's sale back at the office, for cash from the
  // store's cash box or for other goods; its cash voucher is posted at once.
  'pos.returns.manage',
  // ADR-0367 (owner 2026-12-15): deleting a till's sale at the office with a reason: it leaves the
  // stock, the books and the reports for «Архив». No role holds it: the admin holds every code.
  'pos.sales.delete',
  // ADR-0386: «Борлуулалтын төлөвлөгөө»: seeing the tills' sales plans and how they go; typing,
  // changing and approving them. No role holds them: ticked onto a position by the admin.
  'pos.plans.view',
  'pos.plans.manage',
  // The bonus card (ADR-0112): registering members, their PINs, blocks and hand adjustments.
  'pos.loyalty.manage',
  // App notices (ADR-0062 #5): writing, listing and withdrawing the notices the rep app shows.
  'notifications.send',
  // The customer app's home (ADR-0092 #9): banners, the segments it shows and category pictures.
  'customer.home.manage',
  // Attendance (ADR-0131): the dashboard and the day log; the work sites, the schedule and the
  // office's corrections only with the second code.
  'hr.attendance.view',
  'hr.attendance.manage',
  // ADR-0391: the shift roster, the swaps and the time requests of the people one leads («Шууд
  // дарга» on their cards); hr.attendance.manage does the same for everybody.
  'hr.team.manage',
  // Payroll with KPI (ADR-0235): every run and payslip; the pay terms, templates, rates, runs,
  // advances, approval and reopening; scoring the work-evaluation KPI items (a manager, who sees
  // no amounts with this code alone). Everybody reads their own approved payslip without a code.
  'hr.payroll.view',
  'hr.payroll.manage',
  'hr.payroll.score',
  // ADR-0359 #10: approving a month sent for review, and reopening an approved one.
  'hr.payroll.approve',
  // Management reports (ADR-0108): the dashboard and the reports; costs, profit, margins and stock
  // values in them only with the second code.
  'reports.view',
  'reports.margins.view',
  // The expiry register (ADR-0172): reading, recording and correcting are open to all staff. These
  // are a record's status and archive with the home tiles; its liability; carrying old records.
  'expiry.items.manage',
  'expiry.liability.manage',
  'expiry.items.carry',
  // The customer chat of «Bto300» (ADR-0224): answering and closing every store's conversation;
  // only those of the stores on one's own weekly round (the sales rep); the bot's three texts.
  'chat.answer',
  'chat.answer_own',
  'chat.settings.manage',
  // «Асуудалтай бараа» (ADR-0230): the list per warehouse; counting the morning sheet in the staff
  // app; marking a product legitimate, zeroing its balance, approving a sheet and the settings.
  // Their own first segment keeps them a group of their own on the rights page.
  'problems.read',
  'problems.count',
  'problems.manage',
  // The phone AI order line (ADR-0232): the calls with their transcripts, the callbacks to work
  // through and the searches that found nothing; the line itself, its schedule, greeting and key.
  'phone.calls.read',
  'phone.lines.manage',
  // «Орчны хяналт» (ADR-0271): taking the cleaning photos (the cleaner); the daily readings of the
  // chillers, freezers and hall and rating the photos (the floor organiser); the check points and
  // cleaning tasks themselves.
  'facility.photos.take',
  'facility.checks.record',
  'facility.settings.manage',
  // The seller's evening photos of their department's shelves and their own handover reviews
  // (ADR-0273); the organiser reviews them with `facility.checks.record`.
  'facility.shelf.photos',
  // The camera operator's weekly check of the store's equipment (ADR-0393); the organiser confirms
  // it with `facility.checks.record`.
  'facility.equipment.check',
  // The company's Facebook Page (ADR-0276): answering its Messenger conversations in Bto;
  // publishing a kept marketing picture on the Page; connecting the Page (its token and app secret).
  'facebook.messages.answer',
  'facebook.posts.publish',
  'facebook.settings.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Managing users or roles is never delegable: these codes cannot be put into a custom role. */
export const ADMIN_ONLY_PERMISSIONS: readonly Permission[] = [
  'identity.users.manage',
  'identity.roles.manage',
];

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * What ADMIN keeps whatever is edited (ADR-0165 #3): without these nobody could open the roles
 * screen or repair a role, and a lost right could not be given back from the system.
 */
export const ADMIN_LOCKED_PERMISSIONS: readonly Permission[] = [
  'identity.users.read',
  ...ADMIN_ONLY_PERMISSIONS,
];

/** The module a permission belongs to: the first segment of its code. */
export type PermissionGroup = Permission extends `${infer Group}.${string}` ? Group : never;

export function permissionGroup(code: Permission): PermissionGroup {
  return code.slice(0, code.indexOf('.')) as PermissionGroup;
}

/** True for codes an admin may select when building a custom role. */
export function isAssignablePermission(value: Permission): boolean {
  return !ADMIN_ONLY_PERMISSIONS.includes(value);
}

/**
 * System roles (SPEC §3). Their permission sets start from `SYSTEM_ROLE_PERMISSIONS`; an admin's
 * ticks are kept as differences from it (`systemRolePermissions`, ADR-0165).
 */
export const SYSTEM_ROLES = [
  'ADMIN',
  'OFFICE',
  'PROCUREMENT',
  'WAREHOUSE',
  'ACCOUNTANT',
  'HR',
  'POS_CASHIER',
  'POS_SUPERVISOR',
  'FLOOR_ORGANIZER',
  'CCTV_OPERATOR',
  'SALES_REP',
  'DRIVER',
  'PRODUCT_SPECIALIST',
  'CLEANER',
  'SELLER',
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

export function isSystemRole(value: unknown): value is SystemRole {
  return typeof value === 'string' && (SYSTEM_ROLES as readonly string[]).includes(value);
}

/** ADMIN holds every permission; the other roles grow as their modules are built. */
export const SYSTEM_ROLE_PERMISSIONS: Readonly<Record<SystemRole, readonly Permission[]>> = {
  ADMIN: PERMISSIONS,
  // The office sees customer balances and invoices while entering orders (ADR-0060).
  OFFICE: [
    'partners.customers.read',
    'partners.customers.manage',
    // The office links stores to the customer app and reads them their codes (ADR-0079 #11).
    'partners.customer_app.manage',
    'sales.orders.read',
    'sales.orders.manage',
    'procurement.orders.read',
    'finance.read',
    'pos.read',
    // The office registers bonus card members and resets their PINs (owner 2026-10-28, ADR-0112).
    'pos.loyalty.manage',
    // What happens to goods near their date (ADR-0172 #4).
    'expiry.items.manage',
    // The office answers the stores' chat when a store asks for a person (ADR-0224 #5).
    'chat.answer',
    // And the messages people write to the company's Facebook Page (ADR-0276).
    'facebook.messages.answer',
  ],
  // Purchase orders by supplier (ADR-0115): managers and senior staff hold this role.
  PROCUREMENT: [
    'procurement.orders.read',
    'procurement.orders.edit',
    'procurement.orders.manage',
    'procurement.prices.read',
    // Who chases suppliers for their e-Barimt (ADR-0168).
    'ebarimt.check.read',
    'ebarimt.check.edit',
    // A city return goes back through the supplier (ADR-0172 #4).
    'expiry.items.manage',
  ],
  // Warehouse staff count goods in and out but never see costs; an admin approves adjustments.
  WAREHOUSE: [
    // The keeper confirms a hall's check of their warehouse's goods (ADR-0375).
    'sales.transfers.check',
    'inventory.locations.manage',
    'inventory.receipts.manage',
    'inventory.moves.manage',
    'inventory.adjustments.manage',
    'inventory.stocktakes.manage',
    'inventory.transfers.manage',
    // The accountant sends a goods issue, the keeper confirms their warehouse's part (ADR-0117).
    'inventory.issues.confirm',
    // The keeper sees why a product of their warehouse is on the problem list (ADR-0230).
    'problems.read',
    // Their warehouse's goods put on a supplier return being recorded (ADR-0328).
    // «Агуулахын буцаалт» (ADR-0351): the keeper confirms what arrived.
    'inventory.customer_returns.confirm',
    'inventory.supplier_returns.enter',
    'sales.orders.read',
    'sales.orders.pick',
    // Keepers type their own warehouse's quantities into an order while «Бэлдэж» (ADR-0115).
    'procurement.orders.read',
    'procurement.orders.edit',
    // What happens to goods near their date (ADR-0172 #4).
    'expiry.items.manage',
  ],
  // The accountant also types TINs the lookup cannot find (SPEC §5.3), sets credit terms, enters
  // the supplier prices of goods receipts (ADR-0033) and the products' e-Barimt data (ADR-0044).
  ACCOUNTANT: [
    'identity.settings.read',
    'identity.audit.read',
    'catalog.ebarimt.manage',
    'partners.customers.read',
    'partners.customers.manage',
    'partners.credit.manage',
    'inventory.costs.manage',
    // The accountant creates and sends goods issues; the keepers confirm them (ADR-0117).
    'inventory.issues.manage',
    // A supplier return's quantities and prices, and its approval (ADR-0328).
    // «Агуулахын буцаалт» (ADR-0351): the accountant records what the customer sends back.
    'inventory.customer_returns.enter',
    'inventory.supplier_returns.enter',
    'inventory.supplier_returns.approve',
    // The problem list's decisions end in a goods issue, the accountant's document (ADR-0230).
    'problems.read',
    'problems.manage',
    // The price check compares a receipt with its order's last prices (ADR-0115).
    'procurement.orders.read',
    'procurement.prices.read',
    'sales.orders.read',
    // The order's customer and payment method, until the goods leave (ADR-0180).
    'sales.orders.party',
    // A transfer order's moved quantities, corrected after the goods reached the store (ADR-0314).
    'sales.transfers.correct',
    // Finance I (ADR-0060): invoices, payments, credit notes and the journal are the accountant's.
    'finance.read',
    'finance.payments.record',
    'finance.invoices.manage',
    'finance.journal.manage',
    // A posted manual entry corrected: reversed and written again in one step (ADR-0323).
    'finance.journal.correct',
    // The month close and its reopen (ADR-0102 #1).
    'finance.periods.close',
    'finance.periods.reopen',
    // Settlement SMS to the customers (ADR-0216).
    'finance.sms.send',
    // The supermarket's shifts and their cash (ADR-0064 #3), and what the tills handed in (ADR-0310).
    'pos.read',
    'pos.handins.confirm',
    'pos.handins.cash',
    // Management reports with margins (ADR-0108 #5).
    'reports.view',
    'reports.margins.view',
    // The month's purchases against e-Barimt (ADR-0168).
    'ebarimt.check.read',
    'ebarimt.check.edit',
    'ebarimt.check.settings',
    // A store receiving approved at another price than the last receipt's (ADR-0272).
    'inventory.store_receivings.price_alerts',
    // Erkhet's lists against Bto's (ADR-0203): reading only; bringing Bto to Erkhet is the admin's.
    'erkhet.sync.read',
    // A record's status and who is liable for it (ADR-0172 #4).
    'expiry.items.manage',
    'expiry.liability.manage',
    // The month's payroll read and approved once HR sends it for review (ADR-0359 #10).
    'hr.payroll.view',
    'hr.payroll.approve',
  ],
  // Attendance (ADR-0131): the dashboard, the work sites, the schedule and the corrections. Liability
  // on the expiry register reads as pay (ADR-0172 #4).
  // Payroll (ADR-0235): HR keeps the terms and the runs and scores; a manager gets the score code
  // alone through a custom role or an admin's tick.
  HR: [
    'hr.attendance.view',
    'hr.attendance.manage',
    'hr.payroll.view',
    'hr.payroll.manage',
    'hr.payroll.score',
    'expiry.liability.manage',
  ],
  // Store staff request and receive transfers within the supermarket's write scope (ADR-0035),
  // and enter the suppliers' deliveries at the store (ADR-0272).
  POS_CASHIER: [
    'sales.transfers.check',
    'inventory.transfers.manage',
    'inventory.store_receivings.manage',
    'inventory.supplier_returns.enter',
    'pos.till.operate',
    // The hall's conversion orders (ADR-0309).
    'pos.conversions.manage',
  ],
  // The senior cashier approves returns and drawer opens at the till (owner 2026-10-16).
  POS_SUPERVISOR: [
    'sales.transfers.check',
    'inventory.transfers.manage',
    'inventory.store_receivings.manage',
    'inventory.supplier_returns.enter',
    'pos.till.operate',
    'pos.till.supervise',
    'pos.conversions.manage',
    // The one-minute code a cashier's void is approved with (ADR-0270).
    'pos.approval.codes',
    'pos.read',
    // What happens to goods near their date on the shelves (ADR-0172 #4).
    'expiry.items.manage',
    // The labels of the products whose price changed (ADR-0288).
    'pricing.labels.followup',
  ],
  // «Заалны зохион байгуулагч» (ADR-0270): the one-minute code for the tills' voids, in the staff
  // app; what happens to goods near their date on the shelves (ADR-0172 #4); the facility's day
  // sheet (ADR-0271); the supermarket's delivery notes reviewed and approved into a receipt (ADR-0272).
  FLOOR_ORGANIZER: [
    // Every transfer order's check of the hall, checked or not (ADR-0375).
    'sales.transfers.check',
    'pos.approval.codes',
    'pos.conversions.manage',
    'expiry.items.manage',
    'facility.checks.record',
    'inventory.store_receivings.approve',
    // A supplier return's quantities and prices, and its approval (ADR-0328).
    'inventory.supplier_returns.enter',
    'inventory.supplier_returns.approve',
    // The labels of the products whose price changed (ADR-0288).
    'pricing.labels.followup',
    // What the tills handed in, checked against their sales (ADR-0310).
    'pos.read',
    'pos.handins.confirm',
    // A cashier's cash typed and confirmed by hand where no count came from the till (ADR-0346).
    'pos.handins.cash',
    // «Тасарсан бараа»: a hall's outage charged to the staff chosen by hand (ADR-0337).
    'pos.stockouts.charge',
    'pos.stockouts.order',
    // «Супермаркетын буцаалт» (ADR-0350).
    'pos.returns.manage',
    // The roster, the shift swaps and the time requests of the people they lead (ADR-0391).
    'hr.team.manage',
  ],
  // «Камерчин» (ADR-0270): checks each void against the cameras in the staff app, and the store's
  // equipment once a week (ADR-0393).
  CCTV_OPERATOR: ['pos.voids.review', 'facility.equipment.check'],
  // The rep app only (ADR-0061 #5): not sales.orders.read/manage (other orders), not
  // partners.customers.read (credit data); /sales-rep/* serves what an order needs.
  // The chat of the stores on the rep's own round, nobody else's (ADR-0224 #5).
  SALES_REP: ['sales.orders.rep', 'chat.answer_own'],
  // The staff app's «Ачилт» only (ADR-0179): the picked orders to load, no other order data.
  DRIVER: ['sales.orders.load'],
  // «Барааны мэргэжилтэн» (ADR-0230): counts the morning sheet of the problem products of the
  // warehouses in their scope, in the staff app; decides nothing.
  PRODUCT_SPECIALIST: ['problems.read', 'problems.count'],
  // «Үйлчлэгч» (ADR-0271): the cleaning photos in the staff app, by the camera only.
  CLEANER: ['facility.photos.take'],
  // «Худалдагч» (ADR-0273): the evening shelf photos and their own handover reviews.
  // A supplier return's lines from the seller's own location (ADR-0328).
  // Price labels at the till's prices (owner 2026-12-12: «Бүх худалдагч нарт үнийн шошго хэвлэх эрх»).
  SELLER: [
    'facility.shelf.photos',
    'inventory.supplier_returns.enter',
    'pricing.labels.print',
    // «Хөдөлгөөн тулгах» (ADR-0375): the goods of the hall's transfer orders checked by scan.
    'sales.transfers.check',
  ],
};

/** One admin's tick on a system role, kept as a difference from the code (ADR-0165 #2). */
export interface RolePermissionOverride {
  readonly permissionCode: string;
  readonly granted: boolean;
}

/**
 * A system role's rights: the code's set, plus what an admin ticked, minus what an admin unticked
 * (ADR-0165 #2). A right a later version adds to the code therefore still reaches an edited role.
 */
export function systemRolePermissions(
  role: SystemRole,
  overrides: readonly RolePermissionOverride[],
): Permission[] {
  const held = new Set<Permission>(SYSTEM_ROLE_PERMISSIONS[role]);
  for (const { permissionCode, granted } of overrides) {
    if (!isPermission(permissionCode)) continue;
    if (granted) held.add(permissionCode);
    else held.delete(permissionCode);
  }
  if (role === 'ADMIN') for (const code of ADMIN_LOCKED_PERMISSIONS) held.add(code);
  return PERMISSIONS.filter((code) => held.has(code));
}

/** The differences to store for the rights an admin ticked on a system role. */
export function systemRoleOverrides(
  role: SystemRole,
  ticked: readonly Permission[],
): { permissionCode: Permission; granted: boolean }[] {
  const defaults = new Set<Permission>(SYSTEM_ROLE_PERMISSIONS[role]);
  const chosen = new Set<Permission>(ticked);
  return PERMISSIONS.flatMap((permissionCode) => {
    if (chosen.has(permissionCode) === defaults.has(permissionCode)) return [];
    return [{ permissionCode, granted: chosen.has(permissionCode) }];
  });
}

/** Staff login names: lowercase Latin letters, digits and `._-`, 3–32 characters. */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * The internal login name a staff record gets from its phone (ADR-0128 #2): `p` + the 8 local
 * digits, never typed and never shown; `suffix` resolves a clash with an older, typed name.
 */
export function usernameFromPhone(phoneE164: string, suffix = 0): string {
  const base = `p${phoneE164.slice(-8)}`;
  return suffix > 0 ? `${base}-${suffix}` : base;
}

/** What a staff member typed to sign in (ADR-0128 #1): a phone in any local form, or a login name. */
export type StaffLogin =
  | { readonly kind: 'PHONE'; readonly value: string }
  | { readonly kind: 'USERNAME'; readonly value: string };

/**
 * A value that normalises to a Mongolian phone is a PHONE (E.164); anything else is a USERNAME
 * (trimmed, lower-cased). The api looks a USERNAME up only on records without a phone yet.
 */
export function parseStaffLogin(value: string): StaffLogin {
  const phone = normalizeMnPhone(value);
  if (phone) return { kind: 'PHONE', value: phone };
  return { kind: 'USERNAME', value: normalizeUsername(value) };
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordProblem = 'TOO_SHORT' | 'TOO_LONG' | 'SAME_AS_USERNAME' | 'SAME_AS_PHONE';

/** Passwords are compared and hashed in Unicode NFC so the same text typed on any device matches. */
export function normalizePassword(value: string): string {
  return value.normalize('NFC');
}

/**
 * The password policy shared by the API (authoritative) and the web forms (instant feedback):
 * never the login name, and never the staff member's own phone (ADR-0128 #5), with or without
 * the country code.
 */
export function checkPassword(
  password: string,
  username: string,
  phone?: string | null,
): PasswordProblem | null {
  const normalized = normalizePassword(password);
  const length = [...normalized].length;
  if (length < PASSWORD_MIN_LENGTH) return 'TOO_SHORT';
  if (length > PASSWORD_MAX_LENGTH) return 'TOO_LONG';
  if (normalized.toLowerCase() === normalizeUsername(username)) return 'SAME_AS_USERNAME';
  const ownPhone = phone ? normalizeMnPhone(phone) : null;
  if (ownPhone && normalizeMnPhone(normalized) === ownPhone) return 'SAME_AS_PHONE';
  return null;
}

export * from './staff-app-menus';
