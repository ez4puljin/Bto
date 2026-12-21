import { cn } from 'cn';
import { useTranslation } from 'react-i18next';
import { Code128Svg } from '@/lib/barcode/code128-svg';
import { QrCode } from '@/pos/components/qr-code';

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

/**
 * A document's number as a barcode a warehouse's door lock reads (ADR-0381): Code 128 for a number in
 * Latin letters and digits, a QR code for any other. Printed only: hidden on the screen.
 */
export function DocumentBarcode({ number, className }: { number: string; className?: string }) {
  const { t } = useTranslation();
  const label = t('inventory.transfer.barcodeLabel');
  return (
    <figure className={cn('hidden flex-col items-end print:flex', className)}>
      {PRINTABLE_ASCII.test(number) ? (
        <Code128Svg value={number} label={label} className="h-12 w-64 text-foreground" />
      ) : (
        <QrCode data={number} label={label} className="mx-0 size-24" />
      )}
      <figcaption className="font-mono text-xs">{number}</figcaption>
    </figure>
  );
}
