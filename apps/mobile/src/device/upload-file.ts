import { File } from 'expo-file-system';

/** A local file ready to go up through a signed upload URL: its size first, for the presign. */
export interface LocalUpload {
  size: number;
  put: (url: string, headers: Record<string, string>) => Promise<{ status: number; body: string }>;
  /**
   * Sends only the bytes `[offset, offset + length)` (an upload in parts, ADR-0315) and gives up
   * after `timeoutMs`; the answer's body is the server's JSON.
   */
  putPart: (
    url: string,
    offset: number,
    length: number,
    timeoutMs: number,
  ) => Promise<{ status: number; body: string }>;
}

/** A part's bytes on their way: a PUT that is abandoned when it takes too long. */
export async function putBytes(
  url: string,
  body: Uint8Array<ArrayBuffer> | Blob,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
      signal: controller.signal,
    });
    return { status: response.status, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** A file of the phone's cache (a photo taken, picked or resized) as an upload. */
export function localUpload(uri: string): Promise<LocalUpload> {
  const file = new File(uri);
  return Promise.resolve({
    size: file.size,
    put: (url, headers) => file.upload(url, { httpMethod: 'PUT', headers }),
    putPart: (url, offset, length, timeoutMs) => {
      let bytes: Uint8Array<ArrayBuffer>;
      const handle = file.open();
      try {
        handle.offset = offset;
        bytes = length > 0 ? handle.readBytes(length) : new Uint8Array(0);
      } finally {
        handle.close();
      }
      // The request sends the whole buffer under the bytes, so it must hold nothing else.
      const exact =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      return putBytes(url, exact, timeoutMs);
    },
  });
}

/** Lets a sent file of the phone's cache go (a count's clips would fill it, ADR-0282). */
export function discardLocal(uri: string): void {
  try {
    new File(uri).delete();
  } catch {
    // The system clears its cache anyway.
  }
}
