import type { JobAd } from '../core/types.js';

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

// The same vacancy often appears from more than one source; keep the first seen,
// keyed by employer + title.
export function dedupe(ads: JobAd[]): JobAd[] {
  const seen = new Set<string>();
  const out: JobAd[] = [];
  for (const ad of ads) {
    const key = `${norm(ad.company)}|${norm(ad.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ad);
  }
  return out;
}
