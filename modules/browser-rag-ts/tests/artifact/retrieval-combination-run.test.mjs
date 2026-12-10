import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { posix, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { MODULE_ROOT } from '../../scripts/tool.mjs';
import { sha256, validateRetrievalReachFixtures } from '../../scripts/retrieval-reach-evaluator.mjs';
import { explicitLinks } from '../../scripts/retrieval-one-hop.mjs';
import { capturedDelivery, verifyCapturedControl, verifyCombinationCapture } from '../../scripts/retrieval-combination-audit.mjs';
import { citeLexicalChunk } from '../../scripts/retrieval-lexical-bm25.mjs';
import {
  ROOT, INSPECTION_REF, FIXTURE_PATH, EXPECTED_PATH, FIXTURE_SHA256, EXPECTED_SHA256,
  readCombinationInputs, combinationOptions, combinationPlan, qualificationFromRows,
  hydrateCombinationRun, installCombinationArm, assertNoLabHooks, clearCombinationHooks,
  runCombination,
} from '../../scripts/retrieval-combination-run.mjs';

const fixtureBytes = await readFile(resolve(MODULE_ROOT, FIXTURE_PATH));
const expectedBytes = await readFile(resolve(MODULE_ROOT, EXPECTED_PATH));
const fixture = JSON.parse(fixtureBytes), expected = JSON.parse(expectedBytes);
const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
const pack = JSON.parse(packBytes), byPath = new Map(pack.documents.map(document => [document.path, document]));
const freshIds = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
const diagnosticIds = ['K1', 'H1', 'H2', 'N1', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'D1', 'I1', 'I2'];
const originalHashes = [
  ['retrieval-lexical-bm25.json', '612f040adb8255fe6eeea2be0058177428f0a56786c587982072238352be50e2'],
  ['retrieval-lexical-bm25-expected.json', 'eef81708cdf9cf2c797a34f233fde6054b852805dfd13daf37abb4826a68aa2b'],
  ['retrieval-lexical-bm25-heldout.json', 'bf892483c12e5aa90860d2cd091c9b688592242438c8da29699a7fddfa1a0d55'],
  ['retrieval-lexical-bm25-heldout-expected.json', 'e024de2c9905394b2fce561444dd9f823bcfa30b5e733faf905994ac4ed8181a'],
];

test('combination input/key are frozen before native execution and contain no per-case source hints', async () => {
  assert.equal(INSPECTION_REF, '490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589');
  assert.equal(sha256(fixtureBytes), FIXTURE_SHA256);
  assert.equal(FIXTURE_SHA256, 'eb3f6ee75da055f653819fc7ef79e81cc67f8f1dd923b8c230cbeeba249af3ff');
  assert.equal(sha256(expectedBytes), EXPECTED_SHA256);
  assert.equal(EXPECTED_SHA256, 'a26af4c288caad465cd8e1c08161bd32ccd504df000f518aedeb486d21e1263f');
  assert.equal(fixture.schema, 'alpha-lab-retrieval-combination-v1');
  assert.equal(expected.schema, 'rag-method-retrieval-reach-expected-v1');
  assert.equal(fixture.cases.length, 22);
  assert.equal(new Set(fixture.cases.map(row => row.id)).size, 22);
  for (const row of fixture.cases) assert.deepEqual(Object.keys(row), ['id', 'query', 'group']);
  assert.deepEqual(fixture.cases.filter(row => row.group === 'fresh').map(row => row.id), freshIds);
  assert.deepEqual(fixture.cases.filter(row => row.group === 'diagnostic').map(row => row.id), diagnosticIds);
  assert.deepEqual(fixture.cases.filter(row => row.group === 'control').map(row => row.id), ['S0', 'U0', 'A0']);
  const strings = value => typeof value === 'string' ? [value]
    : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  const inputStrings = strings(fixture);
  for (const passage of expected.cases.flatMap(row => row.required_passages)) {
    assert.ok(!inputStrings.some(value => value.includes(passage.text)), 'answer passage leaked into request fixture');
  }
  const read = await readCombinationInputs();
  assert.deepEqual(read.fixture, fixture);
  assert.deepEqual(read.fixtureBytes, fixtureBytes);
  assert.deepEqual(read.expectedBytes, expectedBytes);
  assert.deepEqual(read.packBytes, packBytes);
});

test('five frozen arms change one mechanism at a time and retain fixed scope/cap/budget', () => {
  assert.deepEqual(fixture.arms, ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(fixture.arm_settings, {
    A: { lexical: 'overlap', selector: 'current', expansion: 'none', qualified_route: false },
    B: { lexical: 'bm25_binary', selector: 'current', expansion: 'none', qualified_route: false },
    C: { lexical: 'bm25_binary', selector: 'without_unseen_veto', expansion: 'none', qualified_route: false },
    D: { lexical: 'bm25_binary', selector: 'without_unseen_veto', expansion: 'precise_one_hop', qualified_route: false },
    E: { lexical: 'bm25_binary', selector: 'without_unseen_veto', expansion: 'precise_one_hop', qualified_route: true },
  });
  assert.deepEqual(fixture.options, { mode: 'keyword_only', include_scopes: ['browser:local'],
    top_k: 8, max_context_tokens: 1800, semantic_enabled: false, authority_policy: 'all' });
  assert.deepEqual(fixture.rule.fixed_limits, { durable_candidate_limit: 48, max_per_source: 2,
    max_reference_expansion: 4, max_records: 50000 });
  assert.deepEqual([fixture.rule.bm25.k1, fixture.rule.bm25.b, fixture.rule.bm25.normalization_scale], [1.2, 0.75, 1]);
  assert.deepEqual([fixture.rule.precise_one_hop.depth, fixture.rule.precise_one_hop.max_signal_positive_anchors,
    fixture.rule.precise_one_hop.max_link_attempts, fixture.rule.precise_one_hop.max_targets], [1, 48, 48, 4]);
  for (const row of fixture.cases) for (const arm of fixture.arms) {
    const options = combinationOptions(fixture, row, arm);
    assert.deepEqual(options, { ...fixture.options,
      include_scopes: row.id === 'S0' ? ['browser:not-loaded'] : ['browser:local'],
      expand: ['D', 'E'].includes(arm) });
  }
});

test('all 22 required source spans pass the existing independent fixture validator', () => {
  assert.equal(sha256(packBytes), fixture.corpus.pack_sha256);
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256);
  assert.equal(pack.documents.length, 921);
  assert.equal(expected.cases.length, 19);
  assert.equal(expected.cases.flatMap(row => row.required_passages).length, 22);
  const queries = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
    cases: fixture.cases.filter(row => row.group !== 'control').map(({ id, query }) => ({ id, query })) };
  const result = validateRetrievalReachFixtures({ queries, expected, corpus: { ...fixture.corpus, documents: pack.documents } });
  assert.equal(result.source_checks.length, 16);
  assert.ok(result.source_checks.every(row => row.verified));
  const changed = structuredClone(expected);
  changed.cases.find(row => row.id === 'F3').required_passages[0].end_line -= 1;
  assert.throws(() => validateRetrievalReachFixtures({ queries, expected: changed,
    corpus: { ...fixture.corpus, documents: pack.documents } }), /does not match frozen source lines/);
});

