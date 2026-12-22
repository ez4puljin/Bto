import type { FileKind } from '@tugeel/shared/files';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { localUpload } from '../device/upload-file';
import type { useSignedIn } from '../state/session';
import { ApiProblem, NETWORK, problemOf, unwrap } from './problem';

type Session = ReturnType<typeof useSignedIn>['session'];

/**
 * A photo the in-app camera just took: scaled to `side` on its long side, saved as a small JPEG on
 * the phone and uploaded at once (ADR-0271); the answer is the upload's file id.
 */
export async function sendJpeg(
  session: Session,
  kind: FileKind,
  shot: { uri: string; width: number; height: number },
  side: number,
): Promise<number> {
  const context = ImageManipulator.manipulate(shot.uri);
  if (Math.max(shot.width, shot.height) > side) {
    context.resize(shot.width >= shot.height ? { width: side } : { height: side });
  }
  const image = await context.renderAsync();
  const small = await image.saveAsync({ compress: 0.6, format: SaveFormat.JPEG });
  const upload = await localUpload(small.uri);
  const issued = unwrap(
    await session.client.POST('/api/v1/files/presign', {
      body: { kind, contentType: 'image/jpeg', sizeBytes: upload.size },
    }),
  );
  const url = issued.uploadUrl.startsWith('/')
    ? `${session.server}${issued.uploadUrl}`
    : issued.uploadUrl;
  let sent: { status: number; body: string };
  try {
    sent = await upload.put(url, { ...issued.headers });
  } catch {
    throw new ApiProblem(NETWORK);
  }
  if (sent.status < 200 || sent.status >= 300) {
    throw new ApiProblem(problemOf(null, sent.status));
  }
  return issued.fileId;
}
