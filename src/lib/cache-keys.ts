// Centralized cache key definitions.
export const CacheKeys = {
  candidateProfile: (id: string) => `candidate:${id}:profile`,
  prepMetadata: (id: string) => `prep:${id}:metadata`,
  prepContent: (id: string) => `prep:${id}:content`,
  dashboard: (expertEmail: string, isAdmin: boolean) => `dashboard:${isAdmin ? "admin" : expertEmail.toLowerCase()}`,
  aiResult: (promptHash: string) => `ai:${promptHash}`,
  auditLog: (limit: number) => `audit-log:${limit}`,
} as const;

export const CacheTTL = {
  candidateProfile: 5 * 60, prepMetadata: 30, prepContent: 30 * 60, dashboard: 60, aiResult: 24 * 60 * 60, auditLog: 30,
} as const;

export async function invalidateCandidate(id: string): Promise<void> {
  const { getCache } = await import("./cache"); const cache = getCache();
  await cache.deleteByPrefix(`candidate:${id}:`); await cache.deleteByPrefix(`dashboard:`);
}

export async function invalidatePrep(id: string): Promise<void> {
  const { getCache } = await import("./cache"); const cache = getCache();
  await cache.delete(CacheKeys.prepMetadata(id)); await cache.delete(CacheKeys.prepContent(id)); await cache.deleteByPrefix(`dashboard:`);
}
