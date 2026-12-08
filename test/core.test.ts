import assert from 'node:assert';
import { RuleBasedExtractor } from '../src/core/extractor.js';
import { match } from '../src/core/matcher.js';
import { extractExperience } from '../src/core/experience.js';
import type { DetectedSkill, Profile } from '../src/core/types.js';

const extractor = new RuleBasedExtractor();
let passed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => tests.push([name, fn]);

const ids = (d: DetectedSkill[]) => d.map((x) => x.id).sort();

test('detects core skills from an ad', async () => {
  const d = await extractor.extract('We need a developer with C#, Node.js and React experience.');
  assert.deepStrictEqual(ids(d), ['csharp', 'node', 'react']);
});

test('resolves aliases (.NET, TS, Angular)', async () => {
  const d = await extractor.extract('Stack: .NET backend, TS, Angular frontend.');
  const got = ids(d);
  assert.ok(got.includes('csharp'));
  assert.ok(got.includes('typescript'));
  assert.ok(got.includes('angular'));
});

test('does not match a skill inside an unrelated word', async () => {
  const d = await extractor.extract('We play classic music and value teamwork.');
  assert.ok(!ids(d).includes('csharp'));
});

test('counts each skill once even with several aliases present', async () => {
  const d = await extractor.extract('C# and .NET and dotnet all over the place.');
  assert.strictEqual(d.filter((x) => x.id === 'csharp').length, 1);
});

test('detects Redis and SQL variants', async () => {
  const d = await extractor.extract('Experience with PostgreSQL and Redis is required.');
  const got = ids(d);
  assert.ok(got.includes('sql'));
  assert.ok(got.includes('redis'));
});

const profile: Profile = { name: 'Me', skillIds: ['csharp', 'node', 'typescript', 'react'] };

test('score is the share of required skills the user has', async () => {
  const d = await extractor.extract('Required: C#, Node.js, Python.'); // 3 detected, user has 2
  const r = match(d, profile);
  assert.strictEqual(r.detected.length, 3);
  assert.strictEqual(r.matched.length, 2);
  assert.strictEqual(r.missing.length, 1);
  assert.strictEqual(r.score, 67);
});

test('full match scores 100', async () => {
  const d = await extractor.extract('We use C# and React.');
  assert.strictEqual(match(d, profile).score, 100);
});

test('no detected skills scores 0', () => {
  assert.strictEqual(match([], profile).score, 0);
});

test('missing lists the skills the user lacks', async () => {
  const d = await extractor.extract('Must know Kotlin and Node.js.');
  const r = match(d, profile);
  assert.deepStrictEqual(r.missing.map((x) => x.id), ['kotlin']);
});

test('experience: single Norwegian year count', () => {
  assert.strictEqual(extractExperience('Vi søker en utvikler med 3 års erfaring.'), '3 år');
  assert.strictEqual(extractExperience('Minst 5 år relevant erfaring kreves.'), 'min. 5 år');
});

test('experience: ranges and modifiers', () => {
  assert.strictEqual(extractExperience('3-5 års erfaring med backend.'), '3–5 år');
  assert.strictEqual(extractExperience('Du har 3+ års erfaring.'), '3+ år');
  assert.strictEqual(extractExperience('We need 2 to 4 years of experience.'), '2–4 år');
});

test('experience: returns null when not stated or unrelated numbers', () => {
  assert.strictEqual(extractExperience('Stillingen er 37,5 timer per uke. Bedriften ble stiftet i 2015.'), null);
  assert.strictEqual(extractExperience('Vi ønsker en motivert kollega.'), null);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('ok  -', name); }
    catch (e) { console.log('FAIL-', name); throw e; }
  }
  console.log(`\n${passed} tests passed`);
})();
