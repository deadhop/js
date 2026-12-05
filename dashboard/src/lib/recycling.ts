// Address recycling, in words.

/** How long after expiry an address goes out again: whole days, or hours under two days. */
export function afterExpiry(secs: number): string {
  if (secs >= 2 * 86_400) return `${Math.round(secs / 86_400)} days`;
  const hours = Math.max(1, Math.round(secs / 3_600));
  return hours === 1 ? '1 hour' : `${hours} hours`;
}
