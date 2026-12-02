import type { DetectedSkill, SkillDef, SkillExtractor } from './types.js';
import { SKILLS } from './skills.js';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Boundary-aware alias match: the alias may not be flanked by characters that
// would make it part of a larger token. Word chars and the symbols inside skill
// names (# +) always block; a dot blocks only when it joins two tokens (so "node"
// won't fire inside "node.js", but a trailing sentence dot in "Python." is fine).
function aliasRegex(alias: string): RegExp {
  return new RegExp(
    `(?<![\\w#+])(?<![A-Za-z0-9]\\.)${escapeRegExp(alias)}(?![\\w#+])(?!\\.[A-Za-z0-9])`,
    'i',
  );
}

/** Rule-based extractor: scans text for the skill dictionary. Free, offline, deterministic. */
export class RuleBasedExtractor implements SkillExtractor {
  readonly name = 'rule-based';
  private readonly skills: SkillDef[];

  constructor(skills: SkillDef[] = SKILLS) {
    this.skills = skills;
  }

  async extract(text: string): Promise<DetectedSkill[]> {
    const found: DetectedSkill[] = [];
    for (const skill of this.skills) {
      for (const alias of skill.aliases) {
        const m = aliasRegex(alias).exec(text);
        if (m) {
          found.push({ id: skill.id, label: skill.label, matchedText: m[0] });
          break; // one hit per skill is enough
        }
      }
    }
    return found;
  }
}
