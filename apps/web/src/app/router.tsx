import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { AppShell } from '@/app/app-shell';
import { NotFoundPage } from '@/app/not-found-page';
import { RequireAuth, RequirePermission } from '@/app/require-auth';
import { RouteErrorBoundary } from '@/app/route-error-boundary';
import { ChatPage } from '@/features/chat/chat-page';
import { ChatSettingsPage } from '@/features/chat/settings-page';
import { FacebookInboxPage } from '@/features/facebook/inbox-page';
import { FacebookPostsPage } from '@/features/facebook/posts-page';
import { FacebookSettingsPage } from '@/features/facebook/settings-page';
import { AccountPage } from '@/features/auth/account-page';
import { AppDownloadPage } from '@/features/app-download/app-download-page';
import { LoginPage } from '@/features/auth/login-page';
import { SetPasswordPage } from '@/features/auth/set-password-page';
import { BarcodeLookupPage } from '@/features/catalog/barcode-lookup-page';
import { FreightClassesPage } from '@/features/catalog/freight-classes-page';
import { CategoriesPage, UomsPage } from '@/features/catalog/masters-pages';
import { ProductCreatePage } from '@/features/catalog/product-create-page';
import { ProductPage } from '@/features/catalog/product-page';
import { ProductsPage } from '@/features/catalog/products-page';
import { ReadinessPage } from '@/features/catalog/readiness-page';
import { AuditPage } from '@/features/identity/audit-page';
import { CompanyPage } from '@/features/company/company-page';
import { BranchesPage, WarehousesPage } from '@/features/identity/org-pages';
import { SettingsPage } from '@/features/identity/settings-page';
import { StructurePage } from '@/features/identity/structure-page';
import { AdjustmentPage, AdjustmentsPage } from '@/features/inventory/adjustments-pages';
import { BinsPage } from '@/features/inventory/bins-page';
import { ExpiryPage } from '@/features/expiry/expiry-page';
import { ExpiryPrintPage } from '@/features/expiry/expiry-print-page';
import { StockProblemSheetPage } from '@/features/stock-problems/sheet-page';
import { StockProblemSheetPrintPage } from '@/features/stock-problems/sheet-print-page';
import { StockProblemsPage } from '@/features/stock-problems/stock-problems-page';
import { ProductMovementsPrintPage } from '@/features/inventory/product-movements-print-page';
import { StockCountPrintPage } from '@/features/inventory/stock-count-print-page';
import { LowStockPage } from '@/features/inventory/low-stock-page';
import { StockOutsPage } from '@/features/inventory/stock-outs-page';
import { BinMovesPage } from '@/features/inventory/moves-page';
import { IssueConfirmPage } from '@/features/inventory/issue-confirm-page';
import { IssuePrintPage } from '@/features/inventory/issue-print-page';
import { DoorLocksPage } from '@/features/inventory/door-locks-page';
import { IssuePage, IssuesPage } from '@/features/inventory/issues-pages';
import { CustomerReturnPage, CustomerReturnsPage } from '@/features/finance/customer-returns-page';
import { CustomerReturnPrintPage } from '@/features/inventory/customer-return-print-page';
import { SupplierReturnPrintPage } from '@/features/inventory/supplier-return-print-page';
import {
  SupplierReturnPage,
  SupplierReturnsPage,
} from '@/features/inventory/supplier-returns-pages';
import { ReceiptPrintPage } from '@/features/inventory/receipt-print-page';
import { ReceiptNotePage } from '@/features/inventory/receipt-note-page';
import { ReceiptNoteStartPage } from '@/features/inventory/receipt-note-start-page';
import { ArchivePage } from '@/features/inventory/archive-page';
import { ReceiptPage, ReceiptsPage } from '@/features/inventory/receipts-pages';
import { MovementsPage } from '@/features/inventory/movements-page';
import { StockPage, StockProductPage } from '@/features/inventory/stock-pages';
import { StockCountPage } from '@/features/inventory/stock-count-page';
import { StockCountVariancePage, StockCountsPage } from '@/features/inventory/stock-counts-pages';
import { StocktakePage, StocktakesPage } from '@/features/inventory/stocktakes-pages';
import { ImportPage, ImportsPage } from '@/features/imports/imports-pages';
import { AppNoticesPage } from '@/features/notifications/notice-pages';
import {
  DiscountProgramCreatePage,
  DiscountProgramEditPage,
} from '@/features/pricing/discount-form';
import { DiscountProgramPage, DiscountProgramsPage } from '@/features/pricing/discount-pages';
import { PendingProductsPage } from '@/features/pricing/pending-products-page';
import { PriceChangesPage } from '@/features/pricing/price-changes-page';
import { PriceReviewsPage } from '@/features/pricing/price-reviews-page';
import { PriceProfileCreatePage, PriceProfileEditPage } from '@/features/pricing/profile-form';
import { PriceProfilePage, PriceProfilesRedirect } from '@/features/pricing/profile-pages';
import { PriceQuotePage } from '@/features/pricing/quote-page';
import { SupplierPricingPage } from '@/features/pricing/supplier-pricing-page';
import { SalesOrderNewPage, SalesOrderPage } from '@/features/sales/orders-pages';
import { SalesBatchPrintPage, SalesOrderPrintPage } from '@/features/sales/print-page';
import { BatchSheetPrintPage } from '@/features/sales/batch-sheet-page';
import { DocumentTemplateEditorPage } from '@/features/sales/document-template-editor';
import { DocumentTemplatesPage } from '@/features/sales/document-templates-page';
import { SalesSettingsPage } from '@/features/sales/settings-page';
import { SalesWorkPage } from '@/features/sales/work-page';
import { SegmentEditorPage, SegmentPage, SegmentsPage } from '@/features/segments/segment-pages';
import { LocationMovePage, LocationMovesPage } from '@/features/inventory/location-moves-pages';
import { TransferCorrectionsPage } from '@/features/inventory/transfer-corrections-page';
import { TransferCheckPage, TransferChecksPage } from '@/features/inventory/transfer-checks-pages';
import { TransferPage, TransfersPage } from '@/features/inventory/transfers-pages';
import { CustomerCreatePage } from '@/features/partners/customer-create-page';
import { CustomerPage } from '@/features/partners/customer-page';
import { CustomerCategoriesPage } from '@/features/partners/customer-categories-page';
import { CustomersPage } from '@/features/partners/customers-page';
import { SupplierCategoriesPage } from '@/features/partners/supplier-categories-page';
import {
  SupplierCreatePage,
  SupplierPage,
  SuppliersPage,
} from '@/features/partners/supplier-pages';
import { HomePage } from '@/features/home/home-page';
import { PurchaseOrderPrintPage, PurchaseOrdersPage } from '@/features/procurement/orders-pages';
import { PurchaseOrderDetailPage } from '@/features/procurement/order-detail-page';
import { PurchaseOrderOverviewPage } from '@/features/procurement/order-overview-page';
import { PurchaseOrderHistoryPage } from '@/features/procurement/order-history-page';
import { TrucksPage } from '@/features/procurement/trucks-page';
import { PurchasePlanPage } from '@/features/procurement/plan-page';
import { ReorderPage } from '@/features/procurement/reorder-page';
import { ReceiptReceivePage } from '@/features/inventory/receipt-receive-page';
import { ModulePage } from '@/features/home/module-page';
import { AiPage } from '@/features/ai/ai-page';
import { AccountLedgerPage, AccountsPage } from '@/features/finance/accounts-page';
import { OpeningCheckPage, OpeningCheckPrintPage } from '@/features/finance/opening-check-pages';
import { PeriodsPage } from '@/features/finance/periods-page';
import {
  TrialBalancePage,
  TrialBalancePrintPage,
  VatPrintPage,
  VatReportPage,
} from '@/features/finance/reports-pages';
import { CashPage } from '@/features/finance/cash-page';
import { CustomerBalancesPage } from '@/features/finance/customer-balances-page';
import { CustomerLedgerPage } from '@/features/finance/customer-ledger-page';
import { SettlementSmsPage } from '@/features/sms/settlement-sms-page';
import {
  SupplierBalancesPage,
  SupplierLedgerPage,
} from '@/features/finance/supplier-payables-pages';
import { EbarimtPage } from '@/features/ebarimt-check/ebarimt-page';
import { ErkhetSyncPage } from '@/features/erkhet/erkhet-sync-page';
import { ErkhetStockPage } from '@/features/erkhet-stock/erkhet-stock-page';
import { ErxesPage } from '@/features/erxes/erxes-page';
import { FinanceSettingsPage } from '@/features/finance/finance-settings-page';
import { InvoicesPage } from '@/features/finance/invoices-page';
import { BankStatementsPage } from '@/features/finance/bank-statements-page';
import { StatementPrintPage, StatementsPage } from '@/features/finance/statements-page';
import { RepVisitsPage } from '@/features/sales/visits-page';
import { TransactionsPage } from '@/features/finance/transactions-page';
import { JournalPage } from '@/features/finance/journal-page';
import { PaymentsPage } from '@/features/finance/payments-page';
import { EbarimtReceiptPrintPage } from '@/features/finance/ebarimt-receipt-print-page';
import { EbarimtReceiptsPage } from '@/features/finance/ebarimt-receipts-page';
import { InvoicePrintPage, PaymentPrintPage } from '@/features/finance/print-pages';
import { AgingPage, AgingPrintPage } from '@/features/reports/aging-page';
import { MoneyLedgerPage, PartyLedgerPage } from '@/features/reports/books/ledger-pages';
import { ProductSalesPage } from '@/features/reports/books/product-sales-page';
import { StockBalancePage } from '@/features/reports/books/stock-balance-page';
import { StockDocumentsPage } from '@/features/reports/books/stock-documents-page';
import { DashboardPage, DashboardPrintPage } from '@/features/reports/dashboard-page';
import { ProfitBoardPage } from '@/features/reports/profit-board-page';
import { ProfitPage, ProfitPrintPage } from '@/features/reports/profit-page';
import { StockPrintPage, StockReportPage } from '@/features/reports/stock-page';
import { ReceivedProductsPage } from '@/features/reports/received-products-page';
import { SupplierSalesPage } from '@/features/reports/supplier-sales-page';
import { SuppliersPrintPage, SuppliersReportPage } from '@/features/reports/suppliers-page';
import { AiReportsPage } from '@/features/ai/reports-page';
import { MarketingPage } from '@/features/marketing/marketing-page';
import { AppContactsPage } from '@/features/app-settings/contacts-page';
import { AppGeneralPage } from '@/features/app-settings/general-page';
import { AppHomePage } from '@/features/app-settings/home-page';
import { AppOrdersPage } from '@/features/app-settings/orders-page';
import { AppProductsPage } from '@/features/app-settings/products-page';
import { AppStaffMenusPage } from '@/features/app-settings/staff-menus-page';
import { AppStoresPage } from '@/features/app-settings/stores-page';
import { AttendanceDashboardPage } from '@/features/hr/dashboard-page';
import { AttendanceDaysPage } from '@/features/hr/days-page';
import { AttendanceSetupPage } from '@/features/hr/setup-page';
import { DivisionsPage } from '@/features/hr/divisions-page';
import { HrReportPage } from '@/features/hr/report-page';
import { CleaningMonthPage } from '@/features/facility/cleaning-month-page';
import { EquipmentPage } from '@/features/facility/equipment-page';
import { HandoverPage } from '@/features/facility/handover-page';
import { FacilityMediaPage } from '@/features/facility/media-page';
import { PhotoPunchesPage } from '@/features/hr/photo-punches-page';
import { RequestsPage } from '@/features/hr/requests-page';
import { RosterPage } from '@/features/hr/roster-page';
import { SchedulesPage } from '@/features/hr/schedules-page';
import { StaffPage } from '@/features/hr/staff-page';
import { PositionsPage } from '@/features/hr/positions-page';
import { CalendarPage } from '@/features/hr/community/calendar-page';
import { FeedbackPage } from '@/features/hr/community/feedback-page';
import { MessagesPage } from '@/features/hr/community/messages-page';
import { PollsPage } from '@/features/hr/community/polls-page';
import { SharesPage } from '@/features/hr/community/shares-page';
import { SitesPage } from '@/features/hr/community/sites-page';
import { HrHomePage } from '@/features/hr/home-page';
import { PayrollAdvancesPage } from '@/features/payroll/advances-page';
import { PayrollPositionKpisPage } from '@/features/payroll/position-kpis-page';
import { PositionKpisPrintPage } from '@/features/payroll/positions-print-page';
import { PayrollRunPage } from '@/features/payroll/run-page';
import { PayrollRunPrintPage } from '@/features/payroll/run-print-page';
import { PayrollRunsPage } from '@/features/payroll/runs-page';
import { PayrollTurnsPage } from '@/features/payroll/turns-page';
import { PayrollRatingsPage } from '@/features/payroll/ratings-page';
import { PayrollScoringPage } from '@/features/payroll/scoring-page';
import { PayrollSettingsPage } from '@/features/payroll/settings-page';
import { PayrollTemplatesPage } from '@/features/payroll/templates-page';
import { PayrollTermsPage } from '@/features/payroll/terms-page';
import { InsightsPage } from '@/features/hr/insights/insights-page';
import { EmployeePage, OldUserRedirect, OldUsersRedirect } from '@/features/hr/employee-page';
import { BannersPage } from '@/features/customer-app/banners-page';
import { PosCashiersPage } from '@/features/pos/cashiers-page';
import { PosLoyaltyMembersPage } from '@/features/pos/loyalty-members-page';
import { PosQuickButtonsPage } from '@/features/pos/quick-buttons-page';
import { ReceiptTemplateEditorPage } from '@/features/pos/receipt-template-editor';
import { ReceiptTemplatesPage } from '@/features/pos/receipt-templates-page';
import { PosSalesPage } from '@/features/pos/sales-page';
import { PosSalePrintPage } from '@/features/pos/sale-print-page';
import { PriceLabelsPage } from '@/features/pricing/price-labels-page';
import { PosSettingsPage } from '@/features/pos/settings-page';
import { PosTillSettingsPage } from '@/features/pos/till-settings-page';
import { PosHandinsPage } from '@/features/pos/handins-page';
import { SalesPlansPage } from '@/features/pos/plans-page';
import { SalesProgressPage } from '@/features/pos/progress-page';
import { PosShiftsPage } from '@/features/pos/shifts-page';
import { PosTestTillPage } from '@/features/pos/test-till-page';
import { PosConversionDetailPage } from '@/features/pos/conversion-detail-page';
import { PosConversionsPage } from '@/features/pos/conversions-page';
import { PosOfficeReturnsPage } from '@/features/pos/office-returns-page';
import { PosReceivingsPage } from '@/features/pos/receivings-page';
import { ReceivingDayPage } from '@/features/pos/receiving-day-page';
import { PosVoidsPage } from '@/features/pos/voids-page';
import { PosApprovalCodePage } from '@/features/pos/approval-code-page';
import { PosVoucherPrintPage } from '@/features/pos/voucher-print-page';
import { PosVouchersPage } from '@/features/pos/vouchers-page';
import { GuideArticlePage, GuidePage } from '@/features/guide/guide-pages';
import { NewsPage } from '@/features/news/news-pages';
import { PhoneCallPage } from '@/features/phone-agent/phone-call-page';
import { PhoneCallsPage } from '@/features/phone-agent/phone-calls-page';
import { PhoneLinesPage } from '@/features/phone-agent/phone-lines-page';
import { PrintersPage } from '@/features/printing/printers-page';
import { DocumentsPage } from '@/features/documents/documents-page';
import { SystemStatusPage } from '@/features/system/system-status-page';
import { UsagePage } from '@/features/system/usage-page';

