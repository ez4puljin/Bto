import { useQueryClient } from '@tanstack/react-query';
import { cleanBarcode } from '@tugeel/shared/gtin';
import { Decimal } from '@tugeel/shared/money';
import {
  type EdgeApproval,
  type EdgeCustomer,
  type EdgeMember,
  type EdgeParkedBasket,
  type EdgeProductHit,
  type EdgePrintableReceipt,
  type EdgeQuotedLine,
  type EdgeQuoteResponse,
  type EdgeSession,
  formatVoucherCode,
  isOversizedQty,
  parsePosReceiptBarcode,
  parseVoucherCode,
  POS_LIMITS,
  type VoidReason,
} from '@tugeel/shared/pos';
import { cn } from 'cn';
import {
  Archive,
  ArchiveRestore,
  CalendarCheck,
  CreditCard,
  Gift,
  History,
  KeyRound,
  LayoutGrid,
  LockKeyhole,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  ShieldCheck,
  Tag,
  Ticket,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatMnt, formatQty, formatTugrik } from '@/lib/money';
import { scanChar } from '@/lib/barcode-keys';
import { isTextField, useWedgeScanner } from '@/lib/scan/use-wedge-scanner';
import { WEDGE_DEFAULTS } from '@/lib/scan/wedge-detector';
import { randomUuid } from '@/lib/uuid';
import {
  type Cart,
  type CartLine,
  type CartKey,
  cartKey as cartLineKey,
  wireOf,
  canDecrease,
  heldQty,
  paidEntryOf,
  shownQty,
  typedQtyIsVoid,
} from '../cart';
import { type SavedSale, vaultOwner } from '../cart-vault';
import { type ApprovalRequest, ApprovalDialog } from '../components/approval-dialog';
import { CartTable } from '../components/cart-table';
import { CreditTarget } from '../components/credit-standing';
import { CardHistoryDialog } from '../components/card-history-dialog';
import { ApprovalCodeDialog } from '../components/approval-code-dialog';
import { DaySummaryDialog } from '../components/day-summary-dialog';
import { SettingsDialog } from '../components/settings-dialog';
import { EbarimtDialog } from '../components/ebarimt-dialog';
import { HistoryDialog } from '../components/history-dialog';
import { IncomingAsks } from '../components/incoming-asks';
import { KioskHeader } from '../components/kiosk-header';
import { KioskAlert } from '../components/layout';
import { type PaymentAttempt, PaymentDialog } from '../components/payment-dialog';
import { ParkedDialog } from '../components/parked-dialog';
import { PinChangeDialog } from '../components/pin-change-dialog';
import { PriceCheckDialog } from '../components/price-check-dialog';
import { QuickDialog } from '../components/quick-dialog';
import { ReceiptDialog } from '../components/receipt';
import { usePrint } from '../components/print-context';
import { ProductFinder } from '../components/product-finder';
import { MemberDialog } from '../components/member-dialog';
import { VoucherDialog } from '../components/voucher-dialog';
import { edgeProblemOf } from '../edge-client';
import { useCredentials, useKiosk } from '../kiosk-context';
import { isMinusKey, isPlusKey, keepFocus } from '../keys';
import { useProblemText } from '../messages';
import {
  kioskKeys,
  useCreditStanding,
  useHealth,
  useNextSaleNumber,
  useParked,
  useQuote,
} from '../queries';
import { useVoucherAdd } from '../vouchers';

type Dialogs =
  | 'pay'
  | 'receipt'
  | 'cancel'
  | 'history'
  | 'cards'
  | 'daySummary'
  | 'approvalCode'
  | 'pinChange'
  | 'settings'
  | 'quick'
  | 'price'
  | 'parked'
  | 'ebarimt'
  | 'approval'
  | 'vouchers'
  | 'member'
  | null;

/**
 * The keys of the till's tools (ADR-0104); F12 would open the browser's tools, F6 its bar. F2: the
 * coupons and partner vouchers (ADR-0110). F3: the bonus card (ADR-0112).
 */
const TOOL_KEYS = new Set(['F2', 'F3', 'F6', 'F7', 'F8', 'F9', 'F10', 'F12']);

/**
 * The till's main screen (Erxes-like): the scanner always adds to the cart, «Бараа хайх (F6)»
 * finds a product by name, the cart in the middle with the edge's prices, the totals and
 * «Төлбөр (F12)» on the right. ↑/↓ select a line, + / − change it, Delete removes it. ADR-0104:
 * F7 quick buttons, F8 price check, F9 park the cart, F10 the parked baskets; taking
 * anything off the cart asks for a supervisor's PIN and is logged as a void.
 */
