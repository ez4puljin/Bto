/**
 * The supermarket's conversions (ADR-0309): the hall orders goods from the warehouse and turns
 * them into other products in the hall.
 */
export const CONVERSION_STATUSES = ['OPEN', 'POSTED', 'CANCELLED'] as const;
export type ConversionStatus = (typeof CONVERSION_STATUSES)[number];

export const CONVERSION_LIMITS = {
  maxNote: 500,
  /** Ordered goods of one conversion order. */
  maxLines: 200,
  /** Groups of one order and products one group makes. */
  maxGroups: 200,
  maxOutputs: 20,
} as const;