test('prior query/key fixtures and all thirteen diagnostic keys remain unchanged', async () => {
  for (const [path, hash] of originalHashes) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, 'tests/fixtures', path))), hash);
  for (const item of fixture.retained_input_hashes) assert.equal(sha256(await readFile(resolve(ROOT, item.path))), item.sha256);
  const originals = [
    ['retrieval-lexical-bm25-expected.json', ['K1', 'H1', 'H2', 'N1']],
    ['retrieval-lexical-bm25-heldout-expected.json', ['H3', 'H4', 'H5', 'H6', 'H7', 'H8']],
    ['retrieval-reach-expected.json', ['D1', 'I1', 'I2']],
  ];
  for (const [path, ids] of originals) {
    const previous = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tests/fixtures', path)));
    for (const id of ids) assert.deepEqual(expected.cases.find(row => row.id === id), previous.cases.find(row => row.id === id));
  }
  const oldRule = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-lexical-bm25.json')));
  for (const field of ['fields', 'tokenizer', 'baseline', 'bm25']) assert.deepEqual(fixture.rule[field], oldRule.rule[field]);
  assert.equal(expected.cases.find(row => row.id === 'I2').required_passages.length, 2);
  assert.ok(!expected.cases.some(row => row.id === 'P1'));
});

test('fresh linked caveat is a real pinned cross-document link with two required passages', () => {
  const f6 = expected.cases.find(row => row.id === 'F6');
  assert.deepEqual(f6.required_passages.map(row => [row.path, row.start_line, row.end_line]),
    [['api/CCDIKHelper.md', 67, 71], ['api/Object3D.md', 292, 296]]);
  assert.deepEqual(explicitLinks(f6.required_passages[0].text).map(link => [link.syntax, link.raw_target]),
    [['markdown', 'Object3D.md#dispose']]);
  assert.match(f6.required_passages[1].text, /Geometries, materials and textures are potentially shared/);
  assert.match(f6.required_passages[1].text, /must be disposed of separately/);
  assert.equal(fixture.fresh_source_proposal_sha256, '5bf8d69ed725b46e8061b8c9b8ff5c5fbe3f09162d5a7c9d3dccec12541dee3c');
});

