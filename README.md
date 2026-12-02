# job-matcher

Paste a job ad, get a score for how well it fits your skills — plus exactly which
skills matched and which you're missing. It turns the manual "my skills vs the
ad's requirements" table into something automatic and sortable.

## Run

```bash
npm install
npm run dev        # http://localhost:3000  (web UI)
npm test           # core + store tests
npm run typecheck
```

Open `http://localhost:3000` for the web page: paste an ad → see the score and the
matched/missing skills, toggle which skills you have, and add new skills — all live.

## How matching works

1. **Skill dictionary** (`src/core/skills.ts`) — canonical skills with the alternate
   spellings seen in ads (`C#` / `.NET` / `dotnet`, `Node.js` / `node`, …). Matching
   is case-insensitive and boundary-aware, so `C#` doesn't fire inside "classic".
2. **Your profile** (`src/core/profile.ts`) — the skills you have. Edit the list, or
   change it at runtime via `PUT /profile`.
3. **Extractor** turns ad text into skills. Two providers behind one interface:
   - `rule-based` (default) — free, offline, deterministic, testable.
   - `gemini` (optional) — set `GEMINI_API_KEY` and pass `"provider":"gemini"`. Better
     at messy ads and at telling *required* from *nice-to-have*.
4. **Score** = the share of the ad's detected skills that you have (0–100). Your extra
   skills never lower the score — only coverage of what the ad asks.

## Endpoints

| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET  | `/health` | — | `{ ok: true }` |
| GET  | `/skills` | — | the skill dictionary |
| POST | `/skills` | `{ id, label, aliases[], group? }` | adds a skill |
| PUT  | `/skills/:id` | `{ label?, aliases?, group? }` | edits a skill |
| DELETE | `/skills/:id` | — | removes a skill |
| GET  | `/profile` | — | your current profile |
| PUT  | `/profile` | `{ name?, skillIds[] }` | updated profile |
| POST | `/match` | `{ text, company?, title?, url?, provider? }` | one scored ad |
| POST | `/match/batch` | `{ ads: [{text, company, title, url}], provider? }` | scored ads, best fit first |
| POST | `/fetch` | `{ source?, limit?, query?, provider? }` | pulls recent ads from a source, scored and ranked |

```bash
curl -X POST localhost:3000/match -H 'Content-Type: application/json' \
  -d '{"company":"Lindum AS","title":"Systemforvalter","text":"C#/.NET, Node.js, React, SQL..."}'
```

## Pulling ads automatically

Besides pasting ads, the tool can pull recent ones from a **source** and rank them
(`POST /fetch`, or the "Fetch & rank" box in the UI). Sources plug in behind one
interface, and results are de-duplicated (the same vacancy often appears in more
than one place, keyed by employer + title).

- **NAV (`source: "nav"`)** — NAV's public job-vacancy feed (`pam-stilling-feed`),
  which covers most publicly advertised vacancies in Norway. It's a change-feed, so
  the client starts a few days back and pages forward, keeping ACTIVE ads. A free
  **public test token** is fetched automatically; set `NAV_FEED_TOKEN` to use a
  private token (register by emailing NAV). Finn.no ads are **not** in this feed.
- **Finn** — no open job API without a per-advertiser key, and scraping is against
  its terms and brittle; for now, paste finn ads into "Match a job ad". A best-effort
  finn source can be added later.

## Optional pieces

- **Redis** (`REDIS_URL`) caches extraction results so the same ad isn't processed
  twice (especially useful with the AI provider). Runs fine without it.
- **Gemini** (`GEMINI_API_KEY`) enables the AI extractor. A separate API key is needed
  (the consumer Gemini app is not the API).

## Known limitation & next steps

The rule-based extractor matches keywords, so it can't tell "Python required" from
"Python not required" — that's where the Gemini provider helps. Planned next:
- Ingest the **NAV public job feed** (`pam-stilling-feed`) as an automatic source, so
  ads are pulled and scored without pasting. (Finn.no isn't in that API and can't be
  scraped reliably — it stays paste-only.)
- Weight *must-have* vs *nice-to-have* skills in the score.

## Data

The skill dictionary and your profile are **not static** — they're seeded from the
defaults on first run, then saved to `./data/skills.json` and `./data/profile.json`
(set `DATA_DIR` to change the location). Edits made in the UI or via the API persist
across restarts. Delete the `data/` folder to reset to defaults.

## Structure

- `src/core/` — pure, tested logic: skills, profile, extractor(s), matcher.
- `src/server.ts` — Express API. `src/cache.ts` — optional Redis.
- `test/core.test.ts` — core tests.
