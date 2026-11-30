import { Decimal } from '@tugeel/shared/money';
import type { ImageQuality, ImageSize, ImageUsage } from '../../../integrations/image-gen';

/**
 * What a picture cost, estimated (ADR-0262): OpenAI's list prices of gpt-image-1 (2026), in USD.
 * The service reports the tokens of a picture; without them, the price of one picture by size and
 * quality. Another model is priced the same: the figure is a guide, and the OpenAI account shows
 * what was charged.
 */
const PER_MILLION = {
  textInput: new Decimal(5),
  imageInput: new Decimal(10),
  output: new Decimal(40),
};
const MILLION = new Decimal(1_000_000);

const PER_PICTURE: Readonly<Record<'square' | 'other', Readonly<Record<ImageQuality, string>>>> = {
  square: { low: '0.011', medium: '0.042', high: '0.167' },
  other: { low: '0.016', medium: '0.063', high: '0.25' },
};

export function imageCostUsd(
  usage: ImageUsage | null,
  size: ImageSize,
  quality: ImageQuality,
): Decimal {
  if (!usage) {
    return new Decimal(PER_PICTURE[size === '1024x1024' ? 'square' : 'other'][quality]);
  }
  const imageInput = usage.imageInputTokens ?? 0;
  const textInput = Math.max(usage.inputTokens - imageInput, 0);
  return new Decimal(textInput)
    .mul(PER_MILLION.textInput)
    .plus(new Decimal(imageInput).mul(PER_MILLION.imageInput))
    .plus(new Decimal(usage.outputTokens).mul(PER_MILLION.output))
    .div(MILLION)
    .toDecimalPlaces(6);
}
