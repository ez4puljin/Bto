import type { AppConfig } from '../../../common/config/app-config';
import { ReceiptSecretsSealer } from './receipt-secrets.sealer';

const configOf = (secret: string | undefined) => ({ get: () => secret }) as unknown as AppConfig;

describe('ReceiptSecretsSealer (ADR-0340)', () => {
  const secret = Buffer.alloc(32, 7).toString('base64');
  const secrets = { lottery: 'TEST-LOT-1', qrData: 'TEST-QR-1' };

  it('seals the lottery and the QR so that only the secret opens them', () => {
    const sealer = new ReceiptSecretsSealer(configOf(secret));
    const sealed = sealer.seal(secrets);
    expect(sealed).not.toBeNull();
    expect(sealed).not.toMatch(/TEST-|lottery|qrData/);
    expect(sealer.open(sealed)).toEqual(secrets);
    const other = new ReceiptSecretsSealer(configOf(Buffer.alloc(32, 8).toString('base64')));
    expect(other.open(sealed)).toBeNull();
  });

  it('keeps nothing without a secret or without secrets, and opens nothing damaged', () => {
    expect(new ReceiptSecretsSealer(configOf(undefined)).seal(secrets)).toBeNull();
    const sealer = new ReceiptSecretsSealer(configOf(secret));
    expect(sealer.seal({ lottery: null, qrData: null })).toBeNull();
    expect(sealer.open(null)).toBeNull();
    expect(sealer.open('v1.a.b.c')).toBeNull();
    expect(sealer.seal({ lottery: null, qrData: 'TEST-QR-2' })).not.toBeNull();
  });
});
