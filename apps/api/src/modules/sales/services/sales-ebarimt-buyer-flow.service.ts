import { Injectable } from '@nestjs/common';
import type { FoundTaxpayer } from '@tugeel/shared/taxpayer';
import { AppError } from '../../../common/errors/app-error';
import { EbarimtApiError, EbarimtApiGateway } from '../../../integrations/ebarimt';

/**
 * The organisation of a board's VAT receipt (ADR-0302): the register number typed at the move,
 * found on the tax office's public lookup with the same rule as the till (`findTaxpayer`), before
 * any transaction opens. Unknown → `EBARIMT_TAXPAYER_NOT_FOUND`; unreachable →
 * `EBARIMT_LOOKUP_UNAVAILABLE`, and the card does not move.
 */
@Injectable()
export class SalesEbarimtBuyerFlowService {
  constructor(private readonly gateway: EbarimtApiGateway) {}

  async find(no: string): Promise<FoundTaxpayer> {
    let found;
    try {
      found = await this.gateway.lookupTaxpayer(no);
    } catch (error) {
      if (error instanceof EbarimtApiError) {
        throw new AppError('EBARIMT_LOOKUP_UNAVAILABLE', 'the taxpayer lookup cannot be reached', {
          reason: error.reason,
        });
      }
      throw error;
    }
    if (!found.ok && found.reason === 'INVALID') {
      throw new AppError(
        'VALIDATION_FAILED',
        'a registration number (7 digits or 2 letters and 8 digits) or a TIN',
        { field: 'ebarimtBuyerNo' },
      );
    }
    if (!found.ok) {
      throw new AppError('EBARIMT_TAXPAYER_NOT_FOUND', `no taxpayer ${found.no}`, { no: found.no });
    }
    return found.taxpayer;
  }
}