/** «НӨАТ-ын баримт» opens to «Санхүү»'s readers and to its own right alone (ADR-0344). */
const EBARIMT_READERS = ['finance.read', 'finance.ebarimt.read'] as const;

/** React Router 7 data mode. Exported for createMemoryRouter in tests. */
/** «Агуулахын буцаалт» (ADR-0351): the accountant records, the keeper confirms; either reads. */
const CUSTOMER_RETURN_RIGHTS = [
  'inventory.customer_returns.enter',
  'inventory.customer_returns.confirm',
] as const;

/** Either right opens «Нийлүүлэгчийн буцаалт» (ADR-0328). */
const SUPPLIER_RETURN_RIGHTS = [
  'inventory.supplier_returns.enter',
  'inventory.supplier_returns.approve',
] as const;

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage />, errorElement: <RouteErrorBoundary /> },
  { path: '/download', element: <AppDownloadPage />, errorElement: <RouteErrorBoundary /> },
  { path: '/set-password', element: <SetPasswordPage />, errorElement: <RouteErrorBoundary /> },
  {
    // A document for paper, without the shell (ADR-0056 #7).
    path: '/sales/orders/:id/print/:kind',
    element: (
      <RequireAuth>
        <RequirePermission permission="sales.orders.read">
          <SalesOrderPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // Several orders for paper, one per sheet (ADR-0057 #7).
    path: '/sales/print/:kind',
    element: (
      <RequireAuth>
        <RequirePermission permission="sales.orders.read">
          <SalesBatchPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // «Ачилтаар бэлдэх» (ADR-0280): a batch's A4 sheet per warehouse.
    path: '/sales/batches/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="sales.orders.read">
          <BatchSheetPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // An invoice or a voucher for paper, without the shell (ADR-0060 #11).
    path: '/finance/invoices/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <InvoicePrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // Supermarket price labels of ticked products, without the shell (ADR-0182).
    path: '/pricing/labels/print',
    element: (
      <RequireAuth>
        <PriceLabelsPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A copy of a till's receipt for paper, without the lottery or the QR (ADR-0063 #8).
    path: '/pos/sales/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="pos.read">
          <PosSalePrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A batch's coupon or voucher cards, or a partner's list of used vouchers (ADR-0110).
    path: '/pos/vouchers/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="pos.read">
          <PosVoucherPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A purchase order's sheets for the suppliers, one per supplier (ADR-0115).
    path: '/procurement/orders/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="procurement.orders.read">
          <PurchaseOrderPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A warehouse return on paper (ADR-0351).
    path: '/inventory/customer-returns/:id/print',
    element: (
      <RequireAuth>
        <CustomerReturnPrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // An approved supplier return on paper, with the signatures (ADR-0328).
    path: '/inventory/supplier-returns/:id/print',
    element: (
      <RequireAuth>
        <SupplierReturnPrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A goods issue on paper with prices typed on the screen (owner 2026-12-08).
    path: '/inventory/issues/:id/print',
    element: (
      <RequireAuth>
        <IssuePrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A goods receipt for paper: the priced document or the warehouses' lists (ADR-0099 #6).
    path: '/inventory/receipts/:id/print/:kind',
    element: (
      <RequireAuth>
        <ReceiptPrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // What the expiry list's filters show, on paper (ADR-0172 #8).
    path: '/inventory/expiry/print',
    element: (
      <RequireAuth>
        <ExpiryPrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A morning sheet of «Асуудалтай бараа» on paper (ADR-0230).
    path: '/inventory/stock-problems/sheets/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="problems.read">
          <StockProblemSheetPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A product's movements as the count's «Барааны тайлан» shows them, on paper or as a PDF.
    path: '/inventory/product-movements/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="reports.view">
          <ProductMovementsPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // The count sheet as its window's view shows it, on paper or as a PDF (ADR-0177).
    path: '/inventory/counts/:id/print',
    element: (
      <RequireAuth>
        <StockCountPrintPage />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A position's pay and KPIs on one A4 (owner 2026-12-22).
    path: '/hr/payroll/positions/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="hr.payroll.view">
          <PositionKpisPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // A month's pay by position, each person's KPIs and deductions (owner 2026-12-22).
    path: '/hr/payroll/runs/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="hr.payroll.view">
          <PayrollRunPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // СТ-1 and СТ-2 for paper (ADR-0184).
    path: '/finance/statements/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <StatementPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // The trial balance and the VAT report for paper (ADR-0105).
    path: '/finance/trial-balance/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <TrialBalancePrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    // The opening's sign-off with its signature lines (ADR-0106 #5).
    path: '/finance/opening-check/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <OpeningCheckPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/finance/vat/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <VatPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  // The management reports for paper (ADR-0108).
  ...reportPrintRoutes(),
  {
    // A wholesale e-Barimt receipt for paper, without the shell (ADR-0185).
    path: '/finance/ebarimt-receipts/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission={EBARIMT_READERS}>
          <EbarimtReceiptPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/finance/payments/:id/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="finance.read">
          <PaymentPrintPage />
        </RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        // A page that fails renders its error inside the shell, so the menu stays (ADR-0042).
        errorElement: <RouteErrorBoundary />,
        children: [
          { index: true, element: <HomePage />, handle: { width: 'full' } },
          { path: 'm/:module', handle: { width: 'wide' }, element: <ModulePage /> },
          ...financeRoutes(),
          ...reportRoutes(),
          ...posRoutes(),
          ...appRoutes(),
          ...hrRoutes(),
          // Official papers from templates (owner 2026-12-21): every staff member.
          { path: 'documents', handle: { width: 'full' }, element: <DocumentsPage /> },
          { path: 'guide', handle: { width: 'reading' }, element: <GuidePage /> },
          // ADR-0251: every «Шинэ өөрчлөлт», to read again what the dialog showed.
          { path: 'news', handle: { width: 'reading' }, element: <NewsPage /> },
          {
            path: 'guide/:category/:article',
            handle: { width: 'reading' },
            element: <GuideArticlePage />,
          },
          {
            path: 'system/printers',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="pos.manage">
                <PrintersPage />
              </RequirePermission>
            ),
          },
          {
            path: 'system/phone-lines',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="phone.lines.manage">
                <PhoneLinesPage />
              </RequirePermission>
            ),
          },
          { path: 'system/status', handle: { width: 'wide' }, element: <SystemStatusPage /> },
          {
            path: 'system/usage',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="identity.audit.read">
                <UsagePage />
              </RequirePermission>
            ),
          },
          { path: 'account', handle: { width: 'reading' }, element: <AccountPage /> },
          { path: 'catalog/products', handle: { width: 'wide' }, element: <ProductsPage /> },
          {
            path: 'catalog/products/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="catalog.products.register">
                <ProductCreatePage />
              </RequirePermission>
            ),
          },
          { path: 'catalog/products/:id', handle: { width: 'wide' }, element: <ProductPage /> },
          {
            path: 'catalog/pending',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="pricing.prices.manage">
                <PendingProductsPage />
              </RequirePermission>
            ),
          },
          { path: 'catalog/categories', handle: { width: 'wide' }, element: <CategoriesPage /> },
          { path: 'catalog/uoms', handle: { width: 'wide' }, element: <UomsPage /> },
          {
            path: 'catalog/freight-classes',
            handle: { width: 'reading' },
            element: <FreightClassesPage />,
          },
          { path: 'catalog/scan', handle: { width: 'reading' }, element: <BarcodeLookupPage /> },
          {
            path: 'catalog/ebarimt',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="catalog.ebarimt.manage">
                <ReadinessPage />
              </RequirePermission>
            ),
          },
          {
            path: 'partners/customers',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="partners.customers.read">
                <CustomersPage />
              </RequirePermission>
            ),
          },
          {
            path: 'partners/customer-categories',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="partners.customers.read">
                <CustomerCategoriesPage />
              </RequirePermission>
            ),
          },
          {
            path: 'partners/customers/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="partners.customers.manage">
                <CustomerCreatePage />
              </RequirePermission>
            ),
          },
          {
            path: 'partners/customers/:id',
            handle: { width: 'record' },
            element: (
              <RequirePermission permission="partners.customers.read">
                <CustomerPage />
              </RequirePermission>
            ),
          },
          { path: 'partners/suppliers', handle: { width: 'wide' }, element: <SuppliersPage /> },
          {
            path: 'partners/supplier-categories',
            handle: { width: 'reading' },
            element: <SupplierCategoriesPage />,
          },
          {
            path: 'partners/suppliers/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="partners.suppliers.manage">
                <SupplierCreatePage />
              </RequirePermission>
            ),
          },
          {
            path: 'partners/suppliers/:id',
            handle: { width: 'record' },
            element: <SupplierPage />,
          },
          { path: 'inventory/stock', handle: { width: 'wide' }, element: <StockPage /> },
          {
            path: 'inventory/stock/:id',
            handle: { width: 'record' },
            element: <StockProductPage />,
          },
          { path: 'inventory/movements', handle: { width: 'wide' }, element: <MovementsPage /> },
          { path: 'inventory/low-stock', handle: { width: 'wide' }, element: <LowStockPage /> },
          { path: 'inventory/stock-outs', handle: { width: 'wide' }, element: <StockOutsPage /> },
          // The register of expiry dates: open to every signed-in person (ADR-0172 #4, #8).
          { path: 'inventory/expiry', handle: { width: 'wide' }, element: <ExpiryPage /> },
          {
            path: 'inventory/stock-problems',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="problems.read">
                <StockProblemsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/stock-problems/sheets/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="problems.read">
                <StockProblemSheetPage />
              </RequirePermission>
            ),
          },
          { path: 'inventory/receipts', handle: { width: 'wide' }, element: <ReceiptsPage /> },
          {
            path: 'inventory/archive',
            handle: { width: 'wide' },
            element: (
              <RequirePermission
                permission={[
                  'inventory.receipts.manage',
                  'finance.payments.record',
                  'pos.sales.delete',
                ]}
              >
                <ArchivePage />
              </RequirePermission>
            ),
          },
          // One page for a new receipt (`new`) and an existing one, so the page that creates a
          // draft stays mounted when it takes the draft's address; `?new=1` on the list redirects
          // here. The old costing page is the receipt itself.
          { path: 'inventory/receipts/:id', handle: { width: 'wide' }, element: <ReceiptPage /> },
          // «Падаан унших» (ADR-0210): a delivery note read by the model, checked and saved as a
          // draft receipt. Receipt holders gather and check; cost holders may open a reading too.
          {
            path: 'inventory/receipts/notes',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.receipts.manage">
                <ReceiptNoteStartPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/receipts/notes/:id',
            handle: { width: 'wide' },
            element: <ReceiptNotePage />,
          },
          // The keeper's count against the expected quantities, by scanner (ADR-0115).
          {
            path: 'inventory/receipts/:id/receive',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.receipts.manage">
                <ReceiptReceivePage />
              </RequirePermission>
            ),
          },
          // Purchase orders by supplier (ADR-0115): the list and one order with its grid.
          {
            path: 'procurement/orders',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <PurchaseOrdersPage />
              </RequirePermission>
            ),
          },
          {
            path: 'procurement/orders/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <PurchaseOrderOverviewPage />
              </RequirePermission>
            ),
          },
          {
            path: 'procurement/orders/:id/detail',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <PurchaseOrderDetailPage />
              </RequirePermission>
            ),
          },
          {
            path: 'procurement/orders/:id/history',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <PurchaseOrderHistoryPage />
              </RequirePermission>
            ),
          },
          // «Захиалах барааны хяналт» (ADR-0257): the reorder window, read-only.
          {
            path: 'procurement/reorder',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <ReorderPage />
              </RequirePermission>
            ),
          },
          // «Худалдан авалтын төлөвлөгөө» (ADR-0259): money, so price readers only.
          {
            path: 'procurement/plan',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="procurement.prices.read">
                <PurchasePlanPage />
              </RequirePermission>
            ),
          },
          {
            path: 'procurement/trucks',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="procurement.orders.read">
                <TrucksPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/receipts/:id/costing',
            handle: { width: 'wide' },
            element: <Navigate to=".." relative="path" replace />,
          },
          // Goods issues (ADR-0081): one page for a new issue (new) and an existing one, like receipts.
          { path: 'inventory/issues', handle: { width: 'wide' }, element: <IssuesPage /> },
          { path: 'inventory/issues/:id', handle: { width: 'wide' }, element: <IssuePage /> },
          // «Нийлүүлэгчийн буцаалт» (ADR-0328): several people's lines, the approver's approval.
          {
            path: 'inventory/supplier-returns',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission={SUPPLIER_RETURN_RIGHTS}>
                <SupplierReturnsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/supplier-returns/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission={SUPPLIER_RETURN_RIGHTS}>
                <SupplierReturnPage />
              </RequirePermission>
            ),
          },
          // «Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale.
          {
            path: 'inventory/customer-returns',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission={CUSTOMER_RETURN_RIGHTS}>
                <CustomerReturnsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/customer-returns/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission={CUSTOMER_RETURN_RIGHTS}>
                <CustomerReturnPage />
              </RequirePermission>
            ),
          },
          // The keeper's confirmation screen (ADR-0117): tick, scan, confirm or send back.
          {
            path: 'inventory/issues/:id/confirm',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.issues.confirm">
                <IssueConfirmPage />
              </RequirePermission>
            ),
          },
          {
            path: 'pricing/settings',
            handle: { width: 'wide' },
            element: <SupplierPricingPage />,
          },
          {
            path: 'pricing/profiles',
            handle: { width: 'wide' },
            element: <PriceProfilesRedirect />,
          },
          {
            path: 'pricing/profiles/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="pricing.manage">
                <PriceProfileCreatePage />
              </RequirePermission>
            ),
          },
          {
            path: 'pricing/profiles/:id/edit',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="pricing.manage">
                <PriceProfileEditPage />
              </RequirePermission>
            ),
          },
          {
            path: 'pricing/profiles/:id',
            handle: { width: 'reading' },
            element: <PriceProfilePage />,
          },
          {
            path: 'pricing/discounts',
            handle: { width: 'wide' },
            element: <DiscountProgramsPage />,
          },
          {
            path: 'pricing/discounts/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="pricing.manage">
                <DiscountProgramCreatePage />
              </RequirePermission>
            ),
          },
          {
            path: 'pricing/discounts/:id',
            handle: { width: 'reading' },
            element: <DiscountProgramPage />,
          },
          {
            path: 'pricing/discounts/:id/edit',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="pricing.manage">
                <DiscountProgramEditPage />
              </RequirePermission>
            ),
          },
          // Receipt prices waiting for a person: lower ones and suppliers without rules (ADR-0307).
          {
            path: 'pricing/reviews',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="pricing.prices.manage">
                <PriceReviewsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'pricing/changes',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="pricing.labels.followup">
                <PriceChangesPage />
              </RequirePermission>
            ),
          },
          { path: 'pricing/quote', handle: { width: 'wide' }, element: <PriceQuotePage /> },
          {
            path: 'sales/boards',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="sales.orders.read">
                <SalesWorkPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/visits',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="sales.orders.read">
                <RepVisitsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/phone-calls',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="phone.calls.read">
                <PhoneCallsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/phone-calls/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="phone.calls.read">
                <PhoneCallPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/document-templates',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="sales.boards.manage">
                <DocumentTemplatesPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/document-templates/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="sales.boards.manage">
                <DocumentTemplateEditorPage />
              </RequirePermission>
            ),
          },
          {
            path: 'chat',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission={['chat.answer', 'chat.answer_own']}>
                <ChatPage />
              </RequirePermission>
            ),
          },
          {
            path: 'chat/settings',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="chat.settings.manage">
                <ChatSettingsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'facebook',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="facebook.messages.answer">
                <FacebookInboxPage />
              </RequirePermission>
            ),
          },
          {
            path: 'facebook/posts',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="facebook.posts.publish">
                <FacebookPostsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'facebook/settings',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="facebook.settings.manage">
                <FacebookSettingsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/erxes',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="sales.orders.manage">
                <ErxesPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/boards/settings',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="sales.boards.manage">
                <SalesSettingsPage />
              </RequirePermission>
            ),
          },
          // The order list lives in the work page's list view (ADR-0057 #7).
          {
            path: 'sales/orders',
            handle: { width: 'full' },
            element: <Navigate to="/sales/boards?view=list" replace />,
          },
          {
            path: 'sales/orders/new',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="sales.orders.manage">
                <SalesOrderNewPage />
              </RequirePermission>
            ),
          },
          {
            path: 'sales/orders/:id',
            handle: { width: 'full' },
            element: (
              <RequirePermission permission="sales.orders.read">
                <SalesOrderPage />
              </RequirePermission>
            ),
          },
          { path: 'segments', handle: { width: 'wide' }, element: <SegmentsPage /> },
          {
            path: 'segments/new',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="segments.manage">
                <SegmentEditorPage />
              </RequirePermission>
            ),
          },
          { path: 'segments/:id', handle: { width: 'reading' }, element: <SegmentPage /> },
          {
            path: 'segments/:id/edit',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="segments.manage">
                <SegmentEditorPage />
              </RequirePermission>
            ),
          },
          {
            path: 'ai',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="ai.ask">
                <AiPage />
              </RequirePermission>
            ),
          },
          {
            path: 'ai/reports',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="ai.ask">
                <AiReportsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'ai/marketing',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="marketing.images.create">
                <MarketingPage />
              </RequirePermission>
            ),
          },
          {
            path: 'imports',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="imports.manage">
                <ImportsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'imports/:id',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="imports.manage">
                <ImportPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/location-moves',
            handle: { width: 'wide' },
            element: <LocationMovesPage />,
          },
          {
            path: 'inventory/location-moves/:id',
            handle: { width: 'wide' },
            element: <LocationMovePage />,
          },
          { path: 'inventory/transfers', handle: { width: 'wide' }, element: <TransfersPage /> },
          { path: 'inventory/transfers/:id', handle: { width: 'wide' }, element: <TransferPage /> },
          // «Хөдөлгөөний тулгалт» (ADR-0375).
          {
            path: 'inventory/transfer-checks',
            handle: { width: 'wide' },
            element: <TransferChecksPage />,
          },
          {
            path: 'inventory/transfer-checks/:orderId/:warehouseId',
            handle: { width: 'wide' },
            element: <TransferCheckPage />,
          },
          // «Хөдөлгөөний засвар» (ADR-0314).
          {
            path: 'inventory/transfer-corrections',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="sales.transfers.correct">
                <TransferCorrectionsPage />
              </RequirePermission>
            ),
          },
          { path: 'inventory/moves', handle: { width: 'wide' }, element: <BinMovesPage /> },
          {
            path: 'inventory/adjustments',
            handle: { width: 'wide' },
            element: <AdjustmentsPage />,
          },
          {
            path: 'inventory/adjustments/:id',
            handle: { width: 'wide' },
            element: <AdjustmentPage />,
          },
          { path: 'inventory/counts', handle: { width: 'wide' }, element: <StockCountsPage /> },
          {
            path: 'inventory/counts/variance',
            handle: { width: 'wide' },
            element: <StockCountVariancePage />,
          },
          { path: 'inventory/counts/:id', handle: { width: 'wide' }, element: <StockCountPage /> },
          { path: 'inventory/stocktakes', handle: { width: 'wide' }, element: <StocktakesPage /> },
          {
            path: 'inventory/stocktakes/:id',
            handle: { width: 'wide' },
            element: <StocktakePage />,
          },
          {
            path: 'inventory/erkhet-stock',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.stocktakes.manage">
                <ErkhetStockPage />
              </RequirePermission>
            ),
          },
          {
            // Warehouse door locks and every attempt to open one (ADR-0381).
            path: 'inventory/door-locks',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.setup.manage">
                <DoorLocksPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/bins',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="inventory.setup.manage">
                <BinsPage />
              </RequirePermission>
            ),
          },
          {
            // One list since ADR-0145: the old addresses (recent pages, links) lead to the employees.
            path: 'users',
            handle: { width: 'wide' },
            element: <OldUsersRedirect />,
          },
          { path: 'users/:id', handle: { width: 'wide' }, element: <OldUserRedirect /> },
          {
            // ADR-0275: roles became positions; old links lead to the positions.
            path: 'roles',
            handle: { width: 'wide' },
            element: <Navigate to="/hr/positions" replace />,
          },
          { path: 'company', handle: { width: 'reading' }, element: <CompanyPage /> },
          {
            path: 'structure',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="identity.org.manage">
                <StructurePage />
              </RequirePermission>
            ),
          },
          { path: 'branches', handle: { width: 'wide' }, element: <BranchesPage /> },
          { path: 'warehouses', handle: { width: 'wide' }, element: <WarehousesPage /> },
          {
            path: 'settings',
            handle: { width: 'reading' },
            element: (
              <RequirePermission permission="identity.settings.read">
                <SettingsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'audit',
            handle: { width: 'wide' },
            element: (
              <RequirePermission permission="identity.audit.read">
                <AuditPage />
              </RequirePermission>
            ),
          },
          { path: '*', handle: { width: 'reading' }, element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}

/** The «Супермаркет» pages (ADR-0063 #8): reads behind pos.read, the settings and the test till behind pos.manage, the bonus card behind pos.loyalty.manage (ADR-0112). */
function posRoutes(): RouteObject[] {
  const read = (element: ReactNode) => (
    <RequirePermission permission="pos.read">{element}</RequirePermission>
  );
  const manage = (element: ReactNode) => (
    <RequirePermission permission="pos.manage">{element}</RequirePermission>
  );
  return [
    { path: 'pos/shifts', handle: { width: 'wide' }, element: read(<PosShiftsPage />) },
    { path: 'pos/sales', handle: { width: 'wide' }, element: read(<PosSalesPage />) },
    // ADR-0310: a month of what the tills handed in against what they sold, with its charts.
    { path: 'pos/handins', handle: { width: 'wide' }, element: read(<PosHandinsPage />) },
    // ADR-0394: how far the plans got, the tills' sales and the best sellers: every signed-in person.
    { path: 'pos/progress', handle: { width: 'record' }, element: <SalesProgressPage /> },
    // ADR-0386: the tills' sales plans of a month, how far each got, and their charts.
    {
      path: 'pos/plans',
      handle: { width: 'record' },
      element: (
        <RequirePermission permission={['pos.plans.view', 'pos.plans.manage']}>
          <SalesPlansPage />
        </RequirePermission>
      ),
    },
    { path: 'pos/voids', handle: { width: 'wide' }, element: read(<PosVoidsPage />) },
    // The sellers' deliveries from suppliers and the floor organizer's review (ADR-0272).
    {
      path: 'pos/receivings',
      handle: { width: 'wide' },
      element: (
        <RequirePermission
          permission={[
            'inventory.store_receivings.manage',
            'inventory.store_receivings.approve',
            'inventory.store_receivings.price_alerts',
            'inventory.costs.manage',
          ]}
        >
          <PosReceivingsPage />
        </RequirePermission>
      ),
    },
    // A till's sale taken back at the office: money back or other goods (ADR-0350).
    {
      path: 'pos/office-returns',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="pos.returns.manage">
          <PosOfficeReturnsPage />
        </RequirePermission>
      ),
    },
    // The hall's orders to the warehouse and what their goods were turned into (ADR-0309).
    {
      path: 'pos/conversions',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="pos.conversions.manage">
          <PosConversionsPage />
        </RequirePermission>
      ),
    },
    {
      path: 'pos/conversions/:id',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="pos.conversions.manage">
          <PosConversionDetailPage />
        </RequirePermission>
      ),
    },
    // One day's receiving: its suppliers, matched by the floor organizer (ADR-0307).
    {
      path: 'pos/receivings/days/:id',
      handle: { width: 'wide' },
      element: (
        <RequirePermission
          permission={[
            'inventory.store_receivings.manage',
            'inventory.store_receivings.approve',
            'inventory.store_receivings.price_alerts',
            'inventory.costs.manage',
          ]}
        >
          <ReceivingDayPage />
        </RequirePermission>
      ),
    },
    {
      path: 'pos/approval-code',
      handle: { width: 'reading' },
      element: (
        <RequirePermission permission="pos.approval.codes">
          <PosApprovalCodePage />
        </RequirePermission>
      ),
    },
    { path: 'pos/vouchers', handle: { width: 'wide' }, element: read(<PosVouchersPage />) },
    {
      path: 'pos/members',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="pos.loyalty.manage">
          <PosLoyaltyMembersPage />
        </RequirePermission>
      ),
    },
    // The «Касс» page lives inside «Посын тохиргоо» now (owner 2026-12-02); old links land there.
    {
      path: 'pos/tills',
      handle: { width: 'wide' },
      element: <Navigate to="/pos/settings" replace />,
    },
    { path: 'pos/cashiers', handle: { width: 'wide' }, element: read(<PosCashiersPage />) },
    {
      path: 'pos/quick-buttons',
      handle: { width: 'wide' },
      element: read(<PosQuickButtonsPage />),
    },
    {
      path: 'pos/receipt-templates',
      handle: { width: 'wide' },
      element: read(<ReceiptTemplatesPage />),
    },
    {
      path: 'pos/receipt-templates/:id',
      handle: { width: 'wide' },
      element: read(<ReceiptTemplateEditorPage />),
    },
    { path: 'pos/settings', handle: { width: 'record' }, element: manage(<PosSettingsPage />) },
    // ADR-0289: one till's own settings, opened from its card on «Посын тохиргоо».
    {
      path: 'pos/settings/tills/:id',
      handle: { width: 'reading' },
      element: manage(<PosTillSettingsPage />),
    },
    ...(import.meta.env.DEV
      ? [{ path: 'pos/test-till', handle: { width: 'wide' }, element: manage(<PosTestTillPage />) }]
      : []),
  ];
}

