import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import {
  type AuthContext,
  CurrentUser,
  IdempotencyKey,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  AccountLedgerPageDto,
  AccountLedgerQueryDto,
  AccountPartiesQueryDto,
  AccountPartyDto,
  AccountTransactionRequestDto,
  CashBookPageDto,
  ChartImportRequestDto,
  ChartImportResultDto,
  DateRangeQueryDto,
  GlAccountDto,
  GlAccountGroupDto,
  GlAccountGroupPatchDto,
  GlAccountGroupRequestDto,
  GlAccountPatchDto,
  GlAccountRequestDto,
  GlAccountRoleRequestDto,
  JournalEntryDetailDto,
  JournalCorrectRequestDto,
  JournalEntryRequestDto,
  JournalListQueryDto,
  JournalPageDto,
  JournalReverseRequestDto,
  MoneyAccountDto,
  MoneyAccountPatchDto,
  MoneyAccountRequestDto,
} from '../dto/finance.dto';
import { type GlAccount, GlAccountsService } from '../services/gl-accounts.service';
import { AccountTransactionsService } from '../services/account-transactions.service';
import { FinanceImportsService } from '../services/finance-imports.service';
import { JournalCorrectionsService } from '../services/journal-corrections.service';
import { JournalService } from '../services/journal.service';
import { MoneyAccountsService } from '../services/money-accounts.service';
import { PaymentsService } from '../services/payments.service';
import {
  accountLedgerLineDto,
  glAccountDto,
  journalEntryDetailDto,
  journalEntryDto,
  money,
  moneyAccountDto,
  paymentDto,
} from './mappers';

const READ = 'finance.read';
const JOURNAL = 'finance.journal.manage';
const CORRECT = 'finance.journal.correct';
const SETTINGS = 'finance.settings.manage';

const zero = new Decimal(0);
const withoutBalances = (account: GlAccount) => ({
  ...account,
  debit: zero,
  credit: zero,
  balance: zero,
});

/** The chart of accounts (ADR-0060 #7) with the balances of the journal. */
@ApiTags('finance')
@Controller('gl-accounts')
export class GlAccountsController {
  constructor(
    private readonly accounts: GlAccountsService,
    private readonly journal: JournalService,
    private readonly imports: FinanceImportsService,
  ) {}

  /** The chart's group tree (ADR-0148). */
  @Get('groups')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [GlAccountGroupDto] })
  groups(): Promise<GlAccountGroupDto[]> {
    return this.imports.chartGroups();
  }

  /** A group made by hand (ADR-0239), after its siblings. */
  @Post('groups')
  @RequirePermission(SETTINGS)
  @ApiCreatedResponse({ type: GlAccountGroupDto })
  createGroup(
    @CurrentUser() ctx: AuthContext,
    @Body() body: GlAccountGroupRequestDto,
  ): Promise<GlAccountGroupDto> {
    return this.accounts.createGroup(ctx, {
      code: body.code,
      name: body.name,
      parentId: body.parentId ?? null,
    });
  }

  /** Renames a group or moves it under another (ADR-0239); its code stays. */
  @Put('groups/:id')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: GlAccountGroupDto })
  updateGroup(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: GlAccountGroupPatchDto,
  ): Promise<GlAccountGroupDto> {
    return this.accounts.updateGroup(ctx, id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
    });
  }

  /** Deletes a group with no account and no sub-group (ADR-0239: it is made inactive). */
  @Delete('groups/:id')
  @HttpCode(204)
  @RequirePermission(SETTINGS)
  @ApiNoContentResponse()
  async deleteGroup(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.accounts.deleteGroup(ctx, id);
  }

  /** A whole chart with its tree, in one transaction (ADR-0148). */
  @Post('chart')
  @HttpCode(200)
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ChartImportResultDto })
  importChart(
    @CurrentUser() ctx: AuthContext,
    @Body() body: ChartImportRequestDto,
  ): Promise<ChartImportResultDto> {
    return this.imports.importChartTree(ctx, body);
  }

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: [GlAccountDto] })
  async list(): Promise<GlAccountDto[]> {
    return (await this.accounts.listWithBalances()).map(glAccountDto);
  }

  @Post()
  @RequirePermission(JOURNAL)
  @ApiCreatedResponse({ type: GlAccountDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: GlAccountRequestDto,
  ): Promise<GlAccountDto> {
    return glAccountDto(withoutBalances(await this.accounts.create(ctx, body)));
  }

  @Put(':id')
  @RequirePermission(JOURNAL)
  @ApiOkResponse({ type: GlAccountDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: GlAccountPatchDto,
  ): Promise<GlAccountDto> {
    return glAccountDto(withoutBalances(await this.accounts.update(ctx, id, body)));
  }

  /** Which account the automatic entries hit (`finance.settings.manage`). */
  @Put(':id/role')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: GlAccountDto })
  async setRole(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: GlAccountRoleRequestDto,
  ): Promise<GlAccountDto> {
    return glAccountDto(withoutBalances(await this.accounts.setRole(ctx, id, body.role ?? null)));
  }

  /** The account report: the account's lines, or one party's lines on it (ADR-0117 #2). */
  @Get(':id/ledger')
  @RequirePermission(READ)
  @ApiOkResponse({ type: AccountLedgerPageDto })
  async ledger(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: AccountLedgerQueryDto,
  ): Promise<AccountLedgerPageDto> {
    const page = await this.journal.accountLedger(id, query);
    return {
      data: page.data.map(accountLedgerLineDto),
      nextCursor: page.nextCursor,
      opening: money(page.opening),
    };
  }

  /** The parties with lines on the account, for the ledger's party filter. */
  @Get(':id/parties')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [AccountPartyDto] })
  parties(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: AccountPartiesQueryDto,
  ): Promise<AccountPartyDto[]> {
    return this.journal.accountParties(id, query.q);
  }
}

