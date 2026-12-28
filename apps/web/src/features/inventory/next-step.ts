import type { TFunction } from 'i18next';
import type { IssueDetail, ReceiptDetail } from './api';
import type { SupplierReturnDetail } from './supplier-returns-api';

/**
 * What a warehouse document waits for, beside its status (owner 2026-12-11, «Дараагийн шат эсвэл
 * хүлээгдэж буй зүйлсийг тодорхой харагддаг байх»): who does what next, or that it is finished.
 */
export interface NextStepText {
  text: string;
  done: boolean;
}

type T = TFunction;

/** The title of a document without a number: «Ноорог №5» while a draft, «Түр №5» after. */
export function unnumberedTitle(t: T, status: string, id: number): string {
  return status === 'DRAFT' || status === 'CANCELLED'
    ? t('inventory.draftNo', { id })
    : t('inventory.pendingNo', { id });
}

export function receiptNextStep(t: T, detail: ReceiptDetail): NextStepText {
  const key = 'inventory.nextStep.receipt';
  switch (detail.status) {
    case 'DRAFT': {
      const confirmed = new Set(detail.confirmations.map((row) => row.warehouseId));
      const waiting = detail.warehouses.filter((warehouse) => !confirmed.has(warehouse.id));
      return confirmed.size > 0 && waiting.length > 0
        ? {
            text: t(`${key}.draftWaiting`, {
              warehouses: waiting.map((warehouse) => warehouse.name).join(', '),
            }),
            done: false,
          }
        : {
            text: detail.expectedOn
              ? t(`${key}.draftLater`, { date: detail.expectedOn })
              : t(`${key}.draft`),
            done: false,
          };
    }
    case 'POSTED':
      if (detail.costingStatus === 'PENDING') return { text: t(`${key}.pricing`), done: false };
      if (detail.lines.some((line) => line.awaited)) {
        return { text: t(`${key}.awaited`), done: false };
      }
      return detail.recostUntil
        ? { text: t(`${key}.costedUntil`, { date: detail.recostUntil }), done: true }
        : { text: t(`${key}.costed`), done: true };
    default:
      return { text: t(`${key}.cancelled`), done: true };
  }
}

export function issueNextStep(t: T, detail: IssueDetail): NextStepText {
  const key = 'inventory.nextStep.issue';
  switch (detail.status) {
    case 'DRAFT':
      return { text: t(`${key}.draft`), done: false };
    case 'RETURNED':
      return { text: t(`${key}.returned`), done: false };
    case 'SENT': {
      const confirmed = new Set(detail.confirmations.map((row) => row.warehouseId));
      const waiting = detail.warehouses
        .filter((warehouse) => !confirmed.has(warehouse.warehouseId))
        .map((warehouse) => warehouse.warehouseName);
      return { text: t(`${key}.sent`, { warehouses: waiting.join(', ') }), done: false };
    }
    case 'POSTED':
      return detail.correctedByIssueId !== null
        ? {
            text: t(`${key}.corrected`, {
              number: detail.correctedByIssueNumber ?? `#${detail.correctedByIssueId}`,
            }),
            done: true,
          }
        : { text: t(`${key}.posted`), done: true };
    default:
      return { text: t(`${key}.cancelled`), done: true };
  }
}

export function supplierReturnNextStep(t: T, detail: SupplierReturnDetail): NextStepText {
  const key = 'inventory.nextStep.supplierReturn';
  switch (detail.status) {
    case 'POSTED':
      return detail.correctedByIssueId !== null
        ? {
            text: t(`${key}.corrected`, {
              number: detail.correctedByIssueNumber ?? `#${detail.correctedByIssueId}`,
            }),
            done: true,
          }
        : { text: t(`${key}.posted`), done: true };
    case 'CANCELLED':
      return { text: t(`${key}.cancelled`), done: true };
    default: {
      if (detail.lines.length === 0) return { text: t(`${key}.empty`), done: false };
      const unpriced = detail.lines.filter((line) => line.unitPrice === null).length;
      return unpriced > 0
        ? { text: t(`${key}.approveNoPrice`, { count: unpriced }), done: false }
        : { text: t(`${key}.approve`), done: false };
    }
  }
}
