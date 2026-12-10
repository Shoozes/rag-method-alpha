import assert from 'node:assert/strict';
import { access, appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { evaluateRetrievalReach, sha256, validateRetrievalReachFixtures } from './retrieval-reach-evaluator.mjs';
import { readRecordedCase } from './retrieval-readback.mjs';
import { BM25_PARAMETERS, LEXICAL_HOOK, LEXICAL_FIXTURE_SHA256, LEXICAL_EXPECTED_SHA256,
  createLexicalSession, instrumentLexicalEngine, lexicalDisplacement, citeLexicalChunk, gradeLexicalCitations } from './retrieval-lexical-bm25.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
const summarize = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });
const compact = ({ eligible_ids, ...observation }) => ({ ...observation, eligible_ids_summary: summarize(eligible_ids) });
const forbiddenHooks = ['alpha.lab.qualifiedLookup', 'alpha.lab.oneHop'];
const assertHooksAbsent = () => { for (const key of forbiddenHooks) assert.equal(globalThis[Symbol.for(key)], undefined, key + ' must be disabled'); };
const HELPER_SHA256 = 'df18ec4e7f6a290dff8d530bf7a116b69f9c66522a71d0332e958780d88b0602';
const PREDECESSOR_SHA256 = 'f0296dcc04d7da4a2f9dc5192031a9b515d5a7ee2fa13a0293182e9ec46ec92c';
const TRIALS = Object.freeze({
  'initial-v1': Object.freeze({ name: 'initial-v1',
    fixture_path: 'tests/fixtures/retrieval-lexical-bm25.json',
    expected_path: 'tests/fixtures/retrieval-lexical-bm25-expected.json',
    fixture_sha256: LEXICAL_FIXTURE_SHA256, expected_sha256: LEXICAL_EXPECTED_SHA256,
    inspection_ref: 'fbeafff71d931d43a006ed3a8b461226e211340b',
    case_ids: Object.freeze(['K1', 'H1', 'H2', 'N1', 'P1', 'S0']), expected_searches: 12 }),
  'heldout-v2': Object.freeze({ name: 'heldout-v2',
    fixture_path: 'tests/fixtures/retrieval-lexical-bm25-heldout.json',
    expected_path: 'tests/fixtures/retrieval-lexical-bm25-heldout-expected.json',
    fixture_sha256: 'bf892483c12e5aa90860d2cd091c9b688592242438c8da29699a7fddfa1a0d55',
    expected_sha256: 'e024de2c9905394b2fce561444dd9f823bcfa30b5e733faf905994ac4ed8181a',
    inspection_ref: '40676f54acdc90d6b8f27471b3eb5bc81d50f025',
    case_ids: Object.freeze(['H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'P1', 'S0']), expected_searches: 16 }),
});

export function getLexicalTrial(name = 'initial-v1') {
  assert.ok(typeof name === 'string' && Object.hasOwn(TRIALS, name), 'unknown frozen lexical trial');
  return TRIALS[name];
}

/** Every request is saved before execution; responses precede validation and citation work. */
export async function createLexicalJournal(path, header) {
  await mkdir(dirname(path), { recursive: true });
  const entries = [{ event: 'header', ...header }];
  let text = JSON.stringify(entries[0]) + '\n', sealed = false;
  await writeFile(path, text, { flag: 'wx' });
  const counts = () => Object.fromEntries(['search', 'get-context'].map(operation => [operation, {
    attempted: entries.filter(entry => entry.event === 'request' && entry.request.operation === operation).length,
    responded: entries.filter(entry => entry.event === 'response' && entry.operation === operation).length,
    succeeded: entries.filter(entry => entry.event === 'response' && entry.operation === operation && entry.response.status === 'ok').length,
  }]));
  return {
    async append(entry) {
      assert.equal(sealed, false, 'journal is sealed');
      assert.ok(entry && typeof entry.event === 'string', 'invalid journal event');
      const line = JSON.stringify(entry) + '\n';
      await appendFile(path, line);
      entries.push(structuredClone(entry));
      text += line;
    },
    snapshot() { return { utf8_bytes: Buffer.byteLength(text), sha256: sha256(text),
      event_count: entries.length, counts: counts(), entries: structuredClone(entries) }; },
    seal() { sealed = true; },
  };
}

export async function runLexicalBm25(output, trialName = 'initial-v1') {
  const trial = getLexicalTrial(trialName);
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json'), journalPath = resolve(output + '.partial.jsonl');
  for (const path of [rawPath, reportPath, journalPath]) {
    const exists = await access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite retained lexical output: ' + path);
  }
  const fixturePath = resolve(MODULE_ROOT, trial.fixture_path);
  const expectedPath = resolve(MODULE_ROOT, trial.expected_path);
  const fixtureBytes = await readFile(fixturePath), expectedBytes = await readFile(expectedPath);
  assert.equal(sha256(fixtureBytes), trial.fixture_sha256, 'frozen rule/query fixture changed');
  assert.equal(sha256(expectedBytes), trial.expected_sha256, 'frozen evaluator fixture changed');
  const fixture = JSON.parse(fixtureBytes);
  assert.equal(fixture.trial ?? 'initial-v1', trial.name);
  assert.equal(fixture.inspection_ref, trial.inspection_ref);
  assert.deepEqual(fixture.cases.map(testCase => testCase.id), trial.case_ids);
  assert.equal(fixture.cases.length * 2, trial.expected_searches);
  for (const testCase of fixture.cases) assert.deepEqual([...testCase.arm_order].sort(), ['bm25_binary', 'overlap']);
  assert.deepEqual(fixture.rule.arms, ['overlap', 'bm25_binary']);
  assert.deepEqual([fixture.rule.bm25.k1, fixture.rule.bm25.b, fixture.rule.bm25.normalization_scale],
    [BM25_PARAMETERS.k1, BM25_PARAMETERS.b, BM25_PARAMETERS.normalization_scale]);
  assert.deepEqual(fixture.options, { mode: 'keyword_only', top_k: 8, max_context_tokens: 1800,
    semantic_enabled: false, expand: false, authority_policy: 'all' });
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), fixture.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256);
  assert.equal(pack.documents.length, fixture.corpus.document_count);
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes), manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const pinnedRead = async path => {
    const entry = manifest.find(file => file.path === path);
    assert.ok(entry, 'source absent from pinned implementation: ' + path);
    const bytes = await readFile(resolve(ROOT, path));
    assert.equal(sha256(bytes), entry.sha256, 'pinned implementation changed: ' + path);
  };
  for (const name of ['retrieval-reach-queries.json', 'retrieval-reach-expected.json']) await pinnedRead('modules/browser-rag-ts/tests/fixtures/' + name);
  const previousRawBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-one-hop.raw.json'));
  assert.equal(sha256(previousRawBytes), '0264e00caf089c1bdbf15321637652020d303be192cfda3692a468d920711890');
  const previous = JSON.parse(previousRawBytes);
  const priorFiles = [...previous.lab_files, ...previous.previous_experiment_files];
  for (const file of priorFiles) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256);
  const labFiles = await Promise.all(['scripts/retrieval-lexical-bm25.mjs', 'scripts/retrieval-lexical-bm25-run.mjs']
    .map(async path => ({ path, sha256: sha256(await readFile(resolve(MODULE_ROOT, path))) })));
  assert.equal(labFiles[0].sha256, HELPER_SHA256, 'frozen lexical scorer changed');
  const predecessorBytes = trial.name === 'heldout-v2'
    ? await readFile(resolve(ROOT, 'docs/dev/retrieval-lexical-bm25.raw.json')) : null;
  const predecessor = predecessorBytes ? JSON.parse(predecessorBytes) : null;
  if (predecessor) {
    assert.equal(sha256(predecessorBytes), PREDECESSOR_SHA256);
    assert.equal(fixture.predecessor.raw_sha256, PREDECESSOR_SHA256);
    assert.equal(fixture.predecessor.scorer_sha256, HELPER_SHA256);
    assert.deepEqual(fixture.rule, predecessor.rule, 'lexical rule changed between trials');
    assert.deepEqual(fixture.options, predecessor.options, 'retrieval options changed between trials');
    assert.deepEqual(fixture.corpus, predecessor.corpus, 'corpus changed between trials');
    assert.deepEqual(fixture.new_case_ids, ['H3', 'H4', 'H5', 'H6', 'H7', 'H8']);
    assert.equal(fixture.qualification_gate.minimum_complete_new_case_gains, 1);
    assert.equal(fixture.qualification_gate.maximum_new_case_evidence_regressions, 0);
  }
  const compiler = await packageBinaryInfo('typescript', 'lib/typescript.js');
  assert.equal(compiler.version, '5.9.3');
  const ts = createRequire(import.meta.url)(compiler.path);
  assert.equal(sha256(await readFile(resolve(MODULE_ROOT, 'vendor/ours-forcegraph-tsl-0.3.0-alpha.1.tgz'))),
    'ff8fdd7167bf30dc0ab392c8054564bc83eb255c0f260b5a0a362f4b8fb9ebb8');
  const config = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tsconfig.json')));
  const testConfig = JSON.parse(await readFile(resolve(MODULE_ROOT, 'scripts/tsconfig.test.json')));
  const converted = ts.convertCompilerOptionsFromJson({ ...config.compilerOptions, ...testConfig.compilerOptions }, MODULE_ROOT);
  assert.deepEqual(converted.errors, []);
  await mkdir(resolve(MODULE_ROOT, '.artifacts'), { recursive: true });
  const temporary = await mkdtemp(resolve(MODULE_ROOT, '.artifacts/lexical-bm25-'));
  assertHooksAbsent();
  assert.equal(globalThis[Symbol.for(LEXICAL_HOOK)], undefined);
  const journal = await createLexicalJournal(journalPath, { trial: trial.name,
    fixture_sha256: trial.fixture_sha256, expected_sha256: trial.expected_sha256,
    corpus_pack_sha256: fixture.corpus.pack_sha256, expected_searches: trial.expected_searches });
  let rawSaved = false, phase = 'compile';
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"module"}\n');
    const compileStart = performance.now();
    const program = ts.createProgram(['src/worker/rag.worker.ts', 'src/application/contextPacket.ts', 'src/core/runtime-globals.d.ts']
      .map(path => resolve(MODULE_ROOT, path)), { ...converted.options,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE_ROOT, 'src'), outDir: temporary });
    const sources = program.getSourceFiles().map(file => relative(ROOT, file.fileName).replaceAll('\\', '/'))
      .filter(path => path.startsWith('modules/browser-rag-ts/src/')).sort();
    for (const path of sources) await pinnedRead(path);
    const emitted = program.emit(), diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => ROOT, getNewLine: () => '\n' }));
    assert.equal(emitted.emitSkipped, false);
    const compileMs = performance.now() - compileStart;
    const enginePath = resolve(temporary, 'core/retrieval/engine.js');
    const originalEngine = await readFile(enginePath, 'utf8'), instrumentedEngine = instrumentLexicalEngine(originalEngine);
    await writeFile(enginePath, instrumentedEngine);
    const load = path => import(pathToFileURL(resolve(temporary, path)));
    const { handleRequest } = await load('worker/rag.worker.js');
    const { validateRequest } = await load('worker/protocol.js');
    const { assertContextMatches, formatContextPacket } = await load('application/contextPacket.js');
    const { DEFAULT_LIMITS, DEFAULT_PROFILE } = await load('core/shared/types.js');
    assert.equal(DEFAULT_LIMITS.durable_candidate_limit, 48);
    assert.equal(DEFAULT_LIMITS.max_per_source, 2);
    assert.equal(DEFAULT_PROFILE.keyword_weight, 150000);
    assert.equal(DEFAULT_PROFILE.aspect_coverage_weight, 50000);
    const documents = pack.documents.map(document => ({ ...document, origin: { kind: 'unchanged_repository_file',
      revision: fixture.corpus.source_revision, path: 'corpora/threejs-docs/vault/' + document.path, sha256: sha256(document.content) } }));
    const documentByPath = new Map(documents.map(document => [document.path, document]));
    let sequence = 0, searches = 0;
    const operations = [], native = [], captured = [];
    const request = async (operation, payload) => {
      if (operation === 'search') assert.ok(++searches <= trial.expected_searches, 'search budget exceeded');
      const message = { version: 1, request_id: 'lexical-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const journalRequest = operation === 'load-documents' ? { ...message, payload: {
        documents_omitted: { document_count: pack.documents.length, pack_sha256: fixture.corpus.pack_sha256 } } } : message;
      await journal.append({ event: 'request', request: journalRequest });
      const start = performance.now();
      let response, elapsedMs;
      try {
        response = await handleRequest(validateRequest(message));
        elapsedMs = performance.now() - start;
      } catch (error) {
        elapsedMs = performance.now() - start;
        await journal.append({ event: 'request_error', request_id: message.request_id, operation,
          elapsed_ms: elapsedMs, message: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      let journalResponse = response;
      if (response.status === 'ok' && operation === 'search') journalResponse = { ...response, result: compact(response.result) };
      if (response.status === 'ok' && operation === 'load-documents') journalResponse = { ...response, result: {
        documents: response.result.documents, records: response.result.records, source_utf8_bytes: response.result.source_utf8_bytes,
        sorted_chunk_ids: summarize(response.result.chunks.map(chunk => chunk.id).sort()) } };
      await journal.append({ event: 'response', request_id: message.request_id, operation, elapsed_ms: elapsedMs,
        complete_response_sha256: sha256(JSON.stringify(response)), response: journalResponse });
      operations.push(operation);
      assert.equal(response.status, 'ok', JSON.stringify(response));
      return { request: message, response, elapsed_ms: elapsedMs };
    };
    let initialized, loaded, disposed;
    try {
      phase = 'runtime';
      initialized = await request('initialize');
      loaded = await request('load-documents', { documents: pack.documents });
      for (const testCase of fixture.cases) for (const arm of testCase.arm_order) {
        assertHooksAbsent();
        const hook = createLexicalSession(arm);
        globalThis[Symbol.for(LEXICAL_HOOK)] = hook;
        let search;
        try { search = await request('search', { query: testCase.query,
          options: { ...fixture.options, include_scopes: testCase.include_scopes } }); }
        finally { delete globalThis[Symbol.for(LEXICAL_HOOK)]; }
        const context = await request('get-context', { query_id: search.request.request_id, expected_query: testCase.query,
          expected_record_ids: search.response.result.context_selected_ids });
        assertContextMatches(context.response.result, search.request.request_id, testCase.query, search.response.result);
        assert.deepEqual(search.response.result.errors, []);
        const trace = hook.snapshot(search.response.result.candidate_ids);
        assert.equal(trace.admitted_count, search.response.result.eligible_ids.length);
        assert.equal(trace.admitted_ids_sha256, sha256(JSON.stringify(search.response.result.eligible_ids)));
        const citations = [], citationErrors = [];
        for (const chunk of context.response.result.chunks) {
          try { citations.push(citeLexicalChunk(chunk, documentByPath.get(chunk.path), fixture.corpus.source_revision)); }
          catch (error) { citationErrors.push({ record_id: chunk.id, path: chunk.path, message: error.message }); }
        }
        const packet = formatContextPacket(context.response.result), frame = 'Citations: ' + JSON.stringify(citations) + '\n';
        const delivered = packet + '\n\n' + frame;
        const run = { id: testCase.id, arm, query: testCase.query, query_id: search.request.request_id,
          observation: search.response.result, context: context.response.result, citations };
        native.push(run);
        captured.push({ ...run, observation: compact(run.observation), search_request: search.request,
          search_response_sha256: sha256(JSON.stringify(search.response)), get_context: context,
          lexical_trace: trace, citation_errors: citationErrors, context_packet: packet, citation_frame: frame, delivered_text: delivered,
          bytes: { selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
            context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(frame),
            delivered_utf8: Buffer.byteLength(delivered), get_context_response_json_utf8: Buffer.byteLength(JSON.stringify(context.response)) },
          timing: { worker_search_elapsed_ms: search.elapsed_ms, bm25_stats_setup_ms: trace.setup_ms,
            search_excluding_measured_setup_ms: search.elapsed_ms - trace.setup_ms, get_context_elapsed_ms: context.elapsed_ms } });
      }
    } finally {
      delete globalThis[Symbol.for(LEXICAL_HOOK)];
      disposed = await request('dispose');
    }
    assert.equal(searches, trial.expected_searches);
    const journalSnapshot = journal.snapshot();
    const journalBytes = await readFile(journalPath);
    assert.equal(journalBytes.length, journalSnapshot.utf8_bytes);
    assert.equal(sha256(journalBytes), journalSnapshot.sha256, 'partial journal changed');
    assert.deepEqual(journalSnapshot.counts.search, { attempted: searches, responded: searches, succeeded: searches });
    assert.deepEqual(journalSnapshot.counts['get-context'], { attempted: searches, responded: searches, succeeded: searches });
    const capture = { trial: trial.name, inspection_ref: fixture.inspection_ref, lane: 'fresh-worker-under-node-with-temporary-lexical-hook',
      fixture_sha256: trial.fixture_sha256, expected_sha256: trial.expected_sha256,
      rule: fixture.rule, options: fixture.options,
      runtime: { node: process.version, platform: process.platform, typescript: compiler.version },
      implementation_manifest_sha256: manifestId, compiled_source_files: sources.length, typecheck: 'passed', lab_files: labFiles,
      emitted_engine_original_sha256: sha256(originalEngine), emitted_engine_instrumented_sha256: sha256(instrumentedEngine),
      production_profile: DEFAULT_PROFILE, production_limits: DEFAULT_LIMITS, prior_experiment_files: priorFiles,
      corpus: fixture.corpus, operations, search_calls: searches, corpus_loads: 1,
      predecessor_raw_sha256: predecessorBytes ? PREDECESSOR_SHA256 : null,
      unchanged_scorer_sha256: HELPER_SHA256,
      native_journal: journalSnapshot,
      initialize_contracts: initialized.response.result.contracts,
      load: { documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes,
        sorted_chunk_ids: summarize(loaded.response.result.chunks.map(chunk => chunk.id).sort()) },
      setup: { typecheck_and_emit_ms: compileMs, worker_initialize_ms: initialized.elapsed_ms,
        shared_worker_corpus_load_ms: loaded.elapsed_ms,
        note: 'One shared native document import/index. BM25 adds an ephemeral scoped DF/unique-length table per B query, timed inside that search. Statistics serialization and citation framing occur after search timing. No cache.' },
      cold_named_input_bytes: { rule_and_queries: fixtureBytes.length, evaluator_only_expected: expectedBytes.length,
        corpus_pack: packBytes.length, retained_manifest_comparison: comparisonBytes.length, prior_hop_capture: previousRawBytes.length,
        ...(predecessorBytes ? { retained_initial_lexical_capture: predecessorBytes.length } : {}) },
      producer_io: { partial_journal_written_utf8_bytes: journalSnapshot.utf8_bytes,
        note: 'Journal writes and serialization occur outside Worker search/get-context timers. Its exchanges are incorporated here before redundant partial-file removal; this is producer I/O, not delivered context.' },
      runs: captured, worker_disposed: disposed.response.result.disposed,
      browser_transport: 'not_run', answer_model: 'not_run', persistent_index: 'not_created',
      note: `All ${searches} native observations and get-context texts in this completed invocation captured before grading. Requests were journaled before execution and responses before validation/citations. Only eligible-ID lists and corpus-load detail are summarized. Lab citations bind exact UTF-8 spans plus covering GitHub lines; a partial-line chunk is explicitly marked. Search totals here cover this invocation, not earlier harness failures.` };
    phase = 'capture';
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(capture) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    assert.deepEqual(await readFile(rawPath), rawBytes, 'raw capture write verification failed');
    rawSaved = true;
    journal.seal();
    await rm(journalPath);
    console.log('Captured before grading: ' + rawPath + ' sha256=' + sha256(rawBytes));

    // Capture is durable. Re-import only to verify receipts and exact spans; never search again.
    phase = 'grading';
    const expected = JSON.parse(expectedBytes);
    const queries = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
      cases: fixture.cases.filter(testCase => testCase.kind !== 'wrong_scope').map(({ id, query }) => ({ id, query })) };
    const corpus = { ...fixture.corpus, documents: pack.documents };
    validateRetrievalReachFixtures({ queries, expected, corpus });
    const { indexDocument } = await load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = await load('application/documentReferences.js');
    const { allowedByScope, allowedByAuthority } = await load('core/retrieval/scopes.js');
    const indexed = [];
    for (const document of pack.documents) indexed.push(...(await indexDocument(document.content, {
      format: document.format, path: document.path, pocket: 'browser', scopes: ['browser:local'],
      authority: 'workspace_record', priority: 0 })).records);
    const records = resolveDocumentReferences(indexed);
    assert.deepEqual(summarize(records.map(record => record.id).sort()), capture.load.sorted_chunk_ids);
    for (const run of native) {
      const input = fixture.cases.find(testCase => testCase.id === run.id);
      const eligible = records.filter(record => allowedByScope(record, input.include_scopes, [])
        && allowedByAuthority(record, fixture.options.authority_policy)).map(record => record.id).sort();
      assert.deepEqual(eligible, run.observation.eligible_ids);
    }
    const evaluations = Object.fromEntries(fixture.rule.arms.map(arm => [arm, evaluateRetrievalReach({
      queries, expected, corpus, records, cases: native.filter(run => run.arm === arm && run.id !== 'S0') })]));
    for (const evaluation of Object.values(evaluations)) for (const result of evaluation.results) assert.deepEqual(result.receipt_errors, []);
    const direct = native.find(run => run.id === 'P1' && run.arm === 'overlap');
    const retained = readRecordedCase(comparison, 'I2', { expand: false });
    assert.deepEqual(compact(direct.observation), retained.observation, 'original overlap observation drift');
    assert.deepEqual(direct.context.chunks, retained.context.chunks, 'original overlap selected text drift');
    const retainedP1Parity = predecessor ? Object.fromEntries(fixture.rule.arms.map(arm => {
      const actual = native.find(run => run.id === 'P1' && run.arm === arm);
      const prior = predecessor.runs.find(run => run.id === 'P1' && run.arm === arm);
      assert.ok(prior, 'prior P1 control missing');
      return [arm, isDeepStrictEqual(compact(actual.observation), prior.observation)
        && isDeepStrictEqual(actual.context.chunks, prior.context.chunks)];
    })) : null;
    const results = fixture.cases.map(testCase => {
      const pair = fixture.rule.arms.map(arm => native.find(run => run.id === testCase.id && run.arm === arm));
      assert.deepEqual(pair[0].observation.eligible_ids, pair[1].observation.eligible_ids, 'arm admission drift');
      const arms = pair.map(run => {
        const grade = evaluations[run.arm].results.find(entry => entry.id === testCase.id);
        const citationGrade = gradeLexicalCitations(run, documents, fixture.corpus.source_revision);
        assert.deepEqual(citationGrade.receipt_errors, []);
        const capture = captured.find(value => value.id === run.id && value.arm === run.arm);
        const passages = (grade?.passages ?? []).map(passage => ({ ...passage,
          candidate_positions: passage.candidate_record_ids.map(id => run.observation.candidate_ids.indexOf(id) + 1),
          selected_positions: passage.context_chunk_ids.map(id => run.observation.context_selected_ids.indexOf(id) + 1),
          delivered_citations: run.citations.filter(citation => passage.context_chunk_ids.includes(citation.record_id)) }));
        const control = testCase.kind === 'wrong_scope' ? run.observation.eligible_ids.length === 0
          && run.observation.candidate_ids.length === 0 && run.context.chunks.length === 0
          && (run.arm !== 'bm25_binary' || capture.lexical_trace.stats.N === 0) : null;
        return { arm: run.arm, evidence_passed: grade ? grade.passed && citationGrade.passed : null,
          control_passed: control, passages, candidate_count: run.observation.candidate_ids.length,
          selected_count: run.context.chunks.length, estimated_tokens: run.context.estimated_tokens,
          bytes: capture.bytes, timing: capture.timing, stats: capture.lexical_trace.stats };
      });
      return { id: testCase.id, query: testCase.query, kind: testCase.kind, include_scopes: testCase.include_scopes,
        arms, regression: arms[0].evidence_passed === true && arms[1].evidence_passed === false,
        gain: arms[0].evidence_passed === false && arms[1].evidence_passed === true,
        displacement: lexicalDisplacement(pair[0].observation, pair[1].observation) };
    });
    for (const path of sources) await pinnedRead(path);
    for (const file of [...labFiles, ...priorFiles]) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256);
    assert.equal(sha256(await readFile(fixturePath)), trial.fixture_sha256);
    assert.equal(sha256(await readFile(expectedPath)), trial.expected_sha256);
    assert.deepEqual(await readFile(rawPath), rawBytes, 'raw capture changed during grading');
    assertHooksAbsent();
    const freshResults = predecessor ? results.filter(result => fixture.new_case_ids.includes(result.id)) : [];
    const freshCases = predecessor ? { ids: fixture.new_case_ids, case_count: freshResults.length,
      totals: Object.fromEntries(fixture.rule.arms.map(arm => [arm, {
        evidence_passes: freshResults.filter(result => result.arms.find(row => row.arm === arm).evidence_passed).length,
        selected_bodies_utf8: freshResults.reduce((sum, result) => sum + result.arms.find(row => row.arm === arm).bytes.selected_bodies_utf8, 0),
        delivered_utf8: freshResults.reduce((sum, result) => sum + result.arms.find(row => row.arm === arm).bytes.delivered_utf8, 0),
      }])), gains: freshResults.filter(result => result.gain).map(result => result.id),
      regressions: freshResults.filter(result => result.regression).map(result => result.id) } : null;
    const retainedP1Complete = results.find(result => result.id === 'P1').arms.every(arm => arm.evidence_passed === true);
    const wrongScopeEmpty = results.find(result => result.id === 'S0').arms.every(arm => arm.control_passed === true);
    const qualification = predecessor ? {
      rule: fixture.qualification_gate, fresh_case_count: freshCases.case_count,
      complete_new_case_gains: freshCases.gains.length, new_case_evidence_regressions: freshCases.regressions.length,
      retained_P1_observation_and_text_parity: retainedP1Parity, retained_P1_evidence_complete: retainedP1Complete,
      wrong_scope_S0_empty: wrongScopeEmpty,
      passed: freshCases.case_count === fixture.new_case_ids.length
        && freshCases.gains.length >= fixture.qualification_gate.minimum_complete_new_case_gains
        && freshCases.regressions.length <= fixture.qualification_gate.maximum_new_case_evidence_regressions
        && Object.values(retainedP1Parity).every(Boolean) && retainedP1Complete && wrongScopeEmpty,
    } : null;
    const report = { trial: trial.name, inspection_ref: fixture.inspection_ref, lane: capture.lane,
      fixture_sha256: trial.fixture_sha256, expected_sha256: trial.expected_sha256,
      raw_capture_sha256: sha256(rawBytes), raw_capture_bytes: rawBytes.length,
      capture_before_grading: true, unchanged_production_sources: true, unchanged_prior_lab_files: true,
      equal_admitted_records: true, overlap_retained_P1_observation_parity: true,
      retained_P1_both_arms_parity: retainedP1Parity, fresh_cases: freshCases, qualification,
      search_calls: searches, corpus_loads: 1, evaluations, results,
      totals: Object.fromEntries(fixture.rule.arms.map(arm => [arm, {
        evidence_passes: results.filter(result => result.arms.find(value => value.arm === arm).evidence_passed).length,
        selected_bodies_utf8: captured.filter(run => run.arm === arm).reduce((sum, run) => sum + run.bytes.selected_bodies_utf8, 0),
        delivered_utf8: captured.filter(run => run.arm === arm).reduce((sum, run) => sum + run.bytes.delivered_utf8, 0) }])),
      regressions: results.filter(result => result.regression).map(result => result.id),
      gains: results.filter(result => result.gain).map(result => result.id),
      setup: capture.setup, cold_named_input_bytes: capture.cold_named_input_bytes, producer_io: capture.producer_io,
      journal: { sha256: journalSnapshot.sha256, utf8_bytes: journalSnapshot.utf8_bytes,
        event_count: journalSnapshot.event_count, counts: journalSnapshot.counts, retained_in_raw: true, redundant_partial_removed: true },
      limits: ['Binary-presence BM25 on unchanged unique tokens; not frequency-aware BM25 or Lucene parity.',
        'Only record.text participates. Owner paths/metadata, exact-symbol override, expansion and vectors are absent.',
        'Fixed normalization changes lexical contribution relative to unchanged selector aspect bonus; no fitting after outcomes.',
        `${queries.cases.length} source-bound evidence cases; P1 is the already-delivered direct facet, not the original full I2 gate.`,
        'Single counterbalanced pairs with instrumented wall time and repeated ephemeral stats setup; no speed claim.',
        'Lab citations frame actual selected chunks. Production Worker response schema is unchanged.',
        'No answer model, real browser transport, persisted BM25 index, model-token measurements or consumer changes.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    return report;
  } catch (error) {
    if (!rawSaved) {
      await journal.append({ event: 'failure', phase, message: error instanceof Error ? error.message : String(error) });
      journal.seal();
      console.error('Retained partial native journal: ' + journalPath + ' ' + JSON.stringify(journal.snapshot().counts));
    }
    throw error;
  } finally {
    delete globalThis[Symbol.for(LEXICAL_HOOK)];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok([4, 6].includes(process.argv.length) && process.argv[2] === '--output' && process.argv[3]
      && (process.argv.length === 4 || (process.argv[4] === '--trial' && process.argv[5])),
      'usage: retrieval-lexical-bm25-run.mjs --output <new-output-prefix> [--trial heldout-v2]; rule, queries and options are frozen');
    const report = await runLexicalBm25(process.argv[3], process.argv[5]);
    console.log(JSON.stringify({ trial: report.trial, totals: report.totals, fresh_cases: report.fresh_cases,
      qualification: report.qualification, regressions: report.regressions, gains: report.gains,
      controls: report.results.filter(result => result.kind === 'wrong_scope').map(result => ({ id: result.id, arms: result.arms })) }));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
