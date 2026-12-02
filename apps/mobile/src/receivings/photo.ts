import { useQuery } from '@tanstack/react-query';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useSignedIn } from '../state/session';

/** The long side of a delivery note's photo: readable print, well under the kind's 5 MB. */
const NOTE_SIDE = 1800;

/**
 * A photo of the delivery note (ADR-0272) with the back camera, its long side at most `NOTE_SIDE`
 * pixels, as a JPEG: its file, 'cancelled' when the person went back, 'denied' when the camera
 * was refused.
 */
export async function takeNotePhoto(): Promise<{ uri: string } | 'cancelled' | 'denied'> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return 'denied';
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 1,
    cameraType: ImagePicker.CameraType.back,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return 'cancelled';
  const context = ImageManipulator.manipulate(asset.uri);
  const long = Math.max(asset.width, asset.height);
  if (long > NOTE_SIDE) {
    context.resize(asset.width >= asset.height ? { width: NOTE_SIDE } : { height: NOTE_SIDE });
  }
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
  return { uri: saved.uri };
}

/**
 * The note's photo as an image source: the private route needs the bearer token, so the source
 * carries it; `version` (the receiving's `updatedAt`) makes a new photo load again.
 */
export function useNotePhotoSource(id: number, shown: boolean, version: string) {
  const { session } = useSignedIn();
  const token = useQuery({
    queryKey: ['store-receivings', 'photo-token', id, version],
    queryFn: () => session.streamToken(),
    enabled: shown,
    staleTime: 5 * 60_000,
  }).data;
  if (!shown || !token) return null;
  return {
    uri: `${session.server}/api/v1/store-receivings/${id}/note-photo?v=${encodeURIComponent(version)}`,
    headers: { Authorization: `Bearer ${token}` },
    cacheKey: `store-receiving-${id}-${version}`,
  };
}
