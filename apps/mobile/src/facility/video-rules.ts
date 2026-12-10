/** «3:07» for a count of seconds: the recording's clock. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Bytes as megabytes with one decimal, never «0.0» for a file that holds something. */
export function megabytes(bytes: number): string {
  if (bytes <= 0) return '0';
  return Math.max(0.1, bytes / (1024 * 1024)).toFixed(1);
}
