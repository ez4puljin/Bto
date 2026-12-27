import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Tx } from '../../../common/db/db.types';
import {
  TRANSFER_PAPER_PRINTER,
  type TransferPaperNotice,
  type TransferPaperPrinter,
} from '../hooks';

/** Asks printing, when it is loaded, for the papers a hall movement prints by itself (ADR-0411). */
@Injectable()
export class TransferPapersService implements OnModuleInit {
  private printer: TransferPaperPrinter | null = null;

  constructor(private readonly moduleRef: ModuleRef) {}

  onModuleInit(): void {
    try {
      this.printer = this.moduleRef.get<TransferPaperPrinter>(TRANSFER_PAPER_PRINTER, {
        strict: false,
      });
    } catch {
      this.printer = null;
    }
  }

  async requestInTx(tx: Tx, userId: number, papers: readonly TransferPaperNotice[]): Promise<void> {
    if (papers.length > 0) await this.printer?.request(tx, userId, papers);
  }
}
