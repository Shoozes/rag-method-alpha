// Relevance and recency apply to already authorized user text only. Keep the
// original slices, IDs and offsets for citations. Never turn a guess into a fact.
const skip = new Set(('a an and are as at be been being by can could current currently did do does earlier for from give ' +
  'had has have how i in is it its latest me my new now of on only or our please remember say should tell that the their ' +
  'then this to us was we what when where which who why will with would you your').split(' '));
// Output formatting repeated across questions is not evidence that the
// older answer contains an additional, independently requested subject.
const formatOnly = /(?:^|\s)(?:just|give|reply with|answer with|return)(?: (?:only|the|a|one|single)){0,3} (?:number|word|sentence|value|answer)(?: only)?[.!]?\s*$/iu;
const words = text => new Set((text.replace(formatOnly, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => w.length > 1 && !skip.has(w)));
const overlap = (a, b) => [...a].filter(w => b.has(w)).length;
const question = text => /\?["'’”)]*\s*$/u.test(text) || /^(?:what|which|where|when|who|why|how|remind me|tell me|give (?:just|only)|reply with|respond with|answer (?:only|with))\b/iu.test(text.trim());
const asksForMessages = query => /\b(?:did (?:i|we) (?:ask|say)|questions?|wording|messages?)\b/iu.test(query);
export function timeFocus(query) {
  if (/\b(?:history|historical|compare|versus|changes?|timeline)\b/iu.test(query) || asksForMessages(query)) return 'history';
  if (/\b(?:original(?:ly)?|initial(?:ly)?|first (?:value|version|time))\b/iu.test(query)) {
    return /\b(?:and|now|latest|current|today)\b/iu.test(query) ? 'history' : 'original';
  }
  return /\b(?:before|previous(?:ly)?|earlier|old|past|used to)\b/iu.test(query) ? 'history' : 'current';
}
const update = /(?:^(?:correction|update|actually|change of plans|amendment|revised)\b|\b(?:correction|updated|changed|moved|switched|rescheduled|renamed|replaced|instead|no longer)\b|\b(?:is|are|will be) now\b)/iu;
const structured = text => /^(?:Fact|Constraint|Correction)\[/mu.test(text);
export const isRevision = text => !structured(text) && update.test(text.trim()) && !question(text) && !/^(?:if|suppose|imagine|what if|can|could|please)\b/iu.test(text.trim());

// A correction often names the subject in one sentence and its value in
// the next. Never bridge a paragraph, a question, or the quote boundary.
export function* joinedRanges(content, spans, maximum) {
  let pending;
  for (const span of spans) {
    if (pending) {
      const lead = content.slice(pending.start, pending.end);
      const tail = content.slice(span.start, span.end);
      if (isRevision(lead) && !question(tail) && /^(?:it(?:s|'s)?|the (?:new|correct|updated|replacement)|now|instead|use|make that|this|that|we|our|they|their|new|from now)\b/iu.test(tail)
          && [...content.slice(pending.start, span.end)].length <= maximum) {
        yield { start: pending.start, end: span.end };
        pending = null;
        continue;
      }
      yield pending;
    }
    pending = span;
  }
  if (pending) yield pending;
}

export function preferredRevision(candidates, query) {
  if (timeFocus(query) !== 'current') return;
  const keys = words(query);
  let best;
  for (const item of candidates) {
    if (!isRevision(item.quote) || overlap(keys, words(item.quote)) < 2 || !sameSubject(query, item.quote)) continue;
    if (!best || item.turnIndex > best.turnIndex || (item.turnIndex === best.turnIndex && item.offsets.start > best.offsets.start)) best = item;
  }
  return best;
}

export function rankFacts(candidates, query, textOf) {
  if (asksForMessages(query)) return candidates;
  const latest = timeFocus(query) === 'current';
  const keys = words(query);
  const sorted = candidates.map((item, index) => {
    const text = textOf(item), common = overlap(keys, words(text));
    const relevant = common >= Math.min(2, keys.size) && common > 0 && (keys.size === 1 || sameSubject(query, text));
    const tier = question(text) || !text.replace(formatOnly, '').trim() ? 0 : latest && relevant && isRevision(text) ? 4
      : relevant && item.scope === 'persona' ? 3 : relevant || common === 1 ? 2 : 1;
    return { item, index, tier, common, text };
  });
  // Stable core order within a class. Do not spend a slot echoing the prompt.
  const facts = sorted.filter(row => row.tier >= 2);
  const pool = facts.length ? sorted.filter(row => row.tier > 0) : sorted;
  const seen = new Set();
  return pool.sort((a, b) => b.tier - a.tier || (a.tier >= 3 ? b.common - a.common : 0) || a.index - b.index)
    .filter(row => !seen.has(row.text) && seen.add(row.text)).map(row => row.item);
}

// Compare explicit qualifiers on shared nouns. Stop at a statement's
// predicate so a changed value ("is in the green room") can still replace
// the old one. Missing detail in a shorter question is not a conflict.
function qualifiers(text, terms) {
  const result = new Map();
  function add(key, value) {
    // A repeated noun with several modifiers is ambiguous.
    if (!result.has(key)) result.set(key, value);
    else if (result.get(key) !== value) result.set(key, null);
  }
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+|[^\s-]/gu) ?? [];
  let previous;
  for (const [i, word] of tokens.entries()) {
    if (previous && /^(?:is|are|was|were|has|have|had|now)$/u.test(word)) break;
    const label = previous && /^(?:\p{L}|\d+)$/u.test(word);
    // A trailing number can be the new value itself. Only use a suffix
    // before another word or in an explicit question about that identifier.
    if (label && (terms.has(previous)) && (/^[\p{L}]/u.test(tokens[i + 1] ?? '') || tokens[i + 1] === '?')) {
      add(previous + '#', word);
    }
    if (previous && terms.has(word)) add(word, previous);
    previous = label || (terms.has(word) && !update.test(word) && !/^(?:original|initial|previous|old|first)$/u.test(word))
      ? word : null;
  }
  return result;
}

const names = text => (text.match(/\b[A-Z][\p{L}\d_-]+\b/gu) ?? [])
  .filter(w => !/^(?:The|For|My|Our|Its|New|Use|It|This|That|Actually|Correction|Update|Now|From|Please|We|Remember|Current)$/u.test(w));
export function sameSubject(older, newer) {
  const a = words(older), b = words(newer);
  if (overlap(a, b) < 2) return false;
  const left = qualifiers(older, a), right = qualifiers(newer, b);
  for (const [noun, before] of left) {
    const after = right.get(noun);
    if (before && after && before !== after && !a.has(after) && !b.has(before)) return false;
  }
  const subjects = names(older).filter(s => a.has(s.toLowerCase()));
  return !subjects.length || !names(newer).some(s => b.has(s.toLowerCase())) || subjects.some(s => b.has(s.toLowerCase()));
}

export function superseded(query, rows) {
  const omit = new Set();
  const focus = timeFocus(query);
  if (focus === 'history') return omit;
  const keys = words(query);
  if (keys.size < 2) return omit;
  // Structured declarations have their own lineage validator. Do not
  // discard a long multi-topic turn based on a match in one sentence.
  const ordered = rows.filter(row => row.at >= 0 && row.text.length <= 720 && !structured(row.text)).sort((a, b) => b.at - a.at);
  if (focus === 'original') {
    // A question about the original value needs a pre-change statement.
    // Only set aside later revisions and their follow-ups if one is present.
    const original = ordered.findLast(row => !question(row.text) && !isRevision(row.text) && sameSubject(query, row.text));
    if (!original) return omit;
    for (const row of ordered) {
      if (row.at > original.at && (isRevision(row.text) || question(row.text))
          && sameSubject(query, row.text) && sameSubject(original.text, row.text)) omit.add(row.item);
    }
    return omit;
  }
  const updates = [];
  for (const row of ordered) {
    const terms = words(row.text);
    if (overlap(keys, terms) < 2) continue;
    for (const newer of updates) {
      if (newer.at <= row.at || [...keys].some(key => terms.has(key) && !newer.terms.has(key))) continue;
      if (sameSubject(row.text, newer.text)) { omit.add(row.item); break; }
    }
    if (!omit.has(row.item) && isRevision(row.text) && sameSubject(query, row.text)) {
      updates.push({ text: row.text, at: row.at, terms });
    }
  }
  // A question about an old value can be more recent than the update.
  // Its generated answer should not reintroduce that value on the next
  // current-state request. Keep explicit history and comparisons above.
  for (const row of ordered) {
    if (!question(row.text) || timeFocus(row.text) === 'current') continue;
    if (updates.some(change => sameSubject(row.text, change.text))) omit.add(row.item);
  }
  return omit;
}

// Filter only the copy sent to inference. An earlier assistant answer often
// repeats the old value, so keep or omit its whole exchange together. The
// user's current message and the persistent transcript are never rewritten.
export function currentExchanges(turns, excluded) {
  if (!excluded.size) return turns;
  let keep = true;
  return turns.filter(turn => {
    if (turn.role === 'user') keep = !excluded.has(turn);
    return keep;
  });
}
