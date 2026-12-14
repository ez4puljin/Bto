import { SKU_PATTERN, WEIGHT_PATTERN } from '@tugeel/shared/catalog';
import { Decimal } from '@tugeel/shared/money';
import { FACTOR_PATTERN } from '@tugeel/shared/units';
import { z } from 'zod';
import type { ValidationMessage } from '@/lib/forms';
import type { ProductDetail, ProductEbarimt, ProductStatus, ProductUpdate, VatType } from './api';

/** The API's patterns (catalog DTOs); the API stays authoritative. */
export const SKU = SKU_PATTERN;
export const FACTOR = FACTOR_PATTERN;
export const WEIGHT = WEIGHT_PATTERN;
export const CLASSIFICATION_CODE = /^[0-9]{7}$/;
export const TAX_PRODUCT_CODE = /^[0-9]{3}$/;

export const VAT_TYPES = ['VAT_ABLE', 'VAT_FREE', 'VAT_ZERO', 'NO_VAT'] as const;
export const PRODUCT_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
/** City tax is tri-state: undecided until the accountant answers (SPEC §11). */
export const CITY_TAX_CHOICES = ['unknown', 'yes', 'no'] as const;
export type CityTaxChoice = (typeof CITY_TAX_CHOICES)[number];

export function cityTaxChoice(value: boolean | null): CityTaxChoice {
  if (value === null) return 'unknown';
  return value ? 'yes' : 'no';
}

export function cityTaxValue(choice: CityTaxChoice): boolean | null {
  if (choice === 'unknown') return null;
  return choice === 'yes';
}

const optional = (pattern: RegExp, message: ValidationMessage) =>
  z
    .string()
    .trim()
    .refine((value) => value === '' || pattern.test(value), message);

/** The product card's form (editing; a new product is registered on its own page, ADR-0044). */
export const productSchema = z.object({
  sku: z.string().trim().regex(SKU, 'validation.sku'),
  name: z.string().trim().min(1, 'validation.required').max(200, 'validation.tooLong'),
  categoryId: z.string().min(1, 'validation.required'),
  weightKg: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || (WEIGHT.test(value) && new Decimal(value).gt(0)),
      'validation.weight',
    ),
  /** The freight class's id, '' = none yet (ADR-0355). */
  freightClassId: z.string(),
  status: z.enum(PRODUCT_STATUSES),
});
export type ProductFormValues = z.infer<typeof productSchema>;

const id = (value: string) => Number.parseInt(value, 10);

export function productValues(product: ProductDetail): ProductFormValues {
  return {
    sku: product.sku,
    name: product.name,
    categoryId: String(product.categoryId),
    weightKg: product.weightKg ?? '',
    freightClassId: product.freightClassId === null ? '' : String(product.freightClassId),
    status: product.status,
  };
}

/** The product card's fields; the e-Barimt data has its own card and route (ADR-0044 #6). */
export function updateBody(values: ProductFormValues): ProductUpdate {
  return {
    sku: values.sku,
    name: values.name,
    categoryId: id(values.categoryId),
    weightKg: values.weightKg || null,
    freightClassId: values.freightClassId ? id(values.freightClassId) : null,
    status: values.status satisfies ProductStatus,
  };
}

/** The e-Barimt card (the accountant, ADR-0044 #6): tax fields and each current unit's measure unit. */
export const ebarimtSchema = z.object({
  vatType: z.enum(VAT_TYPES),
  cityTax: z.enum(CITY_TAX_CHOICES),
  classificationCode: optional(CLASSIFICATION_CODE, 'validation.classificationCode'),
  taxProductCode: optional(TAX_PRODUCT_CODE, 'validation.taxProductCode'),
  units: z.array(
    z.object({
      unitId: z.number(),
      measureUnit: z.string().trim().max(50, 'validation.tooLong'),
    }),
  ),
});
export type EbarimtFormValues = z.infer<typeof ebarimtSchema>;

export function ebarimtValues(product: ProductDetail): EbarimtFormValues {
  return {
    vatType: product.vatType,
    cityTax: cityTaxChoice(product.cityTax),
    classificationCode: product.classificationCode ?? '',
    taxProductCode: product.taxProductCode ?? '',
    units: product.units
      .filter((unit) => unit.supersededAt === null)
      .map((unit) => ({ unitId: unit.id, measureUnit: unit.measureUnit ?? '' })),
  };
}

export function ebarimtBody(values: EbarimtFormValues): ProductEbarimt {
  return {
    vatType: values.vatType satisfies VatType,
    cityTax: cityTaxValue(values.cityTax),
    classificationCode: values.classificationCode || null,
    taxProductCode: values.taxProductCode || null,
    units: values.units.map((unit) => ({
      unitId: unit.unitId,
      measureUnit: unit.measureUnit.trim() || null,
    })),
  };
}
