import type { JobAd, JobSource } from '../core/types.js';

type FetchFn = typeof fetch;

interface NavOptions {
  token?: string;        // private token; if absent, a public test token is fetched
  baseUrl?: string;
  fetchFn?: FetchFn;
  lookbackDays?: number; // how far back to start in the change-feed
  maxPages?: number;
  maxFetches?: number;   // cap on full-ad requests per call (safety)
  publicBaseUrl?: string;      // arbeidsplassen public site (for the page fallback)
  publicPageFallback?: boolean; // if the feed ad has no text, read the public page
}

// Pull the ad body out of a Next.js page's embedded __NEXT_DATA__ JSON.
function findDescription(data: unknown): string {
  const keys = new Set(['description', 'adtext', 'freetext']);
  let longest = '';
  const visit = (v: unknown, key?: string): string | null => {
    if (typeof v === 'string') {
      if (key && keys.has(key.toLowerCase()) && v.length > 40) return v;
      if (v.length > longest.length) longest = v;
      return null;
    }
    if (Array.isArray(v)) {
      for (const x of v) { const hit = visit(x); if (hit) return hit; }
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) { const hit = visit(x, k); if (hit) return hit; }
    }
    return null;
  };
  // Prefer a real "description" field; else fall back to the longest string (the ad body).
  return visit(data) ?? (longest.length > 200 ? longest : '');
}

