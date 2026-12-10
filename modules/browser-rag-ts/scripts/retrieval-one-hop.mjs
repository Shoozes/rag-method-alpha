import assert from 'node:assert/strict';
import { bindPassageSource } from './retrieval-candidate-menu.mjs';
import { sha256 } from './retrieval-reach-evaluator.mjs';

export const HOP_HOOK = 'alpha.lab.oneHop';
export const HOP_LIMITS = Object.freeze({ anchors: 48, attempts: 48, targets: 4, depth: 1 });
const fold = value => value.normalize('NFKC').trim().toLowerCase();
const slug = value => fold(value).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
const stem = value => value.replace(/\.(?:md|html)$/iu, '');
const decode = value => { try { return decodeURIComponent(value); } catch { return null; } };

function withoutCode(text) {
  let fence = null;
  return text.split(/(?<=\n)/u).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length
        && !line.slice(marker[0].length).trim()) fence = null;
      return ' '.repeat(line.length);
    }
    if (marker) { fence = marker[1]; return ' '.repeat(line.length); }
    return line.replace(/(`+).*?\1/gu, value => ' '.repeat(value.length));
  }).join('');
}

/** Supported lab syntax only: ordinary inline links, excluding code and images. */
export function explicitLinks(text) {
  const masked = withoutCode(text), links = [];
  for (const match of masked.matchAll(/\[\[([^\]]+?)\]\]/gu)) {
    if (masked[match.index - 1] !== '!') links.push({ syntax: 'wiki', offset_utf16: match.index, raw_target: match[1].split('|', 1)[0] });
  }
  for (const match of masked.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu)) {
    if (masked[match.index - 1] !== '!') links.push({ syntax: 'markdown', offset_utf16: match.index, raw_target: match[1] });
  }
  return links.sort((a, b) => a.offset_utf16 - b.offset_utf16);
}

function localPath(owner, raw) {
  const target = decode(raw.replaceAll('\\', '/'));
  if (target === null || /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('//')) return null;
  const parts = target.startsWith('/') ? [] : owner.split('/').slice(0, -1);
  for (const item of target.replace(/^\/+/, '').split('/')) {
    if (!item || item === '.') continue;
    if (item === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(item.replace(/\.html$/iu, '.md'));
  }
  return parts.join('/');
}

/** The caller supplies only the real engine's already-eligible records. */
export function resolvePreciseLink(anchor, link, eligible) {
  const hash = link.raw_target.indexOf('#');
  if (hash < 0 || !link.raw_target.slice(hash + 1)) return { status: 'unsupported_no_heading', target_ids: [] };
  const rawDocument = link.raw_target.slice(0, hash), fragment = decode(link.raw_target.slice(hash + 1));
  if (fragment === null) return { status: 'invalid_encoding', target_ids: [] };
  let documentRecords;
  if (link.syntax === 'wiki' && rawDocument && !/[\/\\]/u.test(rawDocument)) {
    const note = decode(rawDocument);
    if (note === null) return { status: 'invalid_encoding', target_ids: [] };
    documentRecords = eligible.filter(record => fold(stem(record.path.split('/').at(-1))) === fold(stem(note)));
  } else {
    const path = rawDocument ? localPath(anchor.path, rawDocument) : anchor.path;
    if (path === null) return { status: 'invalid_path', target_ids: [] };
    documentRecords = eligible.filter(record => record.path === path);
  }
  if (!documentRecords.length) return { status: 'not_eligible_or_missing_document', target_ids: [] };
  if (new Set(documentRecords.map(record => record.path)).size !== 1) return { status: 'ambiguous_document', target_ids: [] };
  const key = link.syntax === 'wiki' ? fold : slug;
  let matches = documentRecords.filter(record => key(String(record.metadata.heading ?? '')) === key(fragment));
  let method = 'whole_heading';
  if (!matches.length && link.syntax === 'markdown') {
    matches = documentRecords.filter(record => {
      const member = /^\.([\p{L}\p{N}_$]+)\s*\(/u.exec(String(record.metadata.heading ?? ''));
      return member && slug(member[1]) === slug(fragment);
    });
    method = 'existing_method_alias';
  }
  if (!matches.length) return { status: 'missing_heading', target_ids: [] };
  if (matches.length !== 1) return { status: 'ambiguous_heading', target_ids: matches.map(record => record.id).sort() };
  if (matches[0].source_id === anchor.source_id) return { status: 'same_source', target_ids: [] };
  return { status: 'resolved', method, target_ids: [matches[0].id], target_path: matches[0].path,
    target_heading: String(matches[0].metadata.heading ?? '') };
}

export function preciseSignals(ordered, allowedIds, maxExpansions) {
  assert.equal(maxExpansions, HOP_LIMITS.targets, 'existing expansion cap changed');
  assert.equal(ordered.length, allowedIds.size, 'eligible set count mismatch');
  assert.equal(new Set(ordered.map(value => value.record.id)).size, ordered.length, 'duplicate eligible records');
  for (const value of ordered) assert.ok(allowedIds.has(value.record.id), 'excluded record reached precise lookup');
  const eligible = ordered.map(value => value.record), positive = ordered.filter(value => value.has_retrieval_signal);
  const anchors = positive.slice(0, HOP_LIMITS.anchors), signals = new Map();
  const trace = { arm: 'precise_one_hop', calls: 1, eligible_count: eligible.length,
    positive_anchor_count: positive.length, anchor_ids: [], anchor_text_utf8_examined: 0, attempts: [], signals: [],
    anchor_cap_reached: positive.length > anchors.length, link_cap_reached: false, target_cap_reached: false };
  outer: for (const value of anchors) {
    const anchor = value.record;
    trace.anchor_ids.push(anchor.id);
    trace.anchor_text_utf8_examined += Buffer.byteLength(anchor.text);
    for (const link of explicitLinks(anchor.text)) {
      if (signals.size >= maxExpansions) { trace.target_cap_reached = true; break outer; }
      if (trace.attempts.length >= HOP_LIMITS.attempts) { trace.link_cap_reached = true; break outer; }
      const resolution = resolvePreciseLink(anchor, link, eligible);
      const attempt = { anchor_id: anchor.id, anchor_path: anchor.path, ...link, ...resolution };
      if (resolution.status === 'resolved') {
        const target = resolution.target_ids[0];
        if (signals.has(target)) attempt.status = 'duplicate_target';
        else signals.set(target, anchor.id);
      }
      trace.attempts.push(attempt);
    }
  }
  trace.signals = [...signals].map(([target_id, anchor_id]) => ({ target_id, anchor_id }));
  trace.target_cap_reached ||= signals.size === maxExpansions;
  return { signals, trace };
}

/** Current-arm proxies observe actual calls but return the original objects and signal map. */
export function createHopSession(arm) {
  let trace = { arm, calls: 0, anchor_ids: [], attempts: [], signals: [] };
  return {
    referenceSignals(ordered, records, maximum, allowed, original) {
      assert.equal(trace.calls, 0, 'second expansion invocation');
      assert.notEqual(arm, 'no_expansion', 'disabled arm invoked expansion');
      if (arm === 'precise_one_hop') {
        const result = preciseSignals(ordered, allowed, maximum);
        trace = result.trace;
        return result.signals;
      }
      assert.equal(arm, 'current_expansion');
      const anchors = [], lookups = [];
      const observed = ordered.map(value => ({ ...value, record: new Proxy(value.record, { get(record, key) {
        if (key === 'references') anchors.push({ anchor_id: record.id, anchor_path: record.path,
          explicit_links: explicitLinks(record.text), stored_target_ids: [...record.references] });
        return Reflect.get(record, key);
      } }) }));
      const view = { get(id) {
        const record = records.get(id);
        lookups.push({ target_id: id, eligible: allowed.has(id), target_path: record?.path ?? null,
          target_heading: record ? String(record.metadata.heading ?? '') : null });
        return record;
      } };
      const signals = original(observed, view, maximum, allowed);
      trace = { arm, calls: 1, eligible_count: allowed.size, anchor_ids: anchors.map(value => value.anchor_id),
        anchor_references_read: anchors, target_map_lookups: lookups,
        signals: [...signals].map(([target_id, anchor_id]) => ({ target_id, anchor_id })) };
      return signals;
    },
    snapshot() { return structuredClone(trace); },
  };
}

/** Citation production uses captured chunks and frozen source bytes, never the answer key. */
export function citeChunk(chunk, document, fixtureSha, inspectionRef) {
  assert.equal(chunk.path, document.path);
  const hash = sha256(document.content), origin = document.origin;
  if (origin?.sha256) assert.equal(hash, origin.sha256, 'pinned source bytes changed');
  const bound = bindPassageSource(chunk, { path: chunk.path, bytes: Buffer.from(document.content),
    revision: origin?.revision ?? inspectionRef, sha256: hash });
  const suffix = '#L' + bound.start_line + '-L' + bound.end_line;
  const sourceUrl = origin?.kind === 'unchanged_repository_file'
    ? 'https://github.com/Shoozes/rag-method-alpha/blob/' + origin.revision + '/' + origin.path + suffix
    : 'alpha-fixture://' + fixtureSha + '/' + chunk.path.split('/').map(encodeURIComponent).join('/') + suffix;
  return { record_id: chunk.id, path: chunk.path, ...bound, source_url: sourceUrl };
}

/** Grade the exact delivered text and citation binding; edges and candidates earn no evidence credit. */
export function gradeHopEvidence({ run, records, documents, requirements, fixtureSha, inspectionRef }) {
  const byId = new Map(records.map(record => [record.id, record])), byPath = new Map(documents.map(document => [document.path, document]));
  const { observation, context, citations } = run;
  const errors = [];
  for (const field of ['eligible_ids', 'candidate_ids', 'context_selected_ids']) {
    const ids = observation[field];
    if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) errors.push('invalid_' + field);
  }
  if (observation.errors?.length) errors.push('retrieval_errors');
  if (context.query !== run.query || context.query_id !== run.query_id) errors.push('query_mismatch');
  if (context.estimated_tokens !== observation.context_tokens) errors.push('estimate_mismatch');
  if (JSON.stringify(context.chunks.map(chunk => chunk.id)) !== JSON.stringify(observation.context_selected_ids)) errors.push('selected_order_mismatch');
  if (observation.candidate_ids.some(id => !observation.eligible_ids.includes(id))
    || observation.context_selected_ids.some(id => !observation.candidate_ids.includes(id))) errors.push('membership_mismatch');
  if (new Set(citations.map(citation => citation.record_id)).size !== context.chunks.length || citations.length !== context.chunks.length) errors.push('citation_count_mismatch');
  for (const chunk of context.chunks) {
    const record = byId.get(chunk.id), document = byPath.get(chunk.path);
    if (!record || !document || record.text !== chunk.text || record.path !== chunk.path || record.source_id !== chunk.source_id) {
      errors.push('context_text_or_source_mismatch'); continue;
    }
    try { assert.deepEqual(citations.find(citation => citation.record_id === chunk.id), citeChunk(chunk, document, fixtureSha, inspectionRef)); }
    catch { errors.push('citation_binding_mismatch'); }
  }
  const passages = requirements.map(requirement => {
    const source = byPath.get(requirement.path);
    assert.ok(source, 'required source missing');
    const text = source.content.split('\n').slice(requirement.start_line - 1, requirement.end_line).join('\n');
    assert.ok(text.length, 'empty required passage');
    const matching = records.filter(record => record.path === requirement.path && record.text.includes(text)).map(record => record.id);
    const selected = context.chunks.filter(chunk => matching.includes(chunk.id) && chunk.text.includes(text));
    return { ...requirement, text_sha256: sha256(text), indexed_ids: matching,
      candidate_ids: matching.filter(id => observation.candidate_ids.includes(id)),
      selected_ids: selected.map(chunk => chunk.id), matched: selected.length > 0 && errors.length === 0 };
  });
  return { passed: errors.length === 0 && passages.every(passage => passage.matched), receipt_errors: [...new Set(errors)], passages };
}
