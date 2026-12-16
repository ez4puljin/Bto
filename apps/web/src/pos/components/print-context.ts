import { useMutation } from '@tanstack/react-query';
import type { EdgeDaySummary, EdgePrintableReceipt } from '@tugeel/shared/pos';
import { createContext, useContext } from 'react';
import { useKiosk } from '../kiosk-context';
import type { ShiftClosePrint } from '../shift-close';

/** What the till's printer prints: a receipt, the day's summary (ADR-0111) or a test slip. */
export type PrintJob =
  | { kind: 'receipt'; printable: EdgePrintableReceipt }
  | { kind: 'daySummary'; summary: EdgeDaySummary; printedAt: string }
  | { kind: 'shiftClose'; data: ShiftClosePrint; printedAt: string }
  | { kind: 'test'; tillName: string; printedAt: string }
  | { kind: 'priceLabel'; label: PriceLabelPrint; printedAt: string };

/** A shelf price label printed from «Үнэ шалгах» (owner 2026-12-06): the base unit's prices. */
export interface PriceLabelPrint {
  name: string;
  sku: string;
  /** The base unit's name («ш»). */
  unit: string;
  /** One unit's supermarket price, whole MNT as the edge sends it. */
  price: string;
  /** From how many base units the wholesale price applies, and one unit's price at it. */
  bulk: { qty: string; price: string } | null;
  /** The offer behind the price (owner 2026-12-16); absent from an older edge. */
  regularPrice?: string | null;
  percent?: string | null;
  bonus?: { n: string; m: string } | null;
}

interface PrintContextValue {
  /** Prints the receipt now; the lottery and the QR leave the page's memory once it is printed. */
  print: (printable: EdgePrintableReceipt) => void;
  /** Prints the day's summary with its last count; `printedAt` is the print time (ISO). */
  printDaySummary: (summary: EdgeDaySummary, printedAt: string) => void;
  /** The shift's closing slip (owner 2026-12-04); `printedAt` is the print time (ISO). */
  printShiftClose: (data: ShiftClosePrint, printedAt: string) => void;
  /** «Хэвлэгч шалгах»: a short slip that proves the printer prints. */
  printTest: (tillName: string, printedAt: string) => void;
  /** «Шошго хэвлэх» in «Үнэ шалгах»: one price label on the till's printer. */
  printPriceLabel: (label: PriceLabelPrint, printedAt: string) => void;
}

export const PrintContext = createContext<PrintContextValue | null>(null);

export function usePrint(): PrintContextValue {
  const value = useContext(PrintContext);
  if (!value) throw new Error('usePrint outside PrintProvider');
  return value;
}

/** «Дахин хэвлэх»: the edge decides whether it is the till's last receipt or a copy. */
export function useReprint() {
  const { client } = useKiosk();
  const { print } = usePrint();
  return useMutation({
    mutationFn: (clientId: string) => client.printReceipt(clientId),
    onSuccess: print,
  });
}
