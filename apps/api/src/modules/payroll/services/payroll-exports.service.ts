import { Inject, Injectable } from '@nestjs/common';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import {
  type ExcelColumn,
  type ExcelRow,
  tableWorkbook,
} from '../../../common/excel/table-workbook';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import {
  bankTransferCaption,
  bankTransferColumns,
  bankTransferDescription,
  type BankTransferEntry,
  bankTransferRow,
} from '../bank-transfer-template';
import { type PayrollRunDetail, PayrollRunsService } from './payroll-runs.service';
import { PayrollTermsService } from './payroll-terms.service';

const BOOLEANS = { yes: mn.common.yes, no: mn.common.no };

type Line = PayrollRunDetail['lines'][number];
interface RunFile {
  buffer: Buffer;
  month: string;
  title: string;
}

const sum = (values: readonly string[]): Decimal =>
  values.reduce((total, value) => total.plus(value), new Decimal(0));

/** A run as Excel (ADR-0235 #12): one row per employee, the columns named as the page names them. */
@Injectable()
export class PayrollExportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly runs: PayrollRunsService,
    private readonly terms: PayrollTermsService,
  ) {}

  async runWorkbook(id: number): Promise<{ buffer: Buffer; month: string; title: string }> {
    const labels = mn.payroll.excel;
    const run = await this.runs.get(id);
    const columns: ExcelColumn[] = [
      { name: labels.employee, kind: 'text' },
      { name: labels.division, kind: 'text' },
      { name: labels.position, kind: 'text' },
      { name: labels.monthlySalary, kind: 'number' },
      { name: labels.salaryDays, kind: 'number' },
      { name: labels.salaryMonthDays, kind: 'number' },
      { name: labels.baseSalary, kind: 'number' },
      { name: labels.workdays, kind: 'number' },
      { name: labels.attendedDays, kind: 'number' },
      { name: labels.lateDays, kind: 'number' },
      { name: labels.attendanceCut, kind: 'number' },
      { name: labels.attendancePercent, kind: 'number' },
      { name: labels.attendanceKpi, kind: 'number' },
      { name: labels.workKpi, kind: 'number' },
      { name: labels.taxableAdditions, kind: 'number' },
      { name: labels.gross, kind: 'number' },
      { name: labels.paysSocialInsurance, kind: 'boolean' },
      { name: labels.employeeSi, kind: 'number' },
      { name: labels.pit, kind: 'number' },
      { name: labels.advance, kind: 'number' },
      { name: labels.otherAdditions, kind: 'number' },
      { name: labels.deductions, kind: 'number' },
      { name: labels.net, kind: 'number' },
      { name: labels.employerSi, kind: 'number' },
      { name: labels.totalCost, kind: 'number' },
    ];
    const count = (value: number | null): string | null => (value === null ? null : String(value));
    const rows: ExcelRow[] = run.lines.map((line) => {
      const attendance = line.items.filter((item) => item.source === 'ATTENDANCE');
      const earnedOf = (items: typeof line.items) =>
        items.reduce((total, item) => total.plus(item.earned), new Decimal(0)).toFixed(2);
      return [
        line.fullName,
        line.divisionName,
        line.position,
        line.monthlySalary,
        count(line.salaryDays),
        count(line.salaryMonthDays),
        line.baseSalary,
        count(line.workdays),
        count(line.attendedDays),
        count(line.lateDays),
        line.attendanceCut,
        attendance[0]?.scorePercent ?? null,
        earnedOf(attendance),
        earnedOf(line.items.filter((item) => item.source !== 'ATTENDANCE')),
        line.taxableAdditions,
        line.gross,
        line.paysSocialInsurance ? 't' : 'f',
        line.employeeSi,
        line.pit,
        line.advance,
        line.otherAdditions,
        line.deductions,
        line.net,
        line.employerSi,
        line.totalCost,
      ];
    });
    const title = labels.sheet.replace('{{month}}', run.month);
    const buffer = await tableWorkbook(title, BOOLEANS, (sheet) =>
      Promise.resolve(sheet.addRows(columns, rows)),
    );
    return { buffer, month: run.month, title };
  }

  /**
   * The social insurance report of an approved month (ADR-0359 #11): every insured employee, the
   * salary insurance is counted on, the employee's and the employer's share. The approved turns that
   * ended in the month are in it (ADR-0402), one row a person.
   */
  async socialInsuranceWorkbook(id: number): Promise<RunFile> {
    const labels = mn.payroll.excel;
    const run = await this.approved(id);
    const lines = (await this.runs.taxLines(id)).filter(
      (line) => line.paysSocialInsurance && sum([line.siBase]).gt(0),
    );
    const registers = await this.registers(lines.map((line) => line.userId));
    const columns: ExcelColumn[] = [
      { name: labels.index, kind: 'number' },
      { name: labels.employee, kind: 'text' },
      { name: labels.registerNo, kind: 'text' },
      { name: labels.position, kind: 'text' },
      { name: labels.insuredSalary, kind: 'number' },
      { name: labels.employeeSi, kind: 'number' },
      { name: labels.employerSi, kind: 'number' },
      { name: labels.siTotal, kind: 'number' },
    ];
    const rows: ExcelRow[] = lines.map((line, index) => [
      String(index + 1),
      line.fullName,
      registers.get(line.userId) ?? null,
      line.position,
      line.siBase,
      line.employeeSi,
      line.employerSi,
      sum([line.employeeSi, line.employerSi]).toFixed(2),
    ]);
    rows.push([
      null,
      labels.total,
      null,
      null,
      sum(lines.map((line) => line.siBase)).toFixed(2),
      sum(lines.map((line) => line.employeeSi)).toFixed(2),
      sum(lines.map((line) => line.employerSi)).toFixed(2),
      sum(lines.flatMap((line) => [line.employeeSi, line.employerSi])).toFixed(2),
    ]);
    return this.file(labels.siSheet.replace('{{month}}', run.month), run.month, columns, rows);
  }

  /** The personal income tax list of an approved month: the people whose pay is taxed. */
  async pitWorkbook(id: number): Promise<RunFile> {
    const labels = mn.payroll.excel;
    const run = await this.approved(id);
    const lines = (await this.runs.taxLines(id)).filter((line) => line.paysSocialInsurance);
    const registers = await this.registers(lines.map((line) => line.userId));
    const columns: ExcelColumn[] = [
      { name: labels.index, kind: 'number' },
      { name: labels.employee, kind: 'text' },
      { name: labels.registerNo, kind: 'text' },
      { name: labels.gross, kind: 'number' },
      { name: labels.employeeSi, kind: 'number' },
      { name: labels.taxableIncome, kind: 'number' },
      { name: labels.pitBeforeCredit, kind: 'number' },
      { name: labels.pitCredit, kind: 'number' },
      { name: labels.pit, kind: 'number' },
    ];
    const taxable = (line: Line) => new Decimal(line.gross).minus(line.employeeSi);
    const charged = (line: Line) => sum([line.pit, line.pitCredit]);
    const rows: ExcelRow[] = lines.map((line, index) => [
      String(index + 1),
      line.fullName,
      registers.get(line.userId) ?? null,
      line.gross,
      line.employeeSi,
      taxable(line).toFixed(2),
      charged(line).toFixed(2),
      line.pitCredit,
      line.pit,
    ]);
    rows.push([
      null,
      labels.total,
      null,
      sum(lines.map((line) => line.gross)).toFixed(2),
      sum(lines.map((line) => line.employeeSi)).toFixed(2),
      lines.reduce((total, line) => total.plus(taxable(line)), new Decimal(0)).toFixed(2),
      lines.reduce((total, line) => total.plus(charged(line)), new Decimal(0)).toFixed(2),
      sum(lines.map((line) => line.pitCredit)).toFixed(2),
      sum(lines.map((line) => line.pit)).toFixed(2),
    ]);
    return this.file(labels.pitSheet.replace('{{month}}', run.month), run.month, columns, rows);
  }

  /**
   * The bank transfer list of an approved month (ADR-0359 #11): one row per employee paid more than
   * zero, with a total; the people without an account are listed apart under it, paid by hand.
   */
  async bankTransferWorkbook(id: number): Promise<RunFile> {
    const labels = mn.payroll.excel;
    const run = await this.approved(id);
    const lines = run.lines.filter((line) => new Decimal(line.net).gt(0));
    const accounts = await this.terms.accountsOf(
      this.db,
      lines.map((line) => line.userId),
    );
    const description = bankTransferDescription(run.month);
    const entryOf = (line: Line, index: number): BankTransferEntry => {
      const account = accounts.get(line.userId);
      return {
        index: index + 1,
        fullName: line.fullName,
        registerNo: account?.registerNo ?? null,
        bankName: account?.bankName ?? null,
        bankAccount: account?.bankAccount ?? null,
        bankHolder: account?.bankHolder ?? null,
        amount: line.net,
        description,
      };
    };
    const hasAccount = (line: Line) => Boolean(accounts.get(line.userId)?.bankAccount);
    const paid = lines.filter(hasAccount);
    const apart = lines.filter((line) => !hasAccount(line));
    const rows: ExcelRow[] = paid.map((line, index) => bankTransferRow(entryOf(line, index)));
    rows.push(bankTransferCaption(labels.total, sum(paid.map((line) => line.net)).toFixed(2)));
    if (apart.length) {
      rows.push(bankTransferCaption(''));
      rows.push(bankTransferCaption(labels.bank.noAccount));
      apart.forEach((line, index) => rows.push(bankTransferRow(entryOf(line, index))));
      rows.push(bankTransferCaption(labels.total, sum(apart.map((line) => line.net)).toFixed(2)));
    }
    const title = labels.bank.sheet.replace('{{month}}', run.month);
    return this.file(title, run.month, bankTransferColumns(), rows);
  }

  /** The reports are of an approved month only: a draft's figures still move. */
  private async approved(id: number): Promise<PayrollRunDetail> {
    const run = await this.runs.get(id);
    if (run.status !== 'APPROVED')
      throw new AppError('DOC_STATE_INVALID', `payroll run ${id} is ${run.status}`, {
        status: run.status,
      });
    return run;
  }

  private async registers(userIds: readonly number[]): Promise<Map<number, string | null>> {
    const accounts = await this.terms.accountsOf(this.db, userIds);
    return new Map([...accounts].map(([userId, account]) => [userId, account.registerNo]));
  }

  private async file(
    title: string,
    month: string,
    columns: readonly ExcelColumn[],
    rows: readonly ExcelRow[],
  ): Promise<RunFile> {
    const buffer = await tableWorkbook(title, BOOLEANS, (sheet) =>
      Promise.resolve(sheet.addRows(columns, rows)),
    );
    return { buffer, month, title };
  }
}
