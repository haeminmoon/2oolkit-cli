import { RATE_LIMIT_PEAK_TPS, RATE_LIMIT_TPS, type TossRateLimitGroup } from './constants';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/** Is `now` inside the 09:00–09:10 KST peak window (ORDER_INFO drops to 3 req/s)? */
export function isPeakWindow(now: number): boolean {
  const kst = new Date(now + 9 * 3600_000);
  return kst.getUTCHours() === 9 && kst.getUTCMinutes() < 10;
}

export function groupLimit(group: TossRateLimitGroup, now: number = Date.now()): number {
  const peak = RATE_LIMIT_PEAK_TPS[group];
  return peak !== undefined && isPeakWindow(now) ? peak : RATE_LIMIT_TPS[group];
}

/**
 * Pre-emptive sliding-window throttle per API group (limits are per client × group).
 * Acquisitions within a group are serialized so concurrent calls cannot overrun the window together.
 */
export class TossRateLimiter {
  private readonly windows = new Map<string, number[]>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(private readonly enabled = true) {}

  async acquire(group: TossRateLimitGroup | undefined): Promise<void> {
    if (!this.enabled || !group) return;
    const prev = this.locks.get(group) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const mine = new Promise<void>((r) => (release = r));
    const chain = prev.then(() => mine);
    this.locks.set(group, chain);
    await prev;
    try {
      const limit = groupLimit(group);
      const now = Date.now();
      const recent = (this.windows.get(group) ?? []).filter((t) => t > now - 1000);
      if (recent.length >= limit) await sleep(recent[recent.length - limit] + 1000 - now + 1);
      recent.push(Date.now());
      this.windows.set(group, recent.slice(-limit));
    } finally {
      release();
      if (this.locks.get(group) === chain) this.locks.delete(group);
    }
  }
}

/** Exponential backoff `base · 2^attempt` plus up to `base/4` jitter, capped at 8s (overview.md: 1s → 2s → 4s …). */
export function backoffDelay(attempt: number, baseMs: number, random: () => number = Math.random): number {
  return Math.min(baseMs * 2 ** attempt + Math.floor(random() * (baseMs / 4)), 8_000);
}

/**
 * Wait before retrying a 429: the server's `Retry-After` (seconds) when present, never less than the exponential
 * backoff (overview.md → "429 수신 시 Retry-After 헤더 값만큼 대기 … 지수 백오프(1s → 2s → 4s ...) 와 jitter 를 함께 적용").
 */
export function retryDelay(attempt: number, baseMs: number, retryAfterSec?: number, random: () => number = Math.random): number {
  const backoff = backoffDelay(attempt, baseMs, random);
  return retryAfterSec === undefined ? backoff : Math.max(Math.ceil(retryAfterSec * 1000), backoff);
}