test('small64 subset regenerates from disclosed source/link rule and deterministic path-hash fill', () => {
  const required = new Set(expected.sources.map(row => row.path)), linked = new Set();
  for (const row of expected.cases) for (const passage of row.required_passages) for (const link of explicitLinks(passage.text)) {
    assert.equal(link.syntax, 'markdown');
    const document = link.raw_target.split('#', 1)[0];
    if (!document || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(document) || document.startsWith('//')) continue;
    const path = posix.normalize(posix.join(posix.dirname(passage.path), decodeURIComponent(document))).replaceAll('.html', '.md');
    if (byPath.has(path)) linked.add(path);
  }
  const seed = new Set([...required, ...linked]);
  assert.equal(required.size, 16); assert.equal(linked.size, 5); assert.equal(seed.size, 16);
  const remaining = [...byPath.keys()].filter(path => !seed.has(path)).sort((a, b) =>
    sha256(a) < sha256(b) ? -1 : sha256(a) > sha256(b) ? 1 : a < b ? -1 : a > b ? 1 : 0);
  const paths = [...seed, ...remaining.slice(0, 64 - seed.size)].sort();
  assert.deepEqual(fixture.small_corpus.paths, paths);
  assert.equal(sha256(JSON.stringify(paths)), fixture.small_corpus.paths_sha256);
  assert.equal(fixture.small_corpus.paths_sha256, '1e59cd88e479b4bfa28279b47fd7fcad6808d2d9305963e3debf0925c6df08c5');
  const documents = paths.map(path => ({ path, content_sha256: sha256(byPath.get(path).content) }));
  assert.deepEqual(documents, fixture.small_corpus.documents);
  assert.equal(sha256(JSON.stringify({ schema: 'alpha-derived-document-subset-v1',
    parent_pack_sha256: fixture.corpus.pack_sha256, documents })), fixture.small_corpus.identity_sha256);
  assert.equal(paths.reduce((sum, path) => sum + Buffer.byteLength(byPath.get(path).content), 0), fixture.small_corpus.source_utf8_bytes);
  assert.match(fixture.small_corpus.label, /not a representative small vault/);
});

