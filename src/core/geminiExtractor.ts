import type { DetectedSkill, SkillDef, SkillExtractor } from './types.js';
import { SKILLS } from './skills.js';

function slug(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

/**
 * Optional AI extractor. Reads a job ad and returns the concrete technical
 * skills it requires — NOT limited to the dictionary, so the real requirement
 * list is captured. Results are canonicalized against the dictionary where
 * possible (so existing profile toggles still match); anything unknown becomes a
 * new slug-based skill the user can add to their profile. Needs a GEMINI_API_KEY.
 */
export class GeminiExtractor implements SkillExtractor {
  readonly name = 'gemini';
  private readonly skills: SkillDef[];
  private readonly apiKey: string;
  private readonly model: string;
  private resolvedModel?: string;

  constructor(apiKey: string, model = process.env.GEMINI_MODEL ?? 'gemini-1.5-flash', skills: SkillDef[] = SKILLS) {
    if (!apiKey) throw new Error('GeminiExtractor needs an API key');
    this.apiKey = apiKey;
    this.model = model;
    this.skills = skills;
  }

  async extract(text: string): Promise<DetectedSkill[]> {
    const prompt =
      `From the job ad below, extract the concrete technical skills a candidate needs: ` +
      `programming languages, frameworks, libraries, tools, platforms, databases and cloud services. ` +
      `Ignore soft skills, spoken languages (Norwegian/English), degrees and generic words. ` +
      `Return ONLY a JSON array of short skill names as strings, e.g. ["C++","React","Docker"]. ` +
      `Nothing else.\n\nJOB AD:\n${text}`;

    const model = await this.pickModel();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    if (!res.ok) throw new Error(`Gemini request failed: ${res.status} (model ${model}) ${(await res.text()).slice(0, 180)}`);

    const data = (await res.json()) as any;
    const raw: string = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '[]';
    return this.canonicalize(this.parseNames(raw));
  }

  // Map free-form names onto dictionary skills where possible; keep the rest as
  // new slug-based skills so the real requirement list is preserved.
  private canonicalize(names: string[]): DetectedSkill[] {
    const lookup = new Map<string, SkillDef>();
    for (const s of this.skills) {
      for (const key of [s.id, s.label, ...s.aliases]) lookup.set(key.toLowerCase(), s);
    }
    const out: DetectedSkill[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      const key = name.trim().toLowerCase();
      if (!key) continue;
      const hit = lookup.get(key);
      const skill = hit ? { id: hit.id, label: hit.label } : { id: slug(name), label: name.trim() };
      if (seen.has(skill.id)) continue;
      seen.add(skill.id);
      out.push({ ...skill, matchedText: '(ai)' });
    }
    return out;
  }

  // Model names change over time, so a hard-coded one 404s. Ask the API which
  // models this key can use for generateContent and pick one (preferring the
  // configured model, then a "flash" model). Cached for the process.
  private async pickModel(): Promise<string> {
    if (this.resolvedModel) return this.resolvedModel;
    const want = this.model.replace(/^models\//, '');
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${this.apiKey}`);
      if (res.ok) {
        const data = (await res.json()) as any;
        // Exclude specialized models (TTS/image/audio/embedding/etc.) — they
        // accept generateContent but not plain text output, which 400s.
        const specialized = /(tts|image|audio|vision|embedding|aqa|live|learnlm)/;
        const stable = (n: string) => !/preview|exp/.test(n);
        const usable: string[] = (data.models ?? [])
          .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
          .map((m: any) => String(m.name).replace(/^models\//, ''))
          .filter((n: string) => !specialized.test(n));
        if (usable.length) {
          this.resolvedModel =
            usable.find((n) => n === want) ??
            usable.find((n) => n.includes('flash') && stable(n)) ??
            usable.find((n) => n.includes('flash')) ??
            usable.find((n) => stable(n)) ??
            usable[0];
          return this.resolvedModel;
        }
      }
    } catch {
      /* fall back to the configured name */
    }
    this.resolvedModel = want;
    return want;
  }

  private parseNames(raw: string): string[] {
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return [];
    try {
      const arr = JSON.parse(m[0]);
      return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  }
}
