import assert from 'node:assert';
import { NavFeedSource } from '../src/sources/nav.js';
import { dedupe } from '../src/sources/dedupe.js';
import type { JobAd } from '../src/core/types.js';

let passed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => tests.push([name, fn]);

// Mock the NAV endpoints: public token + one feed page.
function mockFetch(feed: unknown) {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.endsWith('/api/publicToken')) return new Response('test-token', { status: 200 });
    if (url.includes('/api/v1/feed')) return new Response(JSON.stringify(feed), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const page = {
  items: [
    { id: 'e1', title: 'Fullstack Developer', content_text: 'We need C# and Node.js.', date_modified: '2026-12-01',
      _feed_entry: { uuid: 'uuid-1', status: 'ACTIVE', businessName: 'Acme AS' } },
    { id: 'e2', title: 'Old Job', content_text: 'React.',
      _feed_entry: { uuid: 'uuid-2', status: 'INACTIVE', businessName: 'Gone AS' } },
  ],
  next_url: null, next_id: null,
};

test('fetches active ads and maps fields', async () => {
  const src = new NavFeedSource({ fetchFn: mockFetch(page) });
  const ads = await src.fetchRecent(50);
  assert.strictEqual(ads.length, 1);
  assert.strictEqual(ads[0].company, 'Acme AS');
  assert.strictEqual(ads[0].title, 'Fullstack Developer');
  assert.ok(ads[0].url.includes('uuid-1'));
  assert.ok(ads[0].text.includes('C#'));
  assert.strictEqual(ads[0].source, 'nav');
});

test('skips inactive ads', async () => {
  const src = new NavFeedSource({ fetchFn: mockFetch(page) });
  const ads = await src.fetchRecent(50);
  assert.ok(!ads.some((a) => a.id === 'uuid-2'));
});

test('applies the query filter', async () => {
  const src = new NavFeedSource({ fetchFn: mockFetch(page) });
  assert.strictEqual((await src.fetchRecent(50, { query: 'fullstack' })).length, 1);
  assert.strictEqual((await src.fetchRecent(50, { query: 'nurse' })).length, 0);
});

test('respects the limit', async () => {
  const many = { items: [1, 2, 3].map((n) => ({
    id: `e${n}`, title: `Job ${n}`, content_text: 'C#',
    _feed_entry: { uuid: `u${n}`, status: 'ACTIVE', businessName: `Co ${n}` },
  })), next_url: null };
  const src = new NavFeedSource({ fetchFn: mockFetch(many) });
  assert.strictEqual((await src.fetchRecent(2)).length, 2);
});

test('uses an explicit token without calling publicToken', async () => {
  let tokenCalled = false;
  const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.endsWith('/api/publicToken')) { tokenCalled = true; return new Response('x'); }
    return new Response(JSON.stringify(page), { status: 200 });
  }) as typeof fetch;
  await new NavFeedSource({ fetchFn, token: 'mine' }).fetchRecent(50);
  assert.strictEqual(tokenCalled, false);
});

test('extracts the JWT from the labelled public-token response', async () => {
  let authHeader = '';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.payload.sig';
  const fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/publicToken')) {
      return new Response(`Current public token for Nav Job Vacancy Feed:\n\n${jwt}`, { status: 200 });
    }
    authHeader = String((init?.headers as Record<string, string>)?.Authorization ?? '');
    return new Response(JSON.stringify(page), { status: 200 });
  }) as typeof fetch;
  await new NavFeedSource({ fetchFn }).fetchRecent(50);
  assert.strictEqual(authHeader, `Bearer ${jwt}`);
});

test('fetches the full ad description and strips HTML', async () => {
  const feed = {
    items: [{ id: 'e1', title: 'Fullstack Developer', content_text: 'short summary', url: '/api/v1/feedentry/e1',
      _feed_entry: { uuid: 'uuid-1', status: 'ACTIVE', businessName: 'Summary Co' } }],
    next_url: null,
  };
  const fullAd = { json: { description: '<p>We use <b>C#</b>, Node.js and React daily.</p>', employer: { name: 'Full Co AS' }, published: '2026-12-01' } };
  const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.endsWith('/api/publicToken')) return new Response('eyJa.b.c', { status: 200 });
    if (url.includes('/feedentry/')) return new Response(JSON.stringify(fullAd), { status: 200 });
    return new Response(JSON.stringify(feed), { status: 200 });
  }) as typeof fetch;

  const ads = await new NavFeedSource({ fetchFn }).fetchRecent(50);
  assert.strictEqual(ads.length, 1);
  assert.ok(ads[0].text.includes('C#') && ads[0].text.includes('React'));
  assert.ok(!ads[0].text.includes('<'));        // HTML stripped
  assert.strictEqual(ads[0].company, 'Full Co AS'); // employer from full ad
});

test('dedupe removes the same vacancy from two sources', () => {
  const ads: JobAd[] = [
    { id: '1', source: 'nav', company: 'Acme AS', title: 'Fullstack Developer', url: 'a', text: '' },
    { id: '2', source: 'finn', company: 'Acme AS', title: 'Fullstack  Developer', url: 'b', text: '' },
    { id: '3', source: 'nav', company: 'Other', title: 'Backend', url: 'c', text: '' },
  ];
  assert.strictEqual(dedupe(ads).length, 2);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('ok  -', name); }
    catch (e) { console.log('FAIL-', name); throw e; }
  }
  console.log(`\n${passed} tests passed`);
})();
