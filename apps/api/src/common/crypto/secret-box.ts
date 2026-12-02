import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12;

function keyOf(secret: string): Buffer {
  const key = Buffer.from(secret, 'base64');
  if (key.length !== 32) throw new Error('the sealing secret must be 32 bytes in base64');
  return key;
}

/**
 * Seals a secret a settings screen saves (ADR-0162, ADR-0203): AES-256-GCM under a 32-byte secret of
 * the environment, as `v1.<iv>.<tag>.<ciphertext>` in base64url. `context` binds the sealed value
 * to its column, so it cannot be moved to another use of the same secret. A database backup alone
 * does not reveal what was sealed.
 */
export function seal(plain: string, secret: string, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyOf(secret), iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/** The sealed value, or null when it cannot be opened (another secret, a damaged value). */
export function openSealed(sealed: string, secret: string, context: string): string | null {
  const [version, iv, tag, body, ...rest] = sealed.split('.');
  if (version !== VERSION || iv === undefined || tag === undefined || body === undefined) {
    return null;
  }
  if (rest.length > 0) return null;
  try {
    const decipher = createDecipheriv(ALGORITHM, keyOf(secret), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

/** What stands for the hidden rest of a secret on a settings screen. */
export const SECRET_MASK = '****';

/**
 * What a settings screen shows of a saved secret (owner 2026-12-02): its first few characters, then
 * `****`, so the screen tells that a value is saved without revealing it. At most four characters
 * and never more than a quarter of the value; a password (`reveal: false`) shows none. The whole
 * value never leaves the server: the mask is made here, from the opened value.
 */
export function maskSecret(
  plain: string | null | undefined,
  options: { reveal?: boolean } = {},
): string | null {
  if (!plain) return null;
  const shown = options.reveal === false ? 0 : Math.min(4, Math.floor(plain.length / 4));
  return `${plain.slice(0, shown)}${SECRET_MASK}`;
}
