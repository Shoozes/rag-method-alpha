import assert from 'node:assert/strict';
import { citeLexicalChunk } from './retrieval-lexical-bm25.mjs';
import { hydrateCombinationRun } from './retrieval-combination-run.mjs';
import { explicitLinks, resolvePreciseLink } from './retrieval-one-hop.mjs';
import { sha256 } from './retrieval-reach-evaluator.mjs';

const same = (actual, expected, reason) => assert.deepEqual(actual, expected, reason);
const bytes = value => Buffer.byteLength(value);
const ids = values => values.map(value => value.id);
const summary = values => ({ count: values.length, sha256_of_compact_json: sha256(JSON.stringify(values)) });
const fileBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const descriptor = record => ({ id: record.id, source_id: record.source_id, path: record.path,
  metadata: { heading: String(record.metadata.heading ?? '') } });
const chunkOf = record => ({ id: record.id, source_id: record.source_id, path: record.path,
  heading: String(record.metadata.heading ?? ''), text: record.text });
const finiteCost = value => Number.isFinite(value) && value >= 0;

export function completionDelivery(context, citations) {
  const packet = [`Query: ${context.query}`, ...context.chunks.map((chunk, index) =>
    `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
  const frame = 'Citations: ' + JSON.stringify(citations) + '\n';
  const delivery = packet + '\n\n' + frame;
  return { delivery, delivery_sha256: sha256(delivery), bytes: {
    selected_bodies_utf8: context.chunks.reduce((sum, chunk) => sum + bytes(chunk.text), 0),
    context_packet_utf8: bytes(packet), citation_frame_utf8: bytes(frame), delivered_utf8: bytes(delivery),
  } };
}

export function completionEstimate(record) {
  const length = value => Array.from(value).length;
  return Math.floor((length(record.text) + length(record.source_name) + length(record.pocket)
    + record.scopes.reduce((sum, scope) => sum + length(scope), 0) + 99) / 4);
}

function admitted(record, options) {
  const includes = options.include_scopes ?? [], excludes = options.exclude_scopes ?? [];
  if (excludes.includes('all') || record.scopes.some(scope => excludes.includes(scope))) return false;
  if (includes.length && !includes.includes('all') && !record.scopes.some(scope => includes.includes(scope))) return false;
  return options.authority_policy === 'all' || (options.authority_policy === 'recorded_only'
    && ['global_record', 'workspace_record', 'persona_vault'].includes(record.authority));
}

// Reconstruct the frozen trigger from delivered source text, without consulting the answer key.
function auditTriggers(query, chunks) {
  const fold = value => value.normalize('NFKC').toLowerCase();
  const terms = new Set(fold(query).match(/[\p{L}\p{N}_$]+/gu) ?? []), seen = new Set(), result = [];
  for (const chunk of chunks) {
    const owner = fold(chunk.path.replaceAll('\\', '/').split('/').at(-1).replace(/\.(?:md|html)$/iu, ''));
    const member = /^\.([\p{L}\p{N}_$]+)\s*\(/u.exec(chunk.heading.normalize('NFKC'));
    if (!member || !terms.has(owner) || !terms.has(fold(member[1]))) continue;
    for (const link of explicitLinks(chunk.text)) {
      const hash = link.raw_target.indexOf('#');
      if (hash < 0 || !link.raw_target.slice(hash + 1)) continue;
      const prefix = chunk.text.slice(chunk.text.lastIndexOf('\n', link.offset_utf16 - 1) + 1, link.offset_utf16);
      const referral = /(?:^\s*|[.!?]\s+)(Use|See)\s*$/iu.exec(prefix);
      const form = /^\s*\*\*Overrides:\*\*\s*$/iu.test(prefix) ? 'overrides' : referral?.[1].toLowerCase();
      if (!form) continue;
      const key = JSON.stringify([chunk.id, link.syntax, link.raw_target]);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ anchor_id: chunk.id, anchor_path: chunk.path, owner, member: fold(member[1]), form, link: { ...link } });
    }
  }
  return result;
}

function budgetFlags(context, delivery, limits, base) {
  const counts = new Map();
  for (const chunk of context.chunks) counts.set(chunk.source_id, (counts.get(chunk.source_id) ?? 0) + 1);
  return { slots: context.chunks.length <= limits.base_top_k + (base ? 0 : limits.max_added_passages),
    source_cap: [...counts.values()].every(count => count <= limits.max_per_source),
    estimated: context.estimated_tokens <= limits.max_context_tokens,
    framed: delivery.bytes.delivered_utf8 <= limits.max_delivered_utf8 };
}

function verifyContext(value, records, documents, revision, query, queryId) {
  const context = value.context;
  assert.equal(context.query, query, 'context query mismatch');
  assert.equal(context.query_id, queryId, 'context query identity mismatch');
  assert.equal(new Set(ids(context.chunks)).size, context.chunks.length, 'duplicate delivered passage');
  const citations = context.chunks.map(chunk => {
    const record = records.get(chunk.id);
    assert.ok(record, 'delivered passage is outside the admitted scope');
    same(chunk, chunkOf(record), 'delivered passage differs from its indexed source');
    return citeLexicalChunk(chunk, documents.get(chunk.path), revision);
  });
  same(value.citations, citations, 'exact citation binding mismatch');
  const estimate = context.chunks.reduce((sum, chunk) => sum + completionEstimate(records.get(chunk.id)), 0);
  assert.equal(context.estimated_tokens, estimate, 'production context estimate mismatch');
  const delivery = completionDelivery(context, citations);
  assert.equal(value.delivery_sha256, delivery.delivery_sha256, 'framed delivery hash mismatch');
  for (const [key, count] of Object.entries(delivery.bytes)) assert.equal(value.bytes[key], count, 'framed byte arithmetic mismatch: ' + key);
  return delivery;
}

function verifyObservation(observation, context, allowedIds) {
  const ordered = [...allowedIds].sort();
  if (Object.hasOwn(observation, 'eligible_ids')) same(observation.eligible_ids, ordered, 'eligible admission mismatch');
  else same(observation.eligible_ids_summary, summary(ordered), 'eligible admission summary mismatch');
  assert.equal(new Set(observation.candidate_ids).size, observation.candidate_ids.length, 'duplicate candidate');
  assert.ok(observation.candidate_ids.length <= 48, 'candidate cap changed');
  assert.ok(observation.candidate_ids.every(id => allowedIds.has(id)), 'candidate scope leak');
  assert.ok(context.chunks.every(chunk => observation.candidate_ids.includes(chunk.id)), 'selected passage is absent from base candidate pool');
  same(observation.context_selected_ids, ids(context.chunks), 'base selected order mismatch');
  same(observation.ordered_ids, ids(context.chunks), 'base ordered IDs mismatch');
  assert.equal(observation.context_tokens, context.estimated_tokens, 'base observation estimate mismatch');
  assert.equal(observation.errors?.length ?? 0, 0, 'base retrieval errors');
}

function mechanicalDecision(run, allowed, documents, revision, limits, baseDelivery) {
  const base = run.base.context, headings = allowed.map(descriptor), byId = new Map(allowed.map(record => [record.id, record]));
  const flags = budgetFlags(base, baseDelivery, limits, true), invalid = [];
  if (!flags.slots) invalid.push('base_top_k');
  if (!flags.source_cap) invalid.push('max_per_source');
  if (!flags.estimated) invalid.push('estimated_budget');
  if (!flags.framed) invalid.push('framed_budget');
  const decision = { reason: 'invalid_base', triggers: [], resolution: null, read: null, added: null, invalid };
  if (invalid.length) return decision;
  decision.triggers = auditTriggers(run.query, base.chunks);
  if (!decision.triggers.length) return { ...decision, reason: 'no_trigger' };
  if (decision.triggers.length !== 1) return { ...decision, reason: 'multiple_triggers' };
  const trigger = decision.triggers[0], anchor = base.chunks.find(chunk => chunk.id === trigger.anchor_id);
  decision.resolution = resolvePreciseLink(anchor, trigger.link, headings);
  if (decision.resolution.status !== 'resolved') return { ...decision, reason: decision.resolution.status };
  const target = byId.get(decision.resolution.target_ids[0]);
  assert.ok(target, 'resolved target is not admitted');
  if (base.chunks.some(chunk => chunk.id === target.id)) return { ...decision, reason: 'already_selected' };
  if (base.chunks.filter(chunk => chunk.source_id === target.source_id).length >= limits.max_per_source) return { ...decision, reason: 'source_cap' };
  decision.read = target;
  const final = { ...base, estimated_tokens: base.estimated_tokens + completionEstimate(target), chunks: [...base.chunks, chunkOf(target)] };
  if (final.estimated_tokens > limits.max_context_tokens) return { ...decision, reason: 'estimated_budget' };
  const citations = [...run.base.citations, citeLexicalChunk(chunkOf(target), documents.get(target.path), revision)];
  if (completionDelivery(final, citations).bytes.delivered_utf8 > limits.max_delivered_utf8) return { ...decision, reason: 'framed_budget' };
  return { ...decision, reason: 'one_passage_appended', added: target };
}

function verifyCompletion(run, records, documents, fixture) {
  const allowed = records.filter(record => admitted(record, fixture.options)), byId = new Map(allowed.map(record => [record.id, record]));
  assert.equal(byId.size, allowed.length, 'duplicate admitted record IDs');
  const base = run.base, complete = run.completion, revision = fixture.corpus.source_revision, limits = fixture.budgets;
  const baseDelivery = verifyContext(base, byId, documents, revision, run.query, base.context.query_id);
  if (run.kind !== 'source-anchored-control') verifyObservation(base.observation, base.context, new Set(byId.keys()));
  const delivery = verifyContext(complete, byId, documents, revision, run.query, base.context.query_id);
  same(complete.context.chunks.slice(0, base.context.chunks.length), base.context.chunks, 'base passage was dropped, changed or reordered');
  same(complete.citations.slice(0, base.citations.length), base.citations, 'base citation was dropped, changed or reordered');
  const additional = complete.context.chunks.slice(base.context.chunks.length);
  assert.ok(additional.length <= 1, 'more than one passage appended');
  if (!additional.length) {
    same(complete.context, base.context, 'unchanged completion altered the base context');
    same(complete.citations, base.citations, 'unchanged completion altered citations');
    assert.equal(delivery.delivery, baseDelivery.delivery, 'unchanged completion altered framed bytes');
  }
  const decision = mechanicalDecision(run, allowed, documents, revision, limits, baseDelivery), trace = complete.trace;
  assert.ok(trace, 'completion trace absent');
  assert.equal(trace.reason, decision.reason, 'completion violates the frozen trigger or fit rule');
  same(trace.triggers, decision.triggers, 'trigger trace differs from delivered source');
  same(trace.resolution, decision.resolution, 'heading resolution trace mismatch');
  same(trace.invalid_base, decision.invalid, 'invalid-base trace mismatch');
  same(trace.limits, limits, 'completion limits changed');
  same(trace.added_ids, ids(additional), 'added passage trace mismatch');
  same(ids(additional), decision.added ? [decision.added.id] : [], 'added passage is not the frozen explicit-link result');
  assert.equal(trace.status, decision.added ? 'appended' : decision.invalid.length ? 'invalid_base' : 'unchanged', 'completion status mismatch');
  assert.equal(trace.base_preserved, true, 'base preservation not recorded');
  assert.equal(trace.base_valid, decision.invalid.length === 0, 'base validity mismatch');
  same(trace.base_selected_ids, ids(base.context.chunks), 'trace base IDs mismatch');
  assert.equal(trace.base_estimated_tokens, base.context.estimated_tokens, 'trace base estimate mismatch');
  assert.equal(trace.final_estimated_tokens, complete.context.estimated_tokens, 'trace final estimate mismatch');
  assert.equal(trace.base_body_utf8, baseDelivery.bytes.selected_bodies_utf8, 'trace base body bytes mismatch');
  assert.equal(trace.final_body_utf8, delivery.bytes.selected_bodies_utf8, 'trace final body bytes mismatch');
  assert.equal(trace.base_framed_utf8, baseDelivery.bytes.delivered_utf8, 'trace base framed bytes mismatch');
  assert.equal(trace.final_framed_utf8, delivery.bytes.delivered_utf8, 'trace final framed bytes mismatch');
  assert.equal(trace.remaining_estimated_tokens_before, limits.max_context_tokens - base.context.estimated_tokens, 'remaining estimated budget mismatch');
  assert.equal(trace.remaining_framed_utf8_before, limits.max_delivered_utf8 - baseDelivery.bytes.delivered_utf8, 'remaining framed budget mismatch');
  assert.equal(trace.eligible_heading_count, allowed.length, 'lookup admission count mismatch');
  const lookup = decision.resolution === null ? 0 : 1;
  assert.equal(trace.metadata_lookup_count, lookup, 'lookup count mismatch');
  assert.equal(trace.lookup_metadata_view_size, lookup ? allowed.length : 0, 'metadata lookup size mismatch');
  assert.equal(trace.trigger_scan_utf8, decision.invalid.length ? 0 : baseDelivery.bytes.selected_bodies_utf8, 'trigger scan bytes mismatch');
  assert.ok(Array.isArray(run.reads) && run.reads.length <= 1, 'invalid passage read ledger');
  same(run.reads.map(read => read.record_id), decision.read ? [decision.read.id] : [], 'extra read is not bound to the unique eligible target');
  for (const read of run.reads) {
    const record = byId.get(read.record_id), source = documents.get(record.path);
    assert.equal(read.utf8_bytes, bytes(record.text), 'passage read byte mismatch');
    assert.equal(read.text_sha256, sha256(record.text), 'passage read source mismatch');
    same(read.passage, { chunk: chunkOf(record), citation: citeLexicalChunk(chunkOf(record), source, revision),
      estimated_tokens: completionEstimate(record) }, 'durable passage read payload is not source-bound');
    assert.equal(read.source_binding_reads, 1, 'citation source access count mismatch');
    assert.equal(read.source_binding_utf8_bytes, bytes(source.content), 'citation source access byte mismatch');
  }
  assert.equal(trace.extra_passage_reads, run.reads.length, 'extra passage read count mismatch');
  assert.equal(trace.extra_passage_utf8_bytes, run.reads.reduce((sum, read) => sum + read.utf8_bytes, 0), 'extra read bytes mismatch');
  for (const key of ['trigger_ms', 'lookup_ms', 'passage_read_ms', 'total_ms']) assert.ok(finiteCost(trace[key]), 'invalid measured completion time: ' + key);
  assert.ok(trace.total_ms + 0.001 >= trace.trigger_ms + trace.lookup_ms + trace.passage_read_ms, 'completion timing components exceed total');
  assert.equal(run.metadata_view.count, allowed.length, 'metadata view count mismatch');
  assert.equal(run.metadata_view.sha256, sha256(JSON.stringify(allowed.map(descriptor))), 'metadata view identity mismatch');
  assert.ok(finiteCost(run.metadata_view.build_ms), 'invalid metadata view setup time');
  return { baseDelivery, delivery, allowed, byId, unchanged: additional.length === 0,
    base_budget: budgetFlags(base.context, baseDelivery, limits, true),
    completion_budget: budgetFlags(complete.context, delivery, limits, false) };
}

function verifyJournal(raw, fixture) {
  const journal = raw.native_journal, entries = journal.entries;
  assert.equal(journal.event_count, entries.length, 'journal event count mismatch');
  entries.forEach((entry, index) => assert.equal(entry.sequence, index, 'journal sequence mismatch'));
  assert.equal(entries[0]?.event, 'header', 'journal header absent');
  const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
  assert.equal(journal.utf8_bytes, bytes(text), 'journal byte mismatch');
  assert.equal(journal.sha256, sha256(text), 'journal hash mismatch');
  assert.ok(!entries.some(entry => entry.event === 'failure'), 'journal records failed execution');
  const requests = entries.filter(entry => entry.event === 'request'), responses = entries.filter(entry => entry.event === 'response');
  assert.equal(new Set(requests.map(entry => entry.request.request_id)).size, requests.length, 'duplicate Worker request');
  assert.equal(requests.length, responses.length, 'unanswered Worker request');
  let completeDigests = 0;
  for (const request of requests) {
    const matches = responses.filter(entry => entry.request_id === request.request.request_id);
    assert.equal(matches.length, 1, 'Worker response cardinality mismatch');
    const response = matches[0];
    assert.ok(request.sequence < response.sequence, 'Worker response preceded its request');
    assert.equal(response.operation, request.request.operation, 'Worker operation changed');
    assert.equal(response.response.status, 'ok', 'Worker operation failed');
    assert.equal(response.response.request_id, request.request.request_id, 'Worker response identity mismatch');
    if (response.stored_response_sha256 !== undefined) {
      assert.equal(response.stored_response_sha256, sha256(JSON.stringify(response.response)), 'stored Worker response hash mismatch');
    }
    if (!['search', 'load-documents'].includes(response.operation)) {
      assert.equal(response.complete_response_sha256, sha256(JSON.stringify(response.response)), 'complete Worker response hash mismatch');
      completeDigests++;
    }
  }
  assert.equal(requests.filter(entry => entry.request.operation === 'search').length, fixture.planned_fresh_worker_searches, 'unplanned Worker searches');
  assert.equal(requests.filter(entry => entry.request.operation === 'get-context').length, fixture.planned_fresh_worker_get_contexts, 'unplanned Worker context calls');
  const coreRequests = entries.filter(entry => entry.event === 'core_request');
  const coreResponses = entries.filter(entry => entry.event === 'core_response');
  assert.equal(coreRequests.length, fixture.planned_fresh_core_searches ?? 0, 'unplanned core searches');
  assert.equal(coreResponses.length, coreRequests.length, 'unanswered core request');
  assert.equal(new Set(coreRequests.map(entry => entry.request.query_id)).size, coreRequests.length, 'duplicate core request');
  for (const request of coreRequests) {
    const matches = coreResponses.filter(entry => entry.request_id === request.request.query_id);
    assert.equal(matches.length, 1, 'core response cardinality mismatch');
    assert.ok(request.sequence < matches[0].sequence, 'core response preceded its request');
  }
  for (const run of [...raw.runs, ...raw.controls]) {
    const own = event => entries.filter(entry => entry.event === event && entry.id === run.id);
    const seals = own('base_sealed'), requests = own('completion_request'), responses = own('completion_response');
    assert.equal(seals.length, 1, 'base was not sealed exactly once');
    assert.equal(requests.length, 1, 'completion request count mismatch');
    assert.equal(responses.length, 1, 'completion response count mismatch');
    const baseHash = sha256(JSON.stringify(run.base));
    assert.equal(seals[0].base_sha256, baseHash, 'sealed base hash mismatch');
    same(seals[0].base, run.base, 'durable sealed base payload is absent or changed');
    assert.equal(requests[0].base_sha256, baseHash, 'completion request base hash mismatch');
    assert.equal(requests[0].query, run.query, 'completion journal query mismatch');
    assert.equal(responses[0].result_sha256, sha256(JSON.stringify(run.completion)), 'completion journal result mismatch');
    same(responses[0].result, run.completion, 'durable completion payload is absent or changed');
    assert.ok(seals[0].sequence < requests[0].sequence && requests[0].sequence < responses[0].sequence, 'base was not preserved before completion');
    const reads = own('passage_read');
    assert.equal(reads.length, run.reads.length, 'unlogged passage read');
    reads.forEach((event, index) => {
      assert.ok(event.sequence > requests[0].sequence && event.sequence < responses[0].sequence, 'passage read outside completion');
      for (const [key, value] of Object.entries(run.reads[index])) same(event[key], value, 'passage read journal mismatch');
    });
  }
  assert.equal(entries.filter(entry => entry.event === 'completion_request').length, fixture.completion_calls, 'unplanned completion calls');
  if (raw.counts) same(raw.counts, {
    retained_C_bases: raw.runs.filter(run => run.kind === 'retained-C').length,
    fresh_worker_searches: fixture.planned_fresh_worker_searches,
    fresh_worker_get_contexts: fixture.planned_fresh_worker_get_contexts,
    fresh_core_searches: fixture.planned_fresh_core_searches ?? 0,
    completion_calls: raw.runs.length + raw.controls.length,
    extra_passage_reads: [...raw.runs, ...raw.controls].reduce((sum, run) => sum + run.reads.length, 0),
  }, 'captured execution counts mismatch');
  return { events: entries.length, independently_recomputed_complete_response_digests: completeDigests };
}

function bindBase(run, fixtureCase, raw, retainedRaw, retainedHash) {
  assert.equal(run.kind, fixtureCase.base_source, 'case execution lane changed');
  const origin = run.base.origin;
  assert.equal(origin.kind, run.kind, 'base origin lane mismatch');
  if (run.kind === 'retained-C') {
    assert.equal(origin.source_sha256, retainedHash, 'retained base source identity mismatch');
    same(origin.source_key, { id: run.id, size: 'full', arm: 'C' }, 'retained base key mismatch');
    const matches = retainedRaw.runs.filter(row => row.id === run.id && row.size === 'full' && row.arm === 'C');
    assert.equal(matches.length, 1, 'retained Arm C capture absent or duplicated');
    const old = hydrateCombinationRun(retainedRaw, matches[0]);
    assert.equal(run.query, old.query, 'retained query changed');
    same(run.base.observation, old.observation, 'retained Arm C observation changed');
    same(run.base.context, old.context, 'retained Arm C context changed');
    same(run.base.citations, old.citations, 'retained Arm C citations changed');
    assert.equal(run.base.delivery_sha256, old.delivery_sha256, 'retained Arm C delivery changed');
    assert.equal(origin.search_event, old.search_event, 'retained search event changed');
    assert.equal(origin.context_event, old.context_event, 'retained context event changed');
    return;
  }
  const entries = raw.native_journal.entries;
  if (run.kind === 'fresh-worker') {
    const search = entries[origin.search_event], context = entries[origin.context_event];
    assert.equal(search?.event, 'response', 'fresh search response absent');
    assert.equal(search.operation, 'search', 'fresh search event operation mismatch');
    assert.equal(context?.event, 'response', 'fresh context response absent');
    assert.equal(context.operation, 'get-context', 'fresh context event operation mismatch');
    same(run.base.observation, search.response.result, 'fresh observation differs from captured Worker response');
    same(run.base.context, context.response.result, 'fresh context differs from captured Worker response');
    const request = entries.find(entry => entry.event === 'request' && entry.request.request_id === search.request_id)?.request;
    const contextRequest = entries.find(entry => entry.event === 'request' && entry.request.request_id === context.request_id)?.request;
    assert.equal(request?.payload.query, run.query, 'fresh Worker query changed');
    same(request.payload.options, raw.options, 'fresh Worker options changed');
    assert.equal(run.base.context.query_id, search.request_id, 'fresh query identity mismatch');
    same(contextRequest?.payload, { query_id: search.request_id, expected_query: run.query,
      expected_record_ids: run.base.observation.context_selected_ids }, 'Worker context acceptance request mismatch');
    return;
  }
  assert.equal(run.kind, 'fresh-core', 'unknown base execution lane');
  const response = entries[origin.core_event];
  assert.equal(response?.event, 'core_response', 'fresh core response absent');
  same(response.response.observation, run.base.observation, 'fresh core observation changed');
  same(response.response.context, run.base.context, 'fresh core context changed');
  const request = entries.find(entry => entry.event === 'core_request' && entry.request.query_id === response.request_id);
  assert.ok(request && request.sequence < response.sequence, 'fresh core request absent or out of order');
  assert.equal(request.request.query, run.query, 'fresh core query changed');
  assert.equal(request.request.query_id, run.base.context.query_id, 'fresh core query identity mismatch');
  same(request.request.options, raw.options, 'fresh core options changed');
}

/** Audit retained bytes and source-bound contexts; never perform a retrieval or read evaluator labels during completion. */
export function auditCompletion({ raw, fixture, expected, pack, recordsByVariant, retainedRaw,
  fixtureBytes = fileBytes(fixture), expectedBytes = fileBytes(expected), retainedRawBytes }) {
  assert.equal(raw.fixture_sha256, sha256(fixtureBytes), 'frozen input byte identity mismatch');
  assert.equal(raw.expected_sha256, sha256(expectedBytes), 'frozen evaluator byte identity mismatch');
  same(JSON.parse(Buffer.from(fixtureBytes)), fixture, 'input bytes/object mismatch');
  same(JSON.parse(Buffer.from(expectedBytes)), expected, 'evaluator bytes/object mismatch');
  assert.equal(raw.inspection_ref, fixture.inspection_ref, 'inspection source changed');
  same(raw.options, fixture.options, 'base retrieval options changed');
  same(raw.budgets, fixture.budgets, 'delivery budgets changed');
  assert.equal(fixture.options.semantic_enabled, false, 'semantic retrieval must remain disabled');
  assert.equal(fixture.options.expand, false, 'base expansion must remain disabled');
  const documents = new Map(pack.documents.map(document => [document.path, document]));
  assert.equal(documents.size, pack.documents.length, 'duplicate source document');
  assert.equal(pack.documents.length, fixture.corpus.document_count, 'source document count mismatch');
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256, 'corpus identity mismatch');
  same(expected.corpus, fixture.corpus, 'evaluator corpus mismatch');
  for (const source of expected.sources) assert.equal(sha256(documents.get(source.path)?.content ?? ''), source.content_sha256, 'evaluator source bytes changed');
  for (const [variant, records] of Object.entries(recordsByVariant)) {
    const changes = new Map((fixture.variants[variant]?.scope_changes ?? []).map(change => [change.path, change.scopes]));
    assert.equal(new Set(ids(records)).size, records.length, 'duplicate indexed record');
    for (const record of records) {
      const source = documents.get(record.path);
      assert.ok(source && source.content.includes(record.text), 'indexed record lacks source binding');
      same(record.scopes, changes.get(record.path) ?? source.scopes ?? ['browser:local'], 'controlled scope view changed');
    }
    if (raw.indexes) {
      const index = raw.indexes[variant], allowed = records.filter(record => admitted(record, fixture.options));
      assert.ok(index, 'indexed variant identity absent');
      assert.equal(index.documents, documents.size, 'indexed document count mismatch');
      assert.equal(index.records, records.length, 'indexed record count mismatch');
      same(index.stored_ids, summary(ids(records).sort()), 'indexed record identity mismatch');
      same(index.admitted_ids, summary(ids(allowed).sort()), 'indexed admitted view mismatch');
      assert.equal(index.record_stream_sha256, sha256(JSON.stringify(records)), 'indexed record stream changed');
      assert.equal(index.metadata_view.sha256, sha256(JSON.stringify(allowed.map(descriptor))), 'indexed heading view changed');
    }
  }
  const retainedCases = fixture.cases.filter(row => row.base_source === 'retained-C');
  let retainedHash = null;
  if (retainedCases.length) {
    assert.ok(retainedRaw && retainedRawBytes, 'retained capture bytes required');
    retainedHash = sha256(retainedRawBytes);
    same(JSON.parse(Buffer.from(retainedRawBytes)), retainedRaw, 'retained bytes/object mismatch');
    assert.equal(raw.retained_raw_sha256, retainedHash, 'retained raw identity mismatch');
    assert.equal(retainedHash, fixture.retained_inputs.raw_sha256, 'frozen retained raw changed');
  }
  same(raw.runs.map(run => run.id), fixture.cases.map(row => row.id), 'main case plan changed');
  same(raw.controls.map(run => run.id), fixture.derived_controls.map(row => row.id), 'derived control plan changed');
  const rows = [];
  for (const [index, run] of raw.runs.entries()) {
    const testCase = fixture.cases[index], key = expected.cases.find(value => value.id === run.id);
    assert.ok(key, 'case evaluator absent');
    assert.equal(run.variant, testCase.variant, 'case scope variant changed');
    assert.equal(run.query, testCase.query, 'raw/fixture query mismatch');
    assert.equal(key.query, run.query, 'evaluator query mismatch');
    bindBase(run, testCase, raw, retainedRaw, retainedHash);
    const checked = verifyCompletion(run, recordsByVariant[run.variant], documents, fixture);
    const passages = key.required_passages.map(required => {
      const source = documents.get(required.path);
      assert.ok(source, 'required source absent');
      const text = source.content.split('\n').slice(required.start_line - 1, required.end_line).join('\n');
      assert.ok(text.length, 'empty required passage');
      assert.equal(required.text, text, 'required source span changed');
      assert.equal(required.text_sha256, sha256(text), 'required passage hash changed');
      const eligible = checked.allowed.filter(record => record.path === required.path && record.text.includes(text)).map(record => record.id);
      const delivered = context => context.chunks.filter(chunk => eligible.includes(chunk.id) && chunk.text.includes(text)).map(chunk => chunk.id);
      const base = delivered(run.base.context), complete = delivered(run.completion.context);
      return { id: required.id, path: required.path, start_line: required.start_line, end_line: required.end_line,
        text_sha256: required.text_sha256, eligible_ids: eligible,
        base_candidate_ids: eligible.filter(id => run.base.observation.candidate_ids.includes(id)),
        base_delivered_ids: base, completed_delivered_ids: complete, base_matched: base.length > 0, completed_matched: complete.length > 0 };
    });
    assert.ok(passages.length, 'evidence case has no requirements');
    rows.push({ id: run.id, kind: run.kind, variant: run.variant, query: run.query,
      base_passed: passages.every(passage => passage.base_matched), completed_passed: passages.every(passage => passage.completed_matched),
      base_preserved: true, unchanged: checked.unchanged, added_ids: run.completion.trace.added_ids,
      reason: run.completion.trace.reason, passages, base_bytes: checked.baseDelivery.bytes, completion_bytes: checked.delivery.bytes,
      framed_delta_utf8: checked.delivery.bytes.delivered_utf8 - checked.baseDelivery.bytes.delivered_utf8,
      extra_passage_reads: run.reads.length, extra_passage_utf8_bytes: run.reads.reduce((sum, read) => sum + read.utf8_bytes, 0),
      source_binding_reads: run.reads.reduce((sum, read) => sum + read.source_binding_reads, 0),
      source_binding_utf8_bytes: run.reads.reduce((sum, read) => sum + read.source_binding_utf8_bytes, 0),
      timing: { base: run.base.timing, base_is_historical: run.kind === 'retained-C',
        metadata_view_build_ms: run.metadata_view.build_ms, trigger_ms: run.completion.trace.trigger_ms,
        lookup_ms: run.completion.trace.lookup_ms, passage_read_ms: run.completion.trace.passage_read_ms,
        completion_ms: run.completion.trace.total_ms },
      budgets: { base: checked.base_budget, completion: checked.completion_budget,
        passed: [...Object.values(checked.base_budget), ...Object.values(checked.completion_budget)].every(Boolean) } });
  }
  const controls = raw.controls.map((run, index) => {
    const specification = fixture.derived_controls[index];
    assert.equal(run.kind, 'source-anchored-control', 'derived control mislabeled as retrieval');
    assert.equal(run.variant, specification.variant, 'derived control scope changed');
    assert.equal(run.query, specification.query, 'derived control query changed');
    const records = recordsByVariant[run.variant], required = specification.anchors.map(anchor => {
      const matches = records.filter(record => record.path === anchor.path && record.metadata.heading === anchor.heading);
      assert.equal(matches.length, 1, 'derived anchor is not uniquely source-bound');
      return chunkOf(matches[0]);
    });
    same(run.base.context.chunks, required, 'derived control anchors changed');
    const checked = verifyCompletion(run, records, documents, fixture);
    assert.ok(checked.unchanged && run.reads.length === 0, 'derived rejection control fetched or appended a passage');
    assert.equal(run.completion.trace.reason, specification.expected_resolution, 'derived control did not exercise its frozen decision');
    const budgets = [...Object.values(checked.base_budget), ...Object.values(checked.completion_budget)].every(Boolean);
    return { id: run.id, reason: run.completion.trace.reason, passed: budgets,
      extra_passage_reads: 0, unchanged: true, base_framed_utf8: checked.baseDelivery.bytes.delivered_utf8 };
  });
  const journal = verifyJournal(raw, fixture), byId = new Map(rows.map(row => [row.id, row]));
  const freshGains = fixture.fresh_gain_ids.filter(id => !byId.get(id).base_passed && byId.get(id).completed_passed);
  const losses = rows.filter(row => row.base_passed && !row.completed_passed).map(row => row.id);
  const incomplete = fixture.gate.require_complete.filter(id => !byId.get(id).completed_passed);
  const preservationFailures = fixture.gate.require_base_complete_and_unchanged
    .filter(id => !byId.get(id).base_passed || !byId.get(id).completed_passed || !byId.get(id).unchanged);
  const controlFailures = Object.entries(fixture.controls).filter(([role, id]) => {
    const row = byId.get(id);
    return !row.unchanged || row.extra_passage_reads !== 0 || (role === 'already_complete' && !row.base_passed);
  }).map(([role]) => role);
  const overruns = rows.filter(row => !row.budgets.passed).map(row => row.id);
  const qualification = { fresh_gains: freshGains, lost_complete_cases: losses, required_incomplete: incomplete,
    base_complete_preservation_failures: preservationFailures, main_control_failures: controlFailures,
    derived_controls_passed: controls.every(control => control.passed), scope_leaks: 0, budget_overruns: overruns,
    every_base_pick_preserved: true,
    passed: freshGains.length >= fixture.gate.minimum_complete_fresh_gains && !losses.length && !incomplete.length
      && !preservationFailures.length && !controlFailures.length && !overruns.length && controls.every(control => control.passed) };
  return { schema: 'alpha-conditional-completion-audit-v1', inspection_ref: raw.inspection_ref,
    fixture_sha256: raw.fixture_sha256, expected_sha256: raw.expected_sha256, integrity_passed: true,
    native_queries_replayed: 0, rows, controls, qualification, journal,
    separate_diagnostics: rows.filter(row => fixture.separate_diagnostic_ids.includes(row.id)),
    totals: { cases: rows.length, base_complete: rows.filter(row => row.base_passed).length,
      completed_complete: rows.filter(row => row.completed_passed).length,
      extra_passage_reads: rows.reduce((sum, row) => sum + row.extra_passage_reads, 0),
      base_framed_utf8: rows.reduce((sum, row) => sum + row.base_bytes.delivered_utf8, 0),
      completed_framed_utf8: rows.reduce((sum, row) => sum + row.completion_bytes.delivered_utf8, 0) },
    limits: ['Exact source evidence and framing are audited, not generated answers or model tokens.',
      'Retained baseline timings are historical and are not added to newly measured completion times.',
      'Compacted search/load/full-core response hashes cannot all be recomputed from their compact representations.'] };
}
