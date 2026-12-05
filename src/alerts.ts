// alerts.ts — the job-alert engine. For each saved search with alerts on, it
// fetches matching ads, scores them (rule-based, so no AI cost on a schedule),
// finds ones not seen before, and emails a digest. The first check for a search
// only establishes a baseline (no email), so the user isn't flooded on enabling.
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type { SavedSearch } from './core/types.js';
import { NavFeedSource } from './sources/nav.js';
import { RuleBasedExtractor } from './core/extractor.js';
import { match } from './core/matcher.js';
import { getProfile, getSkills, getSettings, getSearches, updateSearch } from './store.js';

function transport(): Transporter | null {
  if (!process.env.SMTP_HOST) return null;
  const port = Number(process.env.SMTP_PORT) || 587;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

type Hit = { id: string; score: number; title: string; company: string; url: string };

async function sendDigest(to: string, search: SavedSearch, hits: Hit[]): Promise<void> {
  const subject = `${hits.length} nye stillinger for «${search.name || search.query || 'søk'}»`;
  const text = hits.map((h) => `${h.score}%  ${h.title} — ${h.company}\n${h.url}`).join('\n\n');
  const t = transport();
  if (!t) {
    console.log(`[alerts] SMTP not configured — would email ${to}\n${subject}\n\n${text}\n`);
    return;
  }
  await t.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text });
}

export async function runAlerts(): Promise<{ checked: number; emailed: number; newTotal: number }> {
  const settings = getSettings();
  const minScore = settings.minScore ?? 50;
  const profile = getProfile();
  const extractor = new RuleBasedExtractor(getSkills());
  const alertSearches = getSearches().filter((s) => s.alert);

  let emailed = 0;
  let newTotal = 0;

  for (const s of alertSearches) {
    const src = new NavFeedSource({
      token: process.env.NAV_FEED_TOKEN,
      lookbackDays: s.days && s.days > 0 ? s.days : 7,
      maxPages: 120,
    });
    const ads = await src.fetchRecent(50, { query: s.query, location: s.location, category: s.category });

    const hits: Hit[] = [];
    for (const ad of ads) {
      const detected = await extractor.extract(ad.text);
      const r = match(detected, profile);
      if (r.score >= minScore) {
        hits.push({ id: ad.id, score: r.score, title: ad.title, company: ad.company, url: ad.url });
      }
    }

    const firstRun = s.seenIds === undefined; // baseline only, don't email
    const seen = new Set(s.seenIds ?? []);
    const fresh = hits.filter((h) => !seen.has(h.id)).sort((a, b) => b.score - a.score);

    // Remember every ad id we've considered (cap so the file doesn't grow forever).
    const merged = [...new Set([...(s.seenIds ?? []), ...ads.map((a) => a.id)])].slice(-800);
    updateSearch(s.id, { seenIds: merged });

    if (firstRun || fresh.length === 0) continue;
    newTotal += fresh.length;
    if (settings.notifyEmail) {
      await sendDigest(settings.notifyEmail, s, fresh);
      emailed++;
    }
  }

  return { checked: alertSearches.length, emailed, newTotal };
}

// Test run: ignores the baseline/seen-ids logic and emails the current best
// matches right away, so the user can verify SMTP + content without waiting for
// a new ad to appear. Never touches seenIds, so it can't disturb real alerts.
export async function runAlertsTest(): Promise<{ checked: number; hits: number; sent: boolean; to: string }> {
  const settings = getSettings();
  const to = settings.notifyEmail;
  if (!to) throw new Error('Ingen varslings-e-post satt (sett den under Varsler først)');

  const minScore = settings.minScore ?? 50;
  const profile = getProfile();
  const extractor = new RuleBasedExtractor(getSkills());
  const alertSearches = getSearches().filter((s) => s.alert);

  const all: Hit[] = [];
  for (const s of alertSearches) {
    const src = new NavFeedSource({
      token: process.env.NAV_FEED_TOKEN,
      lookbackDays: s.days && s.days > 0 ? s.days : 7,
      maxPages: 120,
    });
    const ads = await src.fetchRecent(50, { query: s.query, location: s.location, category: s.category });
    for (const ad of ads) {
      const detected = await extractor.extract(ad.text);
      const r = match(detected, profile);
      if (r.score >= minScore) {
        all.push({ id: ad.id, score: r.score, title: ad.title, company: ad.company, url: ad.url });
      }
    }
  }

  // Dedupe across searches, keep the best scores first, cap the test digest.
  const byId = new Map<string, Hit>();
  for (const h of all) if (!byId.has(h.id) || byId.get(h.id)!.score < h.score) byId.set(h.id, h);
  const hits = [...byId.values()].sort((a, b) => b.score - a.score).slice(0, 10);

  const t = transport();
  const subject = `[TEST] ${hits.length} treff — Job Matcher varsel`;
  const body = hits.length
    ? hits.map((h) => `${h.score}%  ${h.title} — ${h.company}\n${h.url}`).join('\n\n')
    : `Ingen treff over ${minScore}% i varslingssøkene dine akkurat nå.\n`
      + `(Dette er en test — e-postoppsettet fungerer hvis du leser denne meldingen.)`;

  if (!t) {
    console.log(`[alerts:test] SMTP not configured — would email ${to}\n${subject}\n\n${body}\n`);
    return { checked: alertSearches.length, hits: hits.length, sent: false, to };
  }
  await t.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text: body });
  return { checked: alertSearches.length, hits: hits.length, sent: true, to };
}