export function SaleScreen(props: {
  session: EdgeSession;
  cart: Cart;
  onCloseShift: () => void;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const { client, vault } = useKiosk();
  const { epoch } = useCredentials();
  const queryClient = useQueryClient();
  const problemText = useProblemText();
  const { cart } = props;
  const root = useRef<HTMLDivElement>(null);
  const scanInput = useRef<HTMLInputElement>(null);
  const receiptContent = useRef<HTMLDivElement>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [attempt, setAttempt] = useState<PaymentAttempt | null>(null);
  const [receipt, setReceipt] = useState<EdgePrintableReceipt | null>(null);
  const { print } = usePrint();
  const nextNumber = useNextSaleNumber(cart.lines.length > 0);
  const health = useHealth();
  const ebarimt = health.data?.ebarimt;
  const ebarimtCount = ebarimt ? ebarimt.ready + ebarimt.attention : 0;
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const approvalRequired = props.session.approvalRequired ?? true;
  const parked = useParked();
  // One client id per payment attempt of one cart: a retry after a timeout sends the same id.
  const pending = useRef<{ key: string; clientId: string } | null>(null);

  // ADR-0110: the coupons and partner vouchers taken, in the order scanned; gone with the cart.
  const [codes, setCodes] = useState<string[]>([]);
  // ADR-0112: the bonus card attached to the sale, until it is paid or cancelled.
  const [member, setMember] = useState<EdgeMember | null>(null);
  // ADR-0408: the credit customer goods are being taken off the cart for, until it is paid.
  const [creditFor, setCreditFor] = useState<EdgeCustomer | null>(null);
  const creditStanding = useCreditStanding(creditFor);
  const addCode = useVoucherAdd();

  // Owner 2026-12-14: the sale on screen is kept on this PC's disk at every change, for this
  // cashier on this POS, and comes back when they sign in again after a power cut or a reload.
  const owner = vaultOwner(props.session.till.code, props.session.cashier.userId);
  const businessDate = props.session.businessDate;
  // Nothing is written until the kept sale was read, so an empty screen never wipes it first.
  const [restoring, setRestoring] = useState(vault !== undefined);
  const bringBack = useRef<(saved: SavedSale, gone: () => boolean) => Promise<void>>(() =>
    Promise.resolve(),
  );
  bringBack.current = async (saved, gone) => {
    const sameCart =
      cart.lines.length === 0 || JSON.stringify(cart.wire) === JSON.stringify(wireOf(saved.lines));
    if (saved.pending) {
      // A payment was open when the power went: the edge may have taken the sale already. Then it
      // is not sold again: its receipt is shown and printed, and the cart starts empty.
      try {
        const done = await client.printReceipt(saved.pending.clientId);
        if (gone()) return;
        if (sameCart) {
          pending.current = null;
          setCodes([]);
          setMember(null);
          cart.clear();
        }
        setReceipt(done);
        setDialog('receipt');
        print(done);
        setNotice(t('posKiosk.sale.keptPaidToast', { number: done.receipt.number }));
        void queryClient.invalidateQueries({ queryKey: kioskKeys.session(epoch) });
        void queryClient.invalidateQueries({ queryKey: kioskKeys.recent(epoch) });
        return;
      } catch {
        // Not there: never paid, brought back below. Any other answer cannot tell; the sale comes
        // back with the same id, so paying it again answers the edge's sale, never a second one.
        if (gone()) return;
      }
    }
    if (!sameCart) return;
    if (cart.lines.length === 0) {
      cart.load(saved.lines);
      setNotice(t('posKiosk.sale.keptToast', { count: saved.lines.length }));
    }
    setCodes(saved.codes);
    setMember(saved.member);
    pending.current = saved.pending;
  };
  useEffect(() => {
    if (!vault) return;
    let gone = false;
    vault
      .load(owner)
      .then(async (saved) => {
        if (gone || !saved || saved.lines.length === 0) return;
        // A sale of an earlier day does not come back (its shift is closed by then).
        if (saved.day !== businessDate) return;
        await bringBack.current(saved, () => gone);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!gone) setRestoring(false);
      });
    return () => {
      gone = true;
    };
  }, [vault, owner, businessDate]);
  // Every change is written at once; an emptied cart (paid, cancelled, parked) is forgotten. The
  // open payment's id is written as the payment dialog opens, before any money moves.
  useEffect(() => {
    if (!vault || restoring) return;
    const kept =
      cart.lines.length === 0
        ? vault.drop(owner)
        : vault.save(owner, {
            day: businessDate,
            lines: [...cart.lines],
            codes,
            member,
            pending: pending.current,
          });
    kept.catch(() => undefined);
  }, [vault, restoring, owner, businessDate, cart.lines, codes, member, attempt]);
  const quote = useQuote(cart.wire, codes);
  const empty = cart.lines.length === 0;
  useEffect(() => {
    if (!empty) return;
    setCodes([]);
    setCreditFor(null);
  }, [empty]);
  const quoted = useMemo(
    () =>
      new Map<CartKey, EdgeQuotedLine>(
        (quote.data?.lines ?? []).map((line) => [cartLineKey(line), line]),
      ),
    [quote.data],
  );
  const fresh =
    cart.lines.length > 0 && quote.isSuccess && !quote.isPlaceholderData && !quote.isFetching;
  const unpriced = fresh && quote.data.lines.some((line) => !line.priced);
  // A line no till sells: a barcode that became the quantity before 2026-12-31, still on this PC's
  // disk. It is named, and corrected or removed like any line; nothing is paid or parked with it.
  const oversized = cart.lines.find((line) => isOversizedQty(line.qty));
  const oversizedText = oversized
    ? t('posKiosk.sale.qtyOversized', {
        name: oversized.name,
        max: formatQty(String(POS_LIMITS.maxQty)),
      })
    : null;
  const canPay = fresh && !unpriced && !oversized && new Decimal(quote.data.total).gt(0);
  const totals = cart.lines.length > 0 ? quote.data : undefined;
  // What the bulk prices take off the supermarket prices (owner 2026-11-05).
  const bulkSaving = (totals?.lines ?? []).reduce(
    (sum, line) =>
      line.bulk
        ? sum.plus(new Decimal(line.bulk.retailPrice).minus(line.bulk.bulkPrice).times(line.qty))
        : sum,
    new Decimal(0),
  );

  const focusScan = useCallback(() => scanInput.current?.focus(), []);
  const refocus = useCallback(
    (event: Event) => {
      event.preventDefault();
      focusScan();
    },
    [focusScan],
  );

  // An N+M line is entered by what the customer pays for (owner 2026-11-17): a quote that finds
  // the line holding less than its paid quantity's free units (two scans before the first answer,
  // a 1+1's first piece) brings it up to them. It only ever adds, so it needs no void.
  const { lines: cartLines, setQty: setCartQty } = cart;
  useEffect(() => {
    if (!fresh) return;
    for (const line of cartLines) {
      const answer = quoted.get(cartLineKey(line));
      const entry = paidEntryOf(answer);
      if (!entry || !answer || !new Decimal(answer.qty).eq(line.qty)) continue;
      const held = heldQty(shownQty(line.qty, entry), entry);
      if (!new Decimal(held).eq(line.qty)) setCartQty(cartLineKey(line), held);
    }
  }, [fresh, quoted, cartLines, setCartQty]);

  const addProduct = useCallback(
    (product: EdgeProductHit, unitId: number, expiryBarcode?: string) => {
      cart.add(
        product,
        unitId,
        paidEntryOf(quoted.get(cartLineKey({ productUnitId: unitId, expiryBarcode }))),
        expiryBarcode,
      );
      setScanError(null);
    },
    [cart, quoted],
  );

  const scan = useCallback(
    async (text: string, unknown?: string) => {
      // A coupon or a partner voucher scanned at the till opens its dialog with the code taken.
      const voucher = parseVoucherCode(text);
      if (voucher) {
        if (cart.lines.length === 0) {
          setScanError(t('posKiosk.vouchers.cartFirst'));
          return;
        }
        const result = await addCode(cart.wire, codes, voucher.code);
        if (result.ok) {
          setCodes(result.codes);
          setScanError(null);
          setDialog('vouchers');
        } else setScanError(result.error);
        return;
      }
      // A receipt's barcode is no product: returns are the office's alone (ADR-0416).
      if (parsePosReceiptBarcode(text)) {
        setScanError(t('posKiosk.sale.returnsAtOffice'));
        return;
      }
      const code = cleanBarcode(text);
      if (!code) return;
      try {
        const hit = await client.barcode(code);
        addProduct(hit.product, hit.unitId, hit.expiryBarcode);
      } catch (error) {
        const problem = edgeProblemOf(error);
        setScanError(
          problem.code === 'NOT_FOUND'
            ? (unknown ?? t('scan.notFound', { code }))
            : problemText(error),
        );
      }
    },
    [client, addProduct, t, problemText, addCode, cart.lines.length, cart.wire, codes],
  );
  const onScan = useCallback((code: string) => void scan(code), [scan]);
  // Digits too many for a quantity (owner 2026-12-31): a product's barcode adds that product; any
  // other number is refused in the words of a quantity.
  const qtyTooLarge = t('posKiosk.sale.qtyTooLarge', { max: formatQty(String(POS_LIMITS.maxQty)) });
  const onQtyBarcode = useCallback(
    (code: string) => void scan(code, qtyTooLarge),
    [scan, qtyTooLarge],
  );

  // A scan while focus is outside the scan box (a button, the page) still reaches the cart.
  useWedgeScanner(onScan, dialog === null, { root, letters: true });
  // A scan over the receipt closes it and starts the next sale with that product.
  useWedgeScanner(
    (code) => {
      setDialog(null);
      onScan(code);
    },
    dialog === 'receipt',
    { root: receiptContent, letters: true },
  );

  const startPayment = useCallback(
    (data: EdgeQuoteResponse, given: EdgeApproval | null) => {
      const key = JSON.stringify([cart.wire, codes, member?.id ?? null]);
      if (pending.current?.key !== key) pending.current = { key, clientId: randomUuid() };
      setAttempt({
        clientId: pending.current.clientId,
        total: data.due ?? data.total,
        lines: cart.wire,
        ...(data.quoteKey ? { quoteKey: data.quoteKey } : {}),
        codes,
        vouchers: data.vouchers ?? [],
        voucherApproval: given,
        member,
        creditCustomer: creditFor,
      });
      setDialog('pay');
    },
    [cart.wire, codes, member, creditFor],
  );

  /**
   * «Төлбөр (F12)»: with coupons or partner vouchers taken, a supervisor's PIN first (once for the
   * sale, ADR-0110), then the payment for what is left.
   */
  const openPayment = useCallback(
    (given?: EdgeQuoteResponse) => {
      const data = given ?? quote.data;
      if (!canPay || !data) return;
      if (codes.length === 0) {
        startPayment(data, null);
        return;
      }
      setApproval({
        kind: 'VOUCHERS',
        items: (data.vouchers ?? []).map((voucher) => ({
          name: `${t(`posKiosk.vouchers.kinds.${voucher.kind}`)} · ${voucher.name} (${formatVoucherCode(voucher.code)})`,
          qty: voucher.amount,
          uomName: '₮',
        })),
        run: async (approval) => {
          await client.checkApproval(approval);
          startPayment(data, approval);
        },
      });
      setDialog('approval');
    },
    [canPay, quote.data, codes, startPayment, t, client],
  );

  const paid = (done: EdgePrintableReceipt) => {
    pending.current = null;
    setCodes([]);
    setMember(null);
    cart.clear();
    setScanError(null);
    setReceipt(done);
    setDialog('receipt');
    // The receipt prints at once (ADR-0065): straight to the printer under --kiosk-printing.
    print(done);
    void queryClient.invalidateQueries({ queryKey: kioskKeys.session(epoch) });
    void queryClient.invalidateQueries({ queryKey: kioskKeys.recent(epoch) });
  };

  const back = useCallback(() => {
    setDialog(null);
    setApproval(null);
    focusScan();
  }, [focusScan]);

  /**
   * Takes goods off the cart (ADR-0104): logged on the edge as a void, approved by a supervisor's
   * PIN when the store asks for it; the cart changes only once the edge took it.
   */
  const voidLines = useCallback(
    (reason: VoidReason, items: { line: CartLine; qty: string }[], apply: () => void) => {
      const clientId = randomUuid();
      const run = async (given: EdgeApproval | null) => {
        await client.void({
          clientId,
          reason,
          lines: items.map((item) => ({
            productUnitId: item.line.productUnitId,
            qty: item.qty,
            ...(item.line.expiryBarcode ? { expiryBarcode: item.line.expiryBarcode } : {}),
          })),
          approval: given,
        });
        apply();
        setScanError(null);
        back();
      };
      if (!approvalRequired) {
        run(null).catch((error: unknown) => setScanError(problemText(error)));
        return;
      }
      setApproval({
        kind: reason,
        items: items.map((item) => ({
          name: item.line.name,
          qty: item.qty,
          uomName: item.line.uomName,
        })),
        run,
      });
      setDialog('approval');
    },
    [client, approvalRequired, problemText, back],
  );

  const lineOf = useCallback(
    (unitId: CartKey) => cart.lines.find((line) => cartLineKey(line) === unitId),
    [cart.lines],
  );

  const removeLine = useCallback(
    (unitId: CartKey) => {
      const line = lineOf(unitId);
      if (line) voidLines('LINE_REMOVED', [{ line, qty: line.qty }], () => cart.remove(unitId));
    },
    [lineOf, voidLines, cart],
  );

  // + and − change a paid-entry line by one paid unit; the void logs the goods taken off.
  const stepLine = useCallback(
    (unitId: CartKey, delta: 1 | -1) => {
      const line = lineOf(unitId);
      if (!line) return;
      const entry = paidEntryOf(quoted.get(unitId));
      if (entry) {
        const shown = shownQty(line.qty, entry);
        if (delta < 0 && !canDecrease(shown)) return;
        const next = heldQty(new Decimal(shown).plus(delta).toFixed(), entry);
        const less = new Decimal(line.qty).minus(next);
        if (less.gt(0)) {
          voidLines('QTY_REDUCED', [{ line, qty: less.toFixed() }], () =>
            cart.setQty(unitId, next),
          );
        } else cart.setQty(unitId, next);
      } else if (delta > 0) cart.step(unitId, 1);
      else if (canDecrease(line.qty)) {
        voidLines('QTY_REDUCED', [{ line, qty: '1' }], () => cart.step(unitId, -1));
      }
    },
    [lineOf, voidLines, cart, quoted],
  );

  /** A typed quantity: on a paid-entry line the paid one, sent with its free units. */
  const setLineQty = useCallback(
    (unitId: CartKey, typed: string) => {
      const line = lineOf(unitId);
      if (!line) return;
      const qty = heldQty(typed, paidEntryOf(quoted.get(unitId)));
      if (isOversizedQty(qty)) {
        setScanError(qtyTooLarge);
        return;
      }
      const less = new Decimal(line.qty).minus(qty);
      if (typedQtyIsVoid(line.qty, qty)) {
        voidLines('QTY_REDUCED', [{ line, qty: less.toFixed() }], () => cart.setQty(unitId, qty));
      } else cart.setQty(unitId, qty);
    },
    [lineOf, voidLines, cart, quoted, qtyTooLarge],
  );

  const clearSale = useCallback(() => {
    setCodes([]);
    setMember(null);
    cart.clear();
    pending.current = null;
    setScanError(null);
  }, [cart]);

  const cancelAll = useCallback(
    () =>
      voidLines(
        'CART_CANCELLED',
        cart.lines.map((line) => ({ line, qty: line.qty })),
        clearSale,
      ),
    [voidLines, cart.lines, clearSale],
  );

  const cancelCart = useCallback(() => {
    if (cart.lines.length === 0) return;
    if (approvalRequired) cancelAll();
    else setDialog('cancel');
  }, [cart.lines.length, approvalRequired, cancelAll]);

  const park = useCallback(async () => {
    if (cart.lines.length === 0) return;
    if (oversizedText) {
      setScanError(oversizedText);
      return;
    }
    try {
      await client.park({ clientId: randomUuid(), lines: [...cart.wire] });
      clearSale();
      setNotice(t('posKiosk.sale.parkedToast'));
      void queryClient.invalidateQueries({ queryKey: kioskKeys.parked(epoch) });
    } catch (error) {
      setScanError(problemText(error));
    }
    focusScan();
  }, [
    cart.lines.length,
    cart.wire,
    oversizedText,
    client,
    clearSale,
    t,
    queryClient,
    epoch,
    problemText,
    focusScan,
  ]);

  const resume = async (basket: EdgeParkedBasket) => {
    try {
      const lines = await client.resumeParked(basket.clientId);
      const quoted = await client.quote({ lines });
      cart.load(
        quoted.lines.map((line) => ({
          productUnitId: line.productUnitId,
          productId: line.productId,
          sku: line.sku,
          name: line.name,
          uomName: line.uomName,
          qty: line.qty,
          ...(line.expiryBarcode ? { expiryBarcode: line.expiryBarcode } : {}),
        })),
      );
      setNotice(t('posKiosk.sale.resumedToast'));
    } catch (error) {
      setScanError(problemText(error));
    }
    back();
    void queryClient.invalidateQueries({ queryKey: kioskKeys.parked(epoch) });
  };

  const discard = (basket: EdgeParkedBasket) => {
    const run = async (given: EdgeApproval | null) => {
      await client.discardParked(basket.clientId, { approval: given });
      void queryClient.invalidateQueries({ queryKey: kioskKeys.parked(epoch) });
      setNotice(t('posKiosk.parked.discarded'));
      back();
    };
    if (!approvalRequired) {
      run(null).catch((error: unknown) => setScanError(problemText(error)));
      return;
    }
    setApproval({
      kind: 'CART_CANCELLED',
      items: [
        {
          name: basket.preview,
          qty: String(basket.itemCount),
          uomName: t('posKiosk.parked.linesUnit'),
        },
      ],
      run,
    });
    setDialog('approval');
  };

  /** ↑/↓, + / − and Delete on the selected line; true when the key was the cart's. */
  const cartKey = useCallback(
    (event: KeyboardEvent | ReactKeyboardEvent, editable: boolean) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        // The list shows the newest line on top, so down goes back in scan order.
        cart.moveSelection(event.key === 'ArrowDown' ? -1 : 1);
        return true;
      }
      if (!editable || cart.selected === null) return false;
      if (isPlusKey(event) || isMinusKey(event)) {
        event.preventDefault();
        stepLine(cart.selected, isPlusKey(event) ? 1 : -1);
        return true;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        removeLine(cart.selected);
        return true;
      }
      return false;
    },
    [cart, stepLine, removeLine],
  );

  const keys = useRef({ dialog, openPayment, cartKey, park, cartEmpty: empty });
  useEffect(() => {
    keys.current = { dialog, openPayment, cartKey, park, cartEmpty: empty };
  });
  useEffect(() => {
    let scannedPrefix = '';
    let lastCharacterAt = Number.NEGATIVE_INFINITY;
    const listener = (event: KeyboardEvent) => {
      const current = keys.current;
      if (event.key === 'Enter') {
        scannedPrefix = '';
        lastCharacterAt = Number.NEGATIVE_INFINITY;
      }
      if (TOOL_KEYS.has(event.key)) {
        event.preventDefault();
        if (current.dialog !== null) return;
        setNotice(null);
        if (event.key === 'F6') {
          scanInput.current?.focus();
          scanInput.current?.select();
        } else if (event.key === 'F3') setDialog('member');
        else if (event.key === 'F2') {
          if (current.cartEmpty) return;
          setDialog('vouchers');
        } else if (event.key === 'F7') setDialog('quick');
        else if (event.key === 'F8') setDialog('price');
        else if (event.key === 'F9') void current.park();
        else if (event.key === 'F10') setDialog('parked');
        else current.openPayment();
        return;
      }
      if (current.dialog !== null || event.defaultPrevented) return;
      if (event.ctrlKey || event.altKey || event.metaKey || isTextField(event.target)) return;
      const target = event.target;
      if (target instanceof Node && target !== document.body && !root.current?.contains(target)) {
        return;
      }
      const character = scanChar(event);
      if (character !== null) {
        const fast = event.timeStamp - lastCharacterAt <= WEDGE_DEFAULTS.maxGapMs;
        const labelHyphen = fast && scannedPrefix === 'BTOEXP' && character === '-';
        scannedPrefix = (fast ? `${scannedPrefix}${character}` : character).slice(-6);
        lastCharacterAt = event.timeStamp;
        // The separator of a scanned label must not decrease the selected basket line.
        if (labelHyphen) return;
      }
      current.cartKey(event, true);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const closeDialog = () => setDialog(null);
  // ADR-0208: a till whose card type drives the bank's terminal lists its card charges.
  const hasCardTerminal = (props.session.paymentTypes ?? []).some((type) => Boolean(type.terminal));

  return (
    <div ref={root} className="flex h-dvh flex-col bg-canvas">
      <KioskHeader
        session={props.session}
        onOpenCards={() => setDialog('cards')}
        onCloseAutoFocus={refocus}
        center={
          <div className="w-full max-w-xl">
            <ProductFinder
              inputRef={scanInput}
              onScan={onScan}
              onPick={(product, unitId) => {
                addProduct(product, unitId);
                setNotice(null);
              }}
              isCode={(text) =>
                /^[0-9]+$/.test(text) ||
                /^BTOEXP-[1-9]\d*$/i.test(text) ||
                parseVoucherCode(text) !== null
              }
              onCartKey={(event, empty) => cartKey(event, empty)}
            />
          </div>
        }
        actions={
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon-lg"
                className="relative size-11"
                aria-label={t('posKiosk.menu.label')}
                title={t('posKiosk.menu.label')}
              >
                <Menu />
                {ebarimtCount > 0 ? (
                  <span
                    aria-hidden
                    className="absolute -top-1 -right-1 size-3 rounded-full bg-warning ring-2 ring-background"
                  />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={refocus}>
              <DropdownMenuItem
                className="h-11 text-[0.9375rem]"
                onSelect={() => setDialog('parked')}
              >
                <ArchiveRestore />
                {t('posKiosk.menu.parked')}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="h-11 text-[0.9375rem]"
                onSelect={() => setDialog('history')}
              >
                <History />
                {t('posKiosk.menu.history')}
              </DropdownMenuItem>
              {hasCardTerminal ? (
                <DropdownMenuItem
                  className="h-11 text-[0.9375rem]"
                  onSelect={() => setDialog('cards')}
                >
                  <CreditCard />
                  {t('posKiosk.menu.cards')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                className="h-11 text-[0.9375rem]"
                onSelect={() => setDialog('daySummary')}
              >
                <CalendarCheck />
                {t('posKiosk.menu.daySummary')}
              </DropdownMenuItem>
              {props.session.cashier.approvalCodes ? (
                // ADR-0294: the senior cashier's one-minute void code.
                <DropdownMenuItem
                  className="h-11 text-[0.9375rem]"
                  onSelect={() => setDialog('approvalCode')}
                >
                  <ShieldCheck />
                  {t('posKiosk.menu.approvalCode')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                className="h-11 text-[0.9375rem]"
                onSelect={() => setDialog('settings')}
              >
                <Settings />
                {t('posKiosk.menu.settings')}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="h-11 text-[0.9375rem]"
                onSelect={() => setDialog('pinChange')}
              >
                <KeyRound />
                {t('posKiosk.menu.pinChange')}
              </DropdownMenuItem>
              {ebarimt?.provider === 'posapi' ? (
                <DropdownMenuItem
                  className="h-11 text-[0.9375rem]"
                  onSelect={() => setDialog('ebarimt')}
                >
                  <ReceiptText />
                  {t('posKiosk.menu.ebarimt')}
                  {ebarimtCount > 0 ? (
                    <span className="ml-auto rounded-full bg-warning-soft px-2 text-xs font-semibold text-warning">
                      {ebarimtCount}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem className="h-11 text-[0.9375rem]" onSelect={props.onCloseShift}>
                <LockKeyhole />
                {t('posKiosk.menu.closeShift')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="h-11 text-[0.9375rem]" onSelect={props.onSignOut}>
                <LogOut />
                {t('posKiosk.menu.logout')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <main className="flex min-h-0 flex-1 gap-4 p-4">
        <section aria-labelledby="sale-cart" className="flex min-w-0 flex-1 flex-col gap-3">
          <h1 id="sale-cart" className="sr-only">
            {t('posKiosk.sale.cart')}
          </h1>
          <div
            className={cn(
              'items-center gap-3',
              scanError || notice ? 'flex' : 'hidden min-[1500px]:flex',
            )}
          >
            {scanError ? (
              <KioskAlert className="flex min-w-0 flex-1 items-center gap-2 py-2.5">
                <span className="min-w-0 flex-1 truncate">{scanError}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-11 text-destructive"
                  aria-label={t('common.close')}
                  title={t('common.close')}
                  onMouseDown={keepFocus}
                  onClick={() => setScanError(null)}
                >
                  <X />
                </Button>
              </KioskAlert>
            ) : notice ? (
              <p role="status" className="min-w-0 flex-1 truncate text-right text-sm text-success">
                {notice}
              </p>
            ) : (
              <p className="hidden min-w-0 flex-1 truncate text-right text-[0.8125rem] text-muted-foreground min-[1500px]:block">
                {t('posKiosk.sale.keys')}
              </p>
            )}
          </div>
          <CartTable
            lines={cart.lines}
            quoted={quoted}
            selected={cart.selected}
            onSelect={cart.select}
            onStep={stepLine}
            onSetQty={setLineQty}
            onRemove={removeLine}
            onScan={onScan}
            onQtyBarcode={onQtyBarcode}
            onDone={focusScan}
          />
        </section>
        <aside
          aria-label={t('posKiosk.sale.totals')}
          className="flex min-h-0 w-80 shrink-0 flex-col gap-3 xl:w-96"
        >
          <div className="shrink-0 space-y-3 rounded-xl bg-card p-5 shadow-card ring-1 ring-black/[0.06]">
            <div
              className={cn('space-y-1', fresh || cart.lines.length === 0 ? null : 'opacity-60')}
            >
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[0.9375rem] font-medium text-muted-foreground">
                  {t('posKiosk.sale.total')}
                </p>
                {cart.lines.length > 0 && nextNumber.data ? (
                  <p
                    className="truncate font-mono text-[0.8125rem] text-muted-foreground"
                    title={t('posKiosk.sale.receiptNumber', { number: nextNumber.data.number })}
                  >
                    {t('posKiosk.sale.receiptNumber', { number: nextNumber.data.number })}
                  </p>
                ) : null}
              </div>
              <p
                data-testid="sale-total"
                className="font-mono text-4xl font-semibold tracking-tight xl:text-5xl"
              >
                {formatTugrik(totals?.total ?? '0')}
              </p>
            </div>
            <dl className="space-y-1.5 border-t border-border pt-3 text-[0.9375rem]">
              {bulkSaving.gt(0) ? (
                <div className="flex justify-between text-success">
                  <dt>{t('posKiosk.sale.bulkSaving')}</dt>
                  <dd className="font-mono">{`−${formatMnt(bulkSaving.toFixed(2))}₮`}</dd>
                </div>
              ) : null}
              {totals && new Decimal(totals.discountTotal).gt(0) ? (
                <>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">{t('posKiosk.sale.subtotal')}</dt>
                    <dd className="font-mono">{formatTugrik(totals.subtotal)}</dd>
                  </div>
                  <div className="flex justify-between text-success">
                    <dt>{t('posKiosk.sale.discount')}</dt>
                    <dd className="font-mono">{`−${formatMnt(totals.discountTotal)}₮`}</dd>
                  </div>
                </>
              ) : null}
              {totals && new Decimal(totals.voucherTotal ?? 0).gt(0) ? (
                <>
                  <div className="flex justify-between text-success">
                    <dt>{t('posKiosk.vouchers.voucherTotal')}</dt>
                    <dd className="font-mono">{`−${formatMnt(totals.voucherTotal ?? '0')}₮`}</dd>
                  </div>
                  <div className="flex justify-between font-semibold">
                    <dt>{t('posKiosk.vouchers.due')}</dt>
                    <dd className="font-mono">{formatTugrik(totals.due ?? totals.total)}</dd>
                  </div>
                </>
              ) : null}
              <div className="flex justify-between">
                <dt className="text-muted-foreground">{t('posKiosk.sale.vat')}</dt>
                <dd className="font-mono">{formatTugrik(totals?.vatTotal ?? '0')}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">{t('posKiosk.sale.lines')}</dt>
                <dd className="font-mono">{cart.lines.length}</dd>
              </div>
            </dl>
          </div>
          {/* The alerts and the tools scroll on a short window, so «Төлбөр (F12)» stays in view
              (ADR-0113). */}
          <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 [scrollbar-width:thin]">
            {oversizedText ? (
              <KioskAlert>{oversizedText}</KioskAlert>
            ) : quote.isError && cart.lines.length > 0 ? (
              <KioskAlert>{problemText(quote.error)}</KioskAlert>
            ) : unpriced ? (
              <KioskAlert tone="warning">{t('posKiosk.sale.unpricedBlock')}</KioskAlert>
            ) : null}
            {creditStanding ? (
              <CreditTarget
                customer={creditStanding}
                total={fresh ? (quote.data.due ?? quote.data.total) : null}
                onClear={() => setCreditFor(null)}
              />
            ) : null}
            <div className="grid grid-cols-3 gap-2">
              <ToolTile
                icon={<LayoutGrid />}
                label={t('posKiosk.sale.tiles.quick')}
                hotkey="F7"
                onClick={() => setDialog('quick')}
              />
              <ToolTile
                icon={<Tag />}
                label={t('posKiosk.sale.tiles.price')}
                hotkey="F8"
                onClick={() => setDialog('price')}
              />
              <ToolTile
                icon={<Archive />}
                label={t('posKiosk.sale.tiles.park')}
                hotkey="F9"
                disabled={cart.lines.length === 0}
                onClick={() => void park()}
              />
              <ToolTile
                icon={<ArchiveRestore />}
                label={t('posKiosk.sale.tiles.parked', { count: parked.data?.length ?? 0 })}
                hotkey="F10"
                onClick={() => setDialog('parked')}
              />
              <ToolTile
                icon={<Ticket />}
                label={
                  codes.length > 0
                    ? t('posKiosk.sale.tiles.vouchersCount', { count: codes.length })
                    : t('posKiosk.sale.tiles.vouchers')
                }
                hotkey="F2"
                disabled={cart.lines.length === 0}
                active={codes.length > 0}
                onClick={() => setDialog('vouchers')}
              />
              <ToolTile
                icon={<Gift />}
                label={member ? member.name : t('posKiosk.sale.tiles.member')}
                hotkey="F3"
                active={member !== null}
                onClick={() => setDialog('member')}
              />
            </div>
            {member ? (
              <p className="truncate text-[0.8125rem] text-muted-foreground">
                {t('posKiosk.loyalty.buttonMember', {
                  name: member.name,
                  points: formatMnt(member.balance),
                })}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col gap-3">
            <Button
              type="button"
              variant="outline"
              className="h-12 text-base"
              disabled={cart.lines.length === 0}
              onMouseDown={keepFocus}
              onClick={cancelCart}
            >
              <X />
              {t('posKiosk.sale.cancel')}
            </Button>
            <Button
              type="button"
              className="h-16 text-xl font-semibold"
              disabled={!canPay}
              onMouseDown={keepFocus}
              onClick={() => openPayment()}
            >
              {t('posKiosk.sale.pay')}
            </Button>
          </div>
        </aside>
      </main>

      <VoucherDialog
        open={dialog === 'vouchers'}
        lines={cart.wire}
        codes={codes}
        onCodes={setCodes}
        onPay={(data) => openPayment(data)}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <MemberDialog
        open={dialog === 'member'}
        member={member}
        onAttach={setMember}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <PaymentDialog
        open={dialog === 'pay'}
        attempt={attempt}
        onClose={() => {
          closeDialog();
          if (attempt?.quoteKey) void quote.refetch();
        }}
        onCloseAutoFocus={refocus}
        onPaid={paid}
        onReduce={(customer) => {
          setCreditFor(customer);
          closeDialog();
          if (attempt?.quoteKey) void quote.refetch();
        }}
      />
      <ReceiptDialog
        open={dialog === 'receipt'}
        printable={receipt}
        contentRef={receiptContent}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <HistoryDialog
        open={dialog === 'history'}
        wholeTill={props.session.cashier.supervisor}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <CardHistoryDialog
        wholeTill={props.session.cashier.supervisor}
        open={dialog === 'cards'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <DaySummaryDialog
        open={dialog === 'daySummary'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      {props.session.cashier.approvalCodes ? <IncomingAsks onDone={focusScan} /> : null}
      <ApprovalCodeDialog
        open={dialog === 'approvalCode'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <PinChangeDialog
        open={dialog === 'pinChange'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <SettingsDialog
        open={dialog === 'settings'}
        tillName={props.session.till.name}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <EbarimtDialog
        open={dialog === 'ebarimt'}
        approvalRequired={approvalRequired}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <QuickDialog
        open={dialog === 'quick'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
        onPick={addProduct}
      />
      <PriceCheckDialog
        open={dialog === 'price'}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
      />
      <ParkedDialog
        open={dialog === 'parked'}
        cartEmpty={cart.lines.length === 0}
        onClose={closeDialog}
        onCloseAutoFocus={refocus}
        onResume={(basket) => void resume(basket)}
        onDiscard={discard}
      />
      <ApprovalDialog
        request={dialog === 'approval' ? approval : null}
        onClose={back}
        onCloseAutoFocus={refocus}
      />
      <ConfirmDialog
        open={dialog === 'cancel'}
        title={t('posKiosk.sale.cancelTitle')}
        description={t('posKiosk.sale.cancelDescription', { count: cart.lines.length })}
        confirmLabel={t('posKiosk.sale.cancel')}
        onConfirm={cancelAll}
        onClose={() => {
          closeDialog();
          focusScan();
        }}
      />
    </div>
  );
}

/** A tool under the total (owner 2026-11-04): a small icon, a short name and its key. */
function ToolTile(props: {
  icon: ReactNode;
  label: string;
  hotkey: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <Button
      type="button"
      variant={props.active ? 'secondary' : 'outline'}
      className="h-auto min-w-0 flex-col gap-0.5 px-1.5 py-2 text-[0.8125rem] leading-tight [&_svg]:size-5"
      title={`${props.label} (${props.hotkey})`}
      disabled={props.disabled}
      onMouseDown={keepFocus}
      onClick={props.onClick}
    >
      {props.icon}
      <span className="w-full truncate">{props.label}</span>
      <span className="text-xs font-normal text-muted-foreground">{props.hotkey}</span>
    </Button>
  );
}