/**
 * The «Апп» pages (ADR-0127): the two mobile apps' settings. The home, the assortment and the
 * general settings behind customer.home.manage; the orders page to the boards' keepers too; the
 * contacts to the settings' readers; the notices to their senders; the stores to the customers'
 * readers. The old «Систем» addresses redirect (bookmarks, the recent pages).
 */
function appRoutes(): RouteObject[] {
  const home = (element: ReactNode) => (
    <RequirePermission permission="customer.home.manage">{element}</RequirePermission>
  );
  return [
    { path: 'app/home', handle: { width: 'wide' }, element: home(<AppHomePage />) },
    { path: 'app/home/banners', handle: { width: 'wide' }, element: home(<BannersPage />) },
    { path: 'app/products', handle: { width: 'reading' }, element: home(<AppProductsPage />) },
    {
      path: 'app/orders',
      handle: { width: 'reading' },
      element: (
        <RequirePermission permission={['sales.boards.manage', 'customer.home.manage']}>
          <AppOrdersPage />
        </RequirePermission>
      ),
    },
    {
      path: 'app/contacts',
      handle: { width: 'reading' },
      element: (
        <RequirePermission permission="identity.settings.read">
          <AppContactsPage />
        </RequirePermission>
      ),
    },
    {
      path: 'app/notices',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="notifications.send">
          <AppNoticesPage />
        </RequirePermission>
      ),
    },
    {
      path: 'app/stores',
      handle: { width: 'reading' },
      element: (
        <RequirePermission permission="partners.customers.read">
          <AppStoresPage />
        </RequirePermission>
      ),
    },
    { path: 'app/general', handle: { width: 'reading' }, element: home(<AppGeneralPage />) },
    {
      path: 'app/staff-menus',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="identity.users.manage">
          <AppStaffMenusPage />
        </RequirePermission>
      ),
    },
    {
      path: 'system/customer-app',
      handle: { width: 'wide' },
      element: <Navigate to="/app/home" replace />,
    },
    {
      path: 'system/customer-app/banners',
      handle: { width: 'wide' },
      element: <Navigate to="/app/home/banners" replace />,
    },
    {
      path: 'system/app-notices',
      handle: { width: 'wide' },
      element: <Navigate to="/app/notices" replace />,
    },
  ];
}

