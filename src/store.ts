import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Profile, SkillDef, SavedJob, SavedSearch, Settings } from './core/types.js';
import { SKILLS } from './core/skills.js';
import { defaultProfile } from './core/profile.js';
import { getDb, initDb, DEFAULT_USER_ID } from './db.js';

// Data store, backed by SQLite (see db.ts). Everything is scoped by user id so
// the same code serves one user today and many users once magic-link login lands.
// Until then callers omit the id and get the implicit DEFAULT_USER_ID, so the
// behaviour is identical to the old single-user JSON store.
//
// On first run the old data/*.json files (if present) are imported into the
// default user, so upgrading doesn't lose the existing skills/profile/saved data.

function dataDir(): string { return process.env.DATA_DIR ?? './data'; }

function loadJson<T>(name: string, fallback: T): T {
  try {
    const p = join(dataDir(), name);
    if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch { /* fall through */ }
  return fallback;
}

function userExists(id: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM users WHERE id = ?').get(id);
}

export function initStore(): void {
  initDb();
  if (!userExists(DEFAULT_USER_ID)) migrateLegacy();
}

// One-time import of the legacy JSON files into the default user.
function migrateLegacy(): void {
  const db = getDb();
  const now = new Date().toISOString();

  const legacySettings = loadJson<Settings>('settings.json', { notifyEmail: '', minScore: 50 });
  const email = (legacySettings.notifyEmail ?? '').trim();
  const minScore = typeof legacySettings.minScore === 'number' ? legacySettings.minScore : 50;
  db.prepare('INSERT INTO users (id, email, created_at, min_score) VALUES (?, ?, ?, ?)')
    .run(DEFAULT_USER_ID, email, now, minScore);

  const legacySkills = loadJson<SkillDef[]>('skills.json', SKILLS.map((s) => ({ ...s })));
  const insSkill = db.prepare('INSERT OR IGNORE INTO skills (user_id, id, label, aliases, grp) VALUES (?, ?, ?, ?, ?)');
  db.transaction((rows: SkillDef[]) => {
    for (const s of rows) {
      if (!s?.id || !s?.label) continue;
      insSkill.run(DEFAULT_USER_ID, s.id, s.label, JSON.stringify((s.aliases ?? []).map((a) => a.toLowerCase())), s.group ?? null);
    }
  })(legacySkills);

  const p = loadJson<Profile>('profile.json', { ...defaultProfile });
  db.prepare('INSERT INTO profile (user_id, name, skill_ids) VALUES (?, ?, ?)')
    .run(DEFAULT_USER_ID, p.name ?? '', JSON.stringify(Array.isArray(p.skillIds) ? p.skillIds : []));

  const insSaved = db.prepare('INSERT OR IGNORE INTO saved (user_id, id, data, saved_at) VALUES (?, ?, ?, ?)');
  db.transaction((rows: SavedJob[]) => {
    for (const j of rows) if (j?.id) insSaved.run(DEFAULT_USER_ID, String(j.id), JSON.stringify(j), j.savedAt ?? now);
  })(loadJson<SavedJob[]>('saved.json', []));

  const insSearch = db.prepare('INSERT OR IGNORE INTO searches (user_id, id, data, created_at) VALUES (?, ?, ?, ?)');
  db.transaction((rows: SavedSearch[]) => {
    for (const s of rows) if (s?.id) insSearch.run(DEFAULT_USER_ID, String(s.id), JSON.stringify(s), s.createdAt ?? now);
  })(loadJson<SavedSearch[]>('searches.json', []));
}

// --- skills ---
function rowToSkill(r: { id: string; label: string; aliases: string; grp: string | null }): SkillDef {
  return { id: r.id, label: r.label, aliases: JSON.parse(r.aliases) as string[], group: r.grp ?? undefined };
}

export function getSkills(userId: string = DEFAULT_USER_ID): SkillDef[] {
  const rows = getDb().prepare('SELECT id, label, aliases, grp FROM skills WHERE user_id = ?').all(userId) as any[];
  return rows.map(rowToSkill);
}

export function addSkill(def: SkillDef, userId: string = DEFAULT_USER_ID): SkillDef {
  if (!def.id || !def.label || !Array.isArray(def.aliases) || def.aliases.length === 0)
    throw new Error('skill needs id, label and at least one alias');
  const db = getDb();
  if (db.prepare('SELECT 1 FROM skills WHERE user_id = ? AND id = ?').get(userId, def.id))
    throw new Error(`skill id "${def.id}" already exists`);
  const clean: SkillDef = { id: def.id, label: def.label, aliases: def.aliases.map((a) => a.toLowerCase()), group: def.group };
  db.prepare('INSERT INTO skills (user_id, id, label, aliases, grp) VALUES (?, ?, ?, ?, ?)')
    .run(userId, clean.id, clean.label, JSON.stringify(clean.aliases), clean.group ?? null);
  return clean;
}

export function updateSkill(id: string, patch: Partial<SkillDef>, userId: string = DEFAULT_USER_ID): SkillDef {
  const db = getDb();
  const row = db.prepare('SELECT id, label, aliases, grp FROM skills WHERE user_id = ? AND id = ?').get(userId, id) as any;
  if (!row) throw new Error(`skill "${id}" not found`);
  const s = rowToSkill(row);
  if (patch.label) s.label = patch.label;
  if (patch.group !== undefined) s.group = patch.group;
  if (Array.isArray(patch.aliases) && patch.aliases.length) s.aliases = patch.aliases.map((a) => a.toLowerCase());
  db.prepare('UPDATE skills SET label = ?, aliases = ?, grp = ? WHERE user_id = ? AND id = ?')
    .run(s.label, JSON.stringify(s.aliases), s.group ?? null, userId, id);
  return s;
}

export function deleteSkill(id: string, userId: string = DEFAULT_USER_ID): void {
  const db = getDb();
  const res = db.prepare('DELETE FROM skills WHERE user_id = ? AND id = ?').run(userId, id);
  if (res.changes === 0) throw new Error(`skill "${id}" not found`);
  const prof = getProfile(userId); // keep profile consistent
  if (prof.skillIds.includes(id)) setProfile({ skillIds: prof.skillIds.filter((sid) => sid !== id) }, userId);
}

// --- profile ---
export function getProfile(userId: string = DEFAULT_USER_ID): Profile {
  const row = getDb().prepare('SELECT name, skill_ids FROM profile WHERE user_id = ?').get(userId) as any;
  if (!row) return { name: '', skillIds: [] };
  return { name: row.name ?? '', skillIds: JSON.parse(row.skill_ids) as string[] };
}

export function setProfile(p: Partial<Profile>, userId: string = DEFAULT_USER_ID): Profile {
  if (!Array.isArray(p.skillIds)) throw new Error('skillIds must be an array');
  const cur = getProfile(userId);
  const next: Profile = { name: typeof p.name === 'string' ? p.name : cur.name, skillIds: p.skillIds };
  getDb().prepare(
    `INSERT INTO profile (user_id, name, skill_ids) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, skill_ids = excluded.skill_ids`
  ).run(userId, next.name, JSON.stringify(next.skillIds));
  return next;
}

// --- shortlist (saved jobs) ---
export function getSaved(userId: string = DEFAULT_USER_ID): SavedJob[] {
  const rows = getDb().prepare('SELECT data FROM saved WHERE user_id = ? ORDER BY saved_at DESC').all(userId) as any[];
  return rows.map((r) => JSON.parse(r.data) as SavedJob);
}

export function addSaved(job: Partial<SavedJob>, userId: string = DEFAULT_USER_ID): SavedJob {
  if (!job || !job.id) throw new Error('saved job needs an id');
  const db = getDb();
  // Keep an existing applied status if this job is re-saved.
  const prev = db.prepare('SELECT data FROM saved WHERE user_id = ? AND id = ?').get(userId, String(job.id)) as any;
  const prevJob = prev ? (JSON.parse(prev.data) as SavedJob) : undefined;
  const clean: SavedJob = {
    id: String(job.id),
    company: job.company, title: job.title, url: job.url,
    location: job.location, category: job.category,
    deadline: job.deadline, workType: job.workType,
    score: typeof job.score === 'number' ? job.score : undefined,
    missing: Array.isArray(job.missing) ? job.missing.map(String) : undefined,
    matched: Array.isArray(job.matched) ? job.matched.map(String) : undefined,
    savedAt: prevJob?.savedAt ?? new Date().toISOString(),
    applied: prevJob?.applied,
    appliedAt: prevJob?.appliedAt,
  };
  db.prepare(
    `INSERT INTO saved (user_id, id, data, saved_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data, saved_at = excluded.saved_at`
  ).run(userId, clean.id, JSON.stringify(clean), clean.savedAt);
  return clean;
}

export function removeSaved(id: string, userId: string = DEFAULT_USER_ID): void {
  const res = getDb().prepare('DELETE FROM saved WHERE user_id = ? AND id = ?').run(userId, id);
  if (res.changes === 0) throw new Error(`saved job "${id}" not found`);
}

/** Mark a saved job as applied / not applied; stamps the date when applied. */
export function setApplied(id: string, applied: boolean, userId: string = DEFAULT_USER_ID): SavedJob {
  const db = getDb();
  const row = db.prepare('SELECT data FROM saved WHERE user_id = ? AND id = ?').get(userId, id) as any;
  if (!row) throw new Error(`saved job "${id}" not found`);
  const cur = JSON.parse(row.data) as SavedJob;
  const next: SavedJob = { ...cur, applied, appliedAt: applied ? new Date().toISOString() : undefined };
  db.prepare('UPDATE saved SET data = ? WHERE user_id = ? AND id = ?').run(JSON.stringify(next), userId, id);
  return next;
}

// --- saved searches ---
export function getSearches(userId: string = DEFAULT_USER_ID): SavedSearch[] {
  const rows = getDb().prepare('SELECT data FROM searches WHERE user_id = ? ORDER BY created_at DESC').all(userId) as any[];
  return rows.map((r) => JSON.parse(r.data) as SavedSearch);
}

export function addSearch(s: Partial<SavedSearch>, userId: string = DEFAULT_USER_ID): SavedSearch {
  const clean: SavedSearch = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: s.name || s.query || 'Søk',
    query: s.query, location: s.location, category: s.category,
    days: typeof s.days === 'number' ? s.days : undefined,
    provider: s.provider,
    createdAt: new Date().toISOString(),
  };
  getDb().prepare('INSERT INTO searches (user_id, id, data, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, clean.id, JSON.stringify(clean), clean.createdAt);
  return clean;
}

export function removeSearch(id: string, userId: string = DEFAULT_USER_ID): void {
  const res = getDb().prepare('DELETE FROM searches WHERE user_id = ? AND id = ?').run(userId, id);
  if (res.changes === 0) throw new Error(`search "${id}" not found`);
}

export function updateSearch(id: string, patch: Partial<SavedSearch>, userId: string = DEFAULT_USER_ID): SavedSearch {
  const db = getDb();
  const row = db.prepare('SELECT data FROM searches WHERE user_id = ? AND id = ?').get(userId, id) as any;
  if (!row) throw new Error(`search "${id}" not found`);
  const cur = JSON.parse(row.data) as SavedSearch;
  const next: SavedSearch = { ...cur, ...patch, id: cur.id, createdAt: cur.createdAt };
  db.prepare('UPDATE searches SET data = ? WHERE user_id = ? AND id = ?').run(JSON.stringify(next), userId, id);
  return next;
}

// --- settings (per user: notify email = account email, plus min score) ---
export function getSettings(userId: string = DEFAULT_USER_ID): Settings {
  const row = getDb().prepare('SELECT email, min_score FROM users WHERE id = ?').get(userId) as any;
  if (!row) return { notifyEmail: '', minScore: 50 };
  return { notifyEmail: row.email ?? '', minScore: row.min_score ?? 50 };
}

export function setSettings(p: Partial<Settings>, userId: string = DEFAULT_USER_ID): Settings {
  const db = getDb();
  if (typeof p.notifyEmail === 'string') db.prepare('UPDATE users SET email = ? WHERE id = ?').run(p.notifyEmail.trim(), userId);
  if (typeof p.minScore === 'number') db.prepare('UPDATE users SET min_score = ? WHERE id = ?').run(p.minScore, userId);
  return getSettings(userId);
}

// --- users, login tokens, sessions (magic-link auth) ---
export interface User { id: string; email: string; }

export function getUserByEmail(email: string): User | undefined {
  const r = getDb().prepare('SELECT id, email FROM users WHERE email = ?').get(email.trim().toLowerCase()) as any;
  return r ? { id: r.id, email: r.email } : undefined;
}

export function getUserById(id: string): User | undefined {
  const r = getDb().prepare('SELECT id, email FROM users WHERE id = ?').get(id) as any;
  return r ? { id: r.id, email: r.email } : undefined;
}

export function getAllUserIds(): string[] {
  return (getDb().prepare('SELECT id FROM users').all() as any[]).map((r) => r.id);
}

// Create a new user, seeded with the default skill dictionary and an empty
// profile so matching works for them from the first login.
export function createUser(email: string): User {
  const db = getDb();
  const e = email.trim().toLowerCase();
  const existing = getUserByEmail(e);
  if (existing) return existing;
  const id = randomBytes(9).toString('hex');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, created_at, min_score) VALUES (?, ?, ?, 50)').run(id, e, now);
  const ins = db.prepare('INSERT OR IGNORE INTO skills (user_id, id, label, aliases, grp) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const s of SKILLS) ins.run(id, s.id, s.label, JSON.stringify(s.aliases.map((a) => a.toLowerCase())), s.group ?? null);
  })();
  db.prepare('INSERT INTO profile (user_id, name, skill_ids) VALUES (?, ?, ?)').run(id, '', '[]');
  return { id, email: e };
}

