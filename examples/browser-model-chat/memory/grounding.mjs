import { isRevision, sameSubject, timeFocus } from './recall.mjs';
import { noteKey, noteParts, noteQuestion, noteReply, provisional, requestedFields, resolveNotes } from './fields.mjs';
import { bindChange } from './phrasing.mjs';

const terms = text => text.toLowerCase().match(/[\p{L}\d-]+/gu) ?? [];
const framing = new Set(('a an the of on in to at for my our i its is are was were did do what where which tell me give remind ' +
  'original current latest now first then and just only number value please').split(' '));

// Restrict the short-answer path to explicit user facts. Never search the
// transcript for a better answer after dispatch or use a model echo as proof.
function fact(text) {
  if (text.length > 320 || provisional(text) || /[?\n<>[\]{}*\x60]|\b(?:if|suppose|imagine|might|probably|maybe|not|never|either|or|instead of|pending|heard|think|believe|unless)\b/iu.test(text)) return;
  const quote = text.replace(/\s+(?:Just acknowledge|Please remember (?:that|this)|Use this (?:new )?\w+ from now on)\.?$/iu, '');
  if (!isRevision(quote) && (!/^(?:the|my|our|for|I)\s/iu.test(quote) || /[.!]\s/u.test(quote))) return;
  if (/^(?:update|change|move|replace|set) (?:the|my|our)\b|\b(?:need|want|please|calculate|explain|generate|write|solve|could|would)\b/iu.test(quote)) return;
  if (!/\b(?:is|was|has|have|put|moved|changed|now|called)\b/iu.test(quote)) return;
  const values = quote.match(/\b[\p{L}\d-]*\d[\p{L}\d-]*\b/gu) ?? [];
  if (values.length > 1) return;
  const value = values[0] ?? quote.match(/\b(?:is|now|changed to|called)\s+(?:now\s+)?([\p{L}-]{2,32})[.!]?$/iu)?.[1];
  if (value && terms(quote).at(-1) !== value.toLowerCase()) return;
  if (value) return { quote, value, revision: isRevision(quote) };
}

const ackOnly = text => /(?:^|[.!]\s+|\n)\s*(?:please\s+)?(?:just acknowledge(?: (?:it|this))?(?: with| by saying)?|reply (?:with )?only(?: with)?)\s*["“]?got it[.!]?["”]?[.!]?\s*$/iu.test(text);

export function memoryStatement(text) {
  return ackOnly(text) || Boolean(noteParts(text).length || provisional(text) || fact(text)) || (text.length <= 320 && !/[?\n<>[\]{}*\x60]/u.test(text)
    && /^(?:the|my|our|for|I)\s.+\.\s+(?:please remember (?:that|this)|just acknowledge)\.?$/iu.test(text));
}

