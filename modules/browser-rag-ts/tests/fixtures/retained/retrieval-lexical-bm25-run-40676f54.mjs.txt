import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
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

export async function runLexicalBm25(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json');
  for (const path of [rawPath, reportPath]) {
    const exists = await access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite retained lexical output: ' + path);
  }
  const fixturePath = resolve(MODULE_ROOT, 'tests/fixtures/retrieval-lexical-bm25.json');
  const expectedPath = resolve(MODULE_ROOT, 'tests/fixtures/retrieval-lexical-bm25-expected.json');
  const fixtureBytes = await readFile(fixturePath), expectedBytes = await readFile(expectedPath);
  assert.equal(sha256(fixtureBytes), LEXICAL_FIXTURE_SHA256, 'frozen rule/query fixture changed');
  assert.equal(sha256(expectedBytes), LEXICAL_EXPECTED_SHA256, 'frozen evaluator fixture changed');
  const fixture = JSON.parse(fixtureBytes);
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
      if (operation === 'search') assert.ok(++searches <= fixture.cases.length * 2, 'search budget exceeded');
      const message = { version: 1, request_id: 'lexical-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const start = performance.now();
      const response = await handleRequest(validateRequest(message));
      const elapsedMs = performance.now() - start;
      operations.push(operation);
      assert.equal(response.status, 'ok', JSON.stringify(response));
      return { request: message, response, elapsed_ms: elapsedMs };
    };
    let initialized, loaded, disposed;
    try {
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
    assert.equal(searches, 12);
    const capture = { inspection_ref: fixture.inspection_ref, lane: 'fresh-worker-under-node-with-temporary-lexical-hook',
      fixture_sha256: LEXICAL_FIXTURE_SHA256, expected_sha256: LEXICAL_EXPECTED_SHA256,
      rule: fixture.rule, options: fixture.options,
      runtime: { node: process.version, platform: process.platform, typescript: compiler.version },
      implementation_manifest_sha256: manifestId, compiled_source_files: sources.length, typecheck: 'passed', lab_files: labFiles,
      emitted_engine_original_sha256: sha256(originalEngine), emitted_engine_instrumented_sha256: sha256(instrumentedEngine),
      production_profile: DEFAULT_PROFILE, production_limits: DEFAULT_LIMITS, prior_experiment_files: priorFiles,
      corpus: fixture.corpus, operations, search_calls: searches, corpus_loads: 1,
      initialize_contracts: initialized.response.result.contracts,
      load: { documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes,
        sorted_chunk_ids: summarize(loaded.response.result.chunks.map(chunk => chunk.id).sort()) },
      setup: { typecheck_and_emit_ms: compileMs, worker_initialize_ms: initialized.elapsed_ms,
        shared_worker_corpus_load_ms: loaded.elapsed_ms,
        note: 'One shared native document import/index. BM25 adds an ephemeral scoped DF/unique-length table per B query, timed inside that search. Statistics serialization and citation framing occur after search timing. No cache.' },
      cold_named_input_bytes: { rule_and_queries: fixtureBytes.length, evaluator_only_expected: expectedBytes.length,
        corpus_pack: packBytes.length, retained_manifest_comparison: comparisonBytes.length, prior_hop_capture: previousRawBytes.length },
      runs: captured, worker_disposed: disposed.response.result.disposed,
      browser_transport: 'not_run', answer_model: 'not_run', persistent_index: 'not_created',
      note: 'All twelve native observations and get-context texts in this completed invocation captured before grading. Only eligible-ID lists are summarized. Lab citations bind exact UTF-8 spans plus covering GitHub lines; a partial-line chunk is explicitly marked. Search totals here cover this invocation, not earlier harness failures.' };
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(capture) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    console.log('Captured before grading: ' + rawPath + ' sha256=' + sha256(rawBytes));

    // Capture is durable. Re-import only to verify receipts and exact spans; never search again.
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
    assert.equal(sha256(await readFile(fixturePath)), LEXICAL_FIXTURE_SHA256);
    assert.equal(sha256(await readFile(expectedPath)), LEXICAL_EXPECTED_SHA256);
    assert.deepEqual(await readFile(rawPath), rawBytes, 'raw capture changed during grading');
    assertHooksAbsent();
    const report = { inspection_ref: fixture.inspection_ref, lane: capture.lane,
      fixture_sha256: LEXICAL_FIXTURE_SHA256, expected_sha256: LEXICAL_EXPECTED_SHA256,
      raw_capture_sha256: sha256(rawBytes), raw_capture_bytes: rawBytes.length,
      capture_before_grading: true, unchanged_production_sources: true, unchanged_prior_lab_files: true,
      equal_admitted_records: true, overlap_retained_P1_observation_parity: true,
      search_calls: searches, corpus_loads: 1, evaluations, results,
      totals: Object.fromEntries(fixture.rule.arms.map(arm => [arm, {
        evidence_passes: results.filter(result => result.arms.find(value => value.arm === arm).evidence_passed).length,
        selected_bodies_utf8: captured.filter(run => run.arm === arm).reduce((sum, run) => sum + run.bytes.selected_bodies_utf8, 0),
        delivered_utf8: captured.filter(run => run.arm === arm).reduce((sum, run) => sum + run.bytes.delivered_utf8, 0) }])),
      regressions: results.filter(result => result.regression).map(result => result.id),
      gains: results.filter(result => result.gain).map(result => result.id),
      setup: capture.setup, cold_named_input_bytes: capture.cold_named_input_bytes,
      limits: ['Binary-presence BM25 on unchanged unique tokens; not frequency-aware BM25 or Lucene parity.',
        'Only record.text participates. Owner paths/metadata, exact-symbol override, expansion and vectors are absent.',
        'Fixed normalization changes lexical contribution relative to unchanged selector aspect bonus; no fitting after outcomes.',
        'Five source-bound evidence cases; P1 is the already-delivered direct facet, not the original full I2 gate.',
        'Single counterbalanced pairs with instrumented wall time and repeated ephemeral stats setup; no speed claim.',
        'Lab citations frame actual selected chunks. Production Worker response schema is unchanged.',
        'No answer model, real browser transport, persisted BM25 index, model-token measurements or consumer changes.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    return report;
  } finally {
    delete globalThis[Symbol.for(LEXICAL_HOOK)];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-lexical-bm25-run.mjs --output <new-output-prefix>; rule, queries and options are frozen');
    const report = await runLexicalBm25(process.argv[3]);
    console.log(JSON.stringify({ totals: report.totals, regressions: report.regressions, gains: report.gains,
      controls: report.results.filter(result => result.kind === 'wrong_scope').map(result => ({ id: result.id, arms: result.arms })) }));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
