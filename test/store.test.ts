import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'jm-'));
const store = await import('../src/store.js');

let passed = 0;
const test = (name: string, fn: () => void) => { try { fn(); passed++; console.log('ok  -', name); } catch (e) { console.log('FAIL-', name); throw e; } };

store.initStore();

test('seeds skills and profile from defaults', () => {
  assert.ok(store.getSkills().length > 0);
  assert.ok(store.getProfile().skillIds.length > 0);
});

test('adds a new skill (lowercased aliases)', () => {
  store.addSkill({ id: 'rust', label: 'Rust', aliases: ['Rust', 'Rust-Lang'] });
  const s = store.getSkills().find((x) => x.id === 'rust');
  assert.ok(s);
  assert.deepStrictEqual(s!.aliases, ['rust', 'rust-lang']);
});

test('rejects a duplicate id', () => {
  assert.throws(() => store.addSkill({ id: 'rust', label: 'Rust2', aliases: ['x'] }));
});

test('rejects a skill with no aliases', () => {
  assert.throws(() => store.addSkill({ id: 'bad', label: 'Bad', aliases: [] }));
});

test('updateSkill changes label and aliases', () => {
  store.updateSkill('rust', { label: 'Rust lang', aliases: ['rust'] });
  const s = store.getSkills().find((x) => x.id === 'rust')!;
  assert.strictEqual(s.label, 'Rust lang');
  assert.deepStrictEqual(s.aliases, ['rust']);
});

test('deleteSkill removes it and cleans the profile', () => {
  store.setProfile({ skillIds: ['rust', 'node'] });
  store.deleteSkill('rust');
  assert.ok(!store.getSkills().some((x) => x.id === 'rust'));
  assert.ok(!store.getProfile().skillIds.includes('rust'));
});

console.log(`\n${passed} tests passed`);
