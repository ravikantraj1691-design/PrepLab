// Cache-aside abstraction with an in-process LRU implementation.
export interface CacheInterface {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSec?: number): Promise<void>;
  delete(key: string): Promise<void>;
  deleteByPrefix(prefix: string): Promise<number>;
  incr(key: string): Promise<number>;
  stats(): { hits: number; misses: number; keys: number; sizeBytes: number };
  flush(): Promise<void>;
}

interface CacheEntry { value: unknown; expiresAt: number; sizeBytes: number; }
const MAX_ENTRIES = 1000;
const MAX_BYTES = 50 * 1024 * 1024;

class InProcessCache implements CacheInterface {
  private store = new Map<string, CacheEntry>();
  private hits = 0; private misses = 0; private bytes = 0;
  private touch(key: string, entry: CacheEntry): void { this.store.delete(key); this.store.set(key, entry); }
  private isExpired(entry: CacheEntry): boolean { return entry.expiresAt > 0 && Date.now() > entry.expiresAt; }
  private evictIfNeeded(): void { while ((this.store.size > MAX_ENTRIES || this.bytes > MAX_BYTES) && this.store.size > 0) { const oldest = this.store.keys().next().value; if (oldest === undefined) break; const entry = this.store.get(oldest); if (entry) this.bytes -= entry.sizeBytes; this.store.delete(oldest); } }
  async get<T>(key: string): Promise<T | null> { const entry = this.store.get(key); if (!entry) { this.misses++; return null; } if (this.isExpired(entry)) { this.bytes -= entry.sizeBytes; this.store.delete(key); this.misses++; return null; } this.touch(key, entry); this.hits++; return entry.value as T; }
  async set<T>(key: string, value: T, ttlSec?: number): Promise<void> { const old = this.store.get(key); if (old) this.bytes -= old.sizeBytes; const sizeBytes = approxSize(value); const expiresAt = ttlSec && ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0; this.store.set(key, { value, expiresAt, sizeBytes }); this.bytes += sizeBytes; this.evictIfNeeded(); }
  async delete(key: string): Promise<void> { const entry = this.store.get(key); if (entry) this.bytes -= entry.sizeBytes; this.store.delete(key); }
  async deleteByPrefix(prefix: string): Promise<number> { let count = 0; for (const key of Array.from(this.store.keys())) { if (key.startsWith(prefix)) { const entry = this.store.get(key); if (entry) this.bytes -= entry.sizeBytes; this.store.delete(key); count++; } } return count; }
  async incr(key: string): Promise<number> { const cur = (await this.get<number>(key)) || 0; const next = cur + 1; await this.set(key, next, 0); return next; }
  stats() { return { hits: this.hits, misses: this.misses, keys: this.store.size, sizeBytes: this.bytes }; }
  async flush(): Promise<void> { this.store.clear(); this.bytes = 0; this.hits = 0; this.misses = 0; }
}

function approxSize(value: unknown): number { try { return JSON.stringify(value).length * 2; } catch { return 1024; } }

let cacheInstance: CacheInterface | null = null;
export function getCache(): CacheInterface { if (cacheInstance) return cacheInstance; cacheInstance = new InProcessCache(); return cacheInstance; }
export async function resetCacheForTests(): Promise<void> { if (cacheInstance) await cacheInstance.flush(); cacheInstance = null; }

export async function cacheAside<T>(key: string, ttlSec: number, loader: () => Promise<T>): Promise<T> {
  const cache = getCache(); const cached = await cache.get<T>(key); if (cached !== null) return cached;
  const fresh = await loader(); if (fresh !== null && fresh !== undefined) { await cache.set(key, fresh, ttlSec); } return fresh;
}