/** The payroll pages (ADR-0235), under «Хүний нөөц → Цалин». */
function payrollRoutes(): RouteObject[] {
  const view = (element: ReactNode) => (
    <RequirePermission permission="hr.payroll.view">{element}</RequirePermission>
  );
  return [
    { path: 'hr/payroll/runs', handle: { width: 'wide' }, element: view(<PayrollRunsPage />) },
    { path: 'hr/payroll/runs/:id', handle: { width: 'wide' }, element: view(<PayrollRunPage />) },
    { path: 'hr/payroll/turns', handle: { width: 'wide' }, element: view(<PayrollTurnsPage />) },
    { path: 'hr/payroll/turns/:id', handle: { width: 'wide' }, element: view(<PayrollRunPage />) },
    // Open to every staff member, like its API: being named as an evaluator is the right (ADR-0385).
    { path: 'hr/payroll/ratings', handle: { width: 'record' }, element: <PayrollRatingsPage /> },
    {
      path: 'hr/payroll/scoring',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission={['hr.payroll.score', 'hr.payroll.manage']}>
          <PayrollScoringPage />
        </RequirePermission>
      ),
    },
    { path: 'hr/payroll/terms', handle: { width: 'wide' }, element: view(<PayrollTermsPage />) },
    {
      path: 'hr/payroll/positions',
      handle: { width: 'wide' },
      element: view(<PayrollPositionKpisPage />),
    },
    {
      path: 'hr/payroll/templates',
      handle: { width: 'wide' },
      element: view(<PayrollTemplatesPage />),
    },
    {
      path: 'hr/payroll/advances',
      handle: { width: 'wide' },
      element: view(<PayrollAdvancesPage />),
    },
    {
      path: 'hr/payroll/settings',
      handle: { width: 'reading' },
      element: view(<PayrollSettingsPage />),
    },
  ];
}

