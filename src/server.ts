import express, { type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { sessionMiddleware, registerAuthRoutes, currentUserId } from './auth.js';
import type { DetectedSkill, ScoredAd, SkillExtractor } from './core/types.js';
import { extractExperience } from './core/experience.js';
import { extractCvText } from './core/cvFile.js';
import multer from 'multer';
import { RuleBasedExtractor } from './core/extractor.js';
import { GeminiExtractor } from './core/geminiExtractor.js';
import { match } from './core/matcher.js';
import type { JobSource } from './core/types.js';
import { NavFeedSource } from './sources/nav.js';
import { dedupe } from './sources/dedupe.js';
import { cacheGet, cacheKey, cacheSet } from './cache.js';
import {
  getSkills, getProfile, addSkill, updateSkill, deleteSkill, setProfile,
  getSaved, addSaved, removeSaved, setApplied,
  getSearches, addSearch, removeSearch, updateSearch,
  getSettings, setSettings,
} from './store.js';
import { runAlerts, runAlertsTest } from './alerts.js';
import { SKILLS } from './core/skills.js';
import { sendMail } from './mailer.js';

export function createServer() {
  const app = express();
  app.set('trust proxy', 1); // behind Cloudflare/nginx: use X-Forwarded-For for req.ip
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(sessionMiddleware); // reads session cookie -> req.userId (does not enforce yet)
  registerAuthRoutes(app);
  app.use(express.static('public'));

  const geminiKey = process.env.GEMINI_API_KEY;

  function pick(provider: string | undefined, userId: string): SkillExtractor {
    // Built per request so new/edited skills take effect immediately.
    if (provider === 'gemini') {
      if (!geminiKey) throw new Error('Gemini provider not configured (set GEMINI_API_KEY)');
      return new GeminiExtractor(geminiKey, undefined, getSkills(userId));
    }
    return new RuleBasedExtractor(getSkills(userId));
  }

  function pickSource(source?: string, days?: number): JobSource {
    switch (source) {
      case 'nav':
      case undefined:
        return new NavFeedSource({
          token: process.env.NAV_FEED_TOKEN,
          lookbackDays: days && days > 0 ? days : Number(process.env.NAV_LOOKBACK_DAYS) || 7,
          maxPages: 120,
        });
      default:
        throw new Error(`unknown source "${source}"`);
    }
  }

  async function extractCached(extractor: SkillExtractor, text: string): Promise<DetectedSkill[]> {
    const key = cacheKey(extractor.name, text);
    const hit = await cacheGet<DetectedSkill[]>(key);
    if (hit) return hit;
    const skills = await extractor.extract(text);
    await cacheSet(key, skills);
    return skills;
  }

  // Run a CV text through the extractor and mark which detected skills are
  // already in the user's dictionary (shared by /cv-skills and /cv-file).
  async function cvSkillsResult(text: string, provider: string | undefined, userId: string) {
    const detected = await extractCached(pick(provider, userId), text);
    const known = new Set(getSkills(userId).map((s) => s.id));
    return { detected: detected.map((d) => ({ id: d.id, label: d.label, known: known.has(d.id) })) };
  }

  app.get('/health', (_req, res) => res.json({ ok: true }));

  // --- public "try it" demo (no login) ---
  // Lets a guest paste one ad and see which skills it requires — showcases the
  // matcher (especially the AI finding skills outside our dictionary). Rate-limited
  // per IP so the public Gemini path can't burn the API quota.
  const tryHits = new Map<string, { n: number; reset: number }>();
  const geminiHits = new Map<string, { n: number; reset: number }>();
  function rateOk(map: Map<string, { n: number; reset: number }>, ip: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const e = map.get(ip);
    if (!e || e.reset < now) { map.set(ip, { n: 1, reset: now + windowMs }); return true; }
    if (e.n >= limit) return false;
    e.n++; return true;
  }
  const TRY_TEXT_MAX = 8000;
  const geminiDemoOn = () => (process.env.TRY_GEMINI ?? 'on').toLowerCase() !== 'off';

  app.post('/try/extract', async (req: Request, res: Response) => {
    try {
      const text = String(req.body?.text ?? '');
      const provider = req.body?.provider === 'gemini' ? 'gemini' : 'rule';
      if (!text.trim()) return res.status(400).json({ error: 'text is required' });
      if (text.length > TRY_TEXT_MAX) return res.status(400).json({ error: `Teksten er for lang for demoen (maks ${TRY_TEXT_MAX} tegn).` });
      const ip = req.ip || 'unknown';
      if (!rateOk(tryHits, ip, 30, 60 * 60 * 1000)) return res.status(429).json({ error: 'For mange forsøk. Prøv igjen senere, eller logg inn.' });

      let extractor: SkillExtractor;
      if (provider === 'gemini') {
        if (!geminiKey || !geminiDemoOn()) return res.status(403).json({ error: 'AI-demoen er ikke tilgjengelig for gjester akkurat nå — logg inn for å bruke KI-assistenten.' });
        if (!rateOk(geminiHits, ip, 3, 24 * 60 * 60 * 1000)) return res.status(429).json({ error: 'AI-demoen er begrenset til 3 forsøk per dag for gjester. Logg inn for ubegrenset bruk.' });
        extractor = new GeminiExtractor(geminiKey, undefined, SKILLS);
      } else {
        extractor = new RuleBasedExtractor(SKILLS);
      }
      const detected = await extractCached(extractor, text);
      const known = new Set(SKILLS.map((s) => s.id));
      return res.json({ provider, detected: detected.map((d) => ({ id: d.id, label: d.label, known: known.has(d.id) })) });
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  // Everything below requires a logged-in user (magic-link session). Auth routes,
  // /health, /try and static files above stay open.
  function requireAuth(req: Request, res: Response, next: () => void): void {
    if (!currentUserId(req)) { res.status(401).json({ error: 'auth required' }); return; }
    next();
  }
  app.use(requireAuth);
  const uid = (req: Request): string => currentUserId(req)!;

  // --- skills (editable dictionary) ---
  app.get('/skills', (req, res) => res.json(getSkills(uid(req))));
  app.post('/skills', (req: Request, res: Response) => {
    try { return res.status(201).json(addSkill(req.body, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.put('/skills/:id', (req: Request, res: Response) => {
    try { return res.json(updateSkill(String(req.params.id), req.body, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.delete('/skills/:id', (req: Request, res: Response) => {
    try { deleteSkill(String(req.params.id), uid(req)); return res.status(204).end(); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });

  // --- shortlist (saved jobs) ---
  app.get('/saved', (req, res) => res.json(getSaved(uid(req))));
  app.post('/saved', (req: Request, res: Response) => {
    try { return res.status(201).json(addSaved(req.body, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.delete('/saved/:id', (req: Request, res: Response) => {
    try { removeSaved(String(req.params.id), uid(req)); return res.status(204).end(); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  // Mark a saved job as applied / not applied.
  app.patch('/saved/:id/applied', (req: Request, res: Response) => {
    try { return res.json(setApplied(String(req.params.id), !!(req.body?.applied), uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });

  // --- saved searches ---
  app.get('/searches', (req, res) => res.json(getSearches(uid(req))));
  app.post('/searches', (req: Request, res: Response) => {
    try { return res.status(201).json(addSearch(req.body ?? {}, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.patch('/searches/:id', (req: Request, res: Response) => {
    try {
      const { alert } = req.body ?? {};
      return res.json(updateSearch(String(req.params.id), { alert: Boolean(alert) }, uid(req)));
    } catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.delete('/searches/:id', (req: Request, res: Response) => {
    try { removeSearch(String(req.params.id), uid(req)); return res.status(204).end(); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });

  // --- settings + alerts ---
  app.get('/settings', (req, res) => res.json(getSettings(uid(req))));
  app.put('/settings', (req: Request, res: Response) => {
    try { return res.json(setSettings(req.body ?? {}, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });
  app.post('/alerts/run', async (req: Request, res: Response) => {
    try { return res.json(await runAlerts(uid(req))); }
    catch (e) { return res.status(500).json({ error: (e as Error).message }); }
  });
  app.post('/alerts/test', async (req: Request, res: Response) => {
    try { return res.json(await runAlertsTest(uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });

  // --- user feedback (emailed to the admin) ---
  const feedbackHits = new Map<string, { n: number; reset: number }>();
  app.post('/feedback', async (req: Request, res: Response) => {
    try {
      const message = String(req.body?.message ?? '').trim();
      if (!message) return res.status(400).json({ error: 'Tom tilbakemelding' });
      if (message.length > 4000) return res.status(400).json({ error: 'Tilbakemeldingen er for lang (maks 4000 tegn).' });
      const id = uid(req);
      const now = Date.now();
      const e = feedbackHits.get(id);
      if (!e || e.reset < now) feedbackHits.set(id, { n: 1, reset: now + 60 * 60 * 1000 });
      else if (e.n >= 5) return res.status(429).json({ error: 'For mange tilbakemeldinger akkurat nå. Prøv igjen senere.' });
      else e.n++;
      const admin = (process.env.ADMIN_EMAIL ?? '').trim();
      if (!admin) return res.status(500).json({ error: 'Mottaker er ikke konfigurert' });
      const from = (req as Request & { userEmail?: string }).userEmail ?? 'ukjent';
      await sendMail({ to: admin, subject: `[Job Matcher] Tilbakemelding fra ${from}`, text: `Fra: ${from}\n\n${message}` });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ error: (e as Error).message }); }
  });

  // --- profile ---
  app.get('/profile', (req, res) => res.json(getProfile(uid(req))));
  app.put('/profile', (req: Request, res: Response) => {
    try { return res.json(setProfile(req.body ?? {}, uid(req))); }
    catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  });

  // --- matching ---
  app.post('/match', async (req: Request, res: Response) => {
    const { text, company = '', title = '', url = '', provider } = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'text is required' });
    try {
      const detected = await extractCached(pick(provider, uid(req)), text);
      const scored: ScoredAd = { company, title, url, experience: extractExperience(text) ?? undefined, result: match(detected, getProfile(uid(req))) };
      return res.json(scored);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post('/match/batch', async (req: Request, res: Response) => {
    const { ads, provider } = req.body ?? {};
    if (!Array.isArray(ads)) return res.status(400).json({ error: 'ads must be an array' });
    try {
      const extractor = pick(provider, uid(req));
      const profile = getProfile(uid(req));
      const scored: ScoredAd[] = [];
      for (const ad of ads) {
        const detected = await extractCached(extractor, String(ad.text ?? ''));
        scored.push({
          company: ad.company ?? '', title: ad.title ?? '', url: ad.url ?? '',
          experience: extractExperience(String(ad.text ?? '')) ?? undefined,
          result: match(detected, profile),
        });
      }
      scored.sort((a, b) => b.result.score - a.result.score);
      return res.json(scored);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  // Extract skills from a pasted CV. Marks which ones are in the dictionary
  // (so they can go straight into the profile) vs. new ones.
  app.post('/cv-skills', async (req: Request, res: Response) => {
    const { text, provider } = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'text is required' });
    try {
      return res.json(await cvSkillsResult(text, provider, uid(req)));
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  // Same as /cv-skills, but the text comes from an uploaded PDF/DOCX. The file
  // is read in memory and never written to disk or kept after extraction.
  const uploadCv = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 3 * 1024 * 1024, files: 1 }, // 3 MB, one file
  }).single('cv');
  app.post('/cv-file', (req: Request, res: Response) => {
    uploadCv(req, res, async (err: unknown) => {
      if (err) {
        const code = (err as { code?: string }).code;
        const msg = code === 'LIMIT_FILE_SIZE'
          ? 'Filen er for stor (maks 3 MB).'
          : ((err as Error).message || 'Kunne ikke lese filopplastingen.');
        return res.status(400).json({ error: msg });
      }
      const file = req.file;
      if (!file) return res.status(400).json({ error: 'Ingen fil mottatt.' });
      try {
        const text = await extractCvText(file.buffer, file.originalname, file.mimetype);
        if (!text.trim()) return res.status(400).json({ error: 'Fant ingen tekst i filen (kan den være en skannet PDF?).' });
        const provider = req.query.provider ? String(req.query.provider) : undefined;
        return res.json(await cvSkillsResult(text, provider, uid(req)));
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
    });
  });

  // Diagnostic: see the raw NAV feed item + full ad (to verify field names).
  app.get('/debug/nav', async (req: Request, res: Response) => {
    try {
      const src = new NavFeedSource({
          token: process.env.NAV_FEED_TOKEN,
          lookbackDays: Number(process.env.NAV_LOOKBACK_DAYS) || 7,
          maxPages: 120,
        });
      return res.json(await src.debugSamples(req.query.q ? String(req.query.q) : undefined));
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  // Fetch recent ads from a source, score and rank them.
  app.post('/fetch', async (req: Request, res: Response) => {
    const { source, limit = 50, query, provider, days, location, category } = req.body ?? {};
    try {
      const ads = dedupe(await pickSource(source, Number(days) || undefined).fetchRecent(Number(limit) || 50, { query, location, category }));
      const extractor = pick(provider, uid(req));
      const profile = getProfile(uid(req));
      const scored: ScoredAd[] = [];
      for (const ad of ads) {
        const detected = await extractCached(extractor, ad.text);
        scored.push({ id: ad.id, company: ad.company, title: ad.title, location: ad.location, category: ad.category, deadline: ad.deadline, workType: ad.workType, published: ad.published, experience: extractExperience(ad.text) ?? undefined, url: ad.url, result: match(detected, profile) });
      }
      scored.sort((a, b) => b.result.score - a.result.score);
      return res.json(scored);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
  });

  return app;
}