test('capture plan fixes 110 full and18 small searches including independent small ordering', () => {
  const plan = combinationPlan(fixture);
  const full = fixture.cases.flatMap(row => fixture.arm_order_by_case[row.id].map(arm => ({ size: 'full', id: row.id, arm })));
  const small = fixture.small_corpus.case_ids.flatMap(id => fixture.small_corpus.arm_order_by_case[id]
    .map(arm => ({ size: 'small', id, arm })));
  assert.equal(full.length, 110); assert.equal(small.length, 18); assert.equal(plan.length, 128);
  assert.deepEqual(plan, [...full, ...small]);
  assert.equal(new Set(plan.map(row => [row.size, row.id, row.arm].join(':'))).size, 128);
  for (const [index, row] of fixture.cases.entries()) {
    const rotated = [...fixture.arms.slice(index % 5), ...fixture.arms.slice(0, index % 5)];
    assert.deepEqual(fixture.arm_order_by_case[row.id], rotated);
  }
  assert.deepEqual(small.slice(0, 4), [
    { size: 'small', id: 'F1', arm: 'A' }, { size: 'small', id: 'F1', arm: 'E' },
    { size: 'small', id: 'F2', arm: 'E' }, { size: 'small', id: 'F2', arm: 'A' },
  ]);
});

function fakeRows() {
  return fixture.cases.flatMap(testCase => fixture.arms.map(arm => ({ size: 'full', id: testCase.id, arm,
    group: testCase.group, evidence_passed: testCase.group === 'control' ? null : testCase.id === 'I2',
    control_passed: testCase.id === 'S0' || ['U0', 'A0'].includes(testCase.id) && arm === 'E' ? true : null })));
}
const rowAt = (rows, id, arm) => rows.find(row => row.id === id && row.arm === arm);

test('qualification requires at least one fresh complete gain and never counts known-case gains', () => {
  const rows = fakeRows();
  rowAt(rows, 'K1', 'E').evidence_passed = true;
  assert.equal(qualificationFromRows(fixture, rows).passed, false);
  rowAt(rows, 'F1', 'E').evidence_passed = true;
  const result = qualificationFromRows(fixture, rows);
  assert.equal(result.passed, true);
  assert.deepEqual(result.fresh_gains, ['F1']);
  assert.deepEqual(result.fresh_regressions, []);
  assert.deepEqual(result.diagnostic_regressions_from_A_or_B, []);
});

test('qualification rejects fresh regression, either baseline diagnostic loss, incomplete I2 and controls', () => {
  const base = fakeRows(); rowAt(base, 'F1', 'E').evidence_passed = true;
  for (const arm of ['A', 'B']) {
    const rows = structuredClone(base); rowAt(rows, 'K1', arm).evidence_passed = true;
    const result = qualificationFromRows(fixture, rows);
    assert.equal(result.passed, false); assert.deepEqual(result.diagnostic_regressions_from_A_or_B, ['K1']);
  }
  const regression = structuredClone(base); rowAt(regression, 'F2', 'A').evidence_passed = true;
  assert.deepEqual(qualificationFromRows(fixture, regression).fresh_regressions, ['F2']);
  assert.equal(qualificationFromRows(fixture, regression).passed, false);
  const i2 = structuredClone(base); rowAt(i2, 'I2', 'E').evidence_passed = false;
  assert.equal(qualificationFromRows(fixture, i2).passed, false);
  for (const [id, arm] of [['S0', 'A'], ['S0', 'E'], ['U0', 'E'], ['A0', 'E']]) {
    const rows = structuredClone(base); rowAt(rows, id, arm).control_passed = false;
    assert.equal(qualificationFromRows(fixture, rows).passed, false, id + arm);
  }
});

function pairedJournal() {
  const query = 'frozen synthetic pairing query', queryId = 'combination-1';
  return {
    raw: { native_journal: { entries: [
      { event: 'header' },
      { event: 'request', request: { version: 1, request_id: queryId, operation: 'search', payload: { query } } },
      { event: 'response', request_id: queryId, operation: 'search', response: { version: 1, request_id: queryId,
        status: 'ok', result: { context_selected_ids: ['selected-1'] } } },
      { event: 'request', request: { version: 1, request_id: 'combination-2', operation: 'get-context',
        payload: { query_id: queryId, expected_query: query, expected_record_ids: ['selected-1'] } } },
      { event: 'response', request_id: 'combination-2', operation: 'get-context', response: { version: 1,
        request_id: 'combination-2', status: 'ok', result: { query_id: queryId, query, chunks: [{ id: 'selected-1' }] } } },
    ] } },
    row: { size: 'full', id: 'F1', arm: 'A', query, query_id: queryId, search_event: 2, context_event: 4 },
  };
}

