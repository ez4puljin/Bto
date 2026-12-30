import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { FinanceCoreModule } from '../../finance-core';
import { CatalogModule } from '../catalog';
import { EbarimtModule } from '../ebarimt';
import { FinBridgeModule } from '../fin-bridge';
import { IdentityModule } from '../identity';
import {
  InventoryModule,
  PURCHASE_BOOKS,
  RECEIPT_COUNTER_ACCOUNTS,
  RECEIPT_MONEY_ACCOUNTS,
  STOCK_BOOKS,
  STOCK_COUNT_ACCOUNTS,
  ISSUE_ACCOUNTS,
} from '../inventory';
import { CUSTOMER_DEBT_READER, PartnersModule } from '../partners';
import { CREDIT_CHECKER, SALE_SINK, SalesModule } from '../sales';
import {
  GlAccountsController,
  JournalController,
  MoneyAccountsController,
} from './controllers/books.controller';
import {
  CreditNotesController,
  InvoicesController,
  PaymentsController,
} from './controllers/documents.controller';
import {
  CustomerBalancesController,
  FinanceAttentionController,
  FinanceSettingsController,
} from './controllers/receivables.controller';
import { AllocationsController } from './controllers/allocations.controller';
import { BankStatementsController } from './controllers/bank-statements.controller';
import { SupplierTermsController } from './controllers/supplier-terms.controller';
import { SupplierBackfillService } from './services/supplier-backfill.service';
import { SupplierTermsService } from './services/supplier-terms.service';
import { SupplierBalancesController } from './controllers/payables.controller';
import { PeriodsController } from './controllers/periods.controller';
import { IssueExpenseAccountsController } from './controllers/issue-expense-accounts.controller';
import { ReportsController } from './controllers/reports.controller';
import { StockCountAccountsController } from './controllers/stock-count-accounts.controller';
import { FinanceReconcileJob } from './jobs/reconcile.job';
import { AllocationsService } from './services/allocations.service';
import { ApLedgerService } from './services/ap-ledger.service';
import { FinPosting } from './services/fin-posting';
import { FinanceImportsService } from './services/finance-imports.service';
import { PeriodsService } from './services/periods.service';
import { LedgerReportsController } from './controllers/ledger-reports.controller';
import { LedgerReportsService } from './services/ledger-reports.service';
import { ReportsService } from './services/reports.service';
import { ArLedgerService } from './services/ar-ledger.service';
import { BankStatementsService } from './services/bank-statements.service';
import { CreditControlService } from './services/credit-control.service';
import { CreditNotesService } from './services/credit-notes.service';
import { CustomerReturnsController } from './controllers/customer-returns.controller';
import { CustomerReturnsService } from './services/customer-returns.service';
import { PosCreditService } from './services/pos-credit.service';
import { PosVoucherBillingService } from './services/pos-voucher-billing.service';
import { CustomerDebtsService } from './services/customer-debts.service';
import { FinBooks } from './services/fin-books';
import { AccountTransactionsService } from './services/account-transactions.service';
import { FinanceSettingsService } from './services/finance-settings.service';
import { GlAccountsService } from './services/gl-accounts.service';
import { InvoiceQueryService } from './services/invoice-query.service';
import { IssueExpenseAccountsService } from './services/issue-expense-accounts.service';
import { InvoiceEbarimtService } from './services/invoice-ebarimt.service';
import { InvoicingService } from './services/invoicing.service';
import { JournalRepostService } from './services/journal-repost.service';
import { PurchaseDiscountsService } from './services/purchase-discounts.service';
import { JournalCorrectionsService } from './services/journal-corrections.service';
import { JournalService } from './services/journal.service';
import { MoneyAccountsService } from './services/money-accounts.service';
import { PaymentsService } from './services/payments.service';
import { StatementsController } from './controllers/statements.controller';
import { StatementsService } from './services/statements.service';
import { ReceiptCounterAccountsService } from './services/receipt-counter-accounts.service';
import { ReceiptMoneyAccountsService } from './services/receipt-money-accounts.service';
import { StockBooksService } from './services/stock-books.service';
import { IssueChosenAccountsService } from './services/issue-chosen-accounts.service';
import { StockCountAccountsService } from './services/stock-count-accounts.service';
import { SupplierBillsService } from './services/supplier-bills.service';
import { CustomerCounterAccountsService } from './services/customer-counter-accounts.service';
import { VatWaiversService } from './services/vat-waivers.service';

