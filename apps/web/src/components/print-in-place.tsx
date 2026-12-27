import type { ProblemDetails } from '@tugeel/api-client';
import { LoaderCircle, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { PAGE_RULES, type PrintFormat, SHEET_CLASSES } from '@/lib/print-format';

/** Pictures and barcodes of the sheets take a moment after the data (as on the printable page). */
const SETTLE_MS = 300;
/** A browser that never says its dialog has closed (printing switched off) does not hold the next. */
const SILENT_MS = 20_000;

/**
 * Only the sheets reach the paper: the rest of the page is left out, and what an open dialog does
 * to the body (it stops scrolling) would cut the sheets to one page.
 */
const SHEETS_ONLY = `@media print {
  html, body, html body[data-scroll-locked] {
    position: static !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
  }
  body > :not([data-print-job]) { display: none !important; }
}`;

/** Opens the browser's print dialog under the document's own title; `done` once it has closed. */
function openDialog(title: string, done: () => void): () => void {
  const before = document.title;
  let timer = 0;
  const leave = () => {
    window.removeEventListener('afterprint', finish);
    window.clearTimeout(timer);
    document.title = before;
  };
  const finish = () => {
    leave();
    done();
  };
  document.title = title;
  window.addEventListener('afterprint', finish);
  timer = window.setTimeout(finish, SILENT_MS);
  window.print();
  return leave;
}

function NoteStatus({ text }: { text: string }) {
  return (
    <span role="status" className="flex min-w-0 items-center gap-2.5">
      <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-primary" />
      {text}
    </span>
  );
}

/** The corner's note; closing it gives the printout up. */
function NoteBox({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="pointer-events-auto fixed right-4 bottom-4 z-[60] flex max-w-sm items-center gap-2.5 rounded-xl bg-background py-2 pr-2 pl-3.5 text-[0.8125rem] font-medium shadow-popover ring-1 ring-black/[0.06] animate-in fade-in-0 print:hidden">
      {children}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t('common.close')}
        title={t('common.close')}
        onClick={onClose}
      >
        <X />
      </Button>
    </div>
  );
}

/** The same note while something else prints than the browser (ADR-0410). */
export function PrintNote({ status, onClose }: { status: string; onClose: () => void }) {
  return createPortal(
    <NoteBox onClose={onClose}>
      <NoteStatus text={status} />
    </NoteBox>,
    document.body,
  );
}

/**
 * Paper printed from the page that asked for it (ADR-0404), without a tab of its own: the sheets
 * stand unseen under the body until they are ready, then the browser's print dialog opens over the
 * page, and once it closes the page is as it was. A note in the corner says what is being prepared
 * or what went wrong. `components/print-frame.tsx` is the same paper as a page.
 */
export function PrintInPlace(props: {
  ready: boolean;
  /** Said while the sheets load («Баримт бэлдэж байна…»). */
  status: string;
  /** The document's name: the dialog's heading and a saved PDF's file name. */
  title: string;
  format: PrintFormat;
  problem?: ProblemDetails | null;
  onRetry?: () => unknown;
  /** Told as the dialog opens. */
  onPrint?: () => void;
  /** Printed, or given up: the sheets may go. */
  onDone: () => void;
  children: ReactNode;
}) {
  const { ready, problem, format } = props;
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const printed = useRef(false);
  useEffect(() => {
    if (!ready || printed.current) return undefined;
    let leave: (() => void) | null = null;
    // First what the server is told, then the dialog, which holds the page while it is open.
    const timers = [
      window.setTimeout(() => {
        printed.current = true;
        latest.current.onPrint?.();
      }, SETTLE_MS),
      window.setTimeout(() => {
        leave = openDialog(latest.current.title, () => latest.current.onDone());
      }, SETTLE_MS + 20),
    ];
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      leave?.();
    };
  }, [ready]);

  return createPortal(
    <>
      {ready ? null : (
        <NoteBox onClose={props.onDone}>
          {problem ? (
            <ProblemAlert problem={problem} onRetry={props.onRetry} />
          ) : (
            <NoteStatus text={props.status} />
          )}
        </NoteBox>
      )}
      <div data-print-job={format} aria-hidden className="hidden text-foreground print:block">
        <style>{`${PAGE_RULES[format]}\n${SHEETS_ONLY}`}</style>
        <div data-format={format} className={SHEET_CLASSES[format]}>
          {props.children}
        </div>
      </div>
    </>,
    document.body,
  );
}
