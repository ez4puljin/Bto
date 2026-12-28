import { isValidElement, type ReactNode } from 'react';
import { createBrowserRouter, matchRoutes, Navigate, type RouteObject } from 'react-router';
import { AppShell } from '@/app/app-shell';
import { NotFoundPage } from '@/app/not-found-page';
import {
  AccountLedgerPage,
  AccountPage,
  AccountsPage,
  AdjustmentPage,
  AdjustmentsPage,
  AgingPage,
  AgingPrintPage,
  AiPage,
  AiReportsPage,
  AppContactsPage,
  AppDownloadPage,
  AppGeneralPage,
  AppHomePage,
  AppNoticesPage,
  AppOrdersPage,
  AppProductsPage,
  AppStaffMenusPage,
  AppStoresPage,
  ArchivePage,
  ArrivalsPage,
  AttendanceDashboardPage,
  AttendanceDaysPage,
  AttendanceSetupPage,
  AuditPage,
  BankStatementsPage,
  BannersPage,
  BarcodeLookupPage,
  BatchSheetPrintPage,
  BinMovesPage,
  BinsPage,
  BranchesPage,
  CalendarPage,
  CashPage,
  CategoriesPage,
  ChatPage,
  ChatSettingsPage,
  CleaningMonthPage,
  CompanyPage,
  CustomerBalancesPage,
  CustomerCategoriesPage,
  CustomerCreatePage,
  CustomerLedgerPage,
  CustomerPage,
  CustomerReturnPage,
  CustomerReturnPrintPage,
  CustomerReturnsPage,
  CustomersPage,
  DashboardPage,
  DashboardPrintPage,
  DiscountProgramCreatePage,
  DiscountProgramEditPage,
  DiscountProgramPage,
  DiscountProgramsPage,
  DivisionsPage,
  DocumentTemplateEditorPage,
  DocumentTemplatesPage,
  DocumentsPage,
  DoorLocksPage,
  EbarimtPage,
  EbarimtReceiptPrintPage,
  EbarimtReceiptsPage,
  EmployeePage,
  EquipmentPage,
  ErkhetStockPage,
  ErkhetSyncPage,
  ErxesPage,
  ExpiryPage,
  ExpiryPrintPage,
  FacebookInboxPage,
  FacebookPostsPage,
  FacebookSettingsPage,
  FacilityMediaPage,
  FeedbackPage,
  FinanceSettingsPage,
  FreightClassesPage,
  GuideArticlePage,
  GuidePage,
  HandoverPage,
  HomePage,
  HrHomePage,
  HrReportPage,
  ImportPage,
  ImportsPage,
  InsightsPage,
  InvoicePrintPage,
  InvoicesPage,
  IssueConfirmPage,
  IssuePage,
  IssuePrintPage,
  IssuesPage,
  JournalPage,
  LocationMovePage,
  LocationMovesPage,
  LowStockPage,
  MarketingPage,
  MessagesPage,
  ModulePage,
  MoneyLedgerPage,
  MovementsPage,
  NewsPage,
  OldUserRedirect,
  OldUsersRedirect,
  OpeningCheckPage,
  OpeningCheckPrintPage,
  PartyLedgerPage,
  PaymentPrintPage,
  PaymentsPage,
  PayrollAdvancesPage,
  PayrollPositionKpisPage,
  PayrollRatingsPage,
  PayrollRunPage,
  PayrollRunPrintPage,
  PayrollRunsPage,
  PayrollScoringPage,
  PayrollSettingsPage,
  PayrollTemplatesPage,
  PayrollTermsPage,
  PayrollTurnsPage,
  PendingProductsPage,
  PeriodsPage,
  PhoneCallPage,
  PhoneCallsPage,
  PhoneLinesPage,
  PhotoPunchesPage,
  PollsPage,
  PosApprovalCodePage,
  PosCashiersPage,
  PosConversionDetailPage,
  PosConversionsPage,
  PosHandinsPage,
  PosLoyaltyMembersPage,
  OfficeReturnReceiptPrintPage,
  PosOfficeReturnsPage,
  PosQuickButtonsPage,
  PosReceivingsPage,
  PosSalePrintPage,
  PosSalesPage,
  PosSettingsPage,
  PosShiftsPage,
  PosTestTillPage,
  PosTillSettingsPage,
  PosVoidsPage,
  PosVoucherPrintPage,
  PosVouchersPage,
  PositionKpisPrintPage,
  PositionsPage,
  PriceChangesPage,
  PriceLabelsPage,
  PriceProfileCreatePage,
  PriceProfileEditPage,
  PriceProfilePage,
  PriceProfilesRedirect,
  PriceQuotePage,
  PriceReviewsPage,
  PrintersPage,
  ProductCreatePage,
  ProductMovementsPrintPage,
  ProductPage,
  ProductSalesPage,
  ProductsPage,
  ProfitBoardPage,
  ProfitPage,
  ProfitPrintPage,
  PurchaseOrderDetailPage,
  PurchaseOrderHistoryPage,
  PurchaseOrderOverviewPage,
  PurchaseOrderPrintPage,
  PurchaseOrdersPage,
  PurchasePlanPage,
  ReadinessPage,
  ReceiptNotePage,
  ReceiptNoteStartPage,
  ReceiptPage,
  ReceiptPrintPage,
  ReceiptReceivePage,
  ReceiptTemplateEditorPage,
  ReceiptTemplatesPage,
  ReceiptsPage,
  ReceivedProductsPage,
  ReceivingDayPage,
  ReorderPage,
  RepVisitsPage,
  RequestsPage,
  RosterPage,
  SalesBatchPrintPage,
  SalesOrderNewPage,
  SalesOrderPage,
  SalesOrderPrintPage,
  SalesPlansPage,
  SalesProgressPage,
  SalesSettingsPage,
  SalesWorkPage,
  SchedulesPage,
  SegmentEditorPage,
  SegmentPage,
  SegmentsPage,
  SetPasswordPage,
  SettingsPage,
  SettlementSmsPage,
  SharesPage,
  SitesPage,
  StaffPage,
  StatementPrintPage,
  StatementsPage,
  StockBalancePage,
  StockCountPage,
  StockCountPrintPage,
  StockCountVariancePage,
  StockCountsPage,
  StockDocumentsPage,
  StockOutsPage,
  StockPage,
  StockPrintPage,
  StockProblemSheetPage,
  StockProblemSheetPrintPage,
  StockProblemsPage,
  StockProductPage,
  StockReportPage,
  StocktakePage,
  StocktakesPage,
  StructurePage,
  SupplierBalancesPage,
  SupplierCategoriesPage,
  SupplierCreatePage,
  SupplierLedgerPage,
  SupplierPage,
  SupplierPricingPage,
  SupplierReturnPage,
  SupplierReturnPrintPage,
  SupplierReturnsPage,
  SupplierSalesPage,
  WarehouseProgressPage,
  WarehouseProgressReportPage,
  SuppliersPage,
  SuppliersPrintPage,
  SuppliersReportPage,
  SystemStatusPage,
  TransactionsPage,
  TransferCheckPage,
  TransferChecksPage,
  TransferCorrectionsPage,
  TransferPage,
  TransfersPage,
  TrialBalancePage,
  TrialBalancePrintPage,
  TrucksPage,
  UomsPage,
  UsagePage,
  VatPrintPage,
  VatReportPage,
  WarehousesPage,
} from '@/app/pages';
import { RequireAuth, RequirePermission } from '@/app/require-auth';
import { RouteErrorBoundary } from '@/app/route-error-boundary';
import { LoginPage } from '@/features/auth/login-page';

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
  // The new VAT receipt of a till's sale taken back at the office (ADR-0417).
  {
    path: '/pos/office-returns/:id/receipt/print',
    element: (
      <RequireAuth>
        <RequirePermission permission="pos.returns.manage">
          <OfficeReturnReceiptPrintPage />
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
          // ADR-0427: the wholesale sales against the days before, and the report behind a row.
          {
            path: 'inventory/sales-progress',
            handle: { width: 'record' },
            element: (
              <RequirePermission permission="reports.view">
                <WarehouseProgressPage />
              </RequirePermission>
            ),
          },
          {
            path: 'inventory/sales-progress/report',
            handle: { width: 'record' },
            element: (
              <RequirePermission permission="reports.view">
                <WarehouseProgressReportPage />
              </RequirePermission>
            ),
          },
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
            path: 'inventory/arrivals',
            handle: { width: 'record' },
            element: (
              <RequirePermission
                permission={['inventory.receipts.manage', 'inventory.costs.manage']}
              >
                <ArrivalsPage />
              </RequirePermission>
            ),
          },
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

/** The page an element shows, inside what guards it. */
function pageIn(node: ReactNode): (() => Promise<void>) | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  const { preload } = node.type as { preload?: () => Promise<void> };
  return preload ?? pageIn(node.props.children);
}

/** Starts reading an address's page beside the sign-in check, not after it. */
export function preloadPageAt(pathname: string): void {
  for (const { route } of matchRoutes(routes, pathname) ?? []) {
    // Code that does not come is asked for again, and its absence handled, when the page renders.
    pageIn(route.element)?.().catch(() => undefined);
  }
}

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
