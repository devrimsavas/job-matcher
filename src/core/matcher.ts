import type { DetectedSkill, MatchResult, Profile } from './types.js';

/**
 * Score an ad's detected skills against the user's profile.
 * Score = share of the ad's required skills that the user has (0..100).
 * The user's extra skills don't lower the score — only coverage of what the ad asks.
 */
export function match(detected: DetectedSkill[], profile: Profile): MatchResult {
  const have = new Set(profile.skillIds);
  const matched = detected.filter((d) => have.has(d.id));
  const missing = detected.filter((d) => !have.has(d.id));
  const score = detected.length === 0 ? 0 : Math.round((matched.length / detected.length) * 100);
  return { score, detected, matched, missing };
}
