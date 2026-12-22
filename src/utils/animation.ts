/**
 * Shared Reanimated UI-thread animation helpers.
 */

export function smoothstep(t: number): number {
  'worklet';
  const c = Math.min(Math.max(t, 0), 1);
  return c * c * (3 - 2 * c);
}

/**
 * Computes distance from logical carousel progress `p` (-1..count) to `index`,
 * wrapping circularly ONLY when actively crossing the edge boundaries (p < 0 or p > count - 1).
 */
export function wrapSlideDistance(p: number, index: number, count: number): number {
  'worklet';
  const rawDist = Math.abs(p - index);
  if (index === 0 && p > count - 1) {
    return Math.min(rawDist, Math.abs(p - count));
  }
  if (index === count - 1 && p < 0) {
    return Math.min(rawDist, Math.abs(p + 1));
  }
  return rawDist;
}