test('hydration accepts one captured search/context pair and preserves original text objects', () => {
  const { raw, row } = pairedJournal(), result = hydrateCombinationRun(raw, row);
  assert.deepEqual(result, { ...row, observation: raw.native_journal.entries[2].response.result,
    context: raw.native_journal.entries[4].response.result });
});

test('hydration rejects wrong query, response pairing, selected IDs and non-response events', () => {
  const mutate = [
    ({ raw }) => { raw.native_journal.entries[1].request.payload.query = 'wrong query'; },
    ({ raw }) => { raw.native_journal.entries[1].request.request_id = 'wrong request'; },
    ({ raw }) => { raw.native_journal.entries[2].request_id = 'wrong event request'; },
    ({ raw }) => { raw.native_journal.entries[2].response.status = 'error'; },
    ({ raw }) => { raw.native_journal.entries[3].request.payload.expected_query = 'wrong expected query'; },
    ({ raw }) => { raw.native_journal.entries[3].request.payload.expected_record_ids = ['different-id']; },
    ({ raw }) => { raw.native_journal.entries[3].request.payload.query_id = 'wrong query ID'; },
    ({ raw }) => { raw.native_journal.entries[4].event = 'request'; },
    ({ raw }) => { raw.native_journal.entries[4].response.request_id = 'wrong context request'; },
    ({ raw }) => { raw.native_journal.entries[4].response.status = 'error'; },
    ({ raw }) => { raw.native_journal.entries[4].response.result.query = 'wrong context query'; },
    ({ raw }) => { raw.native_journal.entries[4].response.result.query_id = 'wrong context query ID'; },
    ({ raw }) => { raw.native_journal.entries[4].response.result.chunks[0].id = 'different-id'; },
    ({ row }) => { row.search_event = 4; },
    ({ row }) => { row.context_event = 2; },
  ];
  for (const alter of mutate) { const pair = pairedJournal(); alter(pair); assert.throws(() => hydrateCombinationRun(pair.raw, pair.row)); }
});

test('another lab hook or an unknown arm is rejected before any Worker construction', () => {
  assertNoLabHooks();
  const symbol = Symbol.for('alpha.lab.oneHop');
  try {
    globalThis[symbol] = { occupied: true };
    assert.throws(() => installCombinationArm(fixture, fixture.cases[0], 'A'), /another lab session owns/);
    assert.equal(globalThis[Symbol.for('alpha.lab.lexicalBm25')], undefined);
  } finally { delete globalThis[symbol]; clearCombinationHooks(); }
  for (const arm of ['unknown', 'constructor', '__proto__']) {
    assert.throws(() => installCombinationArm(fixture, fixture.cases[0], arm));
    clearCombinationHooks();
  }
  assertNoLabHooks();
});

test('all three existing-output guards reject before runtime preparation or native calls', async () => {
  const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-combination-guards-'));
  try {
    for (const extension of ['.raw.json', '.json', '.partial.jsonl']) {
      const output = resolve(temporary, extension.replaceAll('.', '_'));
      await writeFile(output + extension, 'retained sentinel');
      // If the overwrite guard regresses, the occupied hook still prevents compilation/native work.
      globalThis[Symbol.for('alpha.lab.lexicalBm25')] = { prevent_native: true };
      try { await assert.rejects(runCombination(output), /refusing to overwrite retained combination output/); }
      finally { clearCombinationHooks(); }
      assert.equal(await readFile(output + extension, 'utf8'), 'retained sentinel');
    }
  } finally { clearCombinationHooks(); await rm(temporary, { recursive: true, force: true }); }
});

