import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { idempotencyKey } from '@tugeel/api-client';
import type { PriceRounding, SupplierRuleScope } from '@tugeel/shared/pricing';
import { useRef } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { randomUuid } from '@/lib/uuid';
import { SUPPLIER_PRICING_KEY } from './supplier-pricing-api';

export interface MarkupRetail {
  markupPct: string;
  markupAmount: string;
  rounding: PriceRounding;
  bulkMinQty: string | null;
  bulkMarkupPct: string | null;
  tillIds: number[] | null;
}
export interface MarkupRuleInput {
  scope: SupplierRuleScope;
  categoryId: number | null;
  productId: number | null;
  markupPct: string;
  markupAmount: string;
  rounding: PriceRounding;
  retail: MarkupRetail | null;
}
export interface MarkupRule extends MarkupRuleInput {
  id: number;
  categoryName: string | null;
  productName: string | null;
  productCount: number;
}
export interface MarkupProduct {
  productId: number;
  sku: string;
  name: string;
  categoryId: number;
  baseUomName: string;
  ruleId: number | null;
  ruleScope: SupplierRuleScope | null;
  lastPrice?: string | null;
  lastPriceAmount?: string | null;
  lastPriceQtyBase?: string | null;
  lastReceiptNumber: string | null;
  lastReceivedAt: string | null;
  ruleWarehousePrice: string | null;
  ruleRetailPrice: string | null;
  ruleRetailBulkPrice: string | null;
  currentWarehousePrice: string | null;
}
export interface MarkupCategory {
  id: number;
  name: string;
  parentId: number | null;
}
export interface SupplierSettings {
  supplierId: number;
  supplierName: string;
  enabled: boolean;
  version: number;
  rules: MarkupRule[];
  products: MarkupProduct[];
  categories: MarkupCategory[];
}
export type SupplierState = 'FULL' | 'PARTIAL' | 'NONE';
export interface SupplierSummary {
  supplierId: number;
  supplierName: string;
  supplierCode: string;
  enabled: boolean;
  productCount: number;
  missingCount: number;
  state: SupplierState;
}
export interface SupplierDashboard {
  full: number;
  partial: number;
  none: number;
  productsMissing: number;
  suppliers: SupplierSummary[];
}
export interface SupplierSettingsInput {
  expectedVersion: number;
  enabled: boolean;
  rules: MarkupRuleInput[];
}

const KEY = [...SUPPLIER_PRICING_KEY, 'settings'] as const;

export function useSupplierDashboard() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'dashboard'],
    queryFn: async ({ signal }) =>
      unwrap<SupplierDashboard>(await api.GET('/api/v1/pricing/supplier-settings', { signal })),
  });
}

export function useSupplierSettings(supplierId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'supplier', supplierId],
    enabled: supplierId !== null,
    queryFn: async ({ signal }) =>
      unwrap<SupplierSettings>(
        await api.GET('/api/v1/pricing/supplier-settings/{supplierId}', {
          params: { path: { supplierId: supplierId ?? 0 } },
          signal,
        }),
      ),
  });
}

/** The same body sent again after a failure keeps its request key; a changed one takes a new one. */
export function useSaveSupplierSettings(supplierId: number) {
  const api = useApiClient();
  const cache = useQueryClient();
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  return useMutation({
    mutationFn: async (body: SupplierSettingsInput) => {
      const fingerprint = JSON.stringify(body);
      if (intent.current?.fingerprint !== fingerprint)
        intent.current = { fingerprint, key: randomUuid() };
      return unwrap<SupplierSettings>(
        await api.PUT('/api/v1/pricing/supplier-settings/{supplierId}', {
          params: { path: { supplierId }, header: idempotencyKey(intent.current.key) },
          body,
        }),
      );
    },
    onSuccess: (saved) => {
      intent.current = null;
      cache.setQueryData([...KEY, 'supplier', supplierId], saved);
      return cache.invalidateQueries({ queryKey: SUPPLIER_PRICING_KEY });
    },
  });
}

/**
 * «Одоо дахин бодох» (ADR-0287 #6): today's prices follow the supplier's saved lines, each
 * product from its last receipt. One key per click, kept for a retry of the same click.
 */
export function useRepriceSupplier(supplierId: number) {
  const api = useApiClient();
  const cache = useQueryClient();
  const key = useRef<string | null>(null);
  return useMutation({
    mutationFn: async () => {
      key.current ??= randomUuid();
      return unwrap<{ changed: number; unchanged: number }>(
        await api.POST('/api/v1/pricing/supplier-rules/{supplierId}/reprice', {
          params: { path: { supplierId }, header: idempotencyKey(key.current) },
        }),
      );
    },
    onSuccess: async () => {
      key.current = null;
      await cache.invalidateQueries({ queryKey: KEY });
    },
  });
}
