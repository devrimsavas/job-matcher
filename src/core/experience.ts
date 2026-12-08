// Rule-based extraction of a required-experience hint from an ad's text.
//
// This is INFORMATIONAL ONLY. It never affects the match score — it just
// surfaces how many years of experience the ad asks for, when the ad says so
// in a phrasing we can recognize. Regex can only catch common wordings, so
// unusual phrasings return null and the UI shows "Ikke oppgitt" (not stated).
// We deliberately require the number to sit next to "erfaring"/"experience"
// so we don't pick up unrelated numbers like "37,5 timer" or "stiftet i 2015".

/** Returns a short label like "3 år", "3–5 år", "min. 3 år", or null if none found. */
export function extractExperience(text: string): string | null {
  if (!text) return null;
  // Collapse whitespace so patterns can span line breaks in the ad text.
  const t = text.replace(/\s+/g, ' ');

  // Each rule is tried in order; the first that matches wins. Ranges and
  // modifier words ("minst", "+") come before the plain single-number rule,
  // because the plain rule would otherwise match just one end of a range.
  const rules: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
    // Norwegian range: "3-5 års erfaring", "3 til 5 års erfaring"
    [/(\d{1,2})\s*(?:[-–—]|til)\s*(\d{1,2})\s*års?\s+(?:relevant\s+|arbeids)?erfaring/i,
      (m) => `${m[1]}–${m[2]} år`],
    // English range: "3-5 years (of) experience"
    [/(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})\s*years?(?:\s+of)?\s+experience/i,
      (m) => `${m[1]}–${m[2]} år`],
    // Norwegian minimum: "minst 3 års erfaring", "min. 3 års erfaring"
    [/(?:minst|minimum|min\.?)\s+(\d{1,2})\s*års?\s+(?:relevant\s+|arbeids)?erfaring/i,
      (m) => `min. ${m[1]} år`],
    // "3+ års erfaring" / "3+ years experience"
    [/(\d{1,2})\s*\+\s*års?\s+(?:relevant\s+|arbeids)?erfaring/i, (m) => `${m[1]}+ år`],
    [/(\d{1,2})\s*\+\s*years?(?:\s+of)?\s+experience/i, (m) => `${m[1]}+ år`],
    // Plain single: "3 års erfaring", "3 år relevant erfaring"
    [/(\d{1,2})\s*års?\s+(?:relevant\s+|arbeids)?erfaring/i, (m) => `${m[1]} år`],
    // English single: "3 years (of) experience"
    [/(\d{1,2})\s*years?(?:\s+of)?\s+experience/i, (m) => `${m[1]} år`],
    // "erfaring" before the number: "erfaring på minst 3 år", "erfaring fra 3 år"
    [/erfaring\s+(?:på|fra)\s+(minst\s+|minimum\s+)?(\d{1,2})\s*års?/i,
      (m) => `${m[1] ? 'min. ' : ''}${m[2]} år`],
  ];

  for (const [re, fmt] of rules) {
    const m = t.match(re);
    if (m) return fmt(m);
  }
  return null;
}
