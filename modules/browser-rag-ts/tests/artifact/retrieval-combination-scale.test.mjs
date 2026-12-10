import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { MODULE_ROOT } from '../../scripts/tool.mjs';
import { sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';
import { FIXTURE_SHA256, combinationOptions, hydrateCombinationRun } from '../../scripts/retrieval-combination-run.mjs';
import { createCombinationSession } from '../../scripts/retrieval-combination.mjs';
import { citeLexicalChunk } from '../../scripts/retrieval-lexical-bm25.mjs';
import { SCALE_FIXTURE_PATH, SCALE_FIXTURE_SHA256, buildSyntheticScaleRecords, syntheticScaleRecord,
  scaleRecordIdentity, scaleCitation, scaleRequestSchedule, scaleEquivalenceProjection,
  compactScaleRoute, hydrateScaleRun, gradeScaleCapture, runCombinationScale } from '../../scripts/retrieval-combination-scale.mjs';

const planBytes = await readFile(resolve(MODULE_ROOT, SCALE_FIXTURE_PATH)), plan = JSON.parse(planBytes);
const fixture = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-combination.json')));
const template = (id, text = 'Fixture text with an exact caveat.') => ({ id, text, source_id: 'source-' + id,
  source_name: 'api/' + id + '.md', path: 'api/' + id + '.md', pocket: 'browser', scopes: ['browser:local'], scope: 'browser:local',
  authority: 'workspace_record', priority: 0, provenance: { file_source: true, chunk_source: true },
  references: ['linked-record'], embedding_profile_id: null, metadata: { heading: '.property', source_url: 'https://example.invalid/original' }, is_memory: false });

test('scale plan is frozen before runs and bounds the exact 80-request core schedule', () => {
  assert.equal(sha256(planBytes), SCALE_FIXTURE_SHA256);
  assert.equal(plan.combination_fixture_sha256, FIXTURE_SHA256);
  assert.deepEqual(plan.fixed_arm_settings, fixture.arm_settings.E);
  assert.equal(plan.fixed_arm, 'E');
  assert.deepEqual(plan.query_order, ['H7', 'I2', 'F6', 'S0']);
  assert.deepEqual(plan.size_order, ['small', 'full', 'large_denied', 'large_admitted']);
  assert.deepEqual(plan.phase_order, ['uncached', 'cached_cold', 'cached_warm_1', 'cached_warm_2', 'cached_warm_3']);
  assert.equal(plan.maximum_core_searches, 80);
  assert.equal(plan.retries, 0);
  assert.equal(plan.warmups, 0);
  assert.equal(scaleRequestSchedule(plan).length, 80);
  assert.deepEqual(scaleRequestSchedule(plan)[0], { size: 'small', id: 'H7', phase: 'uncached' });
  assert.deepEqual(scaleRequestSchedule(plan).at(-1), { size: 'large_admitted', id: 'S0', phase: 'cached_warm_3' });
  for (const entry of plan.cases) {
    const original = fixture.cases.find(value => value.id === entry.id);
    assert.equal(entry.query, original.query);
    assert.deepEqual(entry.options, combinationOptions(fixture, original, 'E'));
  }
});

test('real subset/full identities and hard core limit are retained without inventing a larger Worker', () => {
  assert.deepEqual(plan.corpus, fixture.corpus);
  for (const key of ['document_count', 'paths_sha256', 'identity_sha256', 'source_utf8_bytes']) {
    assert.equal(plan.small[key], fixture.small_corpus[key]);
  }
  assert.equal(plan.small.document_count, 64);
  assert.equal(plan.corpus.document_count, 921);
  assert.equal(plan.large.record_count, 50000);
  assert.equal(plan.large.original_record_count + plan.large.replica_count, 50000);
  assert.match(plan.measurements.runtime, /no Worker requests/);
  assert.match(plan.measurements.limits, /synthetic core stress only/);
});

test('deterministic replicas cycle actual templates, preserve originals and clear references', () => {
  const originals = [template('a'), template('b', 'Other unchanged bytes.')], before = JSON.stringify(originals);
  const a = buildSyntheticScaleRecords(originals, 8, 'large_admitted', plan.corpus.pack_sha256);
  const b = buildSyntheticScaleRecords(originals, 8, 'large_admitted', plan.corpus.pack_sha256);
  assert.deepEqual(a.records, b.records);
  assert.equal(JSON.stringify(originals), before);
  assert.equal(a.records[0], originals[0]); assert.equal(a.records[1], originals[1]);
  assert.equal(a.synthetic.size, 6);
  assert.equal(new Set(a.records.map(record => record.id)).size, 8);
  assert.equal(new Set(a.records.map(record => record.source_id)).size, 8);
  for (let i = 0; i < 6; i += 1) {
    const record = a.records[i + 2];
    assert.equal(record.text, originals[i % 2].text);
    assert.deepEqual(record.references, []);
    assert.equal(record.metadata.alpha_scale.template_record_id, originals[i % 2].id);
    assert.equal(record.metadata.alpha_scale.replica_index, i);
    assert.match(record.id, /^[a-f0-9]{64}$/);
    assert.match(record.path, /^__alpha_scale__\/\d{6}\/api\/[ab]\.md$/);
    assert.equal(record.source_name, record.path);
    assert.equal(record.metadata.source_url, 'fixture://alpha-combination-scale-v1/' + i);
  }
});

test('denied/admitted replicas have the same synthetic identity and bytes, with scope as their only difference', () => {
  const original = template('Camera');
  const denied = syntheticScaleRecord(original, 0, 'large_denied', plan.corpus.pack_sha256);
  const admitted = syntheticScaleRecord(original, 0, 'large_admitted', plan.corpus.pack_sha256);
  assert.deepEqual(denied.scopes, ['alpha:stress-private']);
  assert.deepEqual(admitted.scopes, ['browser:local']);
  const omitScope = ({ scope, scopes, ...record }) => record;
  assert.deepEqual(omitScope(denied), omitScope(admitted));
  assert.notEqual(scaleRecordIdentity([denied]).sha256, scaleRecordIdentity([admitted]).sha256);
});

test('invalid synthetic variants, counts and collisions are rejected before a query', () => {
  assert.throws(() => buildSyntheticScaleRecords([template('a')], 50001, 'large_admitted', 'x'), /frozen core boundary/);
  assert.throws(() => buildSyntheticScaleRecords([], 50000, 'large_admitted', 'x'), /original records/);
  assert.throws(() => syntheticScaleRecord(template('a'), -1, 'large_admitted', 'x'), /replica index/);
  assert.throws(() => syntheticScaleRecord(template('a'), 0, 'unknown', 'x'), /unknown synthetic variant/);
  assert.throws(() => buildSyntheticScaleRecords([template('a'), template('a')], 2, 'large_admitted', 'x'), /identity collision/);
});

test('streamed identity binds exact UTF8 records and actual order', () => {
  const records = [template('α', 'café'), template('b')];
  const text = records.map(record => JSON.stringify(record) + '\n').join('');
  const identity = scaleRecordIdentity(records);
  assert.equal(identity.sha256, sha256(text));
  assert.equal(identity.serialized_record_stream_utf8_bytes, Buffer.byteLength(text));
  assert.notEqual(identity.sha256, scaleRecordIdentity([...records].reverse()).sha256);
});

test('original citations use frozen source bytes; synthetic locators never impersonate those GitHub spans', async () => {
  const pack = JSON.parse(await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json')));
  assert.equal(pack.manifest.counts.source_utf8_bytes, 2662352);
  assert.equal(pack.manifest.counts.source_utf8_bytes, pack.documents.reduce((sum, doc) => sum + Buffer.byteLength(doc.content), 0));
  const document = pack.documents.find(value => value.path === 'api/BufferGeometry.md');
  const record = { ...template('actual'), path: document.path, source_name: document.path,
    text: document.content.split('\n').slice(252, 255).join('\n') };
  const chunk = { id: record.id, source_id: record.source_id, path: record.path, heading: '.lookAt', text: record.text };
  const originals = new Map([[record.id, record]]), docs = new Map([[document.path, document]]);
  const actual = scaleCitation(chunk, originals, new Map(), docs, plan.corpus.source_revision);
  assert.equal(actual.kind, 'pinned_source');
  assert.match(actual.source_url, /\/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2\/.*BufferGeometry\.md#L253-L255$/);
  const synthetic = syntheticScaleRecord(record, 0, 'large_admitted', plan.corpus.pack_sha256);
  const derived = scaleCitation({ ...chunk, id: synthetic.id, source_id: synthetic.source_id, path: synthetic.path },
    originals, new Map([[synthetic.id, synthetic]]), docs, plan.corpus.source_revision);
  assert.equal(derived.kind, 'synthetic_fixture');
  assert.equal(derived.source_url, null);
  assert.equal(derived.fixture_locator, 'fixture://alpha-combination-scale-v1/0');
  assert.equal(derived.template_record_id, record.id);
  assert.equal(derived.text_sha256, actual.text_sha256);
  assert.throws(() => scaleCitation({ ...chunk, text: chunk.text + ' changed' }, originals, new Map(), docs, plan.corpus.source_revision));
});

test('scale route capture accepts the actual already-compact combination session snapshot', () => {
  const values = [template('Camera'), template('Texture')].map(record => ({ record,
    score_micro: 123, keyword_micro: 456, cross_reference_micro: 0, has_retrieval_signal: true }));
  const route = createCombinationSession('camera', { qualified: true, expand: false });
  route.observeEligible(values, new Set(values.map(value => value.record.id)));
  route.candidatePool(values, { durable_candidate_limit: 48 }, admitted => ({ values: admitted, truncated: false }));
  const snapshot = route.snapshot(), captured = compactScaleRoute(snapshot);
  assert.equal(snapshot.pool.admitted_ids, undefined);
  assert.equal(snapshot.pool.admitted_scores, undefined);
  assert.equal(snapshot.pool.admitted_ids_summary.count, 2);
  assert.equal(snapshot.pool.candidate_scores.length, 2);
  assert.deepEqual(captured, snapshot);
  captured.pool.candidate_scores[0].score_micro = 0;
  assert.equal(snapshot.pool.candidate_scores[0].score_micro, 123);
});

function projectionRun() {
  return { query: 'a query', options: { include_scopes: ['browser:local'] },
    observation: { candidate_ids: ['a', 'b'], context_selected_ids: ['a'], scores: [{ id: 'a', score_micro: 123 }] },
    context: { query_id: 'id-1', query: 'a query', estimated_tokens: 4, chunks: [{ id: 'a', text: 'Caveat retained.' }] },
    citations: [{ record_id: 'a', source_url: 'pinned-locator' }], citation_errors: [],
    context_packet: 'packet', citation_frame: 'frame', delivery_sha256: 'delivery', bytes: { delivered_utf8: 12, core_context_json_utf8: 92 },
    lexical: { arm: 'bm25_binary', query_terms: ['a'], admitted_count: 2, admitted_ids_sha256: 'admission',
      scored_count: 2, complete_lexical_rows_sha256: 'rows', candidate_lexical_rows: [{ id: 'a', keyword_micro: 123 }], stats: { N: 2, serialized_sha256: 'stats' } },
    route: { decision: 'route' }, timing: { core_search_ms: 9 } };
}

test('equivalence excludes measured timing/cache bookkeeping and query-ID framing bytes only', () => {
  const a = projectionRun(), b = structuredClone(a);
  b.context.query_id = 'a-longer-current-request-id'; b.bytes.core_context_json_utf8 = 120;
  b.lexical.cache = { view_status: 'hit' }; b.lexical.setup_ms = 1; b.timing.core_search_ms = 2;
  assert.deepEqual(scaleEquivalenceProjection(a), scaleEquivalenceProjection(b));
  for (const mutate of [
    value => value.observation.candidate_ids.reverse(),
    value => { value.observation.scores[0].score_micro += 1; },
    value => { value.context.chunks[0].text = 'Caveat dropped.'; },
    value => { value.citations[0].source_url = 'wrong'; },
    value => { value.lexical.stats.N += 1; },
    value => { value.bytes.delivered_utf8 += 1; },
  ]) {
    const changed = structuredClone(a); mutate(changed);
    assert.notDeepEqual(scaleEquivalenceProjection(changed), scaleEquivalenceProjection(a));
  }
});

function sealMock(raw) {
  const text = raw.core_journal.entries.map(entry => JSON.stringify(entry) + '\n').join('');
  raw.core_journal.sha256 = sha256(text); raw.core_journal.utf8_bytes = Buffer.byteLength(text);
  return raw;
}
// Synthetic grader inputs only. These are never retained or labeled native captures.
function mockCapture() {
  const entries = [{ event: 'header', synthetic_test_input: true }], runs = [], cacheInvalidations = [];
  for (const [index, item] of scaleRequestSchedule(plan).entries()) {
    const testCase = plan.cases.find(value => value.id === item.id), queryId = 'mock-' + index;
    const n = item.id === 'S0' ? 0 : 1;
    entries.push({ event: 'request', request: { request_id: queryId, operation: 'search', lane: 'core',
      payload: { ...item, arm: 'E', query: testCase.query, options: testCase.options, generation: item.size } } });
    const responseEvent = entries.length;
    entries.push({ event: 'response', request_id: queryId, operation: 'search', response: { status: 'ok',
      result: { observation: { eligible_ids_summary: { count: n, sha256_of_compact_json: sha256(JSON.stringify(n ? ['fixture-record'] : [])) }, candidate_ids: [], context_selected_ids: [] },
        context: { query_id: queryId, query: testCase.query, estimated_tokens: 0, chunks: [] } } } });
    runs.push({ ...item, query_id: queryId, query: testCase.query, options: testCase.options, generation: item.size,
      response_event: responseEvent, citations: [], citation_errors: [], context_packet: '', citation_frame: '', delivery_sha256: sha256(''),
      bytes: { selected_bodies_utf8: 0, delivered_utf8: 0, core_context_json_utf8: index + 10 }, route: {},
      lexical: { arm: 'bm25_binary', query_terms: [], admitted_count: n, admitted_ids_sha256: 'mock-admission-' + n,
        scored_count: n, complete_lexical_rows_sha256: 'mock-rows-' + n, candidate_lexical_rows: [], stats: { N: n }, setup_ms: 1,
        ...(item.phase === 'uncached' ? {} : { cache: { view_status: item.phase === 'cached_cold' ? 'built' : 'hit',
          session_counts: { setup_tokenizations: 0, setup_normalizations: 0, query_tokenizations: 0, query_normalizations: 0 },
          stats_build_ms: 0, totals: { serialized_cache_utf8_bytes: 10 } } }) },
      timing: { core_search_ms: index + 1, iteration_ms: index + 2 }, cache_identity_setup_ms: item.phase === 'cached_cold' ? 1 : 0 });
  }
  for (const size of plan.size_order) for (const id of plan.query_order) cacheInvalidations.push({ size, id, stale_rejected: true, closed_rejected: true });
  return sealMock({ plan_sha256: SCALE_FIXTURE_SHA256, combination_fixture_sha256: plan.combination_fixture_sha256,
    searches: 80, runs, corpora: Object.fromEntries(plan.size_order.map(size => [size, { records: size.startsWith('large') ? 50000 : 1 }])),
    cache_invalidations: cacheInvalidations, core_journal: { entries,
      counts: { search: { attempted: 80, responded: 80, succeeded: 80 }, 'get-context': { attempted: 0, responded: 0, succeeded: 0 } } } });
}

test('independent scale grader checks fixed capture parity without awarding evidence quality', () => {
  const result = gradeScaleCapture(mockCapture(), plan, [], []);
  assert.equal(result.passed, true);
  assert.deepEqual(result.counts.cache_equivalence, { passed: 64, total: 64 });
  assert.deepEqual(result.counts.wrong_scope, { passed: 20, total: 20 });
  assert.deepEqual(result.counts.denied_additions, { passed: 20, total: 20 });
  assert.deepEqual(result.counts.warm_zero_tokenizations, { passed: 48, total: 48 });
  assert.deepEqual(result.counts.generation_invalidation, { passed: 16, total: 16 });
  assert.equal(result.quality_qualification, 'not_graded_here');
  assert.equal(result.worker_requests, 0);
  assert.equal(result.rows[0].uncached_search_ms, 1);
  assert.equal(result.rows[0].uncached_iteration_ms, 2);
  assert.equal(result.rows[0].cold_cached_iteration_ms, 3);
  assert.deepEqual(result.rows[0].warm_iteration_ms, { count: 3, minimum: 4, median: 5, maximum: 6, samples: [4, 5, 6] });
});

test('wrong-scope delivery, changed cache result and retokenization each fail their distinct check', () => {
  const wrong = mockCapture(), scope = wrong.runs.find(run => run.id === 'S0' && run.phase === 'cached_warm_1');
  wrong.core_journal.entries[scope.response_event].response.result.observation.eligible_ids_summary.count = 1;
  const wrongResult = gradeScaleCapture(sealMock(wrong), plan, [], []);
  assert.equal(wrongResult.counts.wrong_scope.passed, 19);
  assert.equal(wrongResult.passed, false);
  const changed = mockCapture(), row = changed.runs.find(run => run.phase === 'cached_cold');
  changed.core_journal.entries[row.response_event].response.result.observation.candidate_ids = ['different'];
  assert.equal(gradeScaleCapture(sealMock(changed), plan, [], []).counts.cache_equivalence.passed, 63);
  const tokenized = mockCapture();
  tokenized.runs.find(run => run.phase === 'cached_warm_1').lexical.cache.session_counts.query_tokenizations = 1;
  assert.equal(gradeScaleCapture(tokenized, plan, [], []).counts.warm_zero_tokenizations.passed, 47);
});

test('denied-addition parity is separate from cached-versus-uncached parity', () => {
  const raw = mockCapture();
  for (const run of raw.runs.filter(run => run.size === 'large_denied' && run.id === 'H7')) {
    raw.core_journal.entries[run.response_event].response.result.observation.candidate_ids = ['changed-by-private-record'];
  }
  const result = gradeScaleCapture(sealMock(raw), plan, [], []);
  assert.equal(result.counts.cache_equivalence.passed, 64);
  assert.equal(result.counts.denied_additions.passed, 15);
  assert.equal(result.passed, false);
});

test('changed captured request, broken journal or invalidation failure cannot become a passing report', () => {
  const changed = mockCapture();
  changed.core_journal.entries.find(entry => entry.event === 'request').request.payload.query = 'different query';
  assert.throws(() => gradeScaleCapture(sealMock(changed), plan, [], []));
  const broken = mockCapture(); broken.core_journal.sha256 = 'bad';
  assert.throws(() => gradeScaleCapture(broken, plan, [], []));
  const invalidation = mockCapture(); invalidation.cache_invalidations[0].closed_rejected = false;
  assert.equal(gradeScaleCapture(invalidation, plan, [], []).counts.generation_invalidation.passed, 15);
  const timing = mockCapture(); timing.runs[0].timing.iteration_ms = 0;
  assert.throws(() => gradeScaleCapture(timing, plan, [], []), /iteration time must contain/);
});

test('existing raw, report or partial journal refuses execution before preparing a runtime', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'alpha-scale-overwrite-'));
  try {
    for (const suffix of ['.raw.json', '.json', '.partial.jsonl']) {
      const prefix = resolve(directory, 'capture');
      await writeFile(prefix + suffix, 'retained');
      await assert.rejects(() => runCombinationScale(prefix), /refusing to overwrite retained scale output/);
      assert.equal(await readFile(prefix + suffix, 'utf8'), 'retained');
      await rm(prefix + suffix);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

const retained = Promise.all([
  readFile(resolve(MODULE_ROOT, '../../docs/dev/retrieval-combination-scale.raw.json')),
  readFile(resolve(MODULE_ROOT, '../../docs/dev/retrieval-combination-scale.json')),
  readFile(resolve(MODULE_ROOT, '../../docs/dev/retrieval-combination.raw.json')),
]).then(([rawBytes, reportBytes, workerBytes]) => ({ rawBytes, reportBytes, workerBytes,
  raw: JSON.parse(rawBytes), report: JSON.parse(reportBytes), worker: JSON.parse(workerBytes) }));

test('retained scale capture binds frozen inputs, exact source implementation and its report', async () => {
  const { rawBytes, reportBytes, workerBytes, raw, report, worker } = await retained;
  assert.equal(rawBytes.length, 2455507);
  assert.equal(sha256(rawBytes), 'e6d47bb561b4048087309aba310262ca0a3359f5c166f897ddd24666efe2bb1b');
  assert.equal(reportBytes.length, 78831);
  assert.equal(sha256(reportBytes), 'd7f0ef05095c899264158e70300523e9f8fdb75aa878d9b0860400613e172f5f');
  assert.equal(workerBytes.length, 4769184);
  assert.equal(sha256(workerBytes), '37736af14acd87d01a0b269b1030b6dcf320bf4670a0189c4cd700c84e0342d3');
  assert.equal(report.raw_sha256, sha256(rawBytes));
  assert.equal(report.raw_bytes, rawBytes.length);
  assert.equal(raw.plan_sha256, SCALE_FIXTURE_SHA256);
  assert.deepEqual(raw.plan, plan);
  assert.equal(raw.combination_fixture_sha256, FIXTURE_SHA256);
  assert.equal(raw.self_source_sha256, sha256(await readFile(resolve(MODULE_ROOT, 'scripts/retrieval-combination-scale.mjs'))));
  for (const source of raw.proof.lab_files) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, source.path))), source.sha256);
  for (const key of ['implementation_manifest_sha256', 'compiled_source_files', 'emitted_original_engine_sha256',
    'emitted_lab_engine_sha256', 'emitted_original_selection_sha256', 'emitted_lab_selection_sha256', 'lab_files']) {
    assert.deepEqual(raw.proof[key], worker.proof[key], key);
  }
  assert.equal(raw.fixed_arm, 'E'); assert.equal(raw.searches, 80);
  assert.equal(raw.worker_requests, 0); assert.equal(raw.worker_get_context_calls, 0);
  assert.equal(raw.answer_model, 'not_run'); assert.equal(report.quality_qualification, 'not_graded_here');
  assert.deepEqual(Object.fromEntries(plan.size_order.map(size => [size, raw.corpora[size].records])),
    { small: 1576, full: 10967, large_denied: 50000, large_admitted: 50000 });
});