test('CLI rejects query, arm and budget overrides before runtime preparation', () => {
  const runner = resolve(MODULE_ROOT, 'scripts/retrieval-combination-run.mjs');
  for (const args of [[], ['--query', 'not a frozen query'], ['--output', 'unused', '--arm', 'E'],
    ['--output', 'unused', '--budget', '9000']]) {
    let error;
    try { execFileSync(process.execPath, [runner, ...args], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }); }
    catch (value) { error = value; }
    assert.equal(error?.status, 1);
    assert.match(error.stderr, /all queries and rules are frozen/);
  }
});

function emptyControl(id = 'S0', arm = 'E') {
  return { id, arm, citation_errors: [], citations: [], context: { chunks: [] },
    observation: { errors: [], candidate_ids: [], context_selected_ids: [],
      eligible_ids_summary: { count: 0, sha256_of_compact_json: sha256('[]') } },
    lexical: { admitted_count: 0, scored_count: 0, stats: arm === 'A' ? null : { N: 0 } },
    route: { decision: id === 'A0' ? { status: 'ambiguous', reason: 'multiple_query_symbols' }
      : { status: 'no_match' } } };
}

test('independent control verifier rejects leaked citation, errors, evidence, wrong statistics and ambiguity reason', () => {
  for (const id of ['S0', 'U0', 'A0']) assert.equal(verifyCapturedControl(emptyControl(id), fixture), true);
  assert.equal(verifyCapturedControl(emptyControl('S0', 'A'), fixture), true);
  assert.equal(verifyCapturedControl(emptyControl('U0', 'A'), fixture), null);
  assert.equal(verifyCapturedControl(emptyControl('A0', 'B'), fixture), null);
  for (const alter of [
    run => { run.citations.push({ source_url: 'excluded' }); },
    run => { run.citation_errors.push({ message: 'bad citation' }); },
    run => { run.observation.errors.push('retrieval failed'); },
    run => { run.context.chunks.push({ id: 'leaked' }); },
    run => { run.observation.context_selected_ids.push('leaked'); },
    run => { run.observation.candidate_ids.push('excluded'); },
    run => { run.observation.eligible_ids_summary.count = 1; },
    run => { run.lexical.stats.N = 1; },
  ]) {
    const run = emptyControl(); alter(run); assert.throws(() => verifyCapturedControl(run, fixture));
  }
  const wrongReason = emptyControl('A0'); wrongReason.route.decision.reason = 'multiple_eligible_records';
  assert.throws(() => verifyCapturedControl(wrongReason, fixture), /wrong ambiguity reason/);
  const wrongStatus = emptyControl('U0'); wrongStatus.route.decision.status = 'unqualified';
  assert.throws(() => verifyCapturedControl(wrongStatus, fixture));
});

test('independent delivery accounting includes exact unnormalized UTF8 bodies and citation framing', () => {
  const context = { query: 'é query', chunks: [{ id: 'id', source_id: 'source', path: 'one.md', heading: 'Heading', text: 'α\nβ  ' }] };
  const citations = [{ record_id: 'id', source_url: 'pinned://é' }];
  const result = capturedDelivery(context, citations);
  assert.equal(result.packet, 'Query: é query\n\n[1] one.md · Heading\nRecord: id\nSource: source\n\nα\nβ  ');
  assert.equal(result.citationFrame, 'Citations: ' + JSON.stringify(citations) + '\n');
  assert.equal(result.delivered, result.packet + '\n\n' + result.citationFrame);
  assert.ok(Buffer.byteLength(result.delivered) > result.delivered.length);
  assert.equal(Buffer.byteLength(result.delivered), Buffer.byteLength(result.packet) + 2 + Buffer.byteLength(result.citationFrame));
});

