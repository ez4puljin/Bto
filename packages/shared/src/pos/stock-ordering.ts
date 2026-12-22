// Who answers for a hall's outages and overstock (ADR-0395, owner 2026-12-22).

/** What a hall's goods were decided on for: they ran out, or more came than sells. */
export const STOCK_DECISION_KINDS = ['OUTAGE', 'OVERSTOCK'] as const;
export type StockDecisionKind = (typeof STOCK_DECISION_KINDS)[number];

/**
 * The owner's «60 хоногт зарагдаж дуусахгүй бол илүү нөөц»: the pace is that of the last 30 days, and
 * a product is judged once it has stood in the hall for two weeks.
 */
export const STOCK_ORDERING_RULES = { keepDays: 60, salesDays: 30, settleDays: 14 } as const;

export const STOCK_DECISION_LIMITS = {
  /** Closed at once as nobody's fault. */
  maxItems: 500,
  maxPeople: 20,
  maxNote: 300,
} as const;
