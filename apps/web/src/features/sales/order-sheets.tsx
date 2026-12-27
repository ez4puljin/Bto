import type { PrintKind } from '@tugeel/shared/sales';
import { cn } from '@/lib/utils';
import { DocumentView } from './document-view';
import type { OrderSheetData } from './order-sheet-data';
import { atPrepared } from './prepared';

/**
 * Orders on paper (ADR-0058), each on its own sheet, drawn with its pipeline's template of the
 * kind (ADR-0143): the same sheets on the printable page and printed in place (ADR-0404). A
 * delivery note prints every line at its prepared quantity and that quantity's amount (owner
 * 2026-12-09); a pick list keeps the ordered ones.
 */
export function OrderSheets({
  kind,
  reprint = false,
  data,
  narrow,
  printedAt,
}: {
  kind: PrintKind;
  reprint?: boolean;
  data: OrderSheetData;
  narrow: boolean;
  printedAt: number;
}) {
  return data.orders
    .map((order) => (kind === 'DELIVERY_NOTE' && !reprint ? atPrepared(order) : order))
    .map((order, index, all) => (
      <section
        key={order.id}
        className={
          index < all.length - 1
            ? cn('break-after-page print:mb-0', narrow ? 'mb-6' : 'mb-10')
            : undefined
        }
      >
        <DocumentView
          kind={kind}
          reprint={reprint}
          doorCode={data.makesMovement(order)}
          showsPayment={data.showsPayment(order)}
          order={order}
          layout={data.layoutOf(kind, order.pipelineId)}
          narrow={narrow}
          company={data.company}
          printedAt={printedAt}
          warehouseName={data.warehouseName}
          {...(kind === 'DELIVERY_NOTE' ? { ebarimt: data.ebarimtOf(order.number) } : {})}
        />
      </section>
    ));
}
