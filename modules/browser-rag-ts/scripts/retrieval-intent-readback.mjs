import assert from 'node:assert/strict';

// Lab-only, query text only. No source names, menu, record IDs, or answer key.
export const INTENT_RULE = Object.freeze({
  normalization: "NFKC; curly apostrophe to ASCII; lowercase; collapse whitespace; trim",
  property_default: String.raw`\b(?:default|defaults|omitted|unspecified)\b|\b(?:do not|don't|does not|doesn't)\s+(?:pass|provide|supply|specify|set)\b|\b(?:omit|omitting)\b`,
  constructor: String.raw`\b(?:create|construct|instantiate|constructor)\b`,
  limitation: String.raw`\b(?:limitation|limitations|caveat|caveats|unsupported|support|supports|supported)\b`,
  decision: "Exactly one matching category returns that label; zero or multiple matching categories return ambiguous. No precedence or entity-specific override.",
});

/** Frozen lexical experiment, not a general semantic intent classifier. */
export function mechanicalIntent(phrase) {
  assert.ok(typeof phrase === 'string' && phrase.trim().length, 'user phrase is required');
  const text = phrase.normalize('NFKC').replaceAll('\u2019', "'").toLowerCase().replace(/\s+/gu, ' ').trim();
  const matches = ['property_default', 'constructor', 'limitation']
    .filter(label => new RegExp(INTENT_RULE[label], 'u').test(text));
  return matches.length === 1 ? matches[0] : 'ambiguous';
}

