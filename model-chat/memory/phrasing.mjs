// Normalize conversational framing only for interpretation. The model input,
// saved messages, citation offsets and quoted values use the authored text.
export const withoutAside = text => text.replace(/^(?:(?:hey|hi|oh|oops|ok(?:ay)?|wait|sorry|ugh|well|so(?=,)|hang on|almost forgot|quick (?:question|check|sanity check))\b[\s!,.:…—–-]+)+/iu, '');

export function questionText(text) {
  return withoutAside(text)
    .replace(/^(?:can|could|would) you (?:please )?(?:tell|remind) me (?=(?:who|what|where|when|why|which|how)\b)/iu, '')
    .replace(/^(?:(?:do (?:we|you) know|any idea|remind me) )(?=(?:who|what|where|when|why|which|how)\b)/iu, '')
    .replace(/\b(who|what|where|when|how)['’]s\b/giu, '$1 is')
    .replace(/^(?:what|where|when) was (?:it|that) before that\??$/iu, 'before that?')
    .replace(/\bbefore the (?:move|change|update|correction)\??$/iu, 'before that?');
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

// A shorthand change such as “it's 08:10 instead of 07:30” needs one
// matching prior subject, field and value. The old line is required at
// dispatch as well as the correction, even after compaction.
export function bindChange(row, earlier) {
  const field = row.note.fields[0];
  if (!field.previous) return row;
  const name = row.note.subject.toLowerCase();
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
