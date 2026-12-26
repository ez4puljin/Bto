/**
 * Enter goes down to the next count and from the last one to «Батлах» (ADR-0404), within the block
 * that holds both: its fields are marked `data-pick-count`, its button `data-pick-confirm`.
 */
export function toNextCount(field: HTMLElement, block: string) {
  const within = field.closest(block);
  const counts = [...(within?.querySelectorAll<HTMLElement>('[data-pick-count]') ?? [])];
  const next = counts[counts.indexOf(field) + 1];
  if (next) next.focus();
  // Always in view (it stands on the block's own bar): the lines stay where they are.
  else within?.querySelector<HTMLElement>('[data-pick-confirm]')?.focus({ preventScroll: true });
}
