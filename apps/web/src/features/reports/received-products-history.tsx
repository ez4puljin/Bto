import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState, LoadMore, SkeletonRows } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { type ReceivedPdf, useReceivedPdfs } from './api';

const L = 'reports.receivedProducts' as const;

/**
 * «Татсан түүх» (owner 2026-12-23 «Ямар нөхцөлтэйгээр хэн pdf үүсгэж авсан нь түүх харагддаг
 * байх»): every downloaded PDF, newest first; its time ticks the same receipts again.
 */
export function ReceivedProductsHistory(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReopen: (pdf: ReceivedPdf) => void;
}) {
  const { t } = useTranslation();
  const query = useReceivedPdfs(props.open);
  const pdfs = query.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        side="right"
        closeLabel={t('common.close')}
        className="flex w-full flex-col gap-0 p-0 sm:max-w-[min(64rem,94vw)]"
      >
        <SheetHeader className="border-b border-border px-5 py-3 pr-14">
          <SheetTitle className="text-base">{t(`${L}.history.title`)}</SheetTitle>
          <SheetDescription>{t(`${L}.history.description`)}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ProblemAlert problem={problemFromError(query.error)} onRetry={query.refetch} />
          {query.isSuccess && pdfs.length === 0 ? (
            <EmptyState icon={History} title={t(`${L}.history.empty`)} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(`${L}.history.time`)}</TableHead>
                  <TableHead>{t(`${L}.history.who`)}</TableHead>
                  <TableHead>{t(`${L}.history.period`)}</TableHead>
                  <TableHead>{t(`${L}.history.conditions`)}</TableHead>
                  <TableHead>{t(`${L}.history.receipts`)}</TableHead>
                  <TableHead className="text-right">{t(`${L}.history.products`)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.isPending ? <SkeletonRows columns={6} /> : null}
                {pdfs.map((pdf) => (
                  <TableRow key={pdf.id} className="align-top">
                    <TableCell className="whitespace-nowrap">
                      <button
                        type="button"
                        className="text-link underline-offset-2 hover:underline"
                        onClick={() => props.onReopen(pdf)}
                      >
                        {formatUbMinute(pdf.downloadedAt)}
                      </button>
                    </TableCell>
                    <TableCell className="whitespace-normal">{pdf.userName}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {pdf.from === pdf.to
                        ? pdf.from
                        : t('reports.common.range', { from: pdf.from, to: pdf.to })}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <ul className="space-y-0.5">
                        <li>
                          {pdf.warehouses.length
                            ? t(`${L}.pdf.locations`, {
                                names: pdf.warehouses.map((item) => item.name).join(', '),
                              })
                            : t(`${L}.allLocations`)}
                        </li>
                        {pdf.receiver ? (
                          <li>{`${t(`${L}.receiver`)}: ${pdf.receiver.name}`}</li>
                        ) : null}
                        {pdf.price ? <li>{t(`${L}.priceFilter.${pdf.price}`)}</li> : null}
                      </ul>
                    </TableCell>
                    <TableCell className="max-w-80 whitespace-normal">
                      <span className="font-medium">{pdf.receipts.length}</span>
                      <span
                        className="line-clamp-2 text-xs text-muted-foreground"
                        title={pdf.receipts.map((item) => item.number ?? item.id).join(', ')}
                      >
                        {pdf.receipts.map((item) => item.number ?? item.id).join(', ')}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono">{pdf.products}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <LoadMore query={query} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
