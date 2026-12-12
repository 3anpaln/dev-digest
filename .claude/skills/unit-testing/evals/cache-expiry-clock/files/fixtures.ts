export function cacheState(expiresAt: number, staleFor: number): 'fresh' | 'stale' | 'expired' {
  const now = Date.now();
  if (now < expiresAt) return 'fresh';
  if (now < expiresAt + staleFor) return 'stale';
  return 'expired';
}
