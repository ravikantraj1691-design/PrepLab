// In-process rate limiter for login attempts.
//
// Tracks failed attempts per (IP, email) bucket with exponential backoff.
// Used by both the public expert login and the admin login endpoints to
// prevent brute-force attacks.
//
// Why in-process (not Redis): the current deployment is a single Vercel
// serverless region + a single sandbox worker. If/when Redis is available,
// swap the `buckets` Map for a Redis-backed implementation (the interface
// stays the same — see REDIS_MIGRATION.md).

interface Bucket {
  failures: number;
  firstFailedAt: number;
  lockedUntil: number; // 0 = not locked
}

const buckets = new Map<string, Bucket>();
const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000; // 30s after 5 failures, doubling each lock
const MAX_LOCK_MS = 30 * 60_000; // cap at 30 min
const WINDOW_MS = 15 * 60_000; // failures expire after 15 min

/// Prune expired buckets periodically to prevent unbounded memory growth.
function pruneExpired(): void {
  const now = Date.now();
  for (const [key, b] of buckets) {
    if (b.lockedUntil && b.lockedUntil < now) {
      // Lock expired — reset the bucket.
      buckets.delete(key);
    } else if (!b.lockedUntil && now - b.firstFailedAt > WINDOW_MS) {
      buckets.delete(key);
    }
  }
}

/// Check if a (ip, email) bucket is currently locked. Returns { locked, retryAfterMs }.
export function checkRateLimit(ip: string, email: string): { locked: boolean; retryAfterMs: number } {
  pruneExpired();
  const key = `${ip}:${email.toLowerCase()}`;
  const b = buckets.get(key);
  if (!b || !b.lockedUntil) return { locked: false, retryAfterMs: 0 };
  const remaining = b.lockedUntil - Date.now();
  if (remaining <= 0) {
    buckets.delete(key);
    return { locked: false, retryAfterMs: 0 };
  }
  return { locked: true, retryAfterMs: remaining };
}

/// Record a failed login attempt. Locks the bucket after MAX_FAILURES.
export function recordFailure(ip: string, email: string): void {
  pruneExpired();
  const key = `${ip}:${email.toLowerCase()}`;
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    b = { failures: 0, firstFailedAt: now, lockedUntil: 0 };
    buckets.set(key, b);
  }
  b.failures += 1;
  if (b.failures >= MAX_FAILURES && !b.lockedUntil) {
    const lockMs = Math.min(BASE_LOCK_MS * Math.pow(2, Math.floor(b.failures / MAX_FAILURES) - 1), MAX_LOCK_MS);
    b.lockedUntil = now + lockMs;
  }
}

/// Record a successful login — clear the bucket.
export function recordSuccess(ip: string, email: string): void {
  buckets.delete(`${ip}:${email.toLowerCase()}`);
}

/// Extract the client IP from a request, falling back to a sentinel.
/// On Vercel, the IP is in the `x-forwarded-for` header (set by the load
/// balancer) or `x-real-ip`.
export function getClientIP(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const xri = req.headers.get("x-real-ip");
  if (xri) return xri.trim();
  return "unknown";
}
