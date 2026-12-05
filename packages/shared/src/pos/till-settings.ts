/**
 * A till's own settings (ADR-0289): each till may override the store's POS settings; a value the
 * till leaves null (or a snapshot leaves out) is the store's. The centre and the edge resolve the
 * effective values with the same function, so a till never sees one rule at the till and another
 * when the centre accepts its documents.
 */

/** The settings a till may override; `snapshotIntervalSec` stays per edge. */
export interface TillSettingValues {
  /** The cash box (`fin.money_accounts`) a shift's cash is handed into; centre only. */
  handoverMoneyAccountId: number | null;
  returnWindowDays: number;
  supervisorRequired: boolean;
  receiptTitle: string | null;
  receiptFooter: string | null;
  ebarimtDistrictCode: string | null;
  ebarimtClassificationCode: string | null;
}

export const TILL_SETTING_KEYS = [
  'handoverMoneyAccountId',
  'returnWindowDays',
  'supervisorRequired',
  'receiptTitle',
  'receiptFooter',
  'ebarimtDistrictCode',
  'ebarimtClassificationCode',
] as const satisfies readonly (keyof TillSettingValues)[];
export type TillSettingKey = (typeof TILL_SETTING_KEYS)[number];

/** The overrides the snapshot carries to the edge, in this order (the hand-over box stays home). */
export const TILL_SNAPSHOT_SETTING_KEYS = [
  'returnWindowDays',
  'supervisorRequired',
  'receiptTitle',
  'receiptFooter',
  'ebarimtDistrictCode',
  'ebarimtClassificationCode',
] as const satisfies readonly TillSettingKey[];
export type TillSnapshotSettingKey = (typeof TILL_SNAPSHOT_SETTING_KEYS)[number];

/** The overrides as the snapshot carries them: a key only when the till sets it. */
export type TillSnapshotOverrides = {
  [K in TillSnapshotSettingKey]?: NonNullable<TillSettingValues[K]>;
};

/** A till's overrides: null or absent inherits the store's value. */
export type TillSettingOverrides = {
  [K in TillSettingKey]?: TillSettingValues[K] | null;
};

/**
 * The settings in force at a till: each of the till's overrides that is set, else the store's
 * value. `store` may carry more keys (the snapshot's interval); they pass through unchanged.
 */
export function effectiveTillSettings<S extends Partial<TillSettingValues>>(
  store: S,
  till: TillSettingOverrides | null | undefined,
): S {
  if (!till) return store;
  const out: Record<string, unknown> = { ...store };
  for (const key of TILL_SETTING_KEYS) {
    const value = till[key];
    if (value !== null && value !== undefined) out[key] = value;
  }
  return out as S;
}

/** The keys a till overrides (in the snapshot's order), for the snapshot: absent inherits. */
export function tillSnapshotOverrides(till: TillSettingOverrides): TillSnapshotOverrides {
  const out: Record<string, unknown> = {};
  for (const key of TILL_SNAPSHOT_SETTING_KEYS) {
    const value = till[key];
    if (value !== null && value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * The payment types a till offers, in the store's order: every type of the store when the till
 * names none (or a list that no longer matches any of them), else the store's types it names.
 */
export function tillPaymentTypes<T extends { id: number }>(
  storeTypes: readonly T[],
  tillTypeIds: readonly number[] | null | undefined,
): T[] {
  if (!tillTypeIds || tillTypeIds.length === 0) return [...storeTypes];
  const wanted = new Set(tillTypeIds);
  const chosen = storeTypes.filter((type) => wanted.has(type.id));
  return chosen.length > 0 ? chosen : [...storeTypes];
}
