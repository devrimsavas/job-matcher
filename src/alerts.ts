// alerts.ts — the job-alert engine. For each saved search with alerts on, it
// fetches matching ads, scores them (rule-based, so no AI cost on a schedule),
// finds ones not seen before, and emails a digest. The first check for a search
// only establishes a baseline (no email), so the user isn't flooded on enabling.
import type { SavedSearch } from './core/types.js';
import { NavFeedSource } from './sources/nav.js';
import { RuleBasedExtractor } from './core/extractor.js';
import { match } from './core/matcher.js';
import { getProfile, getSkills, getSettings, getSearches, updateSearch, getAllUserIds } from './store.js';
import { sendMail } from './mailer.js';

type Hit = { id: string; score: number; title: string; company: string; url: string };

function esc(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}
function appUrl(): string {
  return (process.env.APP_URL || 'https://jobmatcher.devrimdev.no').replace(/\/$/, '');
}

// Branded HTML email body for a list of matches (inline styles — email-safe).
function buildDigestHtml(heading: string, hits: Hit[]): string {
  const rows = hits.map((h) => `
    <tr><td style="padding:12px 0;border-bottom:1px solid #eaeaea;">
      <span style="display:inline-block;min-width:52px;font-weight:700;color:#15557f;">${h.score}%</span>
      <a href="${esc(h.url)}" style="color:#15557f;text-decoration:none;font-weight:600;">${esc(h.title)}</a>
      <div style="color:#666;font-size:13px;margin:2px 0 0 52px;">${esc(h.company)}</div>
    </td></tr>`).join('');
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#213140;">
    <div style="font-size:19px;font-weight:800;">Job Matcher</div>
    <div style="color:#555;margin:2px 0 18px;">${esc(heading)}</div>
    <table style="width:100%;border-collapse:collapse;">${rows}</table>
    <div style="margin-top:22px;font-size:13px;color:#8a8a8a;">
      <a href="${appUrl()}" style="color:#15557f;">Åpne Job Matcher</a> &nbsp;·&nbsp; Du kan skru av varsler under «Varsler».
    </div>
  </div>`;
}

async function sendDigest(to: string, search: SavedSearch, hits: Hit[]): Promise<void> {
  const name = search.name || search.query || 'søk';
  const subject = `Job Matcher – ${hits.length} ${hits.length === 1 ? 'nytt treff' : 'nye treff'} for «${name}»`;
  const text = `Nye treff for «${name}»:\n\n` + hits.map((h) => `${h.score}%  ${h.title} — ${h.company}\n${h.url}`).join('\n\n');
  const html = buildDigestHtml(`Nye treff for «${name}»`, hits);
  await sendMail({ to, subject, text, html });
}

// Run the alert check for ONE user: fetch each bell-search, score against that
// user's profile, email the ad ids not seen before (to the user's account email).
export async function runAlerts(userId: string): Promise<{ checked: number; emailed: number; newTotal: number }> {
  const settings = getSettings(userId);
  const minScore = Math.max(settings.minScore ?? 50, 1); // never alert on 0% matches
  const profile = getProfile(userId);
  const extractor = new RuleBasedExtractor(getSkills(userId));
  const alertSearches = getSearches(userId).filter((s) => s.alert);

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

    // Remember every ad id we've considered (cap so the row doesn't grow forever).
    const merged = [...new Set([...(s.seenIds ?? []), ...ads.map((a) => a.id)])].slice(-800);
    updateSearch(s.id, { seenIds: merged }, userId);

    if (firstRun || fresh.length === 0) continue;
    newTotal += fresh.length;
    if (settings.notifyEmail) {
      await sendDigest(settings.notifyEmail, s, fresh);
      emailed++;
    }
  }

  return { checked: alertSearches.length, emailed, newTotal };
}

// Run the alert check for every user (used by the scheduler).
export async function runAlertsAll(): Promise<{ users: number; emailed: number; newTotal: number }> {
  let emailed = 0;
  let newTotal = 0;
  const ids = getAllUserIds();
  for (const id of ids) {
    try {
      const r = await runAlerts(id);
      emailed += r.emailed;
      newTotal += r.newTotal;
    } catch (e) {
      console.error('[alerts] user', id, (e as Error).message);
    }
  }
  return { users: ids.length, emailed, newTotal };
}

// Test run: ignores the baseline/seen-ids logic and emails the current best
// matches right away, so the user can verify SMTP + content without waiting for
// a new ad to appear. Never touches seenIds, so it can't disturb real alerts.
export async function runAlertsTest(userId: string): Promise<{ checked: number; hits: number; sent: boolean; to: string }> {
  const settings = getSettings(userId);
  const to = settings.notifyEmail;
  if (!to) throw new Error('Ingen varslings-e-post satt (sett den under Varsler først)');

  const minScore = Math.max(settings.minScore ?? 50, 1); // never include 0% matches
  const profile = getProfile(userId);
  const extractor = new RuleBasedExtractor(getSkills(userId));
  const alertSearches = getSearches(userId).filter((s) => s.alert);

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

  const subject = `Job Matcher – dine beste treff nå`;
  let text: string;
  let html: string | undefined;
  if (hits.length) {
    text = `Dine beste treff akkurat nå:\n\n` + hits.map((h) => `${h.score}%  ${h.title} — ${h.company}\n${h.url}`).join('\n\n');
    html = buildDigestHtml('Dine beste treff akkurat nå', hits);
  } else {
    text = `Ingen treff over ${minScore}% i varslingssøkene dine akkurat nå.\n(Dette bekrefter at e-posten fungerer.)`;
  }

  const sent = await sendMail({ to, subject, text, html });
  return { checked: alertSearches.length, hits: hits.length, sent, to };
}
