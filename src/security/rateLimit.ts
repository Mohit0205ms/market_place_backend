interface BucketEntry {
  timestamps: number[];
}

const buckets = new Map<string, BucketEntry>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

/**
 * Sliding-window in-memory rate limiter for single-instance/MVP deployments.
 * Swap backing store with Redis INCR/ZREMRANGEBYSCORE for horizontal scaling.
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;
  const entry = buckets.get(key) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

  if (entry.timestamps.length >= maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    buckets.set(key, entry);
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: oldest + windowMs,
    };
  }

  entry.timestamps.push(now);
  buckets.set(key, entry);

  // Opportunistic cleanup so map stays bounded
  if (buckets.size > 5000) {
    for (const [k, val] of buckets.entries()) {
      if (val.timestamps.every((ts) => ts <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - entry.timestamps.length),
    resetAtMs: now + windowMs,
  };
}

