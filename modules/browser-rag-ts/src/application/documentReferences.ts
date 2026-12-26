import { resolveApplicationReferences } from "../core/indexing/references.js";
import type { CandidateFilter } from "../core/retrieval/engine.js";
import { canonicalQueryText, tokens } from "../core/retrieval/scoring.js";
import { compareUnicodeScalars } from "../core/shared/scalarOrder.js";
import { DURABLE_CANDIDATE_LIMIT, MAX_REFERENCE_EXPANSION, type RagRecord } from "../core/shared/types.js";

const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
// Require a directory and extension. Resolve only complete imported paths, never URLs or suffixes.
const DOCUMENT_PATH = /(?:^|[\s:=,{]|\[(?=["']))[`"']?([\p{L}\p{N}_.-]+(?:[\\/][\p{L}\p{N}_.-]+)+\.[\p{L}\p{N}_-]+(?:#[\p{L}\p{N}_-]+)?)[`"']?(?=[.,;:\s}\]]|$)/gu;
const QUALIFIED_WIKI_LINK = /\[\[([^\]\n|#]+[\\/][^\]\n|#]+(?:#[^\]\n|]+)?)(?:\|[^\]\n]*)?\]\]/gu;
const IDENTIFIER_BOUNDARY = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu;
const MEMBER_HEADING = /^\s*\.?([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:[:(]|$)/u;
const DOCUMENT_PRIORITY = 100;
const HISTORICAL = /\b(?:archives?|archived|retired|superseded|obsolete|legacy|historical|history|deprecated)\b/u;
const STATUS = /^\s*["']?(?:status|state|lifecycle|version status)["']?\s*[:=]\s*["']?([\w-]+)/imu;
const CURRENT = /\b(?:current|active|live|production|deployed|approved|canonical)\b/u;

// A current project can itself be an archive. Keep explicit comparisons neutral.
function historicalIntent(label: string): boolean {
  const comparison = /\b(?:compare|comparison|versus|vs|between|against|and|or)\b/u.test(label);
  return HISTORICAL.test(CURRENT.test(label) && !comparison ? label.replace(/\barchive\b/gu, "") : label);
}

const TICKET = /\b(?:[A-Za-z]|[A-Za-z]+-)\d{2,}\b/gu;
const TICKET_FIELD = /^\s*(?:>\s*|[-+]\s+)?["']?(?:(?:ticket|issue|incident|case|record|change|tracking)(?:[ -]+(?:id|number|code|reference))?|id)["']?\s*[:=]\s*["']?\s*$/iu;
const ILLUSTRATIVE = /\b(?:examples?|samples?|drafts?)\b/u;

interface BodyTicketMatch {
  readonly record: RagRecord;
  readonly declared: boolean;
}

function preferBodyTickets(
  matches: readonly BodyTicketMatch[],
  intent: { readonly current: boolean; readonly historical: boolean; readonly illustrative: boolean },
  sources: { readonly current: ReadonlySet<string>; readonly historical: ReadonlySet<string>; readonly illustrative: ReadonlySet<string> },
): readonly string[] {
  const lanes = new Map<boolean, { record: RagRecord; strength: number; tied: boolean }>();
  for (const { record, declared } of matches) {
    const historical = sources.historical.has(record.source_id);
    const current = sources.current.has(record.source_id);
    if ((historical && !intent.historical) || (!historical && intent.historical && !intent.current)) continue;
    const illustrative = sources.illustrative.has(record.source_id) ||
      ILLUSTRATIVE.test(canonicalQueryText(String(record.metadata.heading ?? "")));
    if (illustrative && !intent.illustrative) continue;
    const linked = record.references.length > 0;
    // A field declares the ID. A prose mention needs another source cue.
    if (!declared && !((current || historical) && linked)) continue;
    const strength = Number(declared) * 4 + Number(current || historical) * 2 + Number(linked);
    const existing = lanes.get(historical);
    if (!existing || strength > existing.strength) {
      lanes.set(historical, { record, strength, tied: false });
    } else if (strength === existing.strength && existing.record.id !== record.id) {
      existing.tied = true;
    }
  }
  return [...lanes.values()].filter(({ tied }) => !tied).map(({ record }) => record.id);
}

function applyCompetition(
  records: readonly RagRecord[], terms: ReadonlySet<string>,
  priorities: ReadonlyMap<string, number>, sections: Map<string, number>,
): boolean {
  const frequencies = new Map<string, number>();
  const matches = new Map<RagRecord, string[]>();
  for (const record of records) {
    const overlap = tokens(record.text).filter((term) => terms.has(term));
    if (!overlap.length) continue;
    matches.set(record, overlap);
    for (const term of overlap) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  }
  const crowded = matches.size > DURABLE_CANDIDATE_LIMIT;
  // Under pressure, ubiquitous terms alone cannot distinguish a passage.
  if (crowded && [...frequencies.values()].some((n) => n < matches.size / 2)) {
    for (const [record, overlap] of matches) {
      if (!sections.has(record.id) && !record.references.length && !priorities.has(record.source_id) &&
          overlap.every((term) => frequencies.get(term)! > matches.size / 2)) {
        sections.set(record.id, -DOCUMENT_PRIORITY);
      }
    }
  }
  return crowded;
}

// A compound identifier can also be written as separate words. Ordinary
// filenames like "textures" are too ambiguous to act as query hints.
export function indexDocumentNames(records: readonly RagRecord[]) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const names = new Map<string, { source: string; phrase: string } | null>();
  const links = new Map<string, Set<string>>();
  const tickets = new Map<string, Set<string>>();
  const bodyTickets = new Map<string, BodyTicketMatch[]>();
  const members = new Map<string, RagRecord | null>();
  const anchors: RagRecord[] = [];
  const historical = new Set<string>();
  const current = new Set<string>();
  const illustrative = new Set<string>();
  for (const record of records) {
    if (record.metadata.chunk_index === 0) {
      const status = STATUS.exec(record.text)?.[1] ?? "";
      const label = canonicalQueryText(record.path + " " + record.metadata.heading + " " + status).replaceAll("_", " ");
      if (HISTORICAL.test(canonicalQueryText(record.path + " " + status).replaceAll("_", " ")) || historicalIntent(label)) historical.add(record.source_id);
      else if (CURRENT.test(label)) current.add(record.source_id);
      if (ILLUSTRATIVE.test(label)) illustrative.add(record.source_id);
      const stem = record.source_name.replace(/\.[^.]+$/u, "");
      const key = canonicalQueryText(stem);
      const phrase = canonicalQueryText(stem.replace(IDENTIFIER_BOUNDARY, " "));
      // Even a differently cased duplicate makes the source ambiguous.
      names.set(key, names.has(key) || key === phrase ? null : { source: record.source_id, phrase });
    }
    const headingTickets = new Set<string>();
    for (const [code] of String(record.metadata.heading ?? "").matchAll(TICKET)) {
      const key = canonicalQueryText(code);
      headingTickets.add(key);
      const ids = tickets.get(key) ?? new Set<string>();
      ids.add(record.id);
      tickets.set(key, ids);
    }
    const bodyMatches = new Map<string, boolean>();
    for (const match of record.text.matchAll(TICKET)) {
      const key = canonicalQueryText(match[0]);
      if (headingTickets.has(key)) continue;
      const lineStart = record.text.lastIndexOf("\n", match.index - 1) + 1;
      const declared = TICKET_FIELD.test(record.text.slice(lineStart, match.index).replace(/[*_`]/gu, " "));
      if (declared || !bodyMatches.has(key)) bodyMatches.set(key, declared);
    }
    for (const [key, declared] of bodyMatches) {
      const matches = bodyTickets.get(key) ?? [];
      matches.push({ record, declared });
      bodyTickets.set(key, matches);
    }
    const member = MEMBER_HEADING.exec(String(record.metadata.heading ?? ""));
    if (member) {
      const key = canonicalQueryText(record.source_name.replace(/\.[^.]+$/u, "") + "." + member[1]);
      const existing = members.get(key);
      if (existing === undefined) {
        members.set(key, record);
      } else if (existing !== null) {
        const sameSection = existing.source_id === record.source_id &&
          existing.metadata.section_index === record.metadata.section_index;
        if (!sameSection) {
          members.set(key, null);
        } else if (Number(record.metadata.chunk_index) < Number(existing.metadata.chunk_index)) {
          members.set(key, record);
        }
      }
    }
    if (record.references.length) anchors.push(record);
    for (const id of record.references) {
      const target = byId.get(id)?.source_id;
      if (!target || target === record.source_id) continue;
      const targets = links.get(record.source_id) ?? new Set<string>();
      targets.add(target);
      links.set(record.source_id, targets);
    }
  }

  return (query: string, maxLinks: number, topK = 5) => {
    const sections = new Map<string, number>();
    const normalized = canonicalQueryText(query);
    const words = " " + normalized.replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
    const intent = { current: CURRENT.test(words), historical: historicalIntent(words), illustrative: ILLUSTRATIVE.test(words) };
    const priorities = new Map<string, number>();
    for (const [name, match] of names) {
      if (match && (words.includes(` ${name} `) || words.includes(` ${match.phrase} `))) {
        priorities.set(match.source, DOCUMENT_PRIORITY);
      }
    }
    const named = [...priorities.keys()].sort(compareUnicodeScalars);
    // A comparison with older versions should keep both sides eligible at normal priority.
    if (!intent.historical && intent.current) {
      for (const id of historical) if (!priorities.has(id)) priorities.set(id, -DOCUMENT_PRIORITY);
      for (const id of current) priorities.set(id, DOCUMENT_PRIORITY);
      if (maxLinks > 0) {
        // Prefer citations from matching records, independent of import order.
        const terms = new Set(tokens(words));
        let crowded: boolean | undefined;
        const ranked = anchors.filter((record) => !historical.has(record.source_id))
          .map((record) => ({ record, overlap: tokens(record.text).filter((term) => terms.has(term)).length }))
          .filter(({ overlap }) => overlap > 0)
          .sort((a, b) => b.overlap - a.overlap || compareUnicodeScalars(a.record.id, b.record.id));
        // Follow only the cited chunks. Priority cannot admit a chunk without a retrieval signal.
        const visited = new Set<string>();
        for (const { record } of ranked) {
          const queue = [record];
          for (const anchor of queue) {
            if (visited.has(anchor.id)) continue;
            visited.add(anchor.id);
            for (const id of anchor.references) {
              const target = byId.get(id);
              if (!target || target.source_id === anchor.source_id || historical.has(target.source_id)
                || visited.has(id) || sections.get(id) === DOCUMENT_PRIORITY) continue;
              // A cited navigation record already receives the reference signal.
              // Spend the section allowance on its destinations instead.
              if (anchor === record && record.references.length >= 2 && record.references.length <= maxLinks && target.references.some((next) => {
                const child = byId.get(next);
                return child && child.source_id !== target.source_id && child.source_id !== anchor.source_id
                  && !historical.has(child.source_id);
              }) && (crowded ??= applyCompetition(records, terms, priorities, sections))) {
                queue.push(target);
                continue;
              }
              sections.set(id, DOCUMENT_PRIORITY);
              priorities.set(target.source_id, -DOCUMENT_PRIORITY);
              queue.push(target);
              if (--maxLinks === 0) break;
            }
            if (!maxLinks) break;
          }
          if (!maxLinks) break;
        }
      }
    }
    for (const source of named) {
      for (const target of links.get(source) ?? []) {
        if (maxLinks <= 0) break;
        if (priorities.has(target)) continue;
        priorities.set(target, DOCUMENT_PRIORITY);
        maxLinks -= 1;
      }
    }
    const preferred = new Set<string>();
    // A member may be qualified or mentioned separately from its owner.
    const currentOnly = intent.current && !intent.historical && !intent.illustrative;
    const ticketMatches = new Set<string>();
    const bodyMatches = new Set<string>();
    for (const [code] of normalized.matchAll(TICKET)) {
      for (const id of tickets.get(code) ?? []) {
        const record = byId.get(id)!;
        if (currentOnly && (historical.has(record.source_id) ||
          ILLUSTRATIVE.test(canonicalQueryText(record.path + " " + record.metadata.heading).replaceAll("_", " ")))) continue;
        ticketMatches.add(id);
      }
      for (const id of preferBodyTickets(bodyTickets.get(code) ?? [], intent, { current, historical, illustrative })) {
        bodyMatches.add(id);
      }
    }
    // A shared ticket describes the group, not which of its sections to read.
    if (ticketMatches.size < topK || ticketMatches.size === 1) {
      for (const id of ticketMatches) preferred.add(id);
    }
    if (bodyMatches.size >= topK && bodyMatches.size > 1) bodyMatches.clear();
    for (const id of bodyMatches) preferred.add(id);
    const separate = new Set(tokens(normalized.replace(/[\w$]+\.[\w$]+/gu, " ")));
    for (const [key, record] of members) {
      if (!record) continue;
      const separator = key.lastIndexOf(".");
      const owner = key.slice(0, separator);
      const member = key.slice(separator + 1);
      if (owner !== member && separate.has(owner) && separate.has(member)) preferred.add(record.id);
    }
    for (const match of normalized.matchAll(/(?<![\w$])([\w$]+\.[\w$]+)(?![\w$])/gu)) {
      const record = members.get(match[1]!);
      if (record) preferred.add(record.id);
    }
    for (const id of preferred) sections.set(id, DOCUMENT_PRIORITY);
    return { sources: priorities, sections, preferred, citationAnchors: bodyMatches };
  };
}

// Complete already-pooled citation groups. A selected upstream citation can
// corroborate a branch even when no expansion slots reached its children.
export const completeCitations: CandidateFilter = (pool, selected) => {
  const keep = new Set(selected.map(({ record }) => record.id));
  const available = new Map(pool.map((result) => [result.record.id, result]));
  const protectedIds = new Set<string>();
  let changes = 0;
  for (const anchor of selected) {
    if (!keep.has(anchor.record.id) || anchor.priority_micro < 0) continue;
    const links = anchor.record.references.filter((id) => {
      const target = available.get(id);
      return target && target.record.source_id !== anchor.record.source_id && target.priority_micro >= 0;
    });
    if (!links.length || links.length > MAX_REFERENCE_EXPANSION) continue;
    const missing = links.filter((id) => !keep.has(id));
    if (!missing.length || missing.length + changes > MAX_REFERENCE_EXPANSION) continue;
    const parent = anchor.cross_reference_from_id;
    const confirmed = parent && keep.has(parent) && anchor.cross_reference_micro > 0 &&
      available.get(parent)!.priority_micro >= 0 && links.every((id) => {
        const child = available.get(id)!;
        return child.keyword_micro > 0 && child.record.source_id !== available.get(parent)!.record.source_id
          && !child.record.references.includes(anchor.record.id);
      });
    if (confirmed) protectedIds.add(parent);
    else {
      if (missing.length === links.length) continue;
      if (!anchor.priority_micro && !links.every((id) => available.get(id)!.priority_micro > 0)) continue;
    }
    protectedIds.add(anchor.record.id);
    for (const id of links) protectedIds.add(id);
    const replaceable = selected.slice(1).reverse().filter((result) =>
      result.priority_micro <= 0 && !result.cross_reference_micro && keep.has(result.record.id) && !protectedIds.has(result.record.id));
    if (links.length === 1) {
      replaceable.sort((a, b) => a.aspect_coverage_micro - b.aspect_coverage_micro);
      // A new facet is worth keeping unless the linked evidence covers more query terms.
      if (replaceable[0] && replaceable[0].aspect_coverage_micro >= available.get(missing[0]!)!.keyword_micro) continue;
    }
    if (replaceable.length < missing.length) continue;
    for (const [i, id] of missing.entries()) {
      keep.delete(replaceable[i]!.record.id);
      keep.add(id);
    }
    changes += missing.length;
  }
  return changes ? keep : undefined;
};

function fragmentKey(value: string): string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "");
}

function decodeLinkPart(value: string): string | null {
  try { return decodeURIComponent(value); }
  catch { return null; }
}

function resolvePath(ownerPath: string, target: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//")) return null;
  const decoded = decodeLinkPart(target.replaceAll("\\", "/"));
  if (decoded === null) return null;
  const base = decoded.startsWith("/") ? [] : ownerPath.split("/").slice(0, -1);
  for (const part of decoded.replace(/^\/+/, "").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!base.length) return null;
      base.pop();
    } else base.push(part.replace(/\.html$/iu, ".md"));
  }
  return base.join("/");
}

/** Resolve links within the imported corpus, without changing frozen indexing. */
export function resolveDocumentReferences(records: readonly RagRecord[]): readonly RagRecord[] {
  // A qualified path belongs to the exact resolver below. Folding it into a
  // filename key as well would turn "specs/card" into a match for "specs-card".
  const wikiResolved = resolveApplicationReferences(records, (link) => !/^[^#|]*[\\/]/u.test(link));
  const ordered = [...wikiResolved].sort((left, right) =>
    Number(left.metadata.chunk_index) - Number(right.metadata.chunk_index) || compareUnicodeScalars(left.id, right.id));
  const byPath = new Map<string, RagRecord[]>();
  const recordIds = new Set<string>();
  for (const record of ordered) {
    recordIds.add(record.id);
    const values = byPath.get(record.path);
    if (values) values.push(record);
    else byPath.set(record.path, [record]);
  }
  const entry = new Map(Array.from(byPath, ([path, chunks]) =>
    [path, chunks.find((chunk) => chunk.metadata.heading_level === 1) ?? chunks[0]!]));
  return wikiResolved.map((record) => {
    const references = record.references.filter((id) => recordIds.has(id));
    const keptAll = references.length === record.references.length;
    function addLink(raw: string, kind: "markdown" | "wiki" | "plain"): void {
      const hash = raw.indexOf("#");
      const rawTarget = hash < 0 ? raw : raw.slice(0, hash);
      const relative = kind === "markdown" || /^\.{1,2}\//u.test(rawTarget);
      let targetPath = rawTarget ? resolvePath(relative ? record.path : "", rawTarget) : record.path;
      if (!targetPath) return;
      if (kind === "wiki" && !byPath.has(targetPath)) targetPath += ".md";
      const candidates = byPath.get(targetPath) ?? [];
      const decodedFragment = hash < 0 ? "" : decodeLinkPart(raw.slice(hash + 1));
      if (decodedFragment === null) return;
      const fragment = fragmentKey(decodedFragment);
      const target = decodedFragment
        ? candidates.find((candidate) => fragmentKey(String(candidate.metadata.heading ?? "")) === fragment)
          ?? candidates.find((candidate) => {
            const member = MEMBER_HEADING.exec(String(candidate.metadata.heading ?? ""));
            return member && fragmentKey(member[1]!) === fragment;
          })
        : entry.get(targetPath);
      if (!target || target.id === record.id || references.includes(target.id)) return;
      if (kind !== "plain" || target.source_id !== record.source_id) references.push(target.id);
    }
    for (const match of record.text.matchAll(MARKDOWN_LINK)) addLink(match[1]!, "markdown");
    for (const match of record.text.matchAll(QUALIFIED_WIKI_LINK)) addLink(match[1]!.replaceAll("\\", "/"), "wiki");
    for (const match of record.text.matchAll(DOCUMENT_PATH)) addLink(match[1]!.replaceAll("\\", "/"), "plain");
    return keptAll && references.length === record.references.length ? record : { ...record, references };
  });
}