const RAW_SHA256 = '37736af14acd87d01a0b269b1030b6dcf320bf4670a0189c4cd700c84e0342d3';
const REPORT_SHA256 = 'a947a2986b808e8d726f67b4ee58edea0e3209020febc3829e357ba5a5c2f7ff';
let retainedPromise;
function retained() {
  return retainedPromise ??= (async () => {
    const rawBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-combination.raw.json'));
    const reportBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-combination.json'));
    assert.equal(sha256(rawBytes), RAW_SHA256); assert.equal(rawBytes.length, 4769184);
    assert.equal(sha256(reportBytes), REPORT_SHA256); assert.equal(reportBytes.length, 1129269);
    return { raw: JSON.parse(rawBytes), report: JSON.parse(reportBytes), rawBytes, reportBytes };
  })();
}

test('retained native capture independently verifies all128 pairs,859 chunks and the failed gate without retrieval', async () => {
  const { raw, report } = await retained();
  const audit = verifyCombinationCapture(raw, report, fixture, expected, pack);
  assert.equal(audit.passed, true);
  assert.equal(audit.native_queries_replayed, 0); assert.equal(audit.records_imported, 0);
  assert.equal(audit.runs, 128); assert.equal(audit.journal_events, 521);
  assert.equal(audit.selected_chunks, 859); assert.equal(audit.partial_line_chunks, 26);
  assert.equal(audit.independently_recomputed_full_response_digests, 130);
  assert.deepEqual(audit.qualification, {
    fresh_gains: ['F1', 'F4'], fresh_regressions: [], diagnostic_regressions_from_A_or_B: ['H5'],
    full_I2_complete: true, controls_passed: true, passed: false,
  });
  assert.deepEqual(fixture.arms.map(arm => report.totals[arm].fresh_passes), [2, 5, 5, 4, 4]);
  assert.deepEqual(fixture.arms.map(arm => report.totals[arm].diagnostic_passes), [4, 6, 7, 7, 8]);
  for (const file of raw.proof.lab_files) {
    assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256, file.path);
  }
});

test('retained A/B observations and selected text preserve previous captures while H5 loss starts with expansion', async () => {
  const { raw, report } = await retained();
  const run = (id, arm) => hydrateCombinationRun(raw, raw.runs.find(row => row.size === 'full' && row.id === id && row.arm === arm));
  for (const path of ['retrieval-lexical-bm25.raw.json', 'retrieval-lexical-bm25-heldout.raw.json']) {
    const old = JSON.parse(await readFile(resolve(ROOT, 'docs/dev', path)));
    for (const previous of old.runs) {
      const id = previous.id === 'P1' ? 'I2' : previous.id;
      const current = run(id, previous.arm === 'overlap' ? 'A' : 'B');
      assert.deepEqual(current.observation, previous.observation);
      assert.deepEqual(current.context.chunks, previous.context.chunks);
    }
  }
  const h5 = report.rows.filter(row => row.size === 'full' && row.id === 'H5');
  assert.deepEqual(fixture.arms.map(arm => h5.find(row => row.arm === arm).evidence_passed), [true, true, true, false, false]);
  assert.deepEqual(run('H5', 'D').observation, run('H5', 'E').observation);
  assert.deepEqual(run('H5', 'D').context.chunks, run('H5', 'E').context.chunks);
  assert.equal(run('H5', 'E').route.decision.status, 'unqualified');
});

// Derivatives below exist only in memory. Rebind outer integrity fields so failures prove
// the independent semantic/receipt guards rather than only detecting a changed file hash.
function sealDerivative(raw, report) {
  for (const event of raw.native_journal.entries) if (event.event === 'response'
    && !['search', 'load-documents'].includes(event.operation)) {
    event.complete_response_sha256 = sha256(JSON.stringify(event.response));
  }
  const bytes = Buffer.from(raw.native_journal.entries.map(entry => JSON.stringify(entry) + '\n').join(''));
  raw.native_journal.sha256 = sha256(bytes); raw.native_journal.utf8_bytes = bytes.length;
  report.journal.sha256 = sha256(bytes); report.journal.bytes = bytes.length;
  const rawBytes = Buffer.from(JSON.stringify(raw) + '\n');
  report.raw_sha256 = sha256(rawBytes); report.raw_bytes = rawBytes.length;
}
function refreshDerivedDelivery(raw, row) {
  const contextResponse = raw.native_journal.entries[row.context_event].response;
  const delivery = capturedDelivery(contextResponse.result, row.citations);
  row.delivery_sha256 = sha256(delivery.delivered);
  row.bytes = {
    selected_bodies_utf8: contextResponse.result.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
    context_packet_utf8: Buffer.byteLength(delivery.packet), citation_frame_utf8: Buffer.byteLength(delivery.citationFrame),
    delivered_utf8: Buffer.byteLength(delivery.delivered), get_context_json_utf8: Buffer.byteLength(JSON.stringify(contextResponse)),
  };
}

