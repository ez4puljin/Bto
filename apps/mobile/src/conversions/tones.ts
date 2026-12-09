import type { ConversionStatus } from '../api/conversions';
import type { Tone } from '../ui/staff-kit';

/** The pill of a conversion order's state. */
export const CONVERSION_TONE: Record<ConversionStatus, Tone> = {
  OPEN: 'info',
  POSTED: 'ok',
  CANCELLED: 'neutral',
};
