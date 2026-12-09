// The rules of an app's own update (ADR-0166), without the phone: the rest is in use-app-update.ts.

export interface AppRelease {
  version: string;
  versionCode: number;
  sizeBytes: number;
  /** The same APK on the store's LAN (ADR-0166, docs/modules/mobile.md §9); null or absent when the server names none. */
  lanUrl?: string | null;
}

/** `[major, minor, patch]` of a version like `0.28.0`; null for anything else. */
function partsOf(version: string | null | undefined): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  return match ? match.slice(1, 4).map((part) => Number.parseInt(part, 10)) : null;
}

/** Is version a above version b? Unreadable versions say nothing (true). */
export function isVersionAbove(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = partsOf(a);
  const right = partsOf(b);
  if (!left || !right) return true;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return (left[index] ?? 0) > (right[index] ?? 0);
  }
  return false;
}

/**
 * The release when it is newer than this build, else null. An unknown build offers nothing. Newer
 * means both numbers (owner 2026-12-04): a higher build code and a higher version than the phone
 * shows, so the same «0.28.0» is never offered as an update of itself.
 */
export function updateOf(
  release: AppRelease | null | undefined,
  installedCode: number | null | undefined,
  installedVersion?: string | null,
): AppRelease | null {
  if (!release || !installedCode) return null;
  if (!(release.versionCode > installedCode)) return null;
  return isVersionAbove(release.version, installedVersion) ? release : null;
}

/** «75» for a size in bytes: whole megabytes, at least one. */
export function megabytesOf(sizeBytes: number): number {
  return Math.max(1, Math.round(sizeBytes / (1024 * 1024)));
}

/** How far a download is, 0–100; an unknown total counts as nothing yet. */
export function percentOf(written: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.floor((written / total) * 100)));
}

/** The server's address of an app's APK. */
export function apkUrlOf(server: string, variant: string): string {
  return `${server}/api/v1/app-releases/${variant}/apk`;
}

/**
 * The LAN copy's server, whose GET /health tells whether this phone is on the store's Wi-Fi:
 * «http://192.168.1.250/api/v1/…» → «http://192.168.1.250». Null for no copy or an odd address.
 */
export function lanHealthUrlOf(lanUrl: string | null | undefined): string | null {
  const match = /^(https?:\/\/[^/?#]+)\/api\//i.exec(lanUrl ?? '');
  return match ? `${match[1]}/health` : null;
}

/**
 * Where an update is downloaded from, in order (ADR-0166, docs/modules/mobile.md §9): the store's LAN copy first when this
 * phone reaches it (a 77 MB file in seconds instead of a minute and more over the store's internet
 * line), then the public address, which also answers when the LAN copy breaks off.
 */
export function downloadSourcesOf(
  server: string,
  variant: string,
  release: AppRelease,
  lanReachable: boolean,
): string[] {
  const sources: string[] = [];
  if (lanReachable && release.lanUrl) sources.push(release.lanUrl);
  sources.push(apkUrlOf(server, variant));
  return sources;
}

/** What a press of «Шинэчлэл шалгах» found (ADR-0174 #10). */
export type CheckOutcome = 'found' | 'latest' | 'offline';

/**
 * The answer to a check: a newer release is downloaded at once, the same or an older one means
 * this is the newest, and a server that did not answer is said so (the phone is off its Wi-Fi).
 */
export function checkOutcomeOf(
  answered: boolean,
  release: AppRelease | null | undefined,
  installedCode: number | null | undefined,
  installedVersion?: string | null,
): CheckOutcome {
  if (!answered) return 'offline';
  return updateOf(release, installedCode, installedVersion) ? 'found' : 'latest';
}