test('independent audit rejects a re-sealed wrong-budget request and false qualification verdict', async () => {
  const original = await retained();
  const { raw, report } = structuredClone(original);
  const row = raw.runs.find(item => item.size === 'full' && item.id === 'F1' && item.arm === 'E');
  raw.native_journal.entries[row.search_event - 1].request.payload.options.max_context_tokens = 1799;
  sealDerivative(raw, report);
  assert.throws(() => verifyCombinationCapture(raw, report, fixture, expected, pack), /native options\/query differ from freeze/);
  const wrongVerdict = structuredClone(original.report); wrongVerdict.qualification.passed = true;
  assert.throws(() => verifyCombinationCapture(original.raw, wrongVerdict, fixture, expected, pack), /qualification differs/);
});

test('independent audit rejects a valid-source excerpt that drops a required default despite a recomputed citation', async () => {
  const original = await retained(), { raw, report } = structuredClone(original);
  const row = raw.runs.find(item => item.size === 'full' && item.id === 'F1' && item.arm === 'E');
  const context = raw.native_journal.entries[row.context_event].response.result;
  const required = expected.cases.find(item => item.id === 'F1').required_passages[0];
  const chunk = context.chunks.find(item => item.path === required.path && item.text.includes(required.text));
  assert.ok(chunk);
  const cut = chunk.text.indexOf('\n\nDefault is `true`.'); assert.ok(cut > 0);
  chunk.text = chunk.text.slice(0, cut);
  row.citations[row.citations.findIndex(citation => citation.record_id === chunk.id)] =
    citeLexicalChunk(chunk, byPath.get(chunk.path), fixture.corpus.source_revision);
  refreshDerivedDelivery(raw, row); sealDerivative(raw, report);
  assert.throws(() => verifyCombinationCapture(raw, report, fixture, expected, pack), /reported support differs from actual selected text/);
  assert.equal(sha256(original.rawBytes), RAW_SHA256);
});

test('independent audit rejects candidate-only proof after one required selected passage is withheld', async () => {
  const original = await retained(), { raw, report } = structuredClone(original);
  const row = raw.runs.find(item => item.size === 'full' && item.id === 'F1' && item.arm === 'E');
  const context = raw.native_journal.entries[row.context_event].response.result;
  const observation = raw.native_journal.entries[row.search_event].response.result;
  const required = expected.cases.find(item => item.id === 'F1').required_passages[0];
  const removed = context.chunks.find(chunk => chunk.path === required.path && chunk.text.includes(required.text)).id;
  assert.ok(observation.candidate_ids.includes(removed));
  context.chunks = context.chunks.filter(chunk => chunk.id !== removed);
  for (const name of ['context_selected_ids', 'ordered_ids']) observation[name] = observation[name].filter(id => id !== removed);
  observation.scores = observation.scores.filter(score => score.id !== removed);
  raw.native_journal.entries[row.context_event - 1].request.payload.expected_record_ids = [...observation.context_selected_ids];
  row.citations = row.citations.filter(citation => citation.record_id !== removed);
  refreshDerivedDelivery(raw, row); sealDerivative(raw, report);
  assert.throws(() => verifyCombinationCapture(raw, report, fixture, expected, pack), /reported support differs from actual selected text/);
  assert.equal(sha256(original.rawBytes), RAW_SHA256);
});
