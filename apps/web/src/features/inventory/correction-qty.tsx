import { Decimal } from '@tugeel/shared/money';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { DraftLine } from './correction-draft';

/** «− 10 +»: the right quantity of a product, stepped by one or typed. */
export function CorrectionQty<T>({
  line,
  name,
  held,
  onStep,
  onType,
}: {
  line: DraftLine<T>;
  /** The product, for a reader of the screen. */
  name: string;
  /** What the document holds. */
  held: string;
  onStep: (by: number) => void;
  onType: (value: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const plain = new Decimal(held);
  return (
    <div className="flex items-center justify-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="touch:size-11"
        aria-label={t('transferCorrections.decrease', { name })}
        disabled={(line.next ?? plain).isZero()}
        onClick={() => onStep(-1)}
      >
        <Minus />
      </Button>
      <Input
        className={cn(
          'w-24 text-center font-mono',
          line.diff ? 'border-primary font-semibold' : '',
          line.valid ? '' : 'border-destructive',
        )}
        inputMode="decimal"
        aria-label={t('transferCorrections.fields.correctOf', { name })}
        aria-invalid={!line.valid}
        value={line.typed ?? plain.toFixed()}
        onFocus={(event) => event.target.select()}
        onChange={(event) => onType(event.target.value)}
        onBlur={() => {
          if (line.typed !== undefined && line.typed.trim() === '') onType(undefined);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="touch:size-11"
        aria-label={t('transferCorrections.increase', { name })}
        onClick={() => onStep(1)}
      >
        <Plus />
      </Button>
    </div>
  );
}