export async function answerEvidence({ state, recent, hits, summary, queryTurn, hashText, request }) {
  const unavailable = { ask: true, sources: [], plan: { rows: [], clarify: Boolean(request?.clarify) } };
  if (request?.clarify) return unavailable;
  const query = request?.query ?? queryTurn.content;
  // Acknowledge a batch once. Cite its individual lines when asked for facts.
  const parts = noteParts(query);
  if (ackOnly(query) || parts.length > 1 || parts.some(part => part.note.fields.some(f => f.disputed))) {
    return { ask: false, sources: [], acknowledge: true };
  }
  const focus = timeFocus(query);
  const ask = noteQuestion(query);
  const compare = focus === 'history' && /\boriginal\b/iu.test(query) && /\bcurrent\b/iu.test(query);
  const complex = ask && !compare && (focus === 'history' || /\b(?:and|or|why|explain|describe)\b/iu.test(query));
  if (!ask && !memoryStatement(query)) return;
  const matches = new Map(), notes = [];
  const requested = terms(query.split('?')[0]).filter(word => !framing.has(word));
  function consider(turnId, text, ref) {
    const row = ask ? !complex && fact(text) : { quote: text, revision: isRevision(text) };
    const at = state.turns.findIndex(t => t.id === turnId);
    const turn = state.turns[at];
    const offsets = ref?.offsets ?? { start: 0, end: text.length, unit: 'utf16' };
    if (turn?.role !== 'user' || offsets.unit !== 'utf16' || offsets.start < 0 ||
        offsets.end > turn.content.length || turn.content.slice(offsets.start, offsets.end) !== text) return;
    const source = { at, turn, text, offsets, ref };
    if (ask) {
      for (const part of noteParts(turn.content)) {
        if (ref && (offsets.start !== part.offsets.start || offsets.end !== part.offsets.end)) continue;
        const key = noteKey(turnId, part.offsets);
        if (notes.some(item => item.key === key)) continue;
        notes.push({ ...source, ...part, key, text: part.quote, revision: part.note.fields.some(f => f.revised) });
      }
    }
    if (!row || (ask && !sameSubject(query, text))) return;
    // A shared subject alone cannot answer a question about another field.
    const available = new Set(terms(row.quote));
    if (ask && !requested.every(word => available.has(word) || (word.endsWith('s') && available.has(word.slice(0, -1))))) return;
    matches.set(turnId, { ...row, ...source });
  }
  for (const turn of recent) {
    if (turn.role === 'user' && (ask ? turn.id !== queryTurn.id : turn.id === queryTurn.id)) consider(turn.id, turn.content);
  }
  if (ask) {
    for (const item of summary?.items ?? []) consider(item.turnId, item.quote, item);
    for (const hit of hits) {
      if (hit.role !== 'user') continue;
      if (hit.kind === 'conversation') consider(hit.turnId, hit.text, hit);
      const ref = hit.quoteSource;
      if (hit.scope === 'persona' && ref && ref.actorId === state.actorId && ref.conversationId === state.conversationId) {
        consider(ref.turnId, hit.text, ref);
      }
    }
  }
  // Rebuild the same relationships from admitted user quotes only. Retrieval
  // order need not match the order in which the user supplied the changes.
  const bound = [];
  for (const row of notes.sort((a, b) => a.at - b.at || a.offsets.start - b.offsets.start)) {
    const resolved = bindChange(row, bound);
    if (resolved) bound.push(resolved);
  }
  const plan = resolveNotes(query, bound, request?.steps);
  // Never substitute an older or partial quote for a requested version that
  // did not fit. Only the admitted, hash-checked rows below supply values.
  if (request && (!plan || !request.targets.length || plan.rows.length !== request.targets.length ||
      plan.rows.some(row => !request.targets.includes(row.key)) || requestedFields(plan) !== request.fields ||
      request.preferred.some(key => !bound.some(row => row.key === key)))) return unavailable;
  for (const row of plan?.chronology ?? []) {
    if (row.ref && (row.ref.turnHash !== await hashText(row.turn.content) ||
        (row.ref.lineHash ?? row.ref.sourceRefs?.[0]?.lineHash) !== await hashText(row.text))) return unavailable;
  }
  const ordered = [...matches.values()].sort((a, b) => a.at - b.at);
  const original = ordered.find(row => !row.revision);
  const latest = ordered.findLast(row => row.revision);
  const selected = plan?.rows ?? (compare ? [original, latest] : focus === 'original' ? [original]
    : [latest ?? (ordered.length === 1 ? original : undefined)]);
  if (selected.some(row => !row) || (!plan && compare && original.at >= latest.at)) return;
  const sources = [];
  for (const { turn, text, offsets, ref, revision, quote, value } of selected) {
    const turnHash = await hashText(turn.content);
    const lineHash = await hashText(text);
    if (ref && (ref.turnHash !== turnHash || (ref.lineHash ?? ref.sourceRefs?.[0]?.lineHash) !== lineHash)) return plan ? unavailable : undefined;
    const label = revision ? 'correction' : plan ? 'note' : focus === 'original' || compare ? 'original' : 'fact';
    const suffix = offsets.start || offsets.end !== turn.content.length ? '.' + offsets.start : '';
    sources.push({ quote, value, reference: { key: label + '.' + turn.id + suffix, turnId: turn.id, turnHash, offsets, lineHash } });
  }
  return { ask, sources, plan };
}

// Keep only a supported model sentence or value. If the model blends a
// guess into the claim, show the exact user wording with explicit attribution.
export function groundedReply(answer, evidence) {
  if (!evidence) return answer;
  if (evidence.acknowledge) return 'Got it.';
  if (evidence.plan) return noteReply(answer, evidence.plan);
  const { sources, ask } = evidence;
  const excerpts = () => sources.map(row => 'You wrote: “' + row.quote + '”').join('\n\n');
  if (!ask) return answer.match(/^(?:ok(?:ay)?|got it|noted|understood|acknowledged)(?:[.!]|$)/iu)?.[0] ?? excerpts();
  const lines = answer.trim().split(/(?<=[.!?])\s+|\n+/u);
  const accepted = [];
  for (const [index, { value, quote }] of sources.entries()) {
    const line = lines[index]?.replace(/\*\*/gu, '').trim();
    const words = terms(line ?? '');
    const known = new Set(terms(quote));
    const supported = line && /^[\p{L}\d \t,:-]+[.!]?$/u.test(line) && words.at(-1) === value.toLowerCase() &&
      words.every(word => known.has(word) || /^(?:a|an|the|on|of|for|your|you|in|is|was|has|it|its|number|answer|now|current|original)$/u.test(word));
    const original = sources[index].reference.key.startsWith('original.');
    if (!supported || (original ? /\b(?:now|current|latest)\b/iu : /\b(?:original|previous|old)\b/iu).test(line)) {
      return excerpts();
    }
    accepted.push(line);
  }
  return accepted.join(' ');
}