// The feed list only carries a short summary; the real requirements live in the
// full ad's description. Strip its HTML down to plain text for skill matching.
function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The private feed entry carries the ad under `ad_content` (the public test
// token returned `json`, which is what the old code read). `ad_content` may be
// a JSON string or an already-parsed object, so handle both.
function parseAdContent(full: any): any {
  const raw = full?.ad_content ?? full?.json;
  if (raw == null) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return typeof raw === 'object' ? raw : {};
}

function textFromObject(obj: any): string {
  if (obj && typeof obj.description === 'string' && obj.description) return stripHtml(obj.description);
  const d = findDescription(obj);
  return d ? stripHtml(d) : '';
}

// Pull the plain-text ad body out of a full feed entry, whatever its shape.
function extractAdText(full: any): string {
  const raw = full?.ad_content ?? full?.json;
  if (raw == null) return '';
  if (typeof raw === 'string') {
    try { return textFromObject(JSON.parse(raw)); } catch { return stripHtml(raw); }
  }
  if (typeof raw === 'object') return textFromObject(raw);
  return '';
}

/**
 * Pulls recent vacancies from NAV's public job-vacancy feed (pam-stilling-feed).
 * The feed is a paginated change-feed, so we start near the present with
 * If-Modified-Since and page forward, collecting ACTIVE ads. Finn.no ads are not
 * in this feed.
 */
export class NavFeedSource implements JobSource {
  readonly name = 'nav';
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly explicitToken?: string;
  private readonly lookbackDays: number;
  private readonly maxPages: number;
  private readonly maxFetches: number;
  private readonly publicBaseUrl: string;
  private readonly publicPageFallback: boolean;
  private cachedToken?: string;

  constructor(opts: NavOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'https://pam-stilling-feed.nav.no';
    this.fetchFn = opts.fetchFn ?? fetch;
    this.explicitToken = opts.token;
    this.lookbackDays = opts.lookbackDays ?? 1;
    this.maxPages = opts.maxPages ?? 50;
    this.maxFetches = opts.maxFetches ?? 400;
    this.publicBaseUrl = opts.publicBaseUrl ?? 'https://arbeidsplassen.nav.no';
    this.publicPageFallback = opts.publicPageFallback ?? true;
  }

  // Read the ad body from the public arbeidsplassen page (no token needed).
  // Used when the feed token returns only metadata (the public test token does).
  async fetchPublicAdText(uuid: string): Promise<string> {
    try {
      const res = await this.fetchFn(`${this.publicBaseUrl}/stillinger/stilling/${uuid}`, {
        headers: { Accept: 'text/html' },
      });
      if (!res.ok) return '';
      const html = await res.text();
      const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (m) {
        try { const desc = findDescription(JSON.parse(m[1])); if (desc) return stripHtml(desc); } catch { /* ignore */ }
      }
      return '';
    } catch {
      return '';
    }
  }

  private async token(): Promise<string> {
    if (this.explicitToken) return this.explicitToken;
    if (this.cachedToken) return this.cachedToken;
    const res = await this.fetchFn(`${this.baseUrl}/api/publicToken`, { headers: { Accept: 'text/plain' } });
    if (!res.ok) throw new Error(`Could not get NAV public token (${res.status})`);
    const body = (await res.text()).trim();
    // The endpoint wraps the token in a label, e.g. "Current public token ...: eyJ...".
    // Pull out the JWT itself so it's a valid Authorization header value.
    const jwt = body.match(/eyJ[A-Za-z0-9._-]+/);
    this.cachedToken = jwt ? jwt[0] : body;
    return this.cachedToken;
  }

  async fetchRecent(limit: number, opts: { query?: string; location?: string; category?: string } = {}): Promise<JobAd[]> {
    const token = await this.token();
    // Comma-separated keywords: keep an ad if its title matches ANY of them.
    const terms = (opts.query ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const locTerms = (opts.location ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const catTerms = (opts.category ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const ads: JobAd[] = [];
    const seen = new Set<string>();
    let fetches = 0;

    let path = '/api/v1/feed';
    let headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'If-Modified-Since': new Date(Date.now() - this.lookbackDays * 86_400_000).toUTCString(),
    };

    for (let page = 0; page < this.maxPages && ads.length < limit; page++) {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, { headers });
      if (res.status === 304) break;
      if (!res.ok) throw new Error(`NAV feed request failed (${res.status})`);
      const data = (await res.json()) as any;

      for (const item of data.items ?? []) {
        if (ads.length >= limit || fetches >= this.maxFetches) break;
        const fe = item._feed_entry ?? {};
        if (fe.status && fe.status !== 'ACTIVE') continue; // skip entries already marked inactive
        const uuid: string = fe.uuid ?? item.id;
        if (seen.has(uuid) || !item.url) continue;
        const listTitle: string = item.title ?? fe.title ?? '';
        // Filter on the title only. Matching the body floods with irrelevant ads
        // because Norwegian ad bodies are full of "utvikle/utvikling/…utvikler".
        if (terms.length && !terms.some((t) => listTitle.toLowerCase().includes(t))) continue;

        // The real text + current status only exist in the full ad; fetch it.
        fetches++;
        let full: any;
        try { full = await this.fetchAd(item.url, token); } catch { continue; }
        if (full?.status && full.status !== 'ACTIVE') continue; // deactivated since the feed event
        const content = parseAdContent(full);
        let text = extractAdText(full);
        // Safety net: if the entry carried no body, read the public ad page.
        if (!text && this.publicPageFallback) text = await this.fetchPublicAdText(uuid);
        if (!text) continue; // no usable content anywhere

        // Location comes from the ad's workLocations[] (city / municipal / county).
        const locs: any[] = Array.isArray(content.workLocations) ? content.workLocations : [];
        if (locTerms.length) {
          const hay = locs.map((w) => [w.city, w.municipal, w.county, w.address].filter(Boolean).join(' ')).join(' ').toLowerCase();
          if (!locTerms.some((t) => hay.includes(t))) continue;
        }
        const location = [...new Set(locs.map((w) => w.city || w.municipal || w.county).filter(Boolean))].slice(0, 3).join(', ');

        // Occupation category: NAV classifies each ad (occupationCategories level1/level2
        // and categoryList names). This is the clean, title-independent role signal.
        const occ: any[] = Array.isArray(content.occupationCategories) ? content.occupationCategories : [];
        const cats: any[] = Array.isArray(content.categoryList) ? content.categoryList : [];
        const catNames = [...occ.flatMap((o) => [o.level1, o.level2]), ...cats.map((c) => c.name)].filter(Boolean);
        if (catTerms.length) {
          const hay = catNames.join(' ').toLowerCase();
          if (!catTerms.some((t) => hay.includes(t))) continue;
        }
        const category = [...new Set(catNames.map(String))].slice(0, 2).join(' / ');

        // Deadline and work type (full/part-time, permanent/temporary).
        const deadline = content.applicationDue ? String(content.applicationDue) : '';
        const workType = [content.extent, content.engagementtype].filter(Boolean).join(', ');

        seen.add(uuid);
        ads.push({
          id: uuid,
          source: 'nav',
          company: content.employer?.name ?? content.businessName ?? fe.businessName ?? '',
          title: content.title ?? listTitle,
          location,
          category,
          deadline,
          workType,
          url: `https://arbeidsplassen.nav.no/stillinger/stilling/${uuid}`,
          text,
          published: content.published ?? item.date_modified,
        });
      }

      if (!data.next_url || fetches >= this.maxFetches) break;
      path = data.next_url;
      headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    }

    return ads;
  }

  /**
   * Diagnostic: for the first N title-matching feed entries, report the list status,
   * the full ad's real status, and whether the full ad actually carries a
   * description — so we can see whether (active) ads return content with this token.
   */
  async debugSamples(query?: string, want = 6): Promise<any> {
    const token = await this.token();
    const tokenMode = this.explicitToken ? 'explicit (private from .env)' : 'public (auto-fetched)';
    const tokenLen = token.length;
    const terms = (query ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const samples: any[] = [];
    let activeFound = 0;
    let checked = 0;

    let path = '/api/v1/feed';
    let headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'If-Modified-Since': new Date(Date.now() - this.lookbackDays * 86_400_000).toUTCString(),
    };

    for (let page = 0; page < this.maxPages && activeFound < want && checked < 120; page++) {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, { headers });
      if (res.status === 304) break;
      if (!res.ok) throw new Error(`NAV feed request failed (${res.status})`);
      const data = (await res.json()) as any;

      for (const it of data.items ?? []) {
        if (activeFound >= want || checked >= 120) break;
        const fe = it._feed_entry ?? {};
        if (terms.length && !terms.some((t) => String(it.title ?? '').toLowerCase().includes(t))) continue;
        if (!it.url) continue;
        checked++;
        try {
          const full = await this.fetchAd(it.url, token);
          const text = extractAdText(full);
          const row = {
            uuid: fe.uuid ?? it.id,
            title: it.title,
            listStatus: fe.status,
            fullStatus: full?.status,
            hasDescription: !!text,
            descriptionPreview: text ? text.slice(0, 160) : null,
            fullKeys: Object.keys(full ?? {}),
            adContentType: typeof full?.ad_content,
            adContentPreview:
              typeof full?.ad_content === 'string'
                ? full.ad_content.slice(0, 200)
                : full?.ad_content
                  ? JSON.stringify(full.ad_content).slice(0, 200)
                  : null,
          };
          // Also probe the public page so we can see if the fallback yields text.
          if (!row.hasDescription && full?.status === 'ACTIVE') {
            const pub = await this.fetchPublicAdText(fe.uuid ?? it.id);
            (row as any).publicPageTextLen = pub.length;
            (row as any).publicPagePreview = pub.slice(0, 160) || null;
          }
          if (full?.status === 'ACTIVE') { samples.push(row); activeFound++; }
          else if (samples.filter((s) => s.fullStatus !== 'ACTIVE').length < 2) samples.push(row); // keep a little context
        } catch (e) { samples.push({ title: it.title, fetchError: String(e) }); }
      }

      if (!data.next_url) break;
      path = data.next_url;
      headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    }

    return { tokenMode, tokenLen, lookbackDays: this.lookbackDays, checked, activeFound, samples };
  }

  private async fetchAd(relUrl: string, token: string): Promise<any> {
    const res = await this.fetchFn(`${this.baseUrl}${relUrl}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`NAV ad request failed (${res.status})`);
    return res.json();
  }
}
