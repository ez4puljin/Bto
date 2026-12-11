import { ChevronDown, Copy, FileDown, Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCompanyName } from '@/features/company/api';
import { saveBlob } from '@/lib/download';
import { toast } from '@/lib/toast';
import { type PurchaseOrderPrint, useFetchPurchaseOrderSheet } from './api';
import { pdfOfPages, type SheetTexts, sheetPages, sheetPicture } from './order-sheet-file';

type Action = 'pdf' | 'share' | 'copy';

/**
 * One supplier's order as a file (owner 2026-12-11): «PDF татах» saves it, «PDF илгээх» opens
 * the device's share sheet with the PDF (Messenger, Viber, mail; where the browser has none, the
 * picture is copied instead), «Зураг болгож хуулах» puts the sheet on the clipboard as a picture
 * to paste into any chat. Always the saved quantities, fetched afresh.
 */
export function SupplierSendMenu(props: {
  orderId: number;
  supplierId: number;
  supplierName: string;
  unsaved: boolean;
}) {
  const { t } = useTranslation();
  const companyName = useCompanyName();
  const fetchSheet = useFetchPurchaseOrderSheet();
  const [busy, setBusy] = useState<Action | null>(null);

  const textsOf = (order: PurchaseOrderPrint, sheet: PurchaseOrderPrint['sheets'][number]) =>
    ({
      company: companyName,
      title: t('procurement.print.title'),
      facts: [
        [t('procurement.print.number'), order.number],
        [t('procurement.print.date'), order.orderDate],
        [t('procurement.print.supplier'), sheet.supplierName],
        [t('procurement.print.orderer'), sheet.ordererName ?? t('common.none')],
        ...(order.note ? ([[t('procurement.print.note'), order.note]] as [string, string][]) : []),
      ],
      head: [
        t('procurement.print.lineNo'),
        t('procurement.print.sku'),
        t('procurement.print.name'),
        t('procurement.print.warehouse'),
        t('procurement.print.unit'),
        t('procurement.print.qty'),
        t('procurement.print.pieces'),
        t('procurement.print.kg'),
      ],
      total: t('procurement.print.total', { count: sheet.lines.length }),
      empty: t('procurement.print.empty'),
      signatures: [t('procurement.print.orderedBy'), t('procurement.print.acceptedBy')],
      signature: t('procurement.print.signature'),
      page: (page: number, pages: number) => t('procurement.sendSheet.page', { page, pages }),
    }) satisfies SheetTexts;

  const run = async (action: Action) => {
    setBusy(action);
    if (props.unsaved) toast.warning(t('procurement.sendSheet.saved'));
    const load = async () => {
      const order = await fetchSheet(props.orderId, props.supplierId);
      const sheet = order.sheets.find((one) => one.supplierId === props.supplierId);
      if (!sheet) throw new Error('no sheet');
      return { order, sheet, texts: textsOf(order, sheet) };
    };
    try {
      if (action === 'copy') {
        // The clipboard is written inside the click, with the picture still being drawn: a
        // browser refuses a write that starts after the wait (Safari).
        const picture = load().then(({ sheet, texts }) => sheetPicture(sheet, texts));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]);
        toast.success(t('procurement.sendSheet.copied'));
        return;
      }
      const { order, sheet, texts } = await load();
      const baseName = `${order.number} ${sheet.supplierName}`.replace(/[\\/:*?"<>|]+/g, ' ');
      const pdf = await pdfOfPages(await sheetPages(sheet, texts), `${texts.title} ${baseName}`);
      const fileName = `${baseName}.pdf`;
      if (action === 'pdf') {
        saveBlob(pdf, fileName);
        return;
      }
      const file = new File([pdf], fileName, { type: 'application/pdf' });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: baseName });
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          throw error;
        }
        return;
      }
      const picture = await sheetPicture(sheet, texts);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]);
      toast.success(t('procurement.sendSheet.copiedInstead'));
    } catch {
      toast.warning(t('procurement.sendSheet.failed'));
    } finally {
      setBusy(null);
    }
  };

  const label = t('procurement.sendSheet.buttonOf', { name: props.supplierName });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant="outline"
          aria-label={label}
          title={label}
          disabled={busy !== null}
        >
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <FileDown aria-hidden />}
          {t('procurement.sendSheet.button')}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => void run('pdf')}>
          <FileDown aria-hidden />
          {t('procurement.sendSheet.pdf')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('share')}>
          <Send aria-hidden />
          {t('procurement.sendSheet.share')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('copy')}>
          <Copy aria-hidden />
          {t('procurement.sendSheet.copy')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