// Remove a user and all their data (FK ON DELETE CASCADE). For GDPR delete-account.
export function deleteUser(userId: string): void {
  getDb().prepare('DELETE FROM users WHERE id = ?').run(userId);
}

const LOGIN_TOKEN_TTL_MS = 15 * 60 * 1000;      // magic link valid 15 min
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // session valid 30 days

export function createLoginToken(email: string): string {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + LOGIN_TOKEN_TTL_MS).toISOString();
  getDb().prepare('INSERT INTO login_tokens (token, email, expires_at, used) VALUES (?, ?, ?, 0)')
    .run(token, email.trim().toLowerCase(), expires);
  return token;
}

// Validate a token, mark it used (single-use), and return the email — or null if
// invalid, already used, or expired.
export function consumeLoginToken(token: string): string | null {
  const db = getDb();
  const r = db.prepare('SELECT email, expires_at, used FROM login_tokens WHERE token = ?').get(token) as any;
  if (!r || r.used || new Date(r.expires_at).getTime() < Date.now()) return null;
  db.prepare('UPDATE login_tokens SET used = 1 WHERE token = ?').run(token);
  return r.email as string;
}

export function createSession(userId: string): string {
  const id = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  getDb().prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(id, userId, expires);
  return id;
}

export function getSessionUser(sessionId: string): User | null {
  const r = getDb().prepare(
    `SELECT u.id AS id, u.email AS email, s.expires_at AS exp
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`
  ).get(sessionId) as any;
  if (!r || new Date(r.exp).getTime() < Date.now()) return null;
  return { id: r.id, email: r.email };
}

export function deleteSession(sessionId: string): void {
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

export function touchLastLogin(userId: string): void {
  getDb().prepare('UPDATE users SET last_login = ? WHERE id = ?').run(new Date().toISOString(), userId);
}

// Admin overview: one row per user with activity counts (no personal content).
export interface AdminUserRow { id: string; email: string; createdAt: string; lastLogin: string | null; searches: number; saved: number; }
export function getAdminUsers(): AdminUserRow[] {
  return getDb().prepare(
    `SELECT u.id AS id, u.email AS email, u.created_at AS createdAt, u.last_login AS lastLogin,
       (SELECT COUNT(*) FROM searches s WHERE s.user_id = u.id) AS searches,
       (SELECT COUNT(*) FROM saved sv WHERE sv.user_id = u.id) AS saved
     FROM users u ORDER BY u.created_at DESC`
  ).all() as AdminUserRow[];
}
