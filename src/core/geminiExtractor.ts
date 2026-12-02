import type { DetectedSkill, SkillDef, SkillExtractor } from './types.js';
import { SKILLS } from './skills.js';

/**
 * Optional AI extractor. Asks Gemini which of the known skills a job ad requires.
 * Constrained to the dictionary ids, so it stays comparable with the rule-based
 * path. Requires a GEMINI_API_KEY; falls back is the caller's responsibility.
 */
export class GeminiExtractor implements SkillExtractor {
  readonly name = 'gemini';
  private readonly skills: SkillDef[];
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model = process.env.GEMINI_MODEL ?? 'gemini-1.5-flash', skills: SkillDef[] = SKILLS) {
    if (!apiKey) throw new Error('GeminiExtractor needs an API key');
    this.apiKey = apiKey;
    this.model = model;
    this.skills = skills;
  }

  async extract(text: string): Promise<DetectedSkill[]> {
    const list = this.skills.map((s) => `${s.id} (${s.label})`).join(', ');
    const prompt =
      `From the job ad below, return ONLY the skills that are actually required or expected, ` +
      `as a JSON array of ids chosen from this list: ${list}. ` +
      `Return just the JSON array, nothing else.\n\nJOB AD:\n${text}`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    if (!res.ok) throw new Error(`Gemini request failed: ${res.status}`);

    const data = (await res.json()) as any;
    const raw: string = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '[]';
    const ids = this.parseIds(raw);

    const byId = new Map(this.skills.map((s) => [s.id, s]));
    return ids
      .filter((id) => byId.has(id))
      .map((id) => ({ id, label: byId.get(id)!.label, matchedText: '(ai)' }));
  }

  private parseIds(raw: string): string[] {
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return [];
    try {
      const arr = JSON.parse(m[0]);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch {
      return [];
    }
  }
}
