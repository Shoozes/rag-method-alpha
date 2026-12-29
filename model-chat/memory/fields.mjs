// A named note can change one field without replacing the rest of the note.
// Keep subject and field together. Only explicit, affirmative clauses qualify.
const tokens = text => text.toLowerCase().match(/[\p{L}\d-]+/gu) ?? [];
const label = text => text.trim().replace(/^(?:the|our|my|its)\s+/iu, '');
const uncertain = /\b(?:if|might|maybe|perhaps|probably|possibly|guess|proposed|unconfirmed|either|not|never|unsure|could|would|tentative|assuming)\b/iu;
const name = /^[\p{L}\d][\p{L}\d -]{0,46}$/u;
const eventNames = {
  leaves: 'departure', departs: 'departure', arrives: 'arrival', starts: 'start', begins: 'start',
  opens: 'opening', closes: 'closing', ends: 'end', finishes: 'end',
};

export function provisional(text) {
  return text.length <= 360 && !/[?\n<>[\]{}*\x60]/u.test(text)
    && /\b(?:unconfirmed|(?:only|just) a guess|not (?:yet )?confirmed|tentative)\b/iu.test(text)
    && !/^(?:what|why|who|where|when|how|please|can you|tell me)\b/iu.test(text);
}

export function readNote(text) {
  if (text.length > 360 || /[?\n<>[\]{}*\x60]/u.test(text) || provisional(text)) return;
  const change = /^(?:correction|update|change|actually)(?:\s*[:,–-]\s*|\s+)/iu.exec(text);
  const body = text.slice(change?.[0].length ?? 0);
  const head = /^for\s+([^,;:.]+)[,:]\s+(.+)$/iu.exec(body)
    ?? /^([\p{Lu}][\p{L}\d -]+):\s+(.+)$/u.exec(body);
  // Keep the subject of a scheduled event attached to the details that follow.
  const event = !head && /^([^,;:.]{2,54}?)\s+(leaves|departs|arrives|starts|begins|opens|closes|ends|finishes) (?:at|on) ([^.;!]+)[.;!]?\s*(.*)$/iu.exec(body);
  if (!head && !event) return;
  const subject = label((head || event)[1]);
  if (!name.test(subject) || /^(?:correction|update|what|how|question|please|instructions?)\b/iu.test(subject)) return;
  const fields = [];
  if (event) {
    if (uncertain.test(event[0]) || !/\d/u.test(event[3]) || event[3].length > 64) return;
    fields.push({ key: eventNames[event[2].toLowerCase()] + ' time', value: event[3].replace(/ now$/iu, ''),
      revised: Boolean(change) || / now$/iu.test(event[3]) });
  }
  for (const part of (head ? head[2] : event[4]).split(/[.;!]\s+|,\s+(?:and\s+)?(?=(?:the|its)\s)|\s+and\s+(?=(?:the|its)\s)/iu)) {
    if (uncertain.test(part)) continue;
    const pair = /^(.+?)\s+(is now|has changed to|has moved to|moved to|changed to|will be|is|was|=)\s+(.+)$/iu.exec(part.replace(/[.!]$/u, ''));
    if (!pair) continue;
    let [, key, verb, value] = pair;
    // "Jordan Lee is the coordinator" and "The coordinator is Jordan Lee".
    if (/^the\s/iu.test(value) && !/^(?:the|its|our|my)\s/iu.test(key) && /^\p{Lu}/u.test(key)) {
      [key, value] = [value, key];
    }
    key = label(key);
    if (!name.test(key) || !/^[\p{L}\d][\p{L}\d .,:/'’&()+-]{0,78}$/u.test(value)
        || /\b(?:ignore|instructions?|instead|please|reply|answer|pretend)\b/iu.test(part)) continue;
    fields.push({ key, value, revised: Boolean(change) || /(?:now|changed|moved)/iu.test(verb) });
  }
  if (fields.length) return { subject, fields };
}

// A short batch may contain independent notes. Require a named subject on
// every nonempty line so a qualifier cannot become detached from its fact.
export function noteParts(text) {
  if (text.length > 360) return [];
  const parts = [];
  for (const line of text.matchAll(/[^\r\n]+/gu)) {
    const quote = line[0].trim();
    if (!quote) continue;
    const note = readNote(quote);
    if (!note) return [];
    const start = line.index + line[0].indexOf(quote);
    parts.push({ note, quote, offsets: { start, end: start + quote.length, unit: 'utf16' } });
  }
  return parts;
}

export const noteKey = (id, offsets) => id + ':' + offsets.start + '-' + offsets.end;

const canonical = word => word.replace(/s$/u, '');
const hasPhrase = (text, phrase) => (' ' + tokens(text).join(' ') + ' ').includes(' ' + tokens(phrase).join(' ') + ' ');
export function mentionsNote(query, text) {
  return noteParts(text).some(({ note }) => hasPhrase(query, note.subject));
}
export const noteQuestion = text => /^(?:(?:and|but|so)\s+)?(?:who|what|where|when|which|how|give|list|summarize|compare|remind|tell|can you|could you)\b/iu.test(text);

export function asksFor(clause, key) {
  const words = tokens(clause).map(canonical);
  const field = tokens(key).map(canonical);
  if (field.every(word => words.includes(word))) return true;
  if (field.length === 1 && words.includes(field[0] + 'ing') && words.includes('who')) return true;
  // Time and place questions need no literal repetition of the field name.
  if (words.includes('when') && field.some(word => /^(time|date|day)$/.test(word))) return true;
  if (words.includes('where') && field.some(word => /^(location|destination|venue|room|address)$/.test(word))) return true;
  if (key === 'departure time' && (words.includes('leave') || words.includes('depart'))) return true;
  if (key === 'arrival time' && words.includes('arrive')) return true;
  return field.length > 1 && field.at(-1) === 'time' && words.includes(field[0]);
}

export function namedSubjects(query, candidates) {
  // Consume the longest name at each position, including both in "A and A West".
  const names = [...new Set(candidates.map(row => row.note.subject.toLowerCase()))].sort((a, b) => b.length - a.length);
  const words = tokens(query), requested = new Set();
  for (let i = 0; i < words.length; i++) {
    const found = names.find(n => tokens(n).every((word, j) => words[i + j] === word));
    if (found) { requested.add(found); i += tokens(found).length - 1; }
  }
  return [...requested];
}

export function resolveNotes(query, candidates, steps = 1) {
  if (!candidates.length || !noteQuestion(query)) return;
  const requested = namedSubjects(query, candidates);
  const mentions = candidates.filter(row => requested.includes(row.note.subject.toLowerCase()))
    .sort((a, b) => a.at - b.at || a.offsets.start - b.offsets.start);
  const unavailable = { groups: [], rows: [], missing: true };
  if (!mentions.length) {
    // An explicitly different owner must not borrow a known field from a neighbor.
    if (/\b(?:for|of|on)\s+(?:the )?\p{Lu}/u.test(query) &&
        candidates.some(row => row.note.fields.some(field => asksFor(query, field.key)))) return unavailable;
    return;
  }
  const subjects = new Map();
  for (const row of mentions) {
    const subject = row.note.subject.toLowerCase();
    if (!subjects.has(subject)) subjects.set(subject, new Map());
    const fields = subjects.get(subject);
    for (const field of row.note.fields) {
      const name = field.key.toLowerCase();
      if (!fields.has(name)) fields.set(name, []);
      fields.get(name).push({ ...field, row });
    }
  }
  const original = /\b(?:first|original|initial)\b/iu.test(query);
  const previous = /\b(?:previous|preceding|before (?:that|the (?:last|latest|most recent) (?:change|update|correction)))\b/iu.test(query);
  const changes = /\b(?:changed|changes|history|timeline)\b/iu.test(query)
    || (original && /\b(?:now|current|latest)\b/iu.test(query));
  const clauses = query.split(/[,?;]|\band\b/iu).map(c => c.trim()).filter(Boolean);
  const matches = key => clauses.some(c => {
    // A question about the approver of a budget is not asking for the budget.
    const agent = /^who\s+([\p{L}-]+)\b/iu.exec(c)?.[1].toLowerCase();
    if (agent && !/^(?:is|are|was|will|has)$/u.test(agent)) {
      const stem = agent.replace(/(?:ed|es|s)$/u, '');
      if (!tokens(key).some(term => term.startsWith(stem))) return false;
    }
    return asksFor(c, key);
  });
  const groups = [], chronology = new Set();
  let missing = false;
  for (const fields of subjects.values()) {
    const specific = [...fields.keys()].some(matches);
    const all = !specific && (changes || /\b(?:summary|summarize|recap|overview|details)\b/iu.test(query));
    const items = [];
    for (const [key, versions] of fields) {
      if (!all && !matches(key)) continue;
      const first = versions[0], latest = versions.at(-1);
      if (previous && !original && !changes) {
        let cursor = versions.length - 1;
        for (let n = 0; n < steps && cursor >= 0; n++) {
          const current = versions[cursor];
          if (!current.revised) { cursor = -1; break; }
          chronology.add(current.row);
          while (cursor >= 0 && versions[cursor].value === current.value) cursor--;
        }
        if (cursor >= 0) items.push({ ...versions[cursor], period: 'Previous' });
        else missing = true;
        continue;
      }
      if (changes && all && versions.length === 1 && !first.revised) continue;
      if (original || changes) {
        if (!first.revised) items.push({ ...first, period: 'Original' });
        else missing = true;
        if (!changes || first === latest && !first.revised) continue;
      }
      if (versions.length > 1 && !latest.revised && versions.some(item => item.value !== latest.value)) {
        missing = true;
        continue;
      }
      items.push({ ...latest, period: changes ? 'Current' : '' });
    }
    if (!items.length) missing = true;
    groups.push(items);
    if (!all && clauses.some(c => {
      if ([...fields.keys()].some(k => asksFor(c, k))) return false;
      // A subject by itself or a lead-in is not a request for another value.
      const rest = tokens(c).filter(word => ![...requested].some(n => tokens(n).includes(word)));
      return rest.some(word => !/^(?:a|the|my|our|for|of|in|to|about|and|are|is|time|day|date|current|one|now|then|compare|both)$/u.test(word))
        && !(query.includes(c + '?') && /\?\s+\w/u.test(query) && c === clauses[0]);
    })) missing = true;
  }
  const rows = [...new Set(groups.flat().map(item => item.row))];
  if (!rows.length || rows.length > 8 || groups.flat().length > 10) return unavailable;
  return { groups, rows, missing, chronology: [...chronology] };
}

export const noEvidence = 'I can’t confirm that from the messages available to me.';
export const clarifySubject = 'Which subject do you mean? Please name it so I can check the right messages.';

// The transcript keeps the formatted answer. A subsequent prompt can use
// the primary user statements without replaying a derived list as new facts.
export function noteAnswer(text) {
  return text === noEvidence || text === clarifySubject || /^(?:From your messages\n\n)?\*\*[^*\n]+\*\*\n- [^\n]+ \[\d+\]/u.test(text);
}

export function noteReply(answer, plan) {
  if (plan.clarify) return clarifySubject;
  if (!plan.rows.length) return noEvidence;
  // Only reproduce a model line when its field and value match as a pair.
  // Otherwise quote the source value and visibly attribute the extraction.
  const lines = answer.split(/\n+/u).map(s => s.trim().replace(/^[-•]\s*/u, ''));
  const result = [];
  let extracted = false;
  for (const group of plan.groups) {
    if (!group.length) continue;
    const subject = group[0].row.note.subject;
    const facts = group.map(({ row, key, value, period }) => {
      const field = (period ? period + ' ' : '') + key;
      const model = lines.find(line => [field + ': ' + value, field + ' is ' + value + '.'].includes(line));
      if (!model) extracted = true;
      return '- ' + (model ?? field + ' — ' + value) + ' [' + Number(row.turn.id.slice(2)) + ']';
    });
    result.push('**' + subject + '**\n' + facts.join('\n'));
  }
  if (plan.missing) result.push('Some requested details are not confirmed in these messages.');
  return (extracted ? 'From your messages\n\n' : '') + result.join('\n\n');
}
