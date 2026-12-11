import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../../common/config/app-config';
import { openSealed, seal } from '../../../common/crypto/secret-box';
import type { ReceiptSecrets } from './receipt-secrets.cache';

/** Binds the sealed value to its column: it cannot be moved to another use of the same secret. */
export const PRINT_SECRETS_CONTEXT = 'ebarimt_receipts.print_secrets_sealed';

/**
 * Seals a wholesale receipt's lottery and QR data for every later print (ADR-0340, owner
 * 2026-12-11 «Сугалааг санд хадгалах»): AES-256-GCM under ERKHET_KEY_SECRET (the settings' sealing
 * secret, ADR-0203) as one opaque value; a database backup alone does not reveal them. They still
 * reach no audit row, no log line and no api answer other than the print's.
 */
@Injectable()
export class ReceiptSecretsSealer {
  constructor(private readonly config: AppConfig) {}

  /** Null when there is nothing to keep or no sealing secret is set (prints then fall back to memory). */
  seal(secrets: ReceiptSecrets): string | null {
    if (secrets.lottery === null && secrets.qrData === null) return null;
    const secret = this.config.get('ERKHET_KEY_SECRET');
    if (!secret) return null;
    return seal(JSON.stringify([secrets.lottery, secrets.qrData]), secret, PRINT_SECRETS_CONTEXT);
  }

  /** Null when the value cannot be opened (no secret, another secret, a damaged value). */
  open(sealed: string | null): ReceiptSecrets | null {
    if (!sealed) return null;
    const secret = this.config.get('ERKHET_KEY_SECRET');
    if (!secret) return null;
    const plain = openSealed(sealed, secret, PRINT_SECRETS_CONTEXT);
    if (plain === null) return null;
    try {
      const parsed: unknown = JSON.parse(plain);
      if (!Array.isArray(parsed) || parsed.length !== 2) return null;
      const [lottery, qrData] = parsed as unknown[];
      const str = (v: unknown) => (typeof v === 'string' ? v : null);
      const secrets = { lottery: str(lottery), qrData: str(qrData) };
      return secrets.lottery === null && secrets.qrData === null ? null : secrets;
    } catch {
      return null;
    }
  }
}
