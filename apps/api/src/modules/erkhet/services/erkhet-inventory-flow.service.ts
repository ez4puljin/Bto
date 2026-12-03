import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error';
import {
  ErkhetError,
  ErkhetGateway,
  type ErkhetInventoryLine,
  ErkhetPageError,
  readInventoryPage,
} from '../../../integrations/erkhet';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';

/** Pages one request may read: 100 lines each, about a second each in Erkhet. */
export const ERKHET_INVENTORY_MAX_PAGES = 20;

export interface ErkhetInventoryRead {
  lines: ErkhetInventoryLine[];
  /** The page after the last one read, or null when the list ended inside this read. */
  nextPage: number | null;
}

/**
 * Erkhet's inventory transactions of a day, read for the October replay (`tools/erkhet-replay`):
 * GET only, through the saved sign-in, nothing stored. One client per request.
 */
@Injectable()
export class ErkhetInventoryFlowService {
  constructor(
    private readonly signIn: ErkhetSettingsFlowService,
    private readonly gateway: ErkhetGateway,
  ) {}

  async read(date: string, page: number, pages: number): Promise<ErkhetInventoryRead> {
    const saved = await this.signIn.saved();
    if (saved.account === null) {
      throw new AppError('ERKHET_NOT_CONFIGURED', 'the Erkhet sign-in is not saved');
    }
    const client = this.gateway.clientFor(saved.account);
    const lines: ErkhetInventoryLine[] = [];
    try {
      for (let at = page; at < page + pages; at += 1) {
        const found = readInventoryPage(
          await client.inventoryPage({ from: date, to: date, page: at }),
        );
        if (found.length === 0) return { lines, nextPage: null };
        lines.push(...found);
      }
    } catch (error: unknown) {
      if (error instanceof ErkhetError || error instanceof ErkhetPageError) {
        throw new AppError('SERVICE_UNAVAILABLE', `Erkhet: ${error.message}`);
      }
      throw error;
    }
    return { lines, nextPage: page + pages };
  }
}
