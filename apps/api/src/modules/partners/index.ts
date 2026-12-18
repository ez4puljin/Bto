// Public API of the partners module (docs/modules/partners.md). Other modules import only this
// file; named exports only (ESLint G2 rejects `export *`).
export {
  CUSTOMER_CHANGED_HOOK,
  CUSTOMER_DEBT_READER,
  type CustomerDebtReader,
  type CustomerOverdue,
  type CustomerChangedHook,
  type CustomerPartyFacts,
  SUPPLIER_CHANGED_HOOK,
  type SupplierChangedHook,
  type SupplierPartyFacts,
  PARTNER_SET_RESOLVER,
  type PartnerSetEntity,
  type PartnerSetResolver,
} from './hooks';
export { PartnersHttpModule, PartnersModule, PartnersWorkerModule } from './partners.module';
export { PartnerLinksService } from './services/partner-links.service';
export { PartnerSegmentsService } from './services/partner-segments.service';
export {
  type ContactInput,
  CustomerContactsService,
  type SupplierContact,
  SupplierContactsService,
} from './services/contacts.service';
export {
  type AddressInput,
  type AddressSnapshot,
  CustomerAddressesService,
  type GpsSource,
} from './services/customer-addresses.service';
export {
  type CustomerCategory,
  CustomerCategoriesService,
} from './services/customer-categories.service';
export {
  type SupplierCategory,
  SupplierCategoriesService,
} from './services/supplier-categories.service';
export {
  type CreditInput,
  type CreditTerms,
  type CustomerDetail,
  type CustomerDirectoryEntry,
  type CustomerInput,
  type CustomerPatch,
  type CustomerSummary,
  CustomersService,
  type LocatedCustomer,
  type LockedCustomer,
  type PartnerStatus,
  type TillCustomer,
} from './services/customers.service';
export {
  type ProductSupplierLink,
  ProductSuppliersService,
  type SupplierProduct,
} from './services/product-suppliers.service';
export {
  type Supplier,
  type SupplierDetail,
  type SupplierInput,
  type SupplierPatch,
  type SupplierSummary,
  SuppliersService,
} from './services/suppliers.service';