/**
 * The attendance pages (ADR-0131), every one behind hr.attendance.view: the setup (sites, the
 * schedule, the employees) reads to a viewer and is changed by hr.attendance.manage, which the menu
 * entry needs.
 */
function hrRoutes(): RouteObject[] {
  const view = (element: ReactNode) => (
    <RequirePermission permission="hr.attendance.view">{element}</RequirePermission>
  );
  const team = (element: ReactNode) => (
    <RequirePermission permission={['hr.attendance.view', 'hr.team.manage']}>
      {element}
    </RequirePermission>
  );
  return [
    {
      path: 'hr/attendance',
      handle: { width: 'wide' },
      element: view(<AttendanceDashboardPage />),
    },
    {
      path: 'hr/attendance/days',
      handle: { width: 'wide' },
      element: view(<AttendanceDaysPage />),
    },
    {
      path: 'hr/attendance/photos',
      handle: { width: 'wide' },
      element: view(<PhotoPunchesPage />),
    },
    { path: 'hr/setup', handle: { width: 'reading' }, element: view(<AttendanceSetupPage />) },
    { path: 'hr/home', handle: { width: 'wide' }, element: view(<HrHomePage />) },
    { path: 'hr/insights', handle: { width: 'wide' }, element: view(<InsightsPage />) },
    // Open to every staff member, like its API: whoever does the work ticks it (ADR-0171 #9).
    { path: 'hr/calendar', handle: { width: 'wide' }, element: <CalendarPage /> },
    {
      path: 'hr/notices',
      handle: { width: 'wide' },
      element: view(<MessagesPage kind="NOTICE" />),
    },
    { path: 'hr/news', handle: { width: 'wide' }, element: view(<MessagesPage kind="NEWS" />) },
    { path: 'hr/polls', handle: { width: 'wide' }, element: view(<PollsPage kind="VOTE" />) },
    { path: 'hr/surveys', handle: { width: 'wide' }, element: view(<PollsPage kind="SURVEY" />) },
    { path: 'hr/feedback', handle: { width: 'wide' }, element: view(<FeedbackPage />) },
    { path: 'hr/shares', handle: { width: 'wide' }, element: view(<SharesPage />) },
    { path: 'hr/sites', handle: { width: 'wide' }, element: view(<SitesPage />) },
    { path: 'hr/staff', handle: { width: 'wide' }, element: view(<StaffPage />) },
    {
      path: 'hr/positions',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission={['hr.attendance.view', 'hr.attendance.manage']}>
          <PositionsPage />
        </RequirePermission>
      ),
    },
    { path: 'hr/staff/:id', handle: { width: 'record' }, element: view(<EmployeePage />) },
    { path: 'hr/divisions', handle: { width: 'reading' }, element: view(<DivisionsPage />) },
    { path: 'hr/schedules', handle: { width: 'wide' }, element: view(<SchedulesPage />) },
    // The people one leads, for a leader; everybody's, for HR (ADR-0391).
    { path: 'hr/roster', handle: { width: 'wide' }, element: team(<RosterPage />) },
    { path: 'hr/requests', handle: { width: 'wide' }, element: team(<RequestsPage />) },
    { path: 'hr/report', handle: { width: 'wide' }, element: view(<HrReportPage />) },
    // «Цэвэрлэгээний үнэлгээ» (owner 2026-12-02): the floor organiser's month by cleaner.
    {
      path: 'hr/cleaning',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="facility.checks.record">
          <CleaningMonthPage />
        </RequirePermission>
      ),
    },
    // «Ээлжийн үнэлгээ» (owner 2026-12-09): any day's reviews with the videos and photos.
    {
      path: 'hr/handover',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="facility.checks.record">
          <HandoverPage />
        </RequirePermission>
      ),
    },
    // «Төхөөрөмжийн шалгалт» (ADR-0393): the camera operators' weeks, confirmed or sent back.
    {
      path: 'hr/equipment',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="facility.checks.record">
          <EquipmentPage />
        </RequirePermission>
      ),
    },
    // «Зураг, бичлэгийн хэмжээ» (ADR-0312): the month's storage and the admin's cleanup.
    {
      path: 'hr/media',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="facility.settings.manage">
          <FacilityMediaPage />
        </RequirePermission>
      ),
    },
    // Payroll with KPI (ADR-0235): its own rights, not the attendance ones. Editing needs
    // hr.payroll.manage; the pages hide the buttons from a viewer and the api refuses anyway.
    ...payrollRoutes(),
  ];
}

