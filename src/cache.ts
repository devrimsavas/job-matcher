import { createHash } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';

// Optional Redis cache for extraction results, so the same ad (especially an AI
// extraction) isn't processed twice. If REDIS_URL is unset or Redis is down, the
// app runs fine without caching.

let client: RedisClientType | null = null;

export async function initCache(): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) return;
  try {
    client = createClient({ url });
    client.on('error', () => { /* swallow: cache is best-effort */ });
    await client.connect();
    console.log('Redis cache connected');
  } catch {
    client = null;
    console.warn('Redis unavailable — running without cache');
  }
}

export function cacheKey(provider: string, text: string): string {
  return `extract:${provider}:${createHash('sha1').update(text).digest('hex')}`;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (!client) return null;
  try {
    const v = await client.get(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds = 86400): Promise<void> {
  if (!client) return;
  try {
    await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
  } catch {
    /* best-effort */
  }
}
