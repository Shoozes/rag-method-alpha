// Normalize conversational framing only for interpretation. The model input,
// saved messages, citation offsets and quoted values use the authored text.
export const withoutAside = text => text.replace(/^(?:(?:hey|hi|oh|oops|ok(?:ay)?|wait|sorry|ugh|well|so(?=,)|also(?=,)|anyway|hang on|almost forgot|switching (?:gears|topics)|(?:different|another|new) topic|change of (?:subject|topic)|quick (?:question|check|sanity check))\b[\s!,.:…—–-]+)+/iu, '');

// Allow a substituted letter only in known vocabulary, never in a subject,
// an arbitrary user label, a number or an identifier.
const vocabulary = new Set(['where', 'which', 'correction', 'venue', 'location', 'address', 'departure', 'arrival',
  'hosting', 'leading', 'driving', 'organizing', 'coordinating']);
function slip(a, b, label = false) {
  if (!/^[a-z]{4,32}$/u.test(a) || !/^[a-z]{4,32}$/u.test(b) || a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length < b.length) [a, b] = [b, a];
  if (a === b + 's') return false;
  let i = 0;
  while (a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i + 1) === b.slice(i);
  if (label && vocabulary.has(b) && i > 0 && a.slice(i + 1) === b.slice(i + 1)) return true;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

function nearest(word, choices) {
  if (choices.has(word)) return word;
  const candidates = [...choices].filter(key => slip(word, key, true));
  return candidates.length === 1 ? candidates[0] : word;
}

const questions = new Set(['what', 'where', 'when', 'which']);
export function noteText(text) {
  return withoutAside(text)
    .replace(/^(?:scratch that|final correction)\b[\s,:!—–-]+/iu, 'Correction: ')
    .replace(/^[a-z]+(?=[\s,:—–-])/iu, word => slip(word.toLowerCase(), 'correction', true) ? 'Correction' : word);
}

export function questionText(text) {
  return withoutAside(text)
    .replace(/^back to ([^.,:?!—–]{1,54})[.,:—–]\s*(.+?)\??$/iu, (_, name, question) =>
      question.replace(/^and (?:the |its )?/iu, 'What is the ') + ' for ' + name.trim())
    .replace(/\b(what|where|when|who)s\b(?=\s)/giu, '$1 is')
    .replace(/^w(?:h[a-z]+|[a-z]h[a-z]+)(?=['’]s\b|\s)/iu, word => {
      const key = nearest(word.toLowerCase(), questions);
      return key === word.toLowerCase() ? word : key;
    })
    .replace(/^(?:can|could|would) you (?:please )?(?:tell|remind) me (?=(?:who|what|where|when|why|which|how)\b)/iu, '')
    .replace(/^(?:(?:do (?:we|you) know|any idea|remind me) )(?=(?:who|what|where|when|why|which|how)\b)/iu, '')
    .replace(/\b(who|what|where|when|how)['’]s\b/giu, '$1 is')
    .replace(/^(?:what|where|when) was (?:it|that) before that\??$/iu, 'before that?')
    .replace(/\bbefore the (?:move|change|update|correction)\??$/iu, 'before that?');
}

// Only one word in the label can differ. Subject matches additionally
// require an unchanged neighboring word.
function nearName(actual, expected, label = false) {
  if (actual.length !== expected.length) return false;
  let changes = 0;
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] === expected[i]) continue;
    if (++changes > 1 || expected[i].length < 5 || !slip(actual[i], expected[i], label)) return false;
  }
  return changes === 1;
}

export function repairQuestion(text, notes) {
  const names = [...new Set(notes.map(row => row.note.subject.toLowerCase()))]
    .map(name => name.split(/\s+/u)).sort((a, b) => b.length - a.length);
  // An isolated revision can still answer an exact question. Don't use it
  // as a spelling reference if the introducing message is unavailable.
  const introduced = new Set(), exactLabels = new Set(), labels = new Set(Object.keys(role));
  for (const row of notes) for (const field of row.note.fields) {
    const original = !field.revised && !field.disputed;
    if (original) introduced.add(row.note.subject.toLowerCase());
    for (const word of field.key.toLowerCase().split(/\s+/u)) {
      exactLabels.add(word);
      if (original && word.length >= 5) labels.add(word);
    }
  }
  const spans = [...text.matchAll(/[\p{L}\d-]+/gu)], words = spans.map(m => m[0].toLowerCase());
  let result = '', offset = 0;
  for (let i = 0; i < words.length; i++) {
    const exact = names.find(parts => parts.every((part, j) => part === words[i + j]));
    if (exact) { i += exact.length - 1; continue; }
    const options = names.filter(parts => parts.length > 1 && nearName(words.slice(i, i + parts.length), parts));
    if (options.length > 1 || options.length && !introduced.has(options[0].join(' '))) return;
    if (!options.length && exactLabels.has(words[i])) continue;
    const replacement = options[0]?.join(' ') ?? nearest(words[i], labels);
    if (replacement === words[i]) continue;
    result += text.slice(offset, spans[i].index) + replacement;
    i += (options[0]?.length ?? 1) - 1;
    offset = spans[i].index + spans[i][0].length;
  }
  return result + text.slice(offset);
}

const clock = /^(?:(?:[01]?\d|2[0-3]):[0-5]\d(?: ?[ap]m)?|(?:0?[1-9]|1[0-2]) ?[ap]m|noon|midnight)$/iu;
const person = /^\p{Lu}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*){0,3}$/u;
const role = { hosting: 'host', leading: 'lead', driving: 'driver', organizing: 'organizer', coordinating: 'coordinator' };
const correction = /^(?:scratch that|change of plans|one more (?:change|update)|actually|correction|update|change)\b[\s,:!—–-]+/iu;

