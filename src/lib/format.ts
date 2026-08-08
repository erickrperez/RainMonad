export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function truncateHash(hash: string, lead = 6, tail = 4): string {
  if (hash.length <= lead + tail + 2) return hash;
  return `${hash.slice(0, lead + 2)}…${hash.slice(-tail)}`;
}

export function formatCountdown(expiresAtSec: number, nowMs = Date.now()): string {
  const remainingSec = expiresAtSec - Math.floor(nowMs / 1000);
  if (remainingSec <= 0) return "expired";
  const h = Math.floor(remainingSec / 3600);
  const m = Math.floor((remainingSec % 3600) / 60);
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}` : `${m}m`;
}
