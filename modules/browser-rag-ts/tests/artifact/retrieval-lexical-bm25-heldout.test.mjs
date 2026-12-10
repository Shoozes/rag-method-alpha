import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { evaluateRetrievalReach, sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';
import { gradeLexicalCitations, LEXICAL_FIXTURE_SHA256, LEXICAL_EXPECTED_SHA256 } from '../../scripts/retrieval-lexical-bm25.mjs';

const MODULE = fileURLToPath(new URL('../..', import.meta.url));
const ROOT = resolve(MODULE, '../..');
const INPUT_SHA256 = 'bf892483c12e5aa90860d2cd091c9b688592242438c8da29699a7fddfa1a0d55';
const EXPECTED_SHA256 = 'e024de2c9905394b2fce561444dd9f823bcfa30b5e733faf905994ac4ed8181a';
const SCORER_SHA256 = 'df18ec4e7f6a290dff8d530bf7a116b69f9c66522a71d0332e958780d88b0602';
const PRIOR_RAW_SHA256 = 'f0296dcc04d7da4a2f9dc5192031a9b515d5a7ee2fa13a0293182e9ec46ec92c';
const NEW_IDS = ['H3', 'H4', 'H5', 'H6', 'H7', 'H8'];
const SOURCE_PROOF = [
  ['H3', 'api/PerspectiveCamera.md', 90, 96, 323, 'f9743ce2d8a29ba901ba67774098b224bc6724001b7a446b28938f864b10081a', '164ec084a505916f24454784310e3a8def43e239'],
  ['H4', 'api/OrthographicCamera.md', 84, 90, 319, 'a641db9fb8ed0060c48d9feb143f28ccd478311fedf232de00f59ce0a766c262', '172630bab108be4a486b3d13da61f149ee9967ef'],
  ['H5', 'api/Raycaster.md', 88, 88, 300, 'd1b79e69b98a04476e98a043a66c8313da9abdb2433fcb89b8db9160e494c82f', '3ad8bdcfb42c579e5f52eaaf5352bc10d7682ed3'],
  ['H6', 'api/Texture.md', 209, 213, 244, '2c019f7c640a901902be9362a21281b06a4f882d0d1683849dc8ded804b75d23', '1277793e1b0b341b78c11a29781eaee612cc1b9d'],
  ['H7', 'api/InstancedMesh.md', 137, 139, 288, '5c2661b8015219a3e771f8bd364413dcf1b1d0c31eb7e509266c6cd2490ec773', '455ad1d5435da7a9e386042f9554fc85ee7c2e2e'],
  ['H8', 'api/BufferAttribute.md', 69, 71, 437, 'baf9ee61ca6c9925ffc1e4261c5a770be2c9e7a6508746baa1f7fb67e2e8870e', '587f1da863075a1cea84c22abbafea540a001f23'],
];

let inputsPromise;
function inputs() {
  inputsPromise ??= (async () => {
    const paths = [
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-heldout.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-heldout-expected.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-expected.json',
      'modules/browser-rag-ts/scripts/retrieval-lexical-bm25.mjs',
      'docs/dev/retrieval-lexical-bm25.raw.json',
      'modules/browser-rag-ts/demo/public/corpora/threejs-docs.pack.json',
    ];
    const bytes = await Promise.all(paths.map(path => readFile(resolve(ROOT, path))));
    for (const [index, hash] of [[0, INPUT_SHA256], [1, EXPECTED_SHA256], [2, LEXICAL_FIXTURE_SHA256],
      [3, LEXICAL_EXPECTED_SHA256], [4, SCORER_SHA256], [5, PRIOR_RAW_SHA256]]) assert.equal(sha256(bytes[index]), hash, paths[index]);
    const fixture = JSON.parse(bytes[0]), expected = JSON.parse(bytes[1]);
    assert.equal(sha256(bytes[6]), fixture.corpus.pack_sha256);
    return { bytes, fixture, expected, oldFixture: JSON.parse(bytes[2]), oldExpected: JSON.parse(bytes[3]),
      prior: JSON.parse(bytes[5]), pack: JSON.parse(bytes[6]) };
  })();
  return inputsPromise;
}

test('heldout freeze: both sealed fixtures and unchanged predecessor scorer bind this trial', async () => {
  const { bytes, fixture, expected, oldFixture, prior } = await inputs();
  assert.equal(bytes[0].length, 6920);
  assert.equal(bytes[1].length, 6646);
  assert.equal(fixture.trial, 'heldout-v2');
  assert.equal(fixture.inspection_ref, '40676f54acdc90d6b8f27471b3eb5bc81d50f025');
  assert.deepEqual(fixture.corpus, oldFixture.corpus);
  assert.deepEqual(expected.corpus, oldFixture.corpus);
  assert.deepEqual(fixture.rule, oldFixture.rule);
  assert.deepEqual(fixture.options, oldFixture.options);
  assert.equal(fixture.predecessor.raw_sha256, PRIOR_RAW_SHA256);
  assert.equal(fixture.predecessor.scorer_sha256, SCORER_SHA256);
  assert.equal(prior.lab_files.find(file => file.path === 'scripts/retrieval-lexical-bm25.mjs').sha256, SCORER_SHA256);
});

test('heldout freeze: six fresh questions stay separate from the two retained controls', async () => {
  const { fixture, expected, oldFixture, oldExpected } = await inputs();
  assert.deepEqual(fixture.new_case_ids, NEW_IDS);
  assert.deepEqual(fixture.cases.map(value => value.id), [...NEW_IDS, 'P1', 'S0']);
  assert.deepEqual(expected.cases.map(value => value.id), [...NEW_IDS, 'P1']);
  const oldQueries = new Set(oldFixture.cases.map(value => value.query));
  const oldPaths = new Set(oldExpected.sources.map(value => value.path));
  for (const id of NEW_IDS) {
    const input = fixture.cases.find(value => value.id === id), key = expected.cases.find(value => value.id === id);
    assert.equal(oldQueries.has(input.query), false);
    assert.equal(input.kind, 'held_out_natural');
    assert.deepEqual(input.include_scopes, ['browser:local']);
    assert.equal(key.query, input.query);
    assert.equal(key.required_passages.length, 1);
    assert.equal(oldPaths.has(key.required_passages[0].path), false);
    assert.deepEqual(Object.keys(input).sort(), ['arm_order', 'id', 'include_scopes', 'kind', 'query']);
  }
  assert.deepEqual(expected.cases.find(value => value.id === 'P1'), oldExpected.cases.find(value => value.id === 'P1'));
  assert.deepEqual(fixture.cases.find(value => value.id === 'S0'), oldFixture.cases.find(value => value.id === 'S0'));
});

test('heldout freeze: exact corpus spans match independently inspected connector source bytes', async () => {
  const { expected, pack } = await inputs();
  const { createHash } = await import('node:crypto');
  const documents = new Map(pack.documents.map(document => [document.path, document.content]));
  for (const [id, path, start, end, size, digest, gitBlob] of SOURCE_PROOF) {
    const source = documents.get(path), sourceBytes = Buffer.from(source);
    assert.equal(createHash('sha1').update(Buffer.from('blob ' + sourceBytes.length + '\0')).update(sourceBytes).digest('hex'), gitBlob);
    assert.equal(sha256(source), expected.sources.find(value => value.path === path).content_sha256);
    const required = expected.cases.find(value => value.id === id).required_passages[0];
    assert.deepEqual([required.path, required.start_line, required.end_line], [path, start, end]);
    const text = source.split('\n').slice(start - 1, end).join('\n');
    assert.equal(required.text, text);
    assert.equal(Buffer.byteLength(text), size);
    assert.equal(sha256(text), digest);
    assert.equal(required.text_sha256, digest);
  }
});

test('heldout freeze: the camera contradiction and every decision-changing qualification remain in the key', async () => {
  const { expected } = await inputs();
  const passage = id => expected.cases.find(value => value.id === id).required_passages[0].text;
  assert.match(passage('H3'), /`0` is _not_ a valid value for a perspective camera's near plane/u);
  assert.match(passage('H4'), /valid range is greater than `0`/u);
  assert.match(passage('H4'), /`0` is a valid value for an orthographic camera's near plane/u);
  assert.match(passage('H5'), /through the back of a face will not be detected/u);
  assert.match(passage('H5'), /THREE\.DoubleSide/u);
  assert.match(passage('H6'), /updated in the next render/u);
  assert.match(passage('H6'), /texture upload to the GPU/u);
  assert.match(passage('H6'), /Default is `false`/u);
  assert.match(passage('H7'), /instanceMatrix/u);
  assert.match(passage('H7'), /to `true` after updating all the matrices/u);
  assert.doesNotMatch(passage('H7'), /morphTexture/u);
  assert.match(passage('H8'), /Applies to integer data only/u);
  assert.match(passage('H8'), /0\.0f - \+1\.0f/u);
  assert.match(passage('H8'), /converted to floats unmodified/u);
});

test('heldout freeze: admission, disabled components, counterbalancing and qualification threshold cannot drift', async () => {
  const { fixture } = await inputs();
  assert.deepEqual(fixture.options, { mode: 'keyword_only', top_k: 8, max_context_tokens: 1800,
    semantic_enabled: false, expand: false, authority_policy: 'all' });
  assert.deepEqual(fixture.rule.fields, ['record.text']);
  assert.deepEqual(fixture.rule.disabled, ['link expansion', 'semantic retrieval and vectors', 'exact-symbol override', 'one-hop override']);
  fixture.cases.forEach((value, index) => assert.deepEqual(value.arm_order,
    index % 2 === 0 ? ['overlap', 'bm25_binary'] : ['bm25_binary', 'overlap']));
  assert.equal(fixture.qualification_gate.minimum_complete_new_case_gains, 1);
  assert.equal(fixture.qualification_gate.maximum_new_case_evidence_regressions, 0);
  assert.equal(fixture.qualification_gate.denominator, 'six new cases only; never omit a miss');
  assert.match(fixture.qualification_gate.retained_P1, /both arms.*complete observation and selected text/u);
  assert.match(fixture.qualification_gate.no_credit, /candidate-only evidence/u);
  assert.deepEqual(fixture.cases.find(value => value.id === 'S0').include_scopes, ['browser:not-loaded']);
});

test('heldout control: the retained P1 reference binds complete selected evidence in both prior arms', async () => {
  const { fixture, expected, prior, pack } = await inputs();
  const passage = expected.cases.find(value => value.id === 'P1').required_passages[0];
  for (const arm of fixture.rule.arms) {
    const run = prior.runs.find(value => value.id === 'P1' && value.arm === arm);
    const chunk = run.context.chunks.find(value => value.path === passage.path && value.text.includes(passage.text));
    assert.ok(chunk);
    assert.ok(run.observation.candidate_ids.includes(chunk.id));
    assert.ok(run.observation.context_selected_ids.includes(chunk.id));
    assert.equal(run.context.query, 'BufferGeometry lookAt');
    assert.deepEqual(run.context, run.get_context.response.result);
    assert.deepEqual(run.context.chunks.map(value => value.id), run.observation.context_selected_ids);
    assert.equal(gradeLexicalCitations(run, pack.documents, fixture.corpus.source_revision).passed, true);
    const citation = run.citations.find(value => value.record_id === chunk.id);
    assert.equal(citation.source_url, 'https://github.com/Shoozes/rag-method-alpha/blob/' + fixture.corpus.source_revision
      + '/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L261');
    assert.equal(citation.text_sha256, passage.text_sha256);
    assert.equal(citation.whole_lines, true);
  }
});

test('heldout entry: the closed trial selector preserves the old default and rejects arbitrary or inherited names', async () => {
  const { getLexicalTrial } = await import('../../scripts/retrieval-lexical-bm25-run.mjs');
  assert.deepEqual(getLexicalTrial(), getLexicalTrial('initial-v1'));
  const old = getLexicalTrial(), fresh = getLexicalTrial('heldout-v2');
  assert.equal(old.expected_searches, 12);
  assert.equal(old.fixture_sha256, LEXICAL_FIXTURE_SHA256);
  assert.equal(old.expected_sha256, LEXICAL_EXPECTED_SHA256);
  assert.equal(fresh.expected_searches, 16);
  assert.equal(fresh.fixture_sha256, INPUT_SHA256);
  assert.equal(fresh.expected_sha256, EXPECTED_SHA256);
  assert.deepEqual(fresh.case_ids, [...NEW_IDS, 'P1', 'S0']);
  assert.equal(fresh.fixture_path, 'tests/fixtures/retrieval-lexical-bm25-heldout.json');
  assert.equal(fresh.expected_path, 'tests/fixtures/retrieval-lexical-bm25-heldout-expected.json');
  assert.ok(Object.isFrozen(old) && Object.isFrozen(fresh) && Object.isFrozen(fresh.case_ids));
  for (const name of ['unknown', '__proto__', 'constructor', 'toString', '', null, 1, {}, []]) {
    assert.throws(() => getLexicalTrial(name), /unknown frozen lexical trial/u);
  }
  assert.throws(() => { fresh.expected_searches = 1; }, TypeError);
  assert.throws(() => fresh.case_ids.pop(), TypeError);
});

test('heldout entry: existing output is protected before native work, for either sealed trial', async () => {
  const { runLexicalBm25 } = await import('../../scripts/retrieval-lexical-bm25-run.mjs');
  const prefix = resolve(ROOT, 'docs/dev/retrieval-lexical-bm25');
  const before = await readFile(prefix + '.raw.json');
  for (const trial of ['initial-v1', 'heldout-v2']) {
    await assert.rejects(runLexicalBm25(prefix, trial), /refusing to overwrite retained lexical output/u);
  }
  await assert.rejects(runLexicalBm25(prefix, 'unknown'), /unknown frozen lexical trial/u);
  assert.deepEqual(await readFile(prefix + '.raw.json'), before);
  assert.equal(sha256(before), PRIOR_RAW_SHA256);
});

test('heldout journal: synthetic failed requests retain exact attempted/responded/succeeded counts before grading', async () => {
  const { createLexicalJournal } = await import('../../scripts/retrieval-lexical-bm25-run.mjs');
  const directory = await mkdtemp(resolve(tmpdir(), 'alpha-heldout-journal-'));
  try {
    const path = resolve(directory, 'synthetic.partial.jsonl');
    const journal = await createLexicalJournal(path, { trial: 'synthetic-unit-only', fixture_sha256: INPUT_SHA256 });
    await journal.append({ event: 'request', request: { operation: 'search', request_id: 'synthetic-1', query: 'é' } });
    await journal.append({ event: 'response', operation: 'search', response: { status: 'ok', request_id: 'synthetic-1' } });
    await journal.append({ event: 'request', request: { operation: 'get-context', request_id: 'synthetic-2' } });
    await journal.append({ event: 'response', operation: 'get-context', response: { status: 'error', request_id: 'synthetic-2' } });
    await journal.append({ event: 'request', request: { operation: 'search', request_id: 'synthetic-3' } });
    const saved = await readFile(path), snapshot = journal.snapshot();
    assert.deepEqual(snapshot.counts, {
      search: { attempted: 2, responded: 1, succeeded: 1 },
      'get-context': { attempted: 1, responded: 1, succeeded: 0 },
    });
    assert.equal(snapshot.event_count, 6);
    assert.equal(snapshot.utf8_bytes, saved.length);
    assert.equal(snapshot.sha256, sha256(saved));
    assert.deepEqual(saved.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line)), snapshot.entries);
    assert.ok(saved.length > saved.toString('utf8').length, 'UTF-8 measurement must count the synthetic non-ASCII input');
    snapshot.entries.push({ event: 'tamper' });
    assert.equal(journal.snapshot().event_count, 6);
    await assert.rejects(createLexicalJournal(path, {}), /EEXIST/u);
    journal.seal();
    await assert.rejects(journal.append({ event: 'request', request: { operation: 'search' } }), /journal is sealed/u);
    assert.deepEqual(await readFile(path), saved);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const CAPTURE_SHA256 = '316e84e1a5f2d5cf10cf81a8add5d98a6ede483b3d37e01d8e95fa5f6a2ba594';
const REPORT_SHA256 = '26ccb7869472296cec7bbf9310115c710a5f54265230704b1bd0e9cbc55211d9';
let retainedPromise;
function retained() {
  retainedPromise ??= (async () => {
    const initial = await inputs();
    const rawBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-lexical-bm25-heldout.raw.json'));
    const reportBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-lexical-bm25-heldout.json'));
    assert.equal(sha256(rawBytes), CAPTURE_SHA256);
    assert.equal(sha256(reportBytes), REPORT_SHA256);
    assert.equal(rawBytes.length, 929205);
    assert.equal(reportBytes.length, 128525);
    return { ...initial, rawBytes, reportBytes, capture: JSON.parse(rawBytes), report: JSON.parse(reportBytes) };
  })();
  return retainedPromise;
}
const armRun = (capture, id, arm) => capture.runs.find(value => value.id === id && value.arm === arm);
const armRow = (report, id, arm) => report.results.find(value => value.id === id).arms.find(value => value.arm === arm);

test('heldout receipt: the captured implementation, fixed requests and identical admission bind both arms', async () => {
  const { fixture, capture, report, rawBytes } = await retained();
  assert.equal(report.raw_capture_sha256, CAPTURE_SHA256);
  assert.equal(report.raw_capture_bytes, rawBytes.length);
  assert.equal(capture.trial, 'heldout-v2');
  assert.equal(capture.fixture_sha256, INPUT_SHA256);
  assert.equal(capture.expected_sha256, EXPECTED_SHA256);
  assert.equal(capture.predecessor_raw_sha256, PRIOR_RAW_SHA256);
  assert.equal(capture.unchanged_scorer_sha256, SCORER_SHA256);
  assert.equal(capture.inspection_ref, fixture.inspection_ref);
  assert.deepEqual(capture.rule, fixture.rule);
  assert.deepEqual(capture.options, fixture.options);
  assert.equal(capture.search_calls, 16);
  assert.equal(capture.corpus_loads, 1);
  assert.equal(capture.compiled_source_files, 44);
  assert.equal(capture.typecheck, 'passed');
  assert.equal(report.capture_before_grading, true);
  for (const file of [...capture.lab_files, ...capture.prior_experiment_files]) {
    assert.equal(sha256(await readFile(resolve(MODULE, file.path))), file.sha256, file.path);
  }
  assert.deepEqual(capture.operations, ['initialize', 'load-documents',
    ...Array.from({ length: 16 }, () => ['search', 'get-context']).flat(), 'dispose']);
  assert.deepEqual(capture.runs.map(run => [run.id, run.arm]),
    fixture.cases.flatMap(value => value.arm_order.map(arm => [value.id, arm])));
  assert.equal(capture.production_limits.durable_candidate_limit, 48);
  assert.equal(capture.production_limits.max_per_source, 2);
  assert.equal(capture.production_profile.keyword_weight, 150000);
  assert.equal(capture.production_profile.aspect_coverage_weight, 50000);
  for (const input of fixture.cases) {
    const pair = fixture.rule.arms.map(arm => armRun(capture, input.id, arm));
    assert.deepEqual(pair[0].observation.eligible_ids_summary, pair[1].observation.eligible_ids_summary);
    for (const run of pair) {
      assert.deepEqual(run.search_request.payload, { query: input.query, options: { ...fixture.options, include_scopes: input.include_scopes } });
      assert.equal(run.query, input.query);
      assert.equal(run.search_request.request_id, run.query_id);
      assert.equal(run.get_context.request.payload.query_id, run.query_id);
      assert.equal(run.get_context.request.payload.expected_query, input.query);
      assert.deepEqual(run.get_context.request.payload.expected_record_ids, run.observation.context_selected_ids);
      assert.ok(run.observation.candidate_ids.length <= 48 && run.observation.context_selected_ids.length <= 8);
      assert.ok(run.observation.context_tokens <= 1800);
      assert.equal(run.observation.semantic_state, 'not_requested');
      assert.deepEqual(run.observation.errors, []);
      assert.equal(run.lexical_trace.admitted_count, run.observation.eligible_ids_summary.count);
      assert.equal(run.lexical_trace.admitted_ids_sha256, run.observation.eligible_ids_summary.sha256_of_compact_json);
      assert.equal(run.lexical_trace.scored_count, run.lexical_trace.admitted_count);
      assert.deepEqual(run.lexical_trace.candidate_lexical_rows.map(value => value.id), run.observation.candidate_ids);
      for (const value of run.observation.scores) {
        assert.equal(value.components.exact_micro, 0);
        assert.equal(value.components.semantic_micro, 0);
        assert.equal(value.components.cross_reference_micro, 0);
        assert.equal(value.cross_reference_from_id, null);
      }
      if (input.id !== 'S0') assert.deepEqual(run.observation.eligible_ids_summary, capture.load.sorted_chunk_ids);
    }
  }
});

test('heldout receipt: the native journal retains all 71 ordered events and exact request-response pairing', async () => {
  const { fixture, capture, report } = await retained();
  const journal = capture.native_journal, entries = journal.entries;
  const bytes = Buffer.from(entries.map(entry => JSON.stringify(entry) + '\n').join(''));
  assert.equal(entries.length, 71);
  assert.equal(journal.event_count, entries.length);
  assert.equal(journal.utf8_bytes, bytes.length);
  assert.equal(journal.sha256, sha256(bytes));
  assert.equal(journal.sha256, 'ededa1a188f7687fb204882c471d505247751c82f491591101c18682890d8cda');
  assert.equal(entries[0].event, 'header');
  assert.equal(entries[0].fixture_sha256, INPUT_SHA256);
  assert.equal(entries[0].expected_sha256, EXPECTED_SHA256);
  assert.equal(entries[0].corpus_pack_sha256, fixture.corpus.pack_sha256);
  assert.equal(entries[0].expected_searches, 16);
  const counts = { search: { attempted: 0, responded: 0, succeeded: 0 }, 'get-context': { attempted: 0, responded: 0, succeeded: 0 } };
  const requestIds = new Set();
  for (let index = 1; index < entries.length; index += 2) {
    const request = entries[index], response = entries[index + 1], operation = request.request.operation;
    assert.equal(request.event, 'request');
    assert.equal(response.event, 'response');
    assert.equal(response.request_id, request.request.request_id);
    assert.equal(response.response.request_id, request.request.request_id);
    assert.equal(response.operation, operation);
    assert.equal(response.response.status, 'ok');
    assert.equal(requestIds.has(request.request.request_id), false);
    requestIds.add(request.request.request_id);
    if (Object.hasOwn(counts, operation)) {
      counts[operation].attempted++;
      counts[operation].responded++;
      counts[operation].succeeded++;
    }
    if (operation === 'search') {
      const run = capture.runs.find(value => value.query_id === request.request.request_id);
      assert.ok(run);
      assert.deepEqual(request.request, run.search_request);
      assert.deepEqual(response.response.result, run.observation);
      assert.equal(response.complete_response_sha256, run.search_response_sha256);
      assert.equal(response.elapsed_ms, run.timing.worker_search_elapsed_ms);
    } else if (operation === 'get-context') {
      const run = capture.runs.find(value => value.get_context.request.request_id === request.request.request_id);
      assert.ok(run);
      assert.deepEqual(request.request, run.get_context.request);
      assert.deepEqual(response.response, run.get_context.response);
      assert.equal(response.complete_response_sha256, sha256(JSON.stringify(response.response)));
      assert.equal(response.elapsed_ms, run.timing.get_context_elapsed_ms);
    }
  }
  assert.deepEqual(counts, { search: { attempted: 16, responded: 16, succeeded: 16 },
    'get-context': { attempted: 16, responded: 16, succeeded: 16 } });
  assert.deepEqual(journal.counts, counts);
  assert.deepEqual(report.journal.counts, counts);
  assert.equal(report.journal.retained_in_raw, true);
  assert.equal(report.journal.redundant_partial_removed, true);
  assert.equal(capture.producer_io.partial_journal_written_utf8_bytes, bytes.length);
});

test('heldout receipt: all 95 selected chunks bind exact source bytes, citations and complete framing', async () => {
  const { capture, report, pack } = await retained();
  const documents = new Map(pack.documents.map(document => [document.path, document]));
  let selected = 0, partial = 0;
  for (const run of capture.runs) {
    assert.deepEqual(run.citation_errors, []);
    assert.deepEqual(run.context, run.get_context.response.result);
    assert.equal(run.context.query, run.query);
    assert.equal(run.context.query_id, run.query_id);
    assert.equal(run.context.estimated_tokens, run.observation.context_tokens);
    const ids = run.context.chunks.map(chunk => chunk.id);
    assert.deepEqual(ids, run.observation.context_selected_ids);
    assert.deepEqual(ids, run.observation.ordered_ids);
    assert.deepEqual(ids, run.observation.scores.map(value => value.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every(id => run.observation.candidate_ids.includes(id)));
    assert.equal(gradeLexicalCitations(run, pack.documents, capture.corpus.source_revision).passed, true);
    for (const [index, chunk] of run.context.chunks.entries()) {
      const citation = run.citations[index], document = documents.get(chunk.path);
      const bound = Buffer.from(document.content).subarray(citation.source_utf8_start, citation.source_utf8_end_exclusive);
      assert.deepEqual(bound, Buffer.from(chunk.text));
      assert.equal(sha256(bound), citation.text_sha256);
      assert.equal(sha256(document.content), citation.source_content_sha256);
      if (citation.whole_lines) assert.equal(document.content.split('\n').slice(citation.start_line - 1, citation.end_line).join('\n'), chunk.text);
      else partial++;
      selected++;
    }
    const packet = [`Query: ${run.query}`, ...run.context.chunks.map((chunk, index) =>
      `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
    const frame = 'Citations: ' + JSON.stringify(run.citations) + '\n';
    assert.equal(run.context_packet, packet);
    assert.equal(run.citation_frame, frame);
    assert.equal(run.delivered_text, packet + '\n\n' + frame);
    assert.deepEqual(run.bytes, {
      selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
      context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(frame),
      delivered_utf8: Buffer.byteLength(run.delivered_text),
      get_context_response_json_utf8: Buffer.byteLength(JSON.stringify(run.get_context.response)),
    });
    assert.deepEqual(armRow(report, run.id, run.arm).bytes, run.bytes);
  }
  assert.equal(selected, 95);
  assert.equal(partial, 9);
  for (const arm of ['overlap', 'bm25_binary']) {
    const runs = capture.runs.filter(run => run.arm === arm);
    assert.equal(report.totals[arm].selected_bodies_utf8, runs.reduce((sum, run) => sum + run.bytes.selected_bodies_utf8, 0));
    assert.equal(report.totals[arm].delivered_utf8, runs.reduce((sum, run) => sum + run.bytes.delivered_utf8, 0));
  }
});

test('heldout receipt: exact caveat support passes four fresh cases and never credits candidate-only rank gains', async () => {
  const { capture, report, expected } = await retained();
  const passedIds = ['H4', 'H5', 'H6', 'H8', 'P1'];
  for (const key of expected.cases) for (const arm of ['overlap', 'bm25_binary']) {
    const run = armRun(capture, key.id, arm), row = armRow(report, key.id, arm), required = key.required_passages[0];
    const found = run.context.chunks.filter(chunk => chunk.path === required.path && chunk.text.includes(required.text));
    const passage = row.passages[0];
    assert.deepEqual(passage.context_chunk_ids, found.map(chunk => chunk.id));
    assert.deepEqual(passage.selected_positions, found.map(chunk => run.observation.context_selected_ids.indexOf(chunk.id) + 1));
    assert.equal(row.evidence_passed, found.length > 0);
    assert.equal(row.evidence_passed, passedIds.includes(key.id));
    assert.deepEqual(passage.candidate_record_ids, passage.indexed_record_ids.filter(id => run.observation.candidate_ids.includes(id)));
    assert.deepEqual(passage.candidate_positions, passage.candidate_record_ids.map(id => run.observation.candidate_ids.indexOf(id) + 1));
    assert.equal(passage.status, passedIds.includes(key.id) ? 'selected_context' : 'candidate_not_selected');
    assert.deepEqual(passage.delivered_citations, run.citations.filter(citation => found.some(chunk => chunk.id === citation.record_id)));
    if (key.id === 'H4') {
      assert.equal(found.length, 1);
      assert.match(found[0].text, /valid range is greater than `0`/u);
      assert.match(found[0].text, /`0` is a valid value for an orthographic camera's near plane/u);
    }
  }
  for (const [id, positions] of [['H3', [27, 4]], ['H7', [45, 3]]]) {
    ['overlap', 'bm25_binary'].forEach((arm, index) => {
      const row = armRow(report, id, arm);
      assert.deepEqual(row.passages[0].candidate_positions, [positions[index]]);
      assert.deepEqual(row.passages[0].context_chunk_ids, []);
      assert.equal(row.evidence_passed, false);
    });
  }
});

test('heldout receipt: the six-case gate fails with zero new wins while both retained controls pass', async () => {
  const { fixture, capture, report, prior } = await retained();
  assert.deepEqual(report.fresh_cases.ids, NEW_IDS);
  assert.equal(report.fresh_cases.case_count, 6);
  assert.deepEqual(report.fresh_cases.gains, []);
  assert.deepEqual(report.fresh_cases.regressions, []);
  for (const arm of fixture.rule.arms) {
    const runs = capture.runs.filter(run => run.arm === arm && NEW_IDS.includes(run.id));
    const passes = NEW_IDS.filter(id => armRow(report, id, arm).evidence_passed).length;
    assert.equal(passes, 4);
    assert.equal(report.fresh_cases.totals[arm].evidence_passes, passes);
    assert.equal(report.fresh_cases.totals[arm].selected_bodies_utf8, runs.reduce((sum, run) => sum + run.bytes.selected_bodies_utf8, 0));
    assert.equal(report.fresh_cases.totals[arm].delivered_utf8, runs.reduce((sum, run) => sum + run.bytes.delivered_utf8, 0));
    const old = armRun(prior, 'P1', arm), current = armRun(capture, 'P1', arm);
    assert.deepEqual(current.observation, old.observation);
    assert.deepEqual(current.context.chunks, old.context.chunks);
    assert.deepEqual(current.citations, old.citations);
    assert.equal(report.retained_P1_both_arms_parity[arm], true);
    assert.equal(armRow(report, 'P1', arm).evidence_passed, true);
    const wrong = armRun(capture, 'S0', arm);
    assert.equal(wrong.observation.eligible_ids_summary.count, 0);
    assert.equal(wrong.observation.eligible_ids_summary.sha256_of_compact_json, sha256('[]'));
    assert.deepEqual(wrong.observation.candidate_ids, []);
    assert.deepEqual(wrong.context.chunks, []);
    assert.deepEqual(wrong.citations, []);
    assert.equal(armRow(report, 'S0', arm).control_passed, true);
    if (arm === 'bm25_binary') assert.equal(wrong.lexical_trace.stats.N, 0);
  }
  const gate = report.qualification;
  assert.deepEqual(gate.rule, fixture.qualification_gate);
  assert.equal(gate.fresh_case_count, 6);
  assert.equal(gate.complete_new_case_gains, 0);
  assert.equal(gate.new_case_evidence_regressions, 0);
  assert.equal(gate.retained_P1_evidence_complete, true);
  assert.equal(gate.wrong_scope_S0_empty, true);
  assert.equal(gate.passed, false, 'no new completeness gain cannot qualify BM25 despite rank or byte improvements');
});

test('heldout receipt: provenance cost, setup time and cold producer reads remain separate from smaller bodies', async () => {
  const { fixture, capture, report, bytes } = await retained();
  const a = armRun(capture, 'H5', 'overlap'), b = armRun(capture, 'H5', 'bm25_binary');
  assert.ok(b.bytes.selected_bodies_utf8 < a.bytes.selected_bodies_utf8);
  assert.ok(b.bytes.citation_frame_utf8 > a.bytes.citation_frame_utf8);
  assert.equal(b.bytes.delivered_utf8 - a.bytes.delivered_utf8, 740, 'Raycaster full framed output grows despite smaller bodies');
  assert.deepEqual(capture.cold_named_input_bytes, {
    rule_and_queries: bytes[0].length, evaluator_only_expected: bytes[1].length, corpus_pack: bytes[6].length,
    retained_manifest_comparison: (await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'))).length,
    prior_hop_capture: (await readFile(resolve(ROOT, 'docs/dev/retrieval-one-hop.raw.json'))).length,
    retained_initial_lexical_capture: bytes[5].length,
  });
  assert.equal(capture.answer_model, 'not_run');
  assert.equal(capture.browser_transport, 'not_run');
  assert.equal(capture.persistent_index, 'not_created');
  for (const run of capture.runs) {
    const timing = run.timing, stats = run.lexical_trace.stats;
    assert.ok(Object.values(timing).every(value => Number.isFinite(value) && value >= 0));
    assert.equal(timing.bm25_stats_setup_ms, run.lexical_trace.setup_ms);
    assert.equal(timing.search_excluding_measured_setup_ms, timing.worker_search_elapsed_ms - timing.bm25_stats_setup_ms);
    assert.deepEqual(armRow(report, run.id, run.arm).timing, timing);
    if (run.arm === 'overlap') { assert.equal(stats, null); assert.equal(timing.bm25_stats_setup_ms, 0); }
    else if (run.id !== 'S0') {
      assert.equal(stats.N, 10967);
      assert.equal(stats.total_terms, 228562);
      assert.equal(stats.avgdl, 228562 / 10967);
      assert.equal(stats.unique_terms, 12581);
      assert.equal(stats.serialized_utf8_bytes, 213624);
      assert.equal(stats.serialized_sha256, '98e645e979790b6da3189a1cb3225548dfca67544bae38708295160d5e5643e5');
    }
  }
  assert.deepEqual(report.setup, capture.setup);
  assert.deepEqual(report.cold_named_input_bytes, capture.cold_named_input_bytes);
  assert.deepEqual(report.producer_io, capture.producer_io);
  assert.deepEqual(capture.options, fixture.options);
});

test('heldout grader: H4 derivatives reject candidate-only, either dropped contradictory statement and wrong citation', async () => {
  const { capture, expected, pack } = await retained();
  const original = armRun(capture, 'H4', 'bm25_binary'), key = expected.cases.find(value => value.id === 'H4');
  const queries = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: expected.corpus, cases: [{ id: key.id, query: key.query }] };
  const answerKey = { ...expected, cases: [key], sources: expected.sources.filter(value => value.path === key.required_passages[0].path) };
  const records = original.context.chunks.map(value => ({ ...value })), known = new Set(records.map(value => value.id));
  // These are derived grader inputs, not additional native observations or index builds.
  const base = structuredClone(original);
  base.observation.eligible_ids = [...known];
  base.observation.candidate_ids = base.observation.candidate_ids.filter(id => known.has(id));
  const grade = run => evaluateRetrievalReach({ queries, expected: answerKey, corpus: { ...expected.corpus, documents: pack.documents },
    records, cases: [run] }).results[0];
  assert.equal(grade(base).passed, true);
  const required = key.required_passages[0], target = base.context.chunks.find(chunk => chunk.path === required.path && chunk.text.includes(required.text));
  assert.ok(target);
  const candidate = structuredClone(base);
  candidate.context.chunks = candidate.context.chunks.filter(chunk => chunk.id !== target.id);
  candidate.observation.context_selected_ids = candidate.observation.context_selected_ids.filter(id => id !== target.id);
  candidate.observation.ordered_ids = candidate.observation.ordered_ids.filter(id => id !== target.id);
  candidate.observation.scores = candidate.observation.scores.filter(value => value.id !== target.id);
  assert.equal(grade(candidate).passed, false);
  assert.deepEqual(grade(candidate).receipt_errors, []);
  assert.equal(grade(candidate).passages[0].status, 'candidate_not_selected');
  for (const removed of [
    "The camera's near plane. The valid range is greater than `0` and less than the current value of [OrthographicCamera#far](OrthographicCamera.md#far).",
    "Note that, unlike for the [PerspectiveCamera](PerspectiveCamera.md), `0` is a valid value for an orthographic camera's near plane.",
  ]) {
    assert.ok(target.text.includes(removed));
    const dropped = structuredClone(base);
    dropped.context.chunks.find(chunk => chunk.id === target.id).text = target.text.replace(removed, '');
    const failed = grade(dropped);
    assert.equal(failed.passed, false);
    assert.equal(failed.evidence_complete, false);
    assert.ok(failed.receipt_errors.some(value => value.includes('does not match its core record')));
  }
  const wrongCitation = structuredClone(original);
  wrongCitation.citations.find(value => value.record_id === target.id).source_url =
    wrongCitation.citations.find(value => value.record_id === target.id).source_url.replace('OrthographicCamera.md', 'PerspectiveCamera.md');
  assert.equal(gradeLexicalCitations(wrongCitation, pack.documents, expected.corpus.source_revision).passed, false);
});