/** The cash boxes and bank accounts (ADR-0060 #5) and their books. */
@ApiTags('finance')
@Controller('money-accounts')
export class MoneyAccountsController {
  constructor(
    private readonly accounts: MoneyAccountsService,
    private readonly payments: PaymentsService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: [MoneyAccountDto] })
  async list(): Promise<MoneyAccountDto[]> {
    return (await this.accounts.list()).map(moneyAccountDto);
  }

  @Post()
  @RequirePermission(SETTINGS)
  @ApiCreatedResponse({ type: MoneyAccountDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: MoneyAccountRequestDto,
  ): Promise<MoneyAccountDto> {
    return moneyAccountDto(
      await this.accounts.create(ctx, {
        code: body.code,
        name: body.name,
        kind: body.kind,
        branchId: body.branchId ?? null,
        bankName: body.bankName ?? null,
        bankAccountNo: body.bankAccountNo ?? null,
        iban: body.iban ?? null,
        accountHolder: body.accountHolder ?? null,
        glAccountId: body.glAccountId,
        showToCustomers: body.showToCustomers ?? false,
      }),
    );
  }

  @Put(':id')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: MoneyAccountDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: MoneyAccountPatchDto,
  ): Promise<MoneyAccountDto> {
    return moneyAccountDto(await this.accounts.update(ctx, id, body));
  }

  /** The account's book: posted vouchers newest first with the balance after each. */
  @Get(':id/book')
  @RequirePermission(READ)
  @ApiOkResponse({ type: CashBookPageDto })
  async book(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: DateRangeQueryDto,
  ): Promise<CashBookPageDto> {
    const page = await this.payments.book(id, query);
    return {
      data: page.data.map((row) => ({ ...paymentDto(row), balanceAfter: money(row.balanceAfter) })),
      nextCursor: page.nextCursor,
      opening: money(page.opening),
    };
  }
}

/** The general journal (ADR-0060 #7): the entries, a manual one, a reversal by hand. */
@ApiTags('finance')
@Controller('journal-entries')
export class JournalController {
  constructor(
    private readonly journal: JournalService,
    private readonly transactions: AccountTransactionsService,
    private readonly corrections: JournalCorrectionsService,
  ) {}

  /** A transaction by the account's journal, like Erkhet's forms (ADR-0150). */
  @Post('by-account')
  @RequirePermission(JOURNAL)
  @Idempotent()
  @ApiCreatedResponse({ type: JournalEntryDetailDto })
  async postByAccount(
    @CurrentUser() ctx: AuthContext,
    @Body() body: AccountTransactionRequestDto,
    @IdempotencyKey() key?: string,
  ): Promise<JournalEntryDetailDto> {
    return journalEntryDetailDto(await this.transactions.post(ctx, body, key));
  }

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: JournalPageDto })
  async list(@Query() query: JournalListQueryDto): Promise<JournalPageDto> {
    const page = await this.journal.list(query);
    return { data: page.data.map(journalEntryDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: JournalEntryDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<JournalEntryDetailDto> {
    return journalEntryDetailDto(await this.journal.get(id));
  }

  @Post()
  @RequirePermission(JOURNAL)
  @Idempotent()
  @ApiCreatedResponse({ type: JournalEntryDetailDto })
  async post(
    @CurrentUser() ctx: AuthContext,
    @Body() body: JournalEntryRequestDto,
    @IdempotencyKey() key?: string,
  ): Promise<JournalEntryDetailDto> {
    return journalEntryDetailDto(
      await this.journal.postManual(
        ctx,
        {
          entryDate: body.entryDate,
          description: body.description,
          lines: body.lines.map((line) => ({
            accountId: line.accountId,
            debit: new Decimal(line.debit ?? '0'),
            credit: new Decimal(line.credit ?? '0'),
            customerId: line.customerId ?? null,
            supplierId: line.supplierId ?? null,
            moneyAccountId: line.moneyAccountId ?? null,
            description: line.description ?? null,
          })),
        },
        key ?? null,
      ),
    );
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission(JOURNAL)
  @Idempotent()
  @ApiOkResponse({ type: JournalEntryDetailDto })
  async reverse(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: JournalReverseRequestDto,
  ): Promise<JournalEntryDetailDto> {
    return journalEntryDetailDto(await this.journal.reverseManual(ctx, id, body));
  }

  /**
   * «Гүйлгээ засах» (ADR-0323): the entry is reversed on its own date and written again as typed,
   * in one transaction; the answer is the corrected entry.
   */
  @Post(':id/correct')
  @HttpCode(200)
  @RequirePermission(CORRECT)
  @Idempotent()
  @ApiOkResponse({ type: JournalEntryDetailDto })
  async correct(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: JournalCorrectRequestDto,
    @IdempotencyKey() key?: string,
  ): Promise<JournalEntryDetailDto> {
    return journalEntryDetailDto(
      await this.corrections.correct(
        ctx,
        id,
        {
          reason: body.reason,
          entryDate: body.entryDate,
          description: body.description,
          lines: body.lines.map((line) => ({
            accountId: line.accountId,
            debit: new Decimal(line.debit ?? '0'),
            credit: new Decimal(line.credit ?? '0'),
            customerId: line.customerId ?? null,
            supplierId: line.supplierId ?? null,
            moneyAccountId: line.moneyAccountId ?? null,
            description: line.description ?? null,
          })),
        },
        key ?? null,
      ),
    );
  }
}
