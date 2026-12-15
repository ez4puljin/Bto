import mn from '@tugeel/shared/i18n/mn.json';
import type { ExcelColumn, ExcelRow } from '../../common/excel/table-workbook';

/** One salary payment of an approved month, as the bank transfer list carries it. */
export interface BankTransferEntry {
  index: number;
  fullName: string;
  registerNo: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  amount: string;
  description: string;
}

interface BankTransferColumn {
  field: keyof BankTransferEntry;
  label: string;
  kind: ExcelColumn['kind'];
}

const labels = mn.payroll.excel;

/**
 * The layout of the bank transfer list (ADR-0359 #11). The bank's own sample file is not in yet: when
 * it comes, this list (the columns, their order and names) is the one place to reshape.
 */
export const BANK_TRANSFER_TEMPLATE: readonly BankTransferColumn[] = [
  { field: 'index', label: labels.index, kind: 'number' },
  { field: 'fullName', label: labels.employee, kind: 'text' },
  { field: 'registerNo', label: labels.registerNo, kind: 'text' },
  { field: 'bankName', label: labels.bank.bankName, kind: 'text' },
  { field: 'bankAccount', label: labels.bank.bankAccount, kind: 'text' },
  { field: 'bankHolder', label: labels.bank.bankHolder, kind: 'text' },
  { field: 'amount', label: labels.bank.amount, kind: 'number' },
  { field: 'description', label: labels.bank.description, kind: 'text' },
];

/** The text each transfer carries. */
export const bankTransferDescription = (month: string): string =>
  labels.bank.descriptionText.replace('{{month}}', month);

export const bankTransferColumns = (): ExcelColumn[] =>
  BANK_TRANSFER_TEMPLATE.map((column) => ({ name: column.label, kind: column.kind }));

export const bankTransferRow = (entry: BankTransferEntry): ExcelRow =>
  BANK_TRANSFER_TEMPLATE.map((column) => {
    const value = entry[column.field];
    return value === null ? null : String(value);
  });

/** A row with a caption in the name column and, when given, an amount in the amount column. */
export const bankTransferCaption = (caption: string, amount: string | null = null): ExcelRow =>
  BANK_TRANSFER_TEMPLATE.map((column) =>
    column.field === 'fullName' ? caption : column.field === 'amount' ? amount : null,
  );
