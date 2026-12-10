import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditCompletion, completionDelivery, completionEstimate } from '../../scripts/retrieval-completion-audit.mjs';
import { completeContext, COMPLETION_RULE } from '../../scripts/retrieval-completion.mjs';
import { citeLexicalChunk } from '../../scripts/retrieval-lexical-bm25.mjs';
import { sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';

const revision = 'a'.repeat(40), inspection = 'b'.repeat(40);
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const descriptor = record => ({ id: record.id, source_id: record.source_id, path: record.path, metadata: { heading: record.metadata.heading } });
const chunk = record => ({ id: record.id, source_id: record.source_id, path: record.path, heading: record.metadata.heading, text: record.text });
const summarize = values => ({ count: values.length, sha256_of_compact_json: sha256(JSON.stringify(values)) });

function journal() {
  const entries = [];
  const append = entry => { entries.push({ sequence: entries.length, ...entry }); return entries.length - 1; };
  append({ event: 'header', trial: 'synthetic-audit-controls' });
  return { entries, append, snapshot() {
    const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
    return { entries, event_count: entries.length, utf8_bytes: Buffer.byteLength(text), sha256: sha256(text) };
  } };
}

async function specimen({ candidateOnly = false, largeTarget = false, retainedFirst = false } = {}) {
  const record = (id, path, heading, text) => ({ id, path, source_id: 'source:' + path,
    source_name: path, pocket: 'browser', scopes: ['browser:local'], authority: 'workspace_record',
    metadata: { heading }, text });
  const owner = record('owner', 'api/Owner.md', '.run()', '### .run()\n\nUse [Target#done](Target.md#done) for the required detail.');
  const target = record('target', 'api/Target.md', '.done()', '### .done()\n\n' + (largeTarget ? 'x'.repeat(8000) : 'The required detail is preserved exactly.'));
  const plain = record('plain', 'api/Plain.md', '.read()', '### .read()\n\nReturns the unchanged value.');
  const anchor = record('ambiguous', 'api/Ambiguous.md', '.run()', '### .run()\n\nUse [Collision#dispose](Collision.md#dispose) for cleanup.');
  const method = record('method', 'api/Collision.md', '.dispose()', '### .dispose()\n\nReleases private resources.');
  const event = record('event', 'api/Collision.md', '.dispose', '### .dispose\n\nAn event is emitted.');
  const full = [owner, target, plain, anchor, method, event];
  const denied = full.map(value => value.id === target.id ? { ...value, scopes: ['completion:denied'] } : value);
  const documents = [...new Set(full.map(value => value.path))].map(path => ({ path,
    content: full.filter(value => value.path === path).map(value => value.text).join('\n\n'), format: 'markdown' }));
  const byPath = new Map(documents.map(value => [value.path, value]));
  const cases = [
    { id: 'A', query: candidateOnly ? 'Explain the operation' : 'What does Owner.run require?', base_source: retainedFirst ? 'retained-C' : 'fresh-worker', variant: 'full', record: owner },
    { id: 'B', query: 'What does Plain.read return?', base_source: 'fresh-worker', variant: 'full', record: plain },
    { id: 'C', query: 'What does Ambiguous.run require?', base_source: 'fresh-worker', variant: 'full', record: anchor },
    { id: 'D', query: 'What does Owner.run require?', base_source: 'fresh-worker', variant: 'target_denied', record: owner },
  ];
  const corpus = { identity_sha256: 'c'.repeat(64), source_revision: revision, document_count: documents.length };
  const fixture = { schema: 'alpha-conditional-completion-inputs-v1', inspection_ref: inspection, corpus,
    options: { mode: 'keyword_only', include_scopes: ['browser:local'], top_k: 8, max_context_tokens: 1800,
      semantic_enabled: false, authority_policy: 'all', expand: false }, budgets: structuredClone(COMPLETION_RULE.limits),
    cases: cases.map(({ record, ...rest }) => rest), variants: { full: { scope_changes: [] },
      target_denied: { scope_changes: [{ path: target.path, scopes: ['completion:denied'] }] } },
    controls: { already_complete: 'B', ambiguous: 'C', wrong_scope: 'D' }, derived_controls: [], fresh_gain_ids: ['A'],
    separate_diagnostic_ids: [], gate: { minimum_complete_fresh_gains: 1, require_complete: ['A', 'B'],
      require_base_complete_and_unchanged: ['B'], maximum_lost_complete_cases: 0, maximum_scope_leaks: 0,
      maximum_budget_overruns: 0, require_derived_controls: false, require_every_base_pick_preserved: true },
    planned_fresh_worker_searches: retainedFirst ? 3 : 4, planned_fresh_worker_get_contexts: retainedFirst ? 3 : 4,
    retained_base_count: retainedFirst ? 1 : 0, completion_calls: 4 };
  const requirement = (id, value) => {
    const source = byPath.get(value.path).content, at = source.indexOf(value.text);
    const start = source.slice(0, at).split('\n').length;
    return { id, path: value.path, start_line: start, end_line: start + value.text.split('\n').length - 1,
      text: value.text, text_sha256: sha256(value.text) };
  };
  const expected = { schema: 'rag-method-retrieval-reach-expected-v1', corpus,
    sources: documents.map(value => ({ path: value.path, content_sha256: sha256(value.content) })),
    cases: cases.map(value => ({ id: value.id, query: value.query, required_passages: value.id === 'B'
      ? [requirement('B-main', plain)] : value.id === 'C'
        ? [requirement('C-anchor', anchor), requirement('C-target', method)]
        : [requirement(value.id + '-anchor', owner), requirement(value.id + '-target', target)] })) };
  const native = journal(), old = journal(), retainedRaw = { runs: [], native_journal: null };
  const raw = { schema: 'alpha-conditional-completion-capture-v1', inspection_ref: inspection,
    options: fixture.options, budgets: fixture.budgets, runs: [], controls: [] };
  for (const testCase of cases) {
    const records = testCase.variant === 'full' ? full : denied;
    const admitted = records.filter(value => value.scopes.includes('browser:local'));
    const queryId = 'search-' + testCase.id, contextId = 'context-' + testCase.id;
    const context = { query_id: queryId, query: testCase.query,
      chunks: [chunk(testCase.record)], estimated_tokens: completionEstimate(testCase.record) };
    const citations = context.chunks.map(value => citeLexicalChunk(value, byPath.get(value.path), revision));
    const candidateIds = [testCase.record.id, ...admitted.filter(value => value.id !== testCase.record.id).map(value => value.id)];
    const observation = { eligible_ids_summary: summarize(admitted.map(value => value.id).sort()), candidate_ids: candidateIds,
      context_selected_ids: [testCase.record.id], ordered_ids: [testCase.record.id], context_tokens: context.estimated_tokens, errors: [] };
    const lane = testCase.base_source === 'retained-C' ? old : native;
    lane.append({ event: 'request', request: { version: 1, request_id: queryId, operation: 'search', payload: { query: testCase.query, options: fixture.options } } });
    const searchResponse = { version: 1, request_id: queryId, status: 'ok', result: observation };
    const searchEvent = lane.append({ event: 'response', operation: 'search', request_id: queryId,
      response: searchResponse, complete_response_sha256: sha256(JSON.stringify(searchResponse)), elapsed_ms: 1 });
    lane.append({ event: 'request', request: { version: 1, request_id: contextId, operation: 'get-context', payload: {
      query_id: queryId, expected_query: testCase.query, expected_record_ids: observation.context_selected_ids } } });
    const contextResponse = { version: 1, request_id: contextId, status: 'ok', result: context };
    const contextEvent = lane.append({ event: 'response', operation: 'get-context', request_id: contextId,
      response: contextResponse, complete_response_sha256: sha256(JSON.stringify(contextResponse)), elapsed_ms: 1 });
    const serialized = completionDelivery(context, citations);
    let origin = { kind: 'fresh-worker', search_event: searchEvent, context_event: contextEvent };
    if (testCase.base_source === 'retained-C') {
      retainedRaw.runs.push({ id: testCase.id, size: 'full', arm: 'C', query: testCase.query, query_id: queryId,
        search_event: searchEvent, context_event: contextEvent, citations,
        delivery_sha256: serialized.delivery_sha256, bytes: serialized.bytes });
      retainedRaw.native_journal = old.snapshot();
      const retainedBytes = encode(retainedRaw), retainedHash = sha256(retainedBytes);
      fixture.retained_inputs = { raw_sha256: retainedHash };
      raw.retained_raw_sha256 = retainedHash;
      origin = { kind: 'retained-C', source_sha256: retainedHash, source_key: { id: testCase.id, size: 'full', arm: 'C' },
        search_event: searchEvent, context_event: contextEvent };
    }
    const base = { observation, context, citations, delivery_sha256: serialized.delivery_sha256,
      bytes: serialized.bytes, timing: { search_ms: 1, get_context_ms: 1 }, origin };
    const baseHash = sha256(JSON.stringify(base));
    native.append({ event: 'base_sealed', id: testCase.id, base_sha256: baseHash, base });
    native.append({ event: 'completion_request', id: testCase.id, query: testCase.query, base_sha256: baseHash });
    const reads = [], headings = admitted.map(descriptor);
    const result = await completeContext({ baseContext: context, baseCitations: citations, eligibleHeadings: headings,
      serialize: (value, cites) => completionDelivery(value, cites).delivery,
      readPassage: async id => {
        const value = admitted.find(item => item.id === id); assert.ok(value);
        const passage = { chunk: chunk(value), citation: citeLexicalChunk(chunk(value), byPath.get(value.path), revision),
          estimated_tokens: completionEstimate(value) };
        const read = { record_id: id, utf8_bytes: Buffer.byteLength(value.text), text_sha256: sha256(value.text),
          source_binding_reads: 1, source_binding_utf8_bytes: Buffer.byteLength(byPath.get(value.path).content), passage };
        reads.push(read); native.append({ event: 'passage_read', id: testCase.id, ...read });
        return passage;
      } });
    const framed = completionDelivery(result.context, result.citations);
    const completion = { context: result.context, citations: result.citations, delivery_sha256: framed.delivery_sha256,
      bytes: framed.bytes, trace: result.trace };
    native.append({ event: 'completion_response', id: testCase.id, result_sha256: sha256(JSON.stringify(completion)), result: completion });
    raw.runs.push({ id: testCase.id, kind: testCase.base_source, variant: testCase.variant, query: testCase.query,
      base, completion, reads, metadata_view: { count: headings.length, build_ms: 0, sha256: sha256(JSON.stringify(headings)) } });
  }
  raw.native_journal = native.snapshot();
  const fixtureBytes = encode(fixture), expectedBytes = encode(expected);
  raw.fixture_sha256 = sha256(fixtureBytes); raw.expected_sha256 = sha256(expectedBytes);
  return { raw, fixture, expected, pack: { documents, manifest: { identity_sha256: corpus.identity_sha256 } },
    recordsByVariant: { full, target_denied: denied }, fixtureBytes, expectedBytes,
    ...(retainedFirst ? { retainedRaw, retainedRawBytes: encode(retainedRaw) } : {}) };
}

function refreshCompletion(spec, run) {
  const records = spec.recordsByVariant[run.variant], byId = new Map(records.map(value => [value.id, value]));
  run.completion.context.estimated_tokens = run.completion.context.chunks.reduce((sum, value) => sum + completionEstimate(byId.get(value.id)), 0);
  const framed = completionDelivery(run.completion.context, run.completion.citations);
  run.completion.bytes = framed.bytes; run.completion.delivery_sha256 = framed.delivery_sha256;
}

test('completion audit proves exact evidence gain, preserved bases, one read and unchanged scope/ambiguity controls', async () => {
  const input = await specimen(), result = auditCompletion(input);
  assert.equal(result.integrity_passed, true); assert.equal(result.qualification.passed, true);
  assert.deepEqual(result.qualification.fresh_gains, ['A']);
  assert.equal(result.totals.extra_passage_reads, 1);
  assert.deepEqual(result.rows.map(row => [row.id, row.base_passed, row.completed_passed, row.extra_passage_reads]),
    [['A', false, true, 1], ['B', true, true, 0], ['C', false, false, 0], ['D', false, false, 0]]);
  assert.equal(result.native_queries_replayed, 0);
});

test('candidate-only and eligible-only passages never count as delivered evidence', async () => {
  const result = auditCompletion(await specimen({ candidateOnly: true }));
  const target = result.rows[0].passages[1];
  assert.deepEqual(target.eligible_ids, ['target']); assert.deepEqual(target.base_candidate_ids, ['target']);
  assert.deepEqual(target.completed_delivered_ids, []); assert.equal(target.completed_matched, false);
  assert.equal(result.qualification.passed, false); assert.deepEqual(result.qualification.fresh_gains, []);
});

test('audit rejects a dropped base passage even when remaining text/citations and byte totals are valid', async () => {
  const input = structuredClone(await specimen()), run = input.raw.runs[0];
  run.completion.context.chunks.shift(); run.completion.citations.shift(); refreshCompletion(input, run);
  assert.throws(() => auditCompletion(input), /base passage was dropped/);
});

test('audit rejects a plausible but incorrectly cited source span', async () => {
  const input = structuredClone(await specimen()), run = input.raw.runs[0];
  run.completion.citations[1].start_line += 1; refreshCompletion(input, run);
  assert.throws(() => auditCompletion(input), /exact citation binding mismatch/);
});

test('audit rejects a valid source passage appended from an excluded scope', async () => {
  const input = structuredClone(await specimen()), run = input.raw.runs[3];
  const target = input.recordsByVariant.target_denied.find(value => value.id === 'target');
  run.completion.context.chunks.push(chunk(target));
  run.completion.citations.push(citeLexicalChunk(chunk(target), input.pack.documents.find(value => value.path === target.path), revision));
  refreshCompletion(input, run);
  assert.throws(() => auditCompletion(input), /outside the admitted scope/);
});

test('oversized target is a counted unsuccessful read; delivering it cannot pass the audit', async () => {
  const input = await specimen({ largeTarget: true }), result = auditCompletion(input);
  assert.equal(result.rows[0].extra_passage_reads, 1); assert.equal(result.rows[0].unchanged, true);
  assert.equal(result.rows[0].reason, 'estimated_budget'); assert.equal(result.qualification.passed, false);
  const altered = structuredClone(input), run = altered.raw.runs[0];
  const target = altered.recordsByVariant.full.find(value => value.id === 'target');
  run.completion.context.chunks.push(chunk(target));
  run.completion.citations.push(citeLexicalChunk(chunk(target), altered.pack.documents.find(value => value.path === target.path), revision));
  refreshCompletion(altered, run); run.completion.trace.reason = 'one_passage_appended';
  assert.throws(() => auditCompletion(altered), /frozen trigger or fit rule/);
});

test('audit rejects an extra read that is not bound to the sole explicit eligible target', async () => {
  const input = structuredClone(await specimen()); input.raw.runs[0].reads[0].record_id = 'plain';
  assert.throws(() => auditCompletion(input), /extra read is not bound/);
  const payload = structuredClone(await specimen()); payload.raw.runs[0].reads[0].passage.chunk.text += ' changed';
  assert.throws(() => auditCompletion(payload), /durable passage read payload is not source-bound/);
});

test('audit rejects raw/fixture query drift and mismatched frozen byte identities', async () => {
  const input = structuredClone(await specimen()); input.raw.runs[0].query += ' changed';
  assert.throws(() => auditCompletion(input), /raw\/fixture query mismatch/);
  const changed = await specimen(); changed.raw.expected_sha256 = '0'.repeat(64);
  assert.throws(() => auditCompletion(changed), /frozen evaluator byte identity mismatch/);
});

test('retained Arm C base is bound to original query, observation, text, citations and delivery', async () => {
  const input = await specimen({ retainedFirst: true });
  assert.equal(auditCompletion(input).qualification.passed, true);
  const changed = structuredClone(input);
  changed.raw.runs[0].base.observation = structuredClone(changed.raw.runs[0].base.observation);
  changed.raw.runs[0].base.observation.candidate_ids.reverse();
  assert.throws(() => auditCompletion(changed), /retained Arm C observation changed/);
});

test('audit rejects completion before the durable base seal, even with a consistent journal hash', async () => {
  const input = structuredClone(await specimen()), entries = input.raw.native_journal.entries;
  const seal = entries.findIndex(entry => entry.event === 'base_sealed');
  [entries[seal], entries[seal + 1]] = [entries[seal + 1], entries[seal]];
  entries.forEach((entry, index) => { entry.sequence = index; });
  const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
  input.raw.native_journal.utf8_bytes = Buffer.byteLength(text); input.raw.native_journal.sha256 = sha256(text);
  assert.throws(() => auditCompletion(input), /base was not preserved before completion/);
  for (const [eventName, payloadName] of [['base_sealed', 'base'], ['completion_response', 'result']]) {
    const missing = structuredClone(await specimen()), entries = missing.raw.native_journal.entries;
    delete entries.find(entry => entry.event === eventName)[payloadName];
    const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
    missing.raw.native_journal.utf8_bytes = Buffer.byteLength(text); missing.raw.native_journal.sha256 = sha256(text);
    assert.throws(() => auditCompletion(missing), /durable .* payload is absent or changed/);
  }
});
