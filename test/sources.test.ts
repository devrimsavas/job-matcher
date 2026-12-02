import assert from 'node:assert';
import { NavFeedSource } from '../src/sources/nav.js';
import { dedupe } from '../src/sources/dedupe.js';
import type { JobAd } from '../src/core/types.js';

let passed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => tests.push([name, fn]);

type Dict = Record<string, any>;

// Mock NAV: public token, a feed page, and per-id full ads (keyed by uuid).
function mock(feed: unknown, fullAds: Dict, onReq?: (url: string, init?: RequestInit) => void) {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    onReq?.(url, init);
    if (url.endsWith('/api/publicToken')) {
      return new Response('Current public token for Nav Job Vacancy Feed:\n\neyJ.a.b', { status: 200 });
    }
    const m = url.match(/\/feedentry\/([^/?]+)/);
    if (m) {
      const ad = fullAds[m[1]];
      return new Response(JSON.stringify(ad ?? {}), { status: ad ? 200 : 404 });
    }
    if (url.includes('/api/v1/feed')) return new Response(JSON.stringify(feed), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function entry(uuid: string, title: string, listStatus = 'ACTIVE', business = 'Co') {
  return {
    id: uuid, title, content_text: 'Stillingsannonse', url: `/api/v1/feedentry/${uuid}`,
    date_modified: '2026-12-01', _feed_entry: { uuid, status: listStatus, businessName: business },
  };
}

const feed = {
  items: [
    entry('uuid-1', 'Fullstack Developer', 'ACTIVE', 'Acme AS'),
    entry('uuid-2', 'Old Dev Job', 'ACTIVE', 'Gone AS'), // list says ACTIVE, full ad says INACTIVE
  ],
  next_url: null,
};
const fullAds: Dict = {
  'uuid-1': { uuid: 'uuid-1', status: 'ACTIVE', json: { title: 'Fullstack Developer', description: '<p>We need <b>C#</b> and Node.js.</p>', employer: { name: 'Acme AS' }, published: '2026-12-01' } },
  'uuid-2': { uuid: 'uuid-2', status: 'INACTIVE' },
};

test('fetches active ads with their full text', async () => {
  const ads = await new NavFeedSource({ fetchFn: mock(feed, fullAds) }).fetchRecent(50);
  assert.strictEqual(ads.length, 1);
  assert.strictEqual(ads[0].id, 'uuid-1');
  assert.ok(ads[0].text.includes('C#') && ads[0].text.includes('Node.js'));
  assert.ok(!ads[0].text.includes('<'));
  assert.strictEqual(ads[0].company, 'Acme AS');
  assert.ok(ads[0].url.includes('uuid-1'));
});

test('skips ads that are inactive in the full ad (stale list status)', async () => {
  const ads = await new NavFeedSource({ fetchFn: mock(feed, fullAds) }).fetchRecent(50);
  assert.ok(!ads.some((a) => a.id === 'uuid-2'));
});

test('filters by the title query', async () => {
  const src = () => new NavFeedSource({ fetchFn: mock(feed, fullAds) });
  assert.strictEqual((await src().fetchRecent(50, { query: 'fullstack' })).length, 1);
  assert.strictEqual((await src().fetchRecent(50, { query: 'nurse' })).length, 0);
});

test('respects the limit', async () => {
  const many = { items: [1, 2, 3].map((n) => entry(`u${n}`, `Dev ${n}`)), next_url: null };
  const ads: Dict = {};
  for (const n of [1, 2, 3]) ads[`u${n}`] = { status: 'ACTIVE', json: { description: 'C#' } };
  const got = await new NavFeedSource({ fetchFn: mock(many, ads) }).fetchRecent(2);
  assert.strictEqual(got.length, 2);
});

test('dedupes a uuid that appears twice in the feed', async () => {
  const dup = { items: [entry('uuid-1', 'Fullstack Developer'), entry('uuid-1', 'Fullstack Developer')], next_url: null };
  const ads = await new NavFeedSource({ fetchFn: mock(dup, fullAds) }).fetchRecent(50);
  assert.strictEqual(ads.length, 1);
});

test('extracts the JWT from the labelled public-token response', async () => {
  let auth = '';
  const fetchFn = mock(feed, fullAds, (url, init) => {
    if (url.includes('/feedentry/')) auth = String((init?.headers as Dict)?.Authorization ?? '');
  });
  await new NavFeedSource({ fetchFn }).fetchRecent(50);
  assert.strictEqual(auth, 'Bearer eyJ.a.b');
});

test('uses an explicit token without calling publicToken', async () => {
  let tokenCalled = false;
  const fetchFn = mock(feed, fullAds, (url) => { if (url.endsWith('/api/publicToken')) tokenCalled = true; });
  await new NavFeedSource({ fetchFn, token: 'mine' }).fetchRecent(50);
  assert.strictEqual(tokenCalled, false);
});

test('dedupe removes the same vacancy from two sources', () => {
  const list: JobAd[] = [
    { id: '1', source: 'nav', company: 'Acme AS', title: 'Fullstack Developer', url: 'a', text: '' },
    { id: '2', source: 'finn', company: 'Acme AS', title: 'Fullstack  Developer', url: 'b', text: '' },
    { id: '3', source: 'nav', company: 'Other', title: 'Backend', url: 'c', text: '' },
  ];
  assert.strictEqual(dedupe(list).length, 2);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('ok  -', name); }
    catch (e) { console.log('FAIL-', name); throw e; }
  }
  console.log(`\n${passed} tests passed`);
})();
