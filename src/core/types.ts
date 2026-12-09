// Shared types for the matching pipeline.

/** A canonical skill with the alternative spellings that appear in job ads. */
export interface SkillDef {
  id: string;        // canonical id, e.g. "csharp"
  label: string;     // display name, e.g. "C#"
  aliases: string[]; // spellings to look for in text, e.g. ["c#", ".net", "dotnet"]
  group?: string;    // optional grouping, e.g. "backend", "frontend"
}

/** A skill detected in an ad, with the phrase that triggered it. */
export interface DetectedSkill {
  id: string;
  label: string;
  matchedText: string;
}

/** The user's own skills: the canonical ids they have. */
export interface Profile {
  name: string;
  skillIds: string[];
}

/** Anything that can turn ad text into a list of skills (rule-based or AI). */
export interface SkillExtractor {
  readonly name: string;
  extract(text: string): Promise<DetectedSkill[]>;
}

/** The result of scoring one ad against the profile. */
export interface MatchResult {
  score: number;          // 0..100, how much of what the ad asks the user has
  detected: DetectedSkill[];
  matched: DetectedSkill[]; // detected skills the user has
  missing: DetectedSkill[]; // detected skills the user lacks
}

/** A scored job ad, ready for the results table. */
export interface ScoredAd {
  id?: string;
  company: string;
  title: string;
  location?: string;
  category?: string;
  deadline?: string;
  workType?: string;
  published?: string;
  experience?: string;    // required-experience hint, info only (never scored)
  url: string;
  result: MatchResult;
}

/** A normalized job ad from any source (NAV feed, finn, …). */
export interface JobAd {
  id: string;
  source: string;
  company: string;
  title: string;
  location?: string;
  category?: string;
  deadline?: string;
  workType?: string;
  url: string;
  text: string;
  published?: string;
}

/** A job the user has saved to their shortlist (a snapshot for display). */
export interface SavedJob {
  id: string;
  company?: string;
  title?: string;
  url?: string;
  location?: string;
  category?: string;
  deadline?: string;
  workType?: string;
  score?: number;
  missing?: string[];
  matched?: string[];
  savedAt: string;
  applied?: boolean;      // has the user applied to this job
  appliedAt?: string;     // when they marked it applied (ISO date)
}

/** A saved filter the user can re-run (and later: get alerts for). */
export interface SavedSearch {
  id: string;
  name?: string;
  query?: string;
  location?: string;
  category?: string;
  days?: number;
  provider?: string;
  alert?: boolean;        // email new matches for this search
  seenIds?: string[];     // ad ids already notified (internal state)
  createdAt: string;
}

/** Global app settings (single-user for now; per-user later). */
export interface Settings {
  notifyEmail?: string;
  minScore?: number;
}

/** A source that can pull recent job ads. New sources plug in behind this. */
export interface JobSource {
  readonly name: string;
  fetchRecent(limit: number, opts?: { query?: string; location?: string; category?: string }): Promise<JobAd[]>;
}