test('retained scale journal and every cached, scope, denied-addition and invalidation verdict reproduce without retrieval', async () => {
  const { raw, report } = await retained, runs = raw.runs.map(row => hydrateScaleRun(raw, row));
  const journalText = raw.core_journal.entries.map(entry => JSON.stringify(entry) + '\n').join('');
  assert.equal(sha256(journalText), raw.core_journal.sha256);
  assert.equal(Buffer.byteLength(journalText), raw.core_journal.utf8_bytes);
  assert.equal(raw.core_journal.event_count, 181);
  assert.deepEqual(raw.core_journal.counts, { search: { attempted: 80, responded: 80, succeeded: 80 },
    'get-context': { attempted: 0, responded: 0, succeeded: 0 } });
  assert.deepEqual(runs.map(({ size, id, phase }) => ({ size, id, phase })), scaleRequestSchedule(plan));
  const requests = raw.core_journal.entries.filter(entry => entry.event === 'request');
  for (const [index, run] of runs.entries()) {
    const expected = plan.cases.find(item => item.id === run.id), request = requests[index].request;
    assert.equal(request.request_id, run.query_id);
    assert.deepEqual(request.payload, { size: run.size, id: run.id, phase: run.phase, arm: 'E',
      query: expected.query, options: expected.options, generation: run.generation });
    assert.equal(run.timing.iteration_ms >= run.timing.core_search_ms, true);
  }
  let equivalent = 0, wrongScope = 0, denied = 0, zeroTokenizations = 0;
  for (const size of plan.size_order) for (const id of plan.query_order) {
    const group = runs.filter(row => row.size === size && row.id === id), baseline = group[0];
    for (const run of group.slice(1)) {
      assert.deepEqual(scaleEquivalenceProjection(run), scaleEquivalenceProjection(baseline)); equivalent += 1;
    }
    for (const run of group.filter(row => row.phase.startsWith('cached_warm'))) {
      assert.equal(run.lexical.cache.view_status, 'hit');
      assert.ok(Object.values(run.lexical.cache.session_counts).every(count => count === 0));
      assert.equal(run.lexical.cache.stats_build_ms, 0); zeroTokenizations += 1;
    }
    if (id === 'S0') for (const run of group) {
      assert.equal(run.observation.eligible_ids_summary.count, 0);
      assert.equal(run.observation.candidate_ids.length, 0);
      assert.equal(run.context.chunks.length, 0); assert.equal(run.lexical.stats.N, 0); wrongScope += 1;
    }
  }
  for (const id of plan.query_order) for (const phase of plan.phase_order) {
    const full = runs.find(row => row.size === 'full' && row.id === id && row.phase === phase);
    const excluded = runs.find(row => row.size === 'large_denied' && row.id === id && row.phase === phase);
    assert.deepEqual(scaleEquivalenceProjection(excluded), scaleEquivalenceProjection(full)); denied += 1;
  }
  assert.deepEqual([equivalent, wrongScope, denied, zeroTokenizations], [64, 20, 20, 48]);
  assert.equal(raw.cache_invalidations.length, 16);
  assert.ok(raw.cache_invalidations.every(control => control.stale_rejected && control.closed_rejected));
  assert.deepEqual(report.counts, { cache_equivalence: { passed: 64, total: 64 }, source_bindings: { passed: 80, total: 80 },
    wrong_scope: { passed: 20, total: 20 }, denied_additions: { passed: 20, total: 20 },
    warm_zero_tokenizations: { passed: 48, total: 48 }, generation_invalidation: { passed: 16, total: 16 } });
  assert.equal(report.passed, true);
});

