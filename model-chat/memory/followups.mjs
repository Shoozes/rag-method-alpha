import { asksFor, namedSubjects, noteKey, noteParts, noteQuestion, requestedFields, resolveNotes } from './fields.mjs';
import { bindChange, questionText, repairQuestion } from './phrasing.mjs';

const clarification = /^I (?:mean|meant|was referring to)\b/iu;
const relative = /^(?:and |but |so )?(?:now|currently|originally|before that|the other one)\??$/iu;
const other = /\bthe other (?:one|[a-z]+)\b/iu;
const fragment = /^(?:and|but|so)\s+(?:the |its )?[\p{L} -]{1,48}\?$/iu;
const ambiguous = () => ({ clarify: true, ids: [] });
const framing = new Set(('a an the and but so who what which when where how is are be was were does did do will ' +
  'my our it its that there one other about in at on to for of now current currently latest original originally ' +
  'first initial just before previous preceding last confirmed most recent change update correction start begin leave depart ' +
  'arrive end time day date number please tell me give remind again still').split(' '));

// A shared field is not enough to carry a subject across a new name.
function shortQuestion(query, fields) {
  const words = text => text.toLowerCase().match(/[\p{L}\d-]+/gu) ?? [];
  const keys = new Set(fields.flatMap(words));
  return words(query).every(word => framing.has(word) || keys.has(word) || keys.has(word.replace(/(?:ing|s)$/u, '')));
}

// Reconstruct focus from authored turns, including after reload. This pass
// selects source IDs only. Dispatch must still admit and verify the quotes.
export function noteRequest(turns, blocked) {
  const last = turns.at(-1);
  if (!last || last.content.length > 360 || blocked.has(last.id)) return;
  const question = questionText(last.content);
  if (!(noteQuestion(question) || clarification.test(question) || relative.test(question) || fragment.test(question))) return;
  const history = turns.slice(-512, -1).filter(t => t.role === 'user');
  const notes = [];
  let focus, pending;
  for (const [at, turn] of [...history, last].entries()) {
    const raw = turn.content;
    const excluded = blocked.has(turn.id);
    const parts = excluded ? [] : noteParts(raw);
    if (excluded || (!parts.length && raw.length > 360)) {
      focus = pending = undefined;
      continue;
    }
    if (parts.length) {
      const subjects = new Set();
      for (const { note, offsets } of parts) {
        const row = bindChange({ at, turn, note, offsets }, notes);
        if (!row) continue;
        notes.push(row);
        subjects.add(row.note.subject.toLowerCase());
      }
      const names = [...subjects];
      focus = at < history.length - 12 ? undefined : { names, keys: [] };
      pending = undefined;
      continue;
    }
    if (at < history.length - 12 || !notes.length) continue;
    const plain = questionText(raw);
    const text = repairQuestion(plain, notes);
    if (text === undefined) {
      if (turn === last) return ambiguous();
      focus = undefined;
      pending = plain;
      continue;
    }
    const named = namedSubjects(text, notes);
    let names = named, query = text, steps = 1;
    if (clarification.test(text) && pending && named.length === 1) {
      query = pending + ' for ' + named[0];
    } else if (!named.length) {
      const fields = notes.flatMap(row => row.note.fields.map(f => f.key));
      const short = /\bthe (code|time)\b/iu.exec(text)?.[1].toLowerCase();
      const fieldMatch = fields.some(key => asksFor(text, key) || short && key.toLowerCase().endsWith(' ' + short));
      if (fragment.test(text) && !noteQuestion(text) && fieldMatch) {
        query = text.replace(/^\w+\s+/u, 'What is ');
      }
      const implicit = relative.test(text) || noteQuestion(query) && (
        /\b(?:it|its|there|that (?:one|change|update|correction)|the other one)\b/iu.test(text) ||
        fieldMatch && !/\b(?:for|of|on|about|in|to)\s+\w/iu.test(text));
      if (!implicit || !focus) {
        const unclear = fieldMatch && noteQuestion(query) && /\bfor (?:the|my|our) [\p{L}\d]/iu.test(text)
          || implicit && (other.test(text) || relative.test(text)
          || fieldMatch && /\b(?:it|its|there|that one)\b/iu.test(text));
        if (turn === last && unclear) return ambiguous();
        focus = undefined;
        pending = unclear ? query : undefined;
        continue;
      }
      names = focus.names;
      if (fieldMatch && !shortQuestion(text, fields)) {
        if (turn === last) return ambiguous();
        focus = pending = undefined;
        continue;
      }
      if (other.test(text) && names.length === 1) {
        const options = new Set(notes.map(row => row.note.subject.toLowerCase()));
        options.delete(names[0]);
        names = [...options];
      }
      if (relative.test(text) || other.test(text) && !fieldMatch) {
        if (!focus.keys.length) {
          if (turn === last) return ambiguous();
          focus = pending = undefined;
          continue;
        }
        const period = /originally/iu.test(text) ? 'original' : /before that/iu.test(text) ? 'previous' : 'current';
        if (period === 'previous') steps += focus.steps ?? 0;
        query = 'What is the ' + period + ' ' + focus.keys.join(' and ');
      }
      if (names.length !== 1) {
        if (turn === last) return ambiguous();
        pending = query;
        focus = undefined;
        continue;
      }
      query += ' for ' + names[0];
    }
    pending = undefined;
    if (!noteQuestion(query)) { focus = undefined; continue; }
    const keys = new Set();
    for (const row of notes) {
      if (!names.includes(row.note.subject.toLowerCase())) continue;
      for (const field of row.note.fields) if (asksFor(query, field.key)) keys.add(field.key.toLowerCase());
    }
    focus = { names, keys: [...keys], steps: /\b(?:old|previous|preceding|before)\b/iu.test(query) ? steps : 0 };
    if (turn === last) {
      const plan = resolveNotes(query, notes, steps);
      if (!plan) return;
      const ids = plan.rows.map(row => row.turn.id);
      const key = row => noteKey(row.turn.id, row.offsets);
      const targets = plan.rows.map(key);
      return { query, ids, steps, targets, fields: requestedFields(plan),
        preferred: [...new Set([...targets, ...(plan.chronology ?? []).map(key)])] };
    }
  }
}