/** The «Тайлан» pages (ADR-0108): the margins behind reports.margins.view, the rest behind reports.view. */
function reportRoutes(): RouteObject[] {
  const view = (element: ReactNode) => (
    <RequirePermission permission="reports.view">{element}</RequirePermission>
  );
  const margins = (element: ReactNode) => (
    <RequirePermission permission="reports.margins.view">{element}</RequirePermission>
  );
  const books = (element: ReactNode) => (
    <RequirePermission permission="finance.read">{element}</RequirePermission>
  );
  return [
    // Erkhet's reports on Bto's books (ADR-0133): a prompt, the paper, the lines on a double click;
    // each page centres its own column, sized to its paper (BookPage, docs/ui.md §4).
    {
      path: 'reports/party-ledger',
      handle: { width: 'wide' },
      element: books(<PartyLedgerPage />),
    },
    {
      path: 'reports/money-ledger',
      handle: { width: 'wide' },
      element: books(<MoneyLedgerPage />),
    },
    {
      path: 'reports/stock-balance',
      handle: { width: 'wide' },
      element: view(<StockBalancePage />),
    },
    {
      path: 'reports/product-sales',
      handle: { width: 'wide' },
      element: view(<ProductSalesPage />),
    },
    {
      path: 'reports/stock-documents',
      handle: { width: 'wide' },
      element: view(<StockDocumentsPage />),
    },
    { path: 'reports/dashboard', handle: { width: 'wide' }, element: view(<DashboardPage />) },
    {
      path: 'reports/profit-board',
      handle: { width: 'wide' },
      element: margins(<ProfitBoardPage />),
    },
    { path: 'reports/aging', handle: { width: 'wide' }, element: view(<AgingPage />) },
    { path: 'reports/profit', handle: { width: 'wide' }, element: margins(<ProfitPage />) },
    { path: 'reports/stock', handle: { width: 'wide' }, element: view(<StockReportPage />) },
    {
      path: 'reports/suppliers',
      handle: { width: 'wide' },
      element: margins(<SuppliersReportPage />),
    },
    {
      // «Милко нийлүүлэгч» (owner 2026-12-21): one supplier's rep, products and halls; no costs.
      path: 'reports/supplier-sales',
      handle: { width: 'wide' },
      element: view(<SupplierSalesPage />),
    },
    {
      // «Агуулахад буусан бараа» (owner 2026-12-21): received goods with pictures, as a PDF.
      path: 'reports/received-products',
      handle: { width: 'wide' },
      element: view(<ReceivedProductsPage />),
    },
    {
      path: 'reports/price-gain',
      handle: { width: 'wide' },
      // One view of «Ашигт ажиллагаа» since the owner 2026-12-01; old links still land there.
      element: <Navigate to="/reports/profit?by=priceGain" replace />,
    },
  ];
}