test('retained selected text, actual serialized bytes and synthetic fixture locators remain source-bound', async () => {
  const { raw } = await retained;
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), plan.corpus.pack_sha256);
  const byPath = new Map(JSON.parse(packBytes).documents.map(doc => [doc.path, doc]));
  for (const row of raw.runs) {
    const run = hydrateScaleRun(raw, row);
    assert.equal(run.citation_errors.length, 0);
    assert.equal(run.citations.length, run.context.chunks.length);
    const packet = [`Query: ${run.context.query}`, ...run.context.chunks.map((chunk, index) =>
      `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
    assert.equal(run.context_packet, packet);
    assert.equal(run.citation_frame, 'Citations: ' + JSON.stringify(run.citations) + '\n');
    assert.equal(run.delivery_sha256, sha256(packet + '\n\n' + run.citation_frame));
    assert.deepEqual(run.bytes, {
      selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
      core_context_json_utf8: Buffer.byteLength(JSON.stringify(run.context)), context_packet_utf8: Buffer.byteLength(packet),
      citation_frame_utf8: Buffer.byteLength(run.citation_frame), delivered_utf8: Buffer.byteLength(packet + '\n\n' + run.citation_frame),
    });
    for (const [index, chunk] of run.context.chunks.entries()) {
      const citation = run.citations[index];
      if (citation.kind === 'pinned_source') {
        assert.deepEqual(citation, { kind: 'pinned_source', ...citeLexicalChunk(chunk, byPath.get(chunk.path), plan.corpus.source_revision) });
      } else {
        assert.equal(run.size, 'large_admitted');
        assert.equal(citation.kind, 'synthetic_fixture'); assert.equal(citation.source_url, null);
        assert.equal(citation.record_id, chunk.id); assert.equal(citation.text_sha256, sha256(chunk.text));
        const prefix = '__alpha_scale__/' + String(citation.replica_index).padStart(6, '0') + '/';
        assert.ok(chunk.path.startsWith(prefix));
        const sourcePath = chunk.path.slice(prefix.length), doc = byPath.get(sourcePath);
        assert.ok(doc && doc.content.includes(chunk.text), 'synthetic body absent from its original source bytes');
        const reconstructed = syntheticScaleRecord({ id: citation.template_record_id, text: chunk.text, path: sourcePath },
          citation.replica_index, 'large_admitted', plan.corpus.pack_sha256);
        assert.equal(chunk.id, reconstructed.id); assert.equal(chunk.source_id, reconstructed.source_id);
        assert.equal(citation.fixture_locator, reconstructed.metadata.source_url);
      }
    }
  }
});

test('all forty real-corpus core phases match the original Worker E observations, selected text and exact citations', async () => {
  const { raw, worker } = await retained;
  let comparisons = 0;
  for (const row of raw.runs.filter(run => ['small', 'full'].includes(run.size))) {
    const core = hydrateScaleRun(raw, row);
    const original = worker.runs.find(run => run.size === row.size && run.id === row.id && run.arm === 'E');
    assert.ok(original, 'matching Worker E capture absent');
    const reference = hydrateCombinationRun(worker, original);
    assert.deepEqual(core.observation, reference.observation);
    assert.deepEqual(core.context.chunks, reference.context.chunks);
    assert.equal(core.context.query, reference.context.query);
    assert.equal(core.context.estimated_tokens, reference.context.estimated_tokens);
    assert.deepEqual(core.route, reference.route);
    assert.ok(core.citations.every(citation => citation.kind === 'pinned_source'));
    const untagged = core.citations.map(({ kind, ...citation }) => citation);
    assert.deepEqual(untagged, reference.citations);
    assert.equal(core.bytes.selected_bodies_utf8, reference.bytes.selected_bodies_utf8);
    assert.equal(core.bytes.context_packet_utf8, reference.bytes.context_packet_utf8);
    const workerFrame = 'Citations: ' + JSON.stringify(untagged) + '\n';
    assert.equal(sha256(core.context_packet + '\n\n' + workerFrame), reference.delivery_sha256);
    assert.equal(Buffer.byteLength(core.context_packet + '\n\n' + workerFrame), reference.bytes.delivered_utf8);
    comparisons += 1;
  }
  assert.equal(comparisons, 40);
});
