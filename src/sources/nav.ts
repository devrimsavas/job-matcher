import type { JobAd, JobSource } from '../core/types.js';

type FetchFn = typeof fetch;

interface NavOptions {
  token?: string;        // private token; if absent, a public test token is fetched
  baseUrl?: string;
  fetchFn?: FetchFn;
  lookbackDays?: number; // how far back to start in the change-feed
  maxPages?: number;
  maxFetches?: number;   // cap on full-ad requests per call (safety)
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
  private cachedToken?: string;

  constructor(opts: NavOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'https://pam-stilling-feed.nav.no';
    this.fetchFn = opts.fetchFn ?? fetch;
    this.explicitToken = opts.token;
    this.lookbackDays = opts.lookbackDays ?? 1;
    this.maxPages = opts.maxPages ?? 50;
    this.maxFetches = opts.maxFetches ?? 400;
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

  async fetchRecent(limit: number, opts: { query?: string } = {}): Promise<JobAd[]> {
    const token = await this.token();
    const q = opts.query?.toLowerCase();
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
        // content_text is just a label ("Stillingsannonse"), so filter on the title.
        if (q && !listTitle.toLowerCase().includes(q)) continue;

        // The real text + current status only exist in the full ad; fetch it.
        fetches++;
        let full: any;
        try { full = await this.fetchAd(item.url, token); } catch { continue; }
        if (full?.status && full.status !== 'ACTIVE') continue; // deactivated since the feed event
        const j = full?.json ?? {};
        const text = j.description ? stripHtml(String(j.description)) : '';
        if (!text) continue; // masked / no usable content

        seen.add(uuid);
        ads.push({
          id: uuid,
          source: 'nav',
          company: j.employer?.name ?? fe.businessName ?? '',
          title: j.title ?? listTitle,
          url: `https://arbeidsplassen.nav.no/stillinger/stilling/${uuid}`,
          text,
          published: j.published ?? item.date_modified,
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
    const q = query?.toLowerCase();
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
        if (q && !String(it.title ?? '').toLowerCase().includes(q)) continue;
        if (!it.url) continue;
        checked++;
        try {
          const full = await this.fetchAd(it.url, token);
          const j = full?.json ?? {};
          const row = {
            uuid: fe.uuid ?? it.id,
            title: it.title,
            listStatus: fe.status,
            fullStatus: full?.status,
            hasDescription: !!j.description,
            descriptionPreview: j.description ? stripHtml(String(j.description)).slice(0, 160) : null,
          };
          if (full?.status === 'ACTIVE') { samples.push(row); activeFound++; }
          else if (samples.filter((s) => s.fullStatus !== 'ACTIVE').length < 2) samples.push(row); // keep a little context
        } catch (e) { samples.push({ title: it.title, fetchError: String(e) }); }
      }

      if (!data.next_url) break;
      path = data.next_url;
      headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    }

    return { lookbackDays: this.lookbackDays, checked, activeFound, samples };
  }

  private async fetchAd(relUrl: string, token: string): Promise<any> {
    const res = await this.fetchFn(`${this.baseUrl}${relUrl}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`NAV ad request failed (${res.status})`);
    return res.json();
  }
}