const SERVICES = [
  FinBooks,
  FinPosting,
  AllocationsService,
  FinanceSettingsService,
  AccountTransactionsService,
  GlAccountsService,
  JournalService,
  JournalCorrectionsService,
  ArLedgerService,
  ApLedgerService,
  CreditControlService,
  CustomerDebtsService,
  InvoiceQueryService,
  InvoiceEbarimtService,
  InvoicingService,
  MoneyAccountsService,
  PaymentsService,
  CreditNotesService,
  CustomerReturnsService,
  PosCreditService,
  PosVoucherBillingService,
  ReceiptCounterAccountsService,
  ReceiptMoneyAccountsService,
  SupplierBillsService,
  SupplierBackfillService,
  SupplierTermsService,
  StockBooksService,
  JournalRepostService,
  PurchaseDiscountsService,
  PeriodsService,
  FinanceImportsService,
  ReportsService,
  LedgerReportsService,
  IssueExpenseAccountsService,
  StockCountAccountsService,
  IssueChosenAccountsService,
  BankStatementsService,
  StatementsService,
  CustomerCounterAccountsService,
  VatWaiversService,
];

/**
 * Finance I (docs/modules/finance.md, ADR-0060): invoices from sold orders, the receivables
 * ledger, the cash and bank vouchers, credit notes and the general journal — the chart, the money
 * accounts and the journal kept by the Finance Core since F1's ledger (ADR-0089), reached through
 * fin-bridge's contexts. It answers the two hooks of sales (`CREDIT_CHECKER`, `SALE_SINK`) and
 * inventory's `RECEIPT_MONEY_ACCOUNTS` and `PURCHASE_BOOKS` (the suppliers' payables, F3,
 * ADR-0091), and partners' `CUSTOMER_DEBT_READER` (the overdue reminders, ADR-0101); those modules
 * find them through `ModuleRef` and never import this module.
 */
@Module({
  imports: [
    IdentityModule,
    CatalogModule,
    PartnersModule,
    InventoryModule,
    FinanceCoreModule,
    FinBridgeModule,
    EbarimtModule,
    SalesModule,
  ],
  providers: [
    ...SERVICES,
    { provide: CREDIT_CHECKER, useExisting: CreditControlService },
    { provide: SALE_SINK, useExisting: InvoicingService },
    { provide: RECEIPT_MONEY_ACCOUNTS, useExisting: ReceiptMoneyAccountsService },
    { provide: RECEIPT_COUNTER_ACCOUNTS, useExisting: ReceiptCounterAccountsService },
    { provide: PURCHASE_BOOKS, useExisting: SupplierBillsService },
    { provide: STOCK_BOOKS, useExisting: StockBooksService },
    { provide: STOCK_COUNT_ACCOUNTS, useExisting: StockCountAccountsService },
    { provide: ISSUE_ACCOUNTS, useExisting: IssueChosenAccountsService },
    { provide: CUSTOMER_DEBT_READER, useExisting: CustomerDebtsService },
  ],
  exports: [
    ...SERVICES,
    CREDIT_CHECKER,
    SALE_SINK,
    RECEIPT_MONEY_ACCOUNTS,
    RECEIPT_COUNTER_ACCOUNTS,
    PURCHASE_BOOKS,
    STOCK_BOOKS,
    STOCK_COUNT_ACCOUNTS,
    ISSUE_ACCOUNTS,
    CUSTOMER_DEBT_READER,
  ],
})
export class FinanceModule {}

/**
 * The HTTP side of finance (api only): the controllers. The default chart of an empty company is
 * seeded by fin-bridge's boot step (ADR-0089).
 */
@Module({
  imports: [FinanceModule],
  controllers: [
    InvoicesController,
    CreditNotesController,
    CustomerReturnsController,
    PaymentsController,
    GlAccountsController,
    IssueExpenseAccountsController,
    StockCountAccountsController,
    MoneyAccountsController,
    JournalController,
    LedgerReportsController,
    CustomerBalancesController,
    FinanceAttentionController,
    FinanceSettingsController,
    AllocationsController,
    BankStatementsController,
    SupplierBalancesController,
    SupplierTermsController,
    PeriodsController,
    ReportsController,
    StatementsController,
  ],
})
export class FinanceHttpModule {}

/** Registers the finance jobs and their schedules once the worker has started (worker only). */
@Injectable()
export class FinanceJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly reconcile: FinanceReconcileJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.reconcile);
  }
}

/** The worker side of finance: the nightly receivables reconciliation (ADR-0060 #4). */
@Module({
  imports: [FinanceModule, JobsWorkerModule],
  providers: [FinanceReconcileJob, FinanceJobsBootstrap],
})
export class FinanceWorkerModule {}
