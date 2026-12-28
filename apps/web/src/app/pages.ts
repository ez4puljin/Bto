import { lazyPage } from '@/app/lazy-page';

/**
 * Every page but the sign-in, each in a chunk of its own that is read when the page is first opened
 * (`lazy-page.tsx`): a weak PC parses the shell and the page it shows, never the other two hundred.
 * A new page is added here and put on its address in `router.tsx`.
 */

export const ChatPage = lazyPage(() => import('@/features/chat/chat-page'), 'ChatPage');
export const ChatSettingsPage = lazyPage(
  () => import('@/features/chat/settings-page'),
  'ChatSettingsPage',
);
export const FacebookInboxPage = lazyPage(
  () => import('@/features/facebook/inbox-page'),
  'FacebookInboxPage',
);
export const FacebookPostsPage = lazyPage(
  () => import('@/features/facebook/posts-page'),
  'FacebookPostsPage',
);
export const FacebookSettingsPage = lazyPage(
  () => import('@/features/facebook/settings-page'),
  'FacebookSettingsPage',
);
export const AccountPage = lazyPage(() => import('@/features/auth/account-page'), 'AccountPage');
export const AppDownloadPage = lazyPage(
  () => import('@/features/app-download/app-download-page'),
  'AppDownloadPage',
);
export const SetPasswordPage = lazyPage(
  () => import('@/features/auth/set-password-page'),
  'SetPasswordPage',
);
export const BarcodeLookupPage = lazyPage(
  () => import('@/features/catalog/barcode-lookup-page'),
  'BarcodeLookupPage',
);
export const FreightClassesPage = lazyPage(
  () => import('@/features/catalog/freight-classes-page'),
  'FreightClassesPage',
);
export const CategoriesPage = lazyPage(
  () => import('@/features/catalog/masters-pages'),
  'CategoriesPage',
);
export const UomsPage = lazyPage(() => import('@/features/catalog/masters-pages'), 'UomsPage');
export const ProductCreatePage = lazyPage(
  () => import('@/features/catalog/product-create-page'),
  'ProductCreatePage',
);
export const ProductPage = lazyPage(() => import('@/features/catalog/product-page'), 'ProductPage');
export const ProductsPage = lazyPage(
  () => import('@/features/catalog/products-page'),
  'ProductsPage',
);
export const ReadinessPage = lazyPage(
  () => import('@/features/catalog/readiness-page'),
  'ReadinessPage',
);
export const AuditPage = lazyPage(() => import('@/features/identity/audit-page'), 'AuditPage');
export const CompanyPage = lazyPage(() => import('@/features/company/company-page'), 'CompanyPage');
export const BranchesPage = lazyPage(() => import('@/features/identity/org-pages'), 'BranchesPage');
export const WarehousesPage = lazyPage(
  () => import('@/features/identity/org-pages'),
  'WarehousesPage',
);
export const SettingsPage = lazyPage(
  () => import('@/features/identity/settings-page'),
  'SettingsPage',
);
export const StructurePage = lazyPage(
  () => import('@/features/identity/structure-page'),
  'StructurePage',
);
export const AdjustmentPage = lazyPage(
  () => import('@/features/inventory/adjustments-pages'),
  'AdjustmentPage',
);
export const AdjustmentsPage = lazyPage(
  () => import('@/features/inventory/adjustments-pages'),
  'AdjustmentsPage',
);
export const BinsPage = lazyPage(() => import('@/features/inventory/bins-page'), 'BinsPage');
export const ExpiryPage = lazyPage(() => import('@/features/expiry/expiry-page'), 'ExpiryPage');
export const ExpiryPrintPage = lazyPage(
  () => import('@/features/expiry/expiry-print-page'),
  'ExpiryPrintPage',
);
export const StockProblemSheetPage = lazyPage(
  () => import('@/features/stock-problems/sheet-page'),
  'StockProblemSheetPage',
);
export const StockProblemSheetPrintPage = lazyPage(
  () => import('@/features/stock-problems/sheet-print-page'),
  'StockProblemSheetPrintPage',
);
export const StockProblemsPage = lazyPage(
  () => import('@/features/stock-problems/stock-problems-page'),
  'StockProblemsPage',
);
export const ProductMovementsPrintPage = lazyPage(
  () => import('@/features/inventory/product-movements-print-page'),
  'ProductMovementsPrintPage',
);
export const StockCountPrintPage = lazyPage(
  () => import('@/features/inventory/stock-count-print-page'),
  'StockCountPrintPage',
);
export const LowStockPage = lazyPage(
  () => import('@/features/inventory/low-stock-page'),
  'LowStockPage',
);
export const StockOutsPage = lazyPage(
  () => import('@/features/inventory/stock-outs-page'),
  'StockOutsPage',
);
export const BinMovesPage = lazyPage(
  () => import('@/features/inventory/moves-page'),
  'BinMovesPage',
);
export const IssueConfirmPage = lazyPage(
  () => import('@/features/inventory/issue-confirm-page'),
  'IssueConfirmPage',
);
export const IssuePrintPage = lazyPage(
  () => import('@/features/inventory/issue-print-page'),
  'IssuePrintPage',
);
export const DoorLocksPage = lazyPage(
  () => import('@/features/inventory/door-locks-page'),
  'DoorLocksPage',
);
export const IssuePage = lazyPage(() => import('@/features/inventory/issues-pages'), 'IssuePage');
export const IssuesPage = lazyPage(() => import('@/features/inventory/issues-pages'), 'IssuesPage');
export const CustomerReturnPage = lazyPage(
  () => import('@/features/finance/customer-returns-page'),
  'CustomerReturnPage',
);
export const CustomerReturnsPage = lazyPage(
  () => import('@/features/finance/customer-returns-page'),
  'CustomerReturnsPage',
);
export const CustomerReturnPrintPage = lazyPage(
  () => import('@/features/inventory/customer-return-print-page'),
  'CustomerReturnPrintPage',
);
export const SupplierReturnPrintPage = lazyPage(
  () => import('@/features/inventory/supplier-return-print-page'),
  'SupplierReturnPrintPage',
);
export const SupplierReturnPage = lazyPage(
  () => import('@/features/inventory/supplier-returns-pages'),
  'SupplierReturnPage',
);
export const SupplierReturnsPage = lazyPage(
  () => import('@/features/inventory/supplier-returns-pages'),
  'SupplierReturnsPage',
);
export const ReceiptPrintPage = lazyPage(
  () => import('@/features/inventory/receipt-print-page'),
  'ReceiptPrintPage',
);
export const ReceiptNotePage = lazyPage(
  () => import('@/features/inventory/receipt-note-page'),
  'ReceiptNotePage',
);
export const ReceiptNoteStartPage = lazyPage(
  () => import('@/features/inventory/receipt-note-start-page'),
  'ReceiptNoteStartPage',
);
export const ArchivePage = lazyPage(
  () => import('@/features/inventory/archive-page'),
  'ArchivePage',
);
export const ReceiptPage = lazyPage(
  () => import('@/features/inventory/receipts-pages'),
  'ReceiptPage',
);
export const ArrivalsPage = lazyPage(
  () => import('@/features/inventory/arrivals-page'),
  'ArrivalsPage',
);
export const ReceiptsPage = lazyPage(
  () => import('@/features/inventory/receipts-pages'),
  'ReceiptsPage',
);
export const MovementsPage = lazyPage(
  () => import('@/features/inventory/movements-page'),
  'MovementsPage',
);
export const StockPage = lazyPage(() => import('@/features/inventory/stock-pages'), 'StockPage');
export const StockProductPage = lazyPage(
  () => import('@/features/inventory/stock-pages'),
  'StockProductPage',
);
export const StockCountPage = lazyPage(
  () => import('@/features/inventory/stock-count-page'),
  'StockCountPage',
);
export const StockCountVariancePage = lazyPage(
  () => import('@/features/inventory/stock-counts-pages'),
  'StockCountVariancePage',
);
export const StockCountsPage = lazyPage(
  () => import('@/features/inventory/stock-counts-pages'),
  'StockCountsPage',
);
export const StocktakePage = lazyPage(
  () => import('@/features/inventory/stocktakes-pages'),
  'StocktakePage',
);
export const StocktakesPage = lazyPage(
  () => import('@/features/inventory/stocktakes-pages'),
  'StocktakesPage',
);
export const ImportPage = lazyPage(() => import('@/features/imports/imports-pages'), 'ImportPage');
export const ImportsPage = lazyPage(
  () => import('@/features/imports/imports-pages'),
  'ImportsPage',
);
export const AppNoticesPage = lazyPage(
  () => import('@/features/notifications/notice-pages'),
  'AppNoticesPage',
);
export const DiscountProgramCreatePage = lazyPage(
  () => import('@/features/pricing/discount-form'),
  'DiscountProgramCreatePage',
);
export const DiscountProgramEditPage = lazyPage(
  () => import('@/features/pricing/discount-form'),
  'DiscountProgramEditPage',
);
export const DiscountProgramPage = lazyPage(
  () => import('@/features/pricing/discount-pages'),
  'DiscountProgramPage',
);
export const DiscountProgramsPage = lazyPage(
  () => import('@/features/pricing/discount-pages'),
  'DiscountProgramsPage',
);
export const PendingProductsPage = lazyPage(
  () => import('@/features/pricing/pending-products-page'),
  'PendingProductsPage',
);
export const PriceChangesPage = lazyPage(
  () => import('@/features/pricing/price-changes-page'),
  'PriceChangesPage',
);
export const PriceReviewsPage = lazyPage(
  () => import('@/features/pricing/price-reviews-page'),
  'PriceReviewsPage',
);
export const PriceProfileCreatePage = lazyPage(
  () => import('@/features/pricing/profile-form'),
  'PriceProfileCreatePage',
);
export const PriceProfileEditPage = lazyPage(
  () => import('@/features/pricing/profile-form'),
  'PriceProfileEditPage',
);
export const PriceProfilePage = lazyPage(
  () => import('@/features/pricing/profile-pages'),
  'PriceProfilePage',
);
export const PriceProfilesRedirect = lazyPage(
  () => import('@/features/pricing/profile-pages'),
  'PriceProfilesRedirect',
);
export const PriceQuotePage = lazyPage(
  () => import('@/features/pricing/quote-page'),
  'PriceQuotePage',
);
export const SupplierPricingPage = lazyPage(
  () => import('@/features/pricing/supplier-pricing-page'),
  'SupplierPricingPage',
);
export const SalesOrderNewPage = lazyPage(
  () => import('@/features/sales/orders-pages'),
  'SalesOrderNewPage',
);
export const SalesOrderPage = lazyPage(
  () => import('@/features/sales/orders-pages'),
  'SalesOrderPage',
);
export const SalesBatchPrintPage = lazyPage(
  () => import('@/features/sales/print-page'),
  'SalesBatchPrintPage',
);
export const SalesOrderPrintPage = lazyPage(
  () => import('@/features/sales/print-page'),
  'SalesOrderPrintPage',
);
export const BatchSheetPrintPage = lazyPage(
  () => import('@/features/sales/batch-sheet-page'),
  'BatchSheetPrintPage',
);
export const DocumentTemplateEditorPage = lazyPage(
  () => import('@/features/sales/document-template-editor'),
  'DocumentTemplateEditorPage',
);
export const DocumentTemplatesPage = lazyPage(
  () => import('@/features/sales/document-templates-page'),
  'DocumentTemplatesPage',
);
export const SalesSettingsPage = lazyPage(
  () => import('@/features/sales/settings-page'),
  'SalesSettingsPage',
);
export const SalesWorkPage = lazyPage(() => import('@/features/sales/work-page'), 'SalesWorkPage');
export const SegmentEditorPage = lazyPage(
  () => import('@/features/segments/segment-pages'),
  'SegmentEditorPage',
);
export const SegmentPage = lazyPage(
  () => import('@/features/segments/segment-pages'),
  'SegmentPage',
);
export const SegmentsPage = lazyPage(
  () => import('@/features/segments/segment-pages'),
  'SegmentsPage',
);
export const LocationMovePage = lazyPage(
  () => import('@/features/inventory/location-moves-pages'),
  'LocationMovePage',
);
export const LocationMovesPage = lazyPage(
  () => import('@/features/inventory/location-moves-pages'),
  'LocationMovesPage',
);
export const TransferCorrectionsPage = lazyPage(
  () => import('@/features/inventory/transfer-corrections-page'),
  'TransferCorrectionsPage',
);
export const TransferCheckPage = lazyPage(
  () => import('@/features/inventory/transfer-checks-pages'),
  'TransferCheckPage',
);
export const TransferChecksPage = lazyPage(
  () => import('@/features/inventory/transfer-checks-pages'),
  'TransferChecksPage',
);
export const TransferPage = lazyPage(
  () => import('@/features/inventory/transfers-pages'),
  'TransferPage',
);
export const TransfersPage = lazyPage(
  () => import('@/features/inventory/transfers-pages'),
  'TransfersPage',
);
export const CustomerCreatePage = lazyPage(
  () => import('@/features/partners/customer-create-page'),
  'CustomerCreatePage',
);
export const CustomerPage = lazyPage(
  () => import('@/features/partners/customer-page'),
  'CustomerPage',
);
export const CustomerCategoriesPage = lazyPage(
  () => import('@/features/partners/customer-categories-page'),
  'CustomerCategoriesPage',
);
export const CustomersPage = lazyPage(
  () => import('@/features/partners/customers-page'),
  'CustomersPage',
);
export const SupplierCategoriesPage = lazyPage(
  () => import('@/features/partners/supplier-categories-page'),
  'SupplierCategoriesPage',
);
export const SupplierCreatePage = lazyPage(
  () => import('@/features/partners/supplier-pages'),
  'SupplierCreatePage',
);
export const SupplierPage = lazyPage(
  () => import('@/features/partners/supplier-pages'),
  'SupplierPage',
);
export const SuppliersPage = lazyPage(
  () => import('@/features/partners/supplier-pages'),
  'SuppliersPage',
);
export const HomePage = lazyPage(() => import('@/features/home/home-page'), 'HomePage');
export const PurchaseOrderPrintPage = lazyPage(
  () => import('@/features/procurement/orders-pages'),
  'PurchaseOrderPrintPage',
);
export const PurchaseOrdersPage = lazyPage(
  () => import('@/features/procurement/orders-pages'),
  'PurchaseOrdersPage',
);
export const PurchaseOrderDetailPage = lazyPage(
  () => import('@/features/procurement/order-detail-page'),
  'PurchaseOrderDetailPage',
);
export const PurchaseOrderOverviewPage = lazyPage(
  () => import('@/features/procurement/order-overview-page'),
  'PurchaseOrderOverviewPage',
);
export const PurchaseOrderHistoryPage = lazyPage(
  () => import('@/features/procurement/order-history-page'),
  'PurchaseOrderHistoryPage',
);
export const TrucksPage = lazyPage(
  () => import('@/features/procurement/trucks-page'),
  'TrucksPage',
);
export const PurchasePlanPage = lazyPage(
  () => import('@/features/procurement/plan-page'),
  'PurchasePlanPage',
);
export const ReorderPage = lazyPage(
  () => import('@/features/procurement/reorder-page'),
  'ReorderPage',
);
export const ReceiptReceivePage = lazyPage(
  () => import('@/features/inventory/receipt-receive-page'),
  'ReceiptReceivePage',
);
export const ModulePage = lazyPage(() => import('@/features/home/module-page'), 'ModulePage');
export const AiPage = lazyPage(() => import('@/features/ai/ai-page'), 'AiPage');
export const AccountLedgerPage = lazyPage(
  () => import('@/features/finance/accounts-page'),
  'AccountLedgerPage',
);
export const AccountsPage = lazyPage(
  () => import('@/features/finance/accounts-page'),
  'AccountsPage',
);
export const OpeningCheckPage = lazyPage(
  () => import('@/features/finance/opening-check-pages'),
  'OpeningCheckPage',
);
export const OpeningCheckPrintPage = lazyPage(
  () => import('@/features/finance/opening-check-pages'),
  'OpeningCheckPrintPage',
);
export const PeriodsPage = lazyPage(() => import('@/features/finance/periods-page'), 'PeriodsPage');
export const TrialBalancePage = lazyPage(
  () => import('@/features/finance/reports-pages'),
  'TrialBalancePage',
);
export const TrialBalancePrintPage = lazyPage(
  () => import('@/features/finance/reports-pages'),
  'TrialBalancePrintPage',
);
export const VatPrintPage = lazyPage(
  () => import('@/features/finance/reports-pages'),
  'VatPrintPage',
);
export const VatReportPage = lazyPage(
  () => import('@/features/finance/reports-pages'),
  'VatReportPage',
);
export const CashPage = lazyPage(() => import('@/features/finance/cash-page'), 'CashPage');
export const CustomerBalancesPage = lazyPage(
  () => import('@/features/finance/customer-balances-page'),
  'CustomerBalancesPage',
);
export const CustomerLedgerPage = lazyPage(
  () => import('@/features/finance/customer-ledger-page'),
  'CustomerLedgerPage',
);
export const SettlementSmsPage = lazyPage(
  () => import('@/features/sms/settlement-sms-page'),
  'SettlementSmsPage',
);
export const SupplierBalancesPage = lazyPage(
  () => import('@/features/finance/supplier-payables-pages'),
  'SupplierBalancesPage',
);
export const SupplierLedgerPage = lazyPage(
  () => import('@/features/finance/supplier-payables-pages'),
  'SupplierLedgerPage',
);
export const EbarimtPage = lazyPage(
  () => import('@/features/ebarimt-check/ebarimt-page'),
  'EbarimtPage',
);
export const ErkhetSyncPage = lazyPage(
  () => import('@/features/erkhet/erkhet-sync-page'),
  'ErkhetSyncPage',
);
export const ErkhetStockPage = lazyPage(
  () => import('@/features/erkhet-stock/erkhet-stock-page'),
  'ErkhetStockPage',
);
export const ErxesPage = lazyPage(() => import('@/features/erxes/erxes-page'), 'ErxesPage');
export const FinanceSettingsPage = lazyPage(
  () => import('@/features/finance/finance-settings-page'),
  'FinanceSettingsPage',
);
export const InvoicesPage = lazyPage(
  () => import('@/features/finance/invoices-page'),
  'InvoicesPage',
);
export const BankStatementsPage = lazyPage(
  () => import('@/features/finance/bank-statements-page'),
  'BankStatementsPage',
);
export const StatementPrintPage = lazyPage(
  () => import('@/features/finance/statements-page'),
  'StatementPrintPage',
);
export const StatementsPage = lazyPage(
  () => import('@/features/finance/statements-page'),
  'StatementsPage',
);
export const RepVisitsPage = lazyPage(
  () => import('@/features/sales/visits-page'),
  'RepVisitsPage',
);
export const TransactionsPage = lazyPage(
  () => import('@/features/finance/transactions-page'),
  'TransactionsPage',
);
export const JournalPage = lazyPage(() => import('@/features/finance/journal-page'), 'JournalPage');
export const PaymentsPage = lazyPage(
  () => import('@/features/finance/payments-page'),
  'PaymentsPage',
);
export const EbarimtReceiptPrintPage = lazyPage(
  () => import('@/features/finance/ebarimt-receipt-print-page'),
  'EbarimtReceiptPrintPage',
);
export const EbarimtReceiptsPage = lazyPage(
  () => import('@/features/finance/ebarimt-receipts-page'),
  'EbarimtReceiptsPage',
);
export const InvoicePrintPage = lazyPage(
  () => import('@/features/finance/print-pages'),
  'InvoicePrintPage',
);
export const PaymentPrintPage = lazyPage(
  () => import('@/features/finance/print-pages'),
  'PaymentPrintPage',
);
export const AgingPage = lazyPage(() => import('@/features/reports/aging-page'), 'AgingPage');
export const AgingPrintPage = lazyPage(
  () => import('@/features/reports/aging-page'),
  'AgingPrintPage',
);
export const MoneyLedgerPage = lazyPage(
  () => import('@/features/reports/books/ledger-pages'),
  'MoneyLedgerPage',
);
export const PartyLedgerPage = lazyPage(
  () => import('@/features/reports/books/ledger-pages'),
  'PartyLedgerPage',
);
export const ProductSalesPage = lazyPage(
  () => import('@/features/reports/books/product-sales-page'),
  'ProductSalesPage',
);
export const StockBalancePage = lazyPage(
  () => import('@/features/reports/books/stock-balance-page'),
  'StockBalancePage',
);
export const StockDocumentsPage = lazyPage(
  () => import('@/features/reports/books/stock-documents-page'),
  'StockDocumentsPage',
);
export const DashboardPage = lazyPage(
  () => import('@/features/reports/dashboard-page'),
  'DashboardPage',
);
export const DashboardPrintPage = lazyPage(
  () => import('@/features/reports/dashboard-page'),
  'DashboardPrintPage',
);
export const ProfitBoardPage = lazyPage(
  () => import('@/features/reports/profit-board-page'),
  'ProfitBoardPage',
);
export const ProfitPage = lazyPage(() => import('@/features/reports/profit-page'), 'ProfitPage');
export const ProfitPrintPage = lazyPage(
  () => import('@/features/reports/profit-page'),
  'ProfitPrintPage',
);
export const StockPrintPage = lazyPage(
  () => import('@/features/reports/stock-page'),
  'StockPrintPage',
);
export const StockReportPage = lazyPage(
  () => import('@/features/reports/stock-page'),
  'StockReportPage',
);
export const ReceivedProductsPage = lazyPage(
  () => import('@/features/reports/received-products-page'),
  'ReceivedProductsPage',
);
export const SupplierSalesPage = lazyPage(
  () => import('@/features/reports/supplier-sales-page'),
  'SupplierSalesPage',
);
export const WarehouseProgressPage = lazyPage(
  () => import('@/features/reports/warehouse-progress-page'),
  'WarehouseProgressPage',
);
export const WarehouseProgressReportPage = lazyPage(
  () => import('@/features/reports/warehouse-progress-report-page'),
  'WarehouseProgressReportPage',
);
export const SuppliersPrintPage = lazyPage(
  () => import('@/features/reports/suppliers-page'),
  'SuppliersPrintPage',
);
export const SuppliersReportPage = lazyPage(
  () => import('@/features/reports/suppliers-page'),
  'SuppliersReportPage',
);
export const AiReportsPage = lazyPage(() => import('@/features/ai/reports-page'), 'AiReportsPage');
export const MarketingPage = lazyPage(
  () => import('@/features/marketing/marketing-page'),
  'MarketingPage',
);
export const AppContactsPage = lazyPage(
  () => import('@/features/app-settings/contacts-page'),
  'AppContactsPage',
);
export const AppGeneralPage = lazyPage(
  () => import('@/features/app-settings/general-page'),
  'AppGeneralPage',
);
export const AppHomePage = lazyPage(
  () => import('@/features/app-settings/home-page'),
  'AppHomePage',
);
export const AppOrdersPage = lazyPage(
  () => import('@/features/app-settings/orders-page'),
  'AppOrdersPage',
);
export const AppProductsPage = lazyPage(
  () => import('@/features/app-settings/products-page'),
  'AppProductsPage',
);
export const AppStaffMenusPage = lazyPage(
  () => import('@/features/app-settings/staff-menus-page'),
  'AppStaffMenusPage',
);
export const AppStoresPage = lazyPage(
  () => import('@/features/app-settings/stores-page'),
  'AppStoresPage',
);
export const AttendanceDashboardPage = lazyPage(
  () => import('@/features/hr/dashboard-page'),
  'AttendanceDashboardPage',
);
export const AttendanceDaysPage = lazyPage(
  () => import('@/features/hr/days-page'),
  'AttendanceDaysPage',
);
export const AttendanceSetupPage = lazyPage(
  () => import('@/features/hr/setup-page'),
  'AttendanceSetupPage',
);
export const DivisionsPage = lazyPage(
  () => import('@/features/hr/divisions-page'),
  'DivisionsPage',
);
export const HrReportPage = lazyPage(() => import('@/features/hr/report-page'), 'HrReportPage');
export const CleaningMonthPage = lazyPage(
  () => import('@/features/facility/cleaning-month-page'),
  'CleaningMonthPage',
);
export const EquipmentPage = lazyPage(
  () => import('@/features/facility/equipment-page'),
  'EquipmentPage',
);
export const HandoverPage = lazyPage(
  () => import('@/features/facility/handover-page'),
  'HandoverPage',
);
export const FacilityMediaPage = lazyPage(
  () => import('@/features/facility/media-page'),
  'FacilityMediaPage',
);
export const PhotoPunchesPage = lazyPage(
  () => import('@/features/hr/photo-punches-page'),
  'PhotoPunchesPage',
);
export const RequestsPage = lazyPage(() => import('@/features/hr/requests-page'), 'RequestsPage');
export const RosterPage = lazyPage(() => import('@/features/hr/roster-page'), 'RosterPage');
export const SchedulesPage = lazyPage(
  () => import('@/features/hr/schedules-page'),
  'SchedulesPage',
);
export const StaffPage = lazyPage(() => import('@/features/hr/staff-page'), 'StaffPage');
export const PositionsPage = lazyPage(
  () => import('@/features/hr/positions-page'),
  'PositionsPage',
);
export const CalendarPage = lazyPage(
  () => import('@/features/hr/community/calendar-page'),
  'CalendarPage',
);
export const FeedbackPage = lazyPage(
  () => import('@/features/hr/community/feedback-page'),
  'FeedbackPage',
);
export const MessagesPage = lazyPage(
  () => import('@/features/hr/community/messages-page'),
  'MessagesPage',
);
export const PollsPage = lazyPage(() => import('@/features/hr/community/polls-page'), 'PollsPage');
export const SharesPage = lazyPage(
  () => import('@/features/hr/community/shares-page'),
  'SharesPage',
);
export const SitesPage = lazyPage(() => import('@/features/hr/community/sites-page'), 'SitesPage');
export const HrHomePage = lazyPage(() => import('@/features/hr/home-page'), 'HrHomePage');
export const PayrollAdvancesPage = lazyPage(
  () => import('@/features/payroll/advances-page'),
  'PayrollAdvancesPage',
);
export const PayrollPositionKpisPage = lazyPage(
  () => import('@/features/payroll/position-kpis-page'),
  'PayrollPositionKpisPage',
);
export const PositionKpisPrintPage = lazyPage(
  () => import('@/features/payroll/positions-print-page'),
  'PositionKpisPrintPage',
);
export const PayrollRunPage = lazyPage(
  () => import('@/features/payroll/run-page'),
  'PayrollRunPage',
);
export const PayrollRunPrintPage = lazyPage(
  () => import('@/features/payroll/run-print-page'),
  'PayrollRunPrintPage',
);
export const PayrollRunsPage = lazyPage(
  () => import('@/features/payroll/runs-page'),
  'PayrollRunsPage',
);
export const PayrollTurnsPage = lazyPage(
  () => import('@/features/payroll/turns-page'),
  'PayrollTurnsPage',
);
export const PayrollRatingsPage = lazyPage(
  () => import('@/features/payroll/ratings-page'),
  'PayrollRatingsPage',
);
export const PayrollScoringPage = lazyPage(
  () => import('@/features/payroll/scoring-page'),
  'PayrollScoringPage',
);
export const PayrollSettingsPage = lazyPage(
  () => import('@/features/payroll/settings-page'),
  'PayrollSettingsPage',
);
export const PayrollTemplatesPage = lazyPage(
  () => import('@/features/payroll/templates-page'),
  'PayrollTemplatesPage',
);
export const PayrollTermsPage = lazyPage(
  () => import('@/features/payroll/terms-page'),
  'PayrollTermsPage',
);
export const InsightsPage = lazyPage(
  () => import('@/features/hr/insights/insights-page'),
  'InsightsPage',
);
export const EmployeePage = lazyPage(() => import('@/features/hr/employee-page'), 'EmployeePage');
export const OldUserRedirect = lazyPage(
  () => import('@/features/hr/employee-page'),
  'OldUserRedirect',
);
export const OldUsersRedirect = lazyPage(
  () => import('@/features/hr/employee-page'),
  'OldUsersRedirect',
);
export const BannersPage = lazyPage(
  () => import('@/features/customer-app/banners-page'),
  'BannersPage',
);
export const PosCashiersPage = lazyPage(
  () => import('@/features/pos/cashiers-page'),
  'PosCashiersPage',
);
export const PosLoyaltyMembersPage = lazyPage(
  () => import('@/features/pos/loyalty-members-page'),
  'PosLoyaltyMembersPage',
);
export const PosQuickButtonsPage = lazyPage(
  () => import('@/features/pos/quick-buttons-page'),
  'PosQuickButtonsPage',
);
export const ReceiptTemplateEditorPage = lazyPage(
  () => import('@/features/pos/receipt-template-editor'),
  'ReceiptTemplateEditorPage',
);
export const ReceiptTemplatesPage = lazyPage(
  () => import('@/features/pos/receipt-templates-page'),
  'ReceiptTemplatesPage',
);
export const PosSalesPage = lazyPage(() => import('@/features/pos/sales-page'), 'PosSalesPage');
export const PosSalePrintPage = lazyPage(
  () => import('@/features/pos/sale-print-page'),
  'PosSalePrintPage',
);
export const PriceLabelsPage = lazyPage(
  () => import('@/features/pricing/price-labels-page'),
  'PriceLabelsPage',
);
export const PosSettingsPage = lazyPage(
  () => import('@/features/pos/settings-page'),
  'PosSettingsPage',
);
export const PosTillSettingsPage = lazyPage(
  () => import('@/features/pos/till-settings-page'),
  'PosTillSettingsPage',
);
export const PosHandinsPage = lazyPage(
  () => import('@/features/pos/handins-page'),
  'PosHandinsPage',
);
export const SalesPlansPage = lazyPage(() => import('@/features/pos/plans-page'), 'SalesPlansPage');
export const SalesProgressPage = lazyPage(
  () => import('@/features/pos/progress-page'),
  'SalesProgressPage',
);
export const PosShiftsPage = lazyPage(() => import('@/features/pos/shifts-page'), 'PosShiftsPage');
export const PosTestTillPage = lazyPage(
  () => import('@/features/pos/test-till-page'),
  'PosTestTillPage',
);
export const PosConversionDetailPage = lazyPage(
  () => import('@/features/pos/conversion-detail-page'),
  'PosConversionDetailPage',
);
export const PosConversionsPage = lazyPage(
  () => import('@/features/pos/conversions-page'),
  'PosConversionsPage',
);
export const OfficeReturnReceiptPrintPage = lazyPage(
  () => import('@/features/pos/office-return-receipt-print-page'),
  'OfficeReturnReceiptPrintPage',
);
export const PosOfficeReturnsPage = lazyPage(
  () => import('@/features/pos/office-returns-page'),
  'PosOfficeReturnsPage',
);
export const PosReceivingsPage = lazyPage(
  () => import('@/features/pos/receivings-page'),
  'PosReceivingsPage',
);
export const ReceivingDayPage = lazyPage(
  () => import('@/features/pos/receiving-day-page'),
  'ReceivingDayPage',
);
export const PosVoidsPage = lazyPage(() => import('@/features/pos/voids-page'), 'PosVoidsPage');
export const PosApprovalCodePage = lazyPage(
  () => import('@/features/pos/approval-code-page'),
  'PosApprovalCodePage',
);
export const PosVoucherPrintPage = lazyPage(
  () => import('@/features/pos/voucher-print-page'),
  'PosVoucherPrintPage',
);
export const PosVouchersPage = lazyPage(
  () => import('@/features/pos/vouchers-page'),
  'PosVouchersPage',
);
export const GuideArticlePage = lazyPage(
  () => import('@/features/guide/guide-pages'),
  'GuideArticlePage',
);
export const GuidePage = lazyPage(() => import('@/features/guide/guide-pages'), 'GuidePage');
export const NewsPage = lazyPage(() => import('@/features/news/news-pages'), 'NewsPage');
export const PhoneCallPage = lazyPage(
  () => import('@/features/phone-agent/phone-call-page'),
  'PhoneCallPage',
);
export const PhoneCallsPage = lazyPage(
  () => import('@/features/phone-agent/phone-calls-page'),
  'PhoneCallsPage',
);
export const PhoneLinesPage = lazyPage(
  () => import('@/features/phone-agent/phone-lines-page'),
  'PhoneLinesPage',
);
export const PrintersPage = lazyPage(
  () => import('@/features/printing/printers-page'),
  'PrintersPage',
);
export const DocumentsPage = lazyPage(
  () => import('@/features/documents/documents-page'),
  'DocumentsPage',
);
export const SystemStatusPage = lazyPage(
  () => import('@/features/system/system-status-page'),
  'SystemStatusPage',
);
export const UsagePage = lazyPage(() => import('@/features/system/usage-page'), 'UsagePage');
