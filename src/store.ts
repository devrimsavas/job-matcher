import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Profile, SkillDef, SavedJob, SavedSearch, Settings } from './core/types.js';
import { SKILLS } from './core/skills.js';
import { defaultProfile } from './core/profile.js';

// Persistent store for the skill dictionary and the user's profile. Seeded from
// the defaults on first run, then editable at runtime and saved to disk, so the
// dictionary grows over time instead of being hard-coded.

const dir = process.env.DATA_DIR ?? './data';
const skillsPath = join(dir, 'skills.json');
const profilePath = join(dir, 'profile.json');
const savedPath = join(dir, 'saved.json');
const searchesPath = join(dir, 'searches.json');
const settingsPath = join(dir, 'settings.json');

let skills: SkillDef[] = [];
let profile: Profile = { ...defaultProfile };
let saved: SavedJob[] = [];
let searches: SavedSearch[] = [];
let settings: Settings = { notifyEmail: '', minScore: 50 };

function load<T>(path: string, fallback: T): T {
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch { /* fall through to fallback */ }
  return fallback;
}

export function initStore(): void {
  mkdirSync(dir, { recursive: true });
  skills = load<SkillDef[]>(skillsPath, SKILLS.map((s) => ({ ...s })));
  profile = load<Profile>(profilePath, { ...defaultProfile });
  saved = load<SavedJob[]>(savedPath, []);
  searches = load<SavedSearch[]>(searchesPath, []);
  settings = load<Settings>(settingsPath, { notifyEmail: '', minScore: 50 });
  saveSkills();
  saveProfile();
  saveSaved();
  saveSearches();
  saveSettings();
}

function saveSettings(): void { writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); }

function saveSkills(): void { writeFileSync(skillsPath, JSON.stringify(skills, null, 2)); }
function saveProfile(): void { writeFileSync(profilePath, JSON.stringify(profile, null, 2)); }
function saveSaved(): void { writeFileSync(savedPath, JSON.stringify(saved, null, 2)); }
function saveSearches(): void { writeFileSync(searchesPath, JSON.stringify(searches, null, 2)); }

export const getSkills = (): SkillDef[] => skills;
export const getProfile = (): Profile => profile;

export function addSkill(def: SkillDef): SkillDef {
  if (!def.id || !def.label || !Array.isArray(def.aliases) || def.aliases.length === 0)
    throw new Error('skill needs id, label and at least one alias');
  if (skills.some((s) => s.id === def.id)) throw new Error(`skill id "${def.id}" already exists`);
  const clean: SkillDef = {
    id: def.id, label: def.label,
    aliases: def.aliases.map((a) => a.toLowerCase()),
    group: def.group,
  };
  skills.push(clean);
  saveSkills();
  return clean;
}

export function updateSkill(id: string, patch: Partial<SkillDef>): SkillDef {
  const s = skills.find((x) => x.id === id);
  if (!s) throw new Error(`skill "${id}" not found`);
  if (patch.label) s.label = patch.label;
  if (patch.group !== undefined) s.group = patch.group;
  if (Array.isArray(patch.aliases) && patch.aliases.length) s.aliases = patch.aliases.map((a) => a.toLowerCase());
  saveSkills();
  return s;
}

export function deleteSkill(id: string): void {
  const before = skills.length;
  skills = skills.filter((s) => s.id !== id);
  if (skills.length === before) throw new Error(`skill "${id}" not found`);
  profile.skillIds = profile.skillIds.filter((sid) => sid !== id); // keep profile consistent
  saveSkills();
  saveProfile();
}

export function setProfile(p: Partial<Profile>): Profile {
  if (!Array.isArray(p.skillIds)) throw new Error('skillIds must be an array');
  profile = { name: typeof p.name === 'string' ? p.name : profile.name, skillIds: p.skillIds };
  saveProfile();
  return profile;
}

// --- shortlist (saved jobs) ---
export const getSaved = (): SavedJob[] => saved;

export function addSaved(job: Partial<SavedJob>): SavedJob {
  if (!job || !job.id) throw new Error('saved job needs an id');
  const clean: SavedJob = {
    id: String(job.id),
    company: job.company, title: job.title, url: job.url,
    location: job.location, category: job.category,
    deadline: job.deadline, workType: job.workType,
    score: typeof job.score === 'number' ? job.score : undefined,
    missing: Array.isArray(job.missing) ? job.missing.map(String) : undefined,
    matched: Array.isArray(job.matched) ? job.matched.map(String) : undefined,
    savedAt: new Date().toISOString(),
  };
  saved = [clean, ...saved.filter((s) => s.id !== clean.id)]; // dedupe, newest first
  saveSaved();
  return clean;
}

export function removeSaved(id: string): void {
  const before = saved.length;
  saved = saved.filter((s) => s.id !== id);
  if (saved.length === before) throw new Error(`saved job "${id}" not found`);
  saveSaved();
}

// --- saved searches ---
export const getSearches = (): SavedSearch[] => searches;

export function addSearch(s: Partial<SavedSearch>): SavedSearch {
  const clean: SavedSearch = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: s.name || s.query || 'Søk',
    query: s.query, location: s.location, category: s.category,
    days: typeof s.days === 'number' ? s.days : undefined,
    provider: s.provider,
    createdAt: new Date().toISOString(),
  };
  searches = [clean, ...searches];
  saveSearches();
  return clean;
}

export function removeSearch(id: string): void {
  const before = searches.length;
  searches = searches.filter((s) => s.id !== id);
  if (searches.length === before) throw new Error(`search "${id}" not found`);
  saveSearches();
}

export function updateSearch(id: string, patch: Partial<SavedSearch>): SavedSearch {
  const i = searches.findIndex((s) => s.id === id);
  if (i < 0) throw new Error(`search "${id}" not found`);
  searches[i] = { ...searches[i], ...patch, id: searches[i].id };
  saveSearches();
  return searches[i];
}

// --- settings ---
export const getSettings = (): Settings => settings;

export function setSettings(p: Partial<Settings>): Settings {
  if (typeof p.notifyEmail === 'string') settings.notifyEmail = p.notifyEmail.trim();
  if (typeof p.minScore === 'number') settings.minScore = p.minScore;
  saveSettings();
  return settings;
}
