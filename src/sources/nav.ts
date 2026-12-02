import type { JobAd, JobSource } from '../core/types.js';

type FetchFn = typeof fetch;

interface NavOptions {
  token?: string;        // private token; if absent, a public test token is fetched
  baseUrl?: string;
  fetchFn?: FetchFn;
  lookbackDays?: number; // how far back to start in the change-feed
  maxPages?: number;
  fetchFullText?: boolean; // fetch each ad's full description for accurate scoring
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
  private readonly fetchFullText: boolean;
  private cachedToken?: string;

  constructor(opts: NavOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'https://pam-stilling-feed.nav.no';
    this.fetchFn = opts.fetchFn ?? fetch;
    this.explicitToken = opts.token;
    this.lookbackDays = opts.lookbackDays ?? 3;
    this.maxPages = opts.maxPages ?? 50;
    this.fetchFullText = opts.fetchFullText ?? true;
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

    // 1) page the feed and collect candidate entries (cheap: title + summary only)
    const candidates: Array<{ uuid: string; title: string; company: string; summary: string; url?: string; modified?: string }> = [];
    let path = '/api/v1/feed';
    let headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'If-Modified-Since': new Date(Date.now() - this.lookbackDays * 86_400_000).toUTCString(),
    };

    for (let page = 0; page < this.maxPages && candidates.length < limit; page++) {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, { headers });
      if (res.status === 304) break;
      if (!res.ok) throw new Error(`NAV feed request failed (${res.status})`);
      const data = (await res.json()) as any;

      for (const item of data.items ?? []) {
        const fe = item._feed_entry ?? {};
        if (fe.status && fe.status !== 'ACTIVE') continue;
        const title: string = item.title ?? fe.title ?? '';
        const summary: string = item.content_text || title;
        if (q && !`${title} ${summary}`.toLowerCase().includes(q)) continue;
        candidates.push({
          uuid: fe.uuid ?? item.id,
          title,
          company: fe.businessName ?? '',
          summary,
          url: item.url,
          modified: item.date_modified,
        });
        if (candidates.length >= limit) break;
      }

      if (!data.next_url) break;
      path = data.next_url;
      headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    }

    // 2) for each candidate, pull the full ad text so scoring sees the real requirements
    const ads: JobAd[] = [];
    for (const c of candidates) {
      let text = c.summary;
      let company = c.company;
      let published = c.modified;
      if (this.fetchFullText && c.url) {
        try {
          const full = await this.fetchAd(c.url, token);
          const j = full?.json ?? {};
          if (j.description) text = stripHtml(String(j.description));
          if (j.employer?.name) company = j.employer.name;
          if (j.published) published = j.published;
        } catch { /* keep the summary if the full ad can't be fetched */ }
      }
      ads.push({
        id: c.uuid,
        source: 'nav',
        company,
        title: c.title,
        url: `https://arbeidsplassen.nav.no/stillinger/stilling/${c.uuid}`,
        text,
        published,
      });
    }
    return ads;
  }

  /** Diagnostic: return the raw first (matching) feed item and its raw full ad. */
  async rawSample(query?: string): Promise<{ feedItem: any; fullAd: any }> {
    const token = await this.token();
    const res = await this.fetchFn(`${this.baseUrl}/api/v1/feed`, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'If-Modified-Since': new Date(Date.now() - this.lookbackDays * 86_400_000).toUTCString(),
      },
    });
    if (!res.ok) throw new Error(`NAV feed request failed (${res.status})`);
    const data = (await res.json()) as any;
    const q = query?.toLowerCase();
    const items: any[] = data.items ?? [];
    const item =
      items.find((it) => {
        const fe = it._feed_entry ?? {};
        const t = `${it.title ?? ''} ${it.content_text ?? ''}`.toLowerCase();
        return (!fe.status || fe.status === 'ACTIVE') && (!q || t.includes(q));
      }) ?? items[0] ?? null;

    let fullAd: any = null;
    if (item?.url) {
      try { fullAd = await this.fetchAd(item.url, token); }
      catch (e) { fullAd = { error: String(e) }; }
    }
    return { feedItem: item, fullAd };
  }

  private async fetchAd(relUrl: string, token: string): Promise<any> {
    const res = await this.fetchFn(`${this.baseUrl}${relUrl}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`NAV ad request failed (${res.status})`);
    return res.json();
  }
}