// Only keep a complete affirmative reading. Never turn a rejected alternative
// into a separate fact, or carry an unrecognized sentence into a value.
export function conversationalNote(text) {
  const prefix = correction.exec(text);
  const body = text.slice(prefix?.[0].length ?? 0);
  const clauses = body.split(/[.!;]\s+|,\s+(?:and\s+)?(?=\p{Lu}[\p{L}'’-]*\s)/u);
  if (/^(?:I['’]m|I am|we['’]re|we are) (?:planning|organizing|juggling|coordinating)\b/iu.test(clauses[0]) && clauses.length > 1) clauses.shift();
  const first = clauses.shift().replace(/[.!]$/u, '');
  const fields = [];
  const add = (key, value, revised = true) => fields.push({ key, value, revised });
  let subject;
  const place = /^(.+?) (is (?:in|at)|(?:has )?moved to|is now (?:in|at)) (.+)$/iu.exec(first);
  const tagged = /^(.+?) (?:correction|update):\s*(.+)$/iu.exec(first);
  const reverse = /^(.+?) (?:for|of) (.+?) (?:is now|has changed to|changed to) (.+)$/iu.exec(first);
  const swap = /^for (.+?)[,:]?\s+it['’]s (.+?) instead of (.+?) as (?:the )?([\p{L} -]+)$/iu.exec(first);
  if (place) {
    subject = place[1];
    const revised = Boolean(prefix) || /moved|now/iu.test(place[2]);
    const parts = place[3].split(/ (?:at|in) /iu);
    if (parts.length > 2) return;
    if (clock.test(parts[0])) parts.reverse();
    const [venue, time] = parts;
    if ((time && !clock.test(time)) || clock.test(venue) || /\d:\d|,\s|\b(?:and|instead|except|unless)\b/iu.test(venue)) return;
    if (!/^(?:the )?[\p{Lu}\d]/u.test(venue) && !/\b(?:hall|park|room|studio|gate|floor|building|theat(?:er|re)|plaza)\b/iu.test(venue)) return;
    add('venue', venue, revised);
    if (time) add('start time', time, revised);
  } else if (tagged) {
    subject = tagged[1];
    const shorthand = /^it['’]s (.+?) (?:instead of|rather than) (.+)$/iu.exec(tagged[2]);
    if (shorthand) {
      const [, value, previous] = shorthand;
      if (!clock.test(value) || !clock.test(previous)) return;
      fields.push({ key: 'time', value, revised: true, previous });
    } else {
      const pair = /^(?:the )?(.+?)(?:['’]s| is| changed to) (?:now )?(.+?)(?: now)?(?:, not .+)?$/iu.exec(tagged[2]);
      if (!pair) return;
      add(pair[1], pair[2]);
    }
  } else if (reverse) {
    subject = reverse[2];
    add(reverse[1].replace(/^(?:the|my|our) /iu, ''), reverse[3].replace(/, not .+$/iu, ''));
  } else if (swap) {
    subject = swap[1];
    if (!person.test(swap[2]) || !person.test(swap[3])) return;
    add(swap[4], swap[2]);
  } else return;
  for (const clause of clauses) {
    if (/^(?:same (?:time|place|day)(?: though)?|(?:nothing else|just the [\p{L} ]+) changed|my mistake|the [\p{L} ]+ didn['’]t change)[.!]?$/iu.test(clause)) continue;
    const lead = /^(.+?) is (hosting|leading|driving|organizing|coordinating) (?:it|that one|this one)[.!]?$/iu.exec(clause);
    if (!lead || !person.test(lead[1])) return;
    add(role[lead[2].toLowerCase()], lead[1], Boolean(prefix));
  }
  if (fields.some(field => /\b(?:instead|except|unless|unchanged|unknown|unassigned|tbd)\b/iu.test(field.value))) return;
  return { subject, fields };
}

// A typo can affect the subject or the field of a correction, never both.
// Keep the exact user statement establishing that label as a prerequisite.
function bindLabel(row, earlier) {
  const [field] = row.note.fields;
  if (!field.revised || row.note.fields.length !== 1) return row;
  const name = row.note.subject.toLowerCase(), key = field.key.toLowerCase();
  const owner = earlier.filter(s => s.note.subject.toLowerCase() === name);
  const matches = new Map();
  if (owner.length) {
    const words = key.split(/\s+/u);
    for (const source of owner) for (const item of source.note.fields) {
      const known = item.key.toLowerCase();
      if (known === key) return row;
      if (!item.revised && !item.disputed && !matches.has(known) && nearName(words, known.split(/\s+/u), true)) {
        matches.set(known, { source, item });
      }
    }
    if (matches.size !== 1) return row;
    const [{ source, item }] = matches.values();
    return { ...row, basis: source, note: { ...row.note, fields: [{ ...field, key: item.key }] } };
  }
  const words = name.split(/\s+/u);
  if (words.length < 2) return row;
  for (const source of earlier) {
    const subject = source.note.subject.toLowerCase();
    if (!matches.has(subject) && nearName(words, subject.split(/\s+/u))) matches.set(subject, source);
  }
  if (matches.size !== 1) return row;
  const [basis] = matches.values();
  if (!basis.note.fields.some(item => !item.revised && !item.disputed && item.key.toLowerCase() === key)) return row;
  return { ...row, basis, note: { ...row.note, subject: basis.note.subject } };
}

// A shorthand change such as “it's 08:10 instead of 07:30” needs one
// matching prior subject, field and value. The old line is required at
// dispatch as well as the correction, even after compaction.
export function bindChange(row, earlier) {
  const field = row.note.fields[0];
  const name = row.note.subject.toLowerCase();
  if (!field.previous) return bindLabel(row, earlier);
  const candidates = new Map();
  for (const source of earlier) {
    const subject = source.note.subject.toLowerCase();
    const route = /^(.+?) to (.+)$/u.exec(subject);
    if (subject !== name && (!route || route[2] + ' ' + route[1] !== name)) continue;
    for (const item of source.note.fields) {
      if (/\btime$/iu.test(item.key)) candidates.set(subject + ':' + item.key.toLowerCase(), { source, item });
    }
  }
  const matches = [...candidates.values()].filter(({ item }) => item.value === field.previous);
  if (matches.length !== 1) return;
  const { source, item } = matches[0];
  return { ...row, basis: source, note: { subject: source.note.subject, fields: [{ ...field, key: item.key }] } };
}