/** The reports' paper, outside the shell like the finance print pages. */
function reportPrintRoutes(): RouteObject[] {
  const page = (
    path: string,
    permission: 'reports.view' | 'reports.margins.view',
    element: ReactNode,
  ) => ({
    path,
    element: (
      <RequireAuth>
        <RequirePermission permission={permission}>{element}</RequirePermission>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
  });
  return [
    page('/reports/dashboard/print', 'reports.view', <DashboardPrintPage />),
    page('/reports/aging/print', 'reports.view', <AgingPrintPage />),
    page('/reports/profit/print', 'reports.margins.view', <ProfitPrintPage />),
    page('/reports/stock/print', 'reports.view', <StockPrintPage />),
    page('/reports/suppliers/print', 'reports.margins.view', <SuppliersPrintPage />),
  ];
}

/** The «Санхүү» pages (ADR-0060 #11), every one behind finance.read; the settings behind their right. */
function financeRoutes(): RouteObject[] {
  const read = (element: ReactNode) => (
    <RequirePermission permission="finance.read">{element}</RequirePermission>
  );
  return [
    { path: 'finance/invoices', handle: { width: 'wide' }, element: read(<InvoicesPage />) },
    { path: 'finance/payments', handle: { width: 'wide' }, element: read(<PaymentsPage />) },
    { path: 'finance/cash', handle: { width: 'wide' }, element: read(<CashPage />) },
    {
      path: 'finance/ebarimt-receipts',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission={EBARIMT_READERS}>
          <EbarimtReceiptsPage />
        </RequirePermission>
      ),
    },
    {
      path: 'finance/customers',
      handle: { width: 'wide' },
      element: read(<CustomerBalancesPage />),
    },
    {
      path: 'finance/customers/:id',
      handle: { width: 'record' },
      element: read(<CustomerLedgerPage />),
    },
    {
      path: 'finance/settlement-sms',
      handle: { width: 'wide' },
      element: read(<SettlementSmsPage />),
    },
    {
      path: 'finance/suppliers',
      handle: { width: 'wide' },
      element: read(<SupplierBalancesPage />),
    },
    {
      path: 'finance/suppliers/:id',
      handle: { width: 'record' },
      element: read(<SupplierLedgerPage />),
    },
    {
      path: 'finance/transactions',
      handle: { width: 'wide' },
      element: read(<TransactionsPage />),
    },
    {
      path: 'finance/bank-statements',
      handle: { width: 'full' },
      element: read(<BankStatementsPage />),
    },
    { path: 'finance/journal', handle: { width: 'wide' }, element: read(<JournalPage />) },
    { path: 'finance/accounts', handle: { width: 'wide' }, element: read(<AccountsPage />) },
    {
      path: 'finance/accounts/:id',
      handle: { width: 'record' },
      element: read(<AccountLedgerPage />),
    },
    { path: 'finance/periods', handle: { width: 'wide' }, element: read(<PeriodsPage />) },
    {
      path: 'finance/trial-balance',
      handle: { width: 'wide' },
      element: read(<TrialBalancePage />),
    },
    { path: 'finance/vat', handle: { width: 'wide' }, element: read(<VatReportPage />) },
    {
      path: 'finance/statements',
      handle: { width: 'wide' },
      element: read(<StatementsPage />),
    },
    {
      path: 'finance/ebarimt',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="ebarimt.check.read">
          <EbarimtPage />
        </RequirePermission>
      ),
    },
    {
      path: 'finance/erkhet',
      handle: { width: 'wide' },
      element: (
        <RequirePermission permission="erkhet.sync.read">
          <ErkhetSyncPage />
        </RequirePermission>
      ),
    },
    {
      path: 'finance/opening-check',
      handle: { width: 'wide' },
      element: read(<OpeningCheckPage />),
    },
    {
      path: 'finance/settings',
      handle: { width: 'reading' },
      element: (
        <RequirePermission permission="finance.settings.manage">
          <FinanceSettingsPage />
        </RequirePermission>
      ),
    },
  ];
}
