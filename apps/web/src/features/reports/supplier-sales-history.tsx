import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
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
import { type SupplierSalesPdf, useSupplierSalesPdfs } from './api';

const L = 'reports.supplierSales' as const;

/** The report's page with the conditions the PDF was made with. */
function pageOf(pdf: SupplierSalesPdf): string {
  const params = new URLSearchParams({ from: pdf.from, to: pdf.to });
  if (pdf.supplierId) params.set('supplier', String(pdf.supplierId));
  if (pdf.repUserId) params.set('rep', String(pdf.repUserId));
  if (pdf.tab !== 'repDocuments') params.set('tab', pdf.tab);
  if (pdf.byProduct) params.set('sum', '1');
  return `/reports/supplier-sales?${params.toString()}`;
}

/**
 * «Татсан түүх» (owner 2026-12-22 «Хэн хэзээ ямар нөхцөлтэй pdf татсан нь харагддаг байна»): every
 * downloaded PDF of the page, newest first; its time opens the report with the same conditions.
 */
export function SupplierSalesHistory(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const query = useSupplierSalesPdfs(props.open);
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
                  <TableHead>{t(`${L}.history.section`)}</TableHead>
                  <TableHead>{t(`${L}.history.period`)}</TableHead>
                  <TableHead>{t(`${L}.history.conditions`)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.isPending ? <SkeletonRows columns={5} /> : null}
                {pdfs.map((pdf) => (
                  <TableRow key={pdf.id}>
                    <TableCell className="whitespace-nowrap">
                      <Link
                        to={pageOf(pdf)}
                        className="text-link underline-offset-2 hover:underline"
                        onClick={() => props.onOpenChange(false)}
                      >
                        {formatUbMinute(pdf.downloadedAt)}
                      </Link>
                    </TableCell>
                    <TableCell className="whitespace-normal">{pdf.userName}</TableCell>
                    <TableCell className="whitespace-normal">
                      {t(`${L}.tabs.${pdf.tab}`)}
                      {pdf.byProduct ? ` (${t(`${L}.history.summed`)})` : ''}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {pdf.from === pdf.to
                        ? pdf.from
                        : t('reports.common.range', { from: pdf.from, to: pdf.to })}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {[pdf.supplierName, ...pdf.repNames].filter(Boolean).join(' · ')}
                    </TableCell>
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
