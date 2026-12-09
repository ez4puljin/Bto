import { type LocalUpload, putBytes } from './upload-file';

/**
 * The web copy of the app (`pnpm mobile:web`): a picked or resized image is a blob or data URL of
 * the page, read whole and sent with fetch.
 */
export async function localUpload(uri: string): Promise<LocalUpload> {
  const blob = await (await fetch(uri)).blob();
  return {
    size: blob.size,
    put: async (url, headers) => {
      const response = await fetch(url, { method: 'PUT', headers, body: blob });
      return { status: response.status, body: await response.text() };
    },
    putPart: (url, offset, length, timeoutMs) =>
      putBytes(url, blob.slice(offset, offset + length), timeoutMs),
  };
}

/** Nothing to let go on the web: the blob belongs to the page. */
export function discardLocal(uri: string): void {
  void uri;
}
