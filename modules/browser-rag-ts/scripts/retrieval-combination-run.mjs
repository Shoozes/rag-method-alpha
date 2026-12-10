import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { sha256, evaluateRetrievalReach } from './retrieval-reach-evaluator.mjs';
import { createLexicalSession, LEXICAL_HOOK, citeLexicalChunk, gradeLexicalCitations, lexicalDisplacement } from './retrieval-lexical-bm25.mjs';
import { createLexicalJournal } from './retrieval-lexical-bm25-run.mjs';
import { instrumentSelection, SELECTOR_HOOK } from './retrieval-combination-selection.mjs';
import { instrumentCombinationEngine, createCombinationSession, COMBINATION_HOOK } from './retrieval-combination.mjs';
import { instrumentCachedLexicalEngine } from './retrieval-combination-cache.mjs';

export const ROOT = resolve(MODULE_ROOT, '../..');
export const INSPECTION_REF = '490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589';
export const FIXTURE_PATH = 'tests/fixtures/retrieval-combination.json';
export const EXPECTED_PATH = 'tests/fixtures/retrieval-combination-expected.json';
export const FIXTURE_SHA256 = 'eb3f6ee75da055f653819fc7ef79e81cc67f8f1dd923b8c230cbeeba249af3ff';
export const EXPECTED_SHA256 = 'a26af4c288caad465cd8e1c08161bd32ccd504df000f518aedeb486d21e1263f';
const summarize = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });
export const compactObservation = ({ eligible_ids, ...rest }) => ({ ...rest, eligible_ids_summary: summarize(eligible_ids) });
const ownHooks = [LEXICAL_HOOK, SELECTOR_HOOK, COMBINATION_HOOK];
export function clearCombinationHooks() { for (const name of ownHooks) delete globalThis[Symbol.for(name)]; }
export function assertNoLabHooks() {
  for (const name of [...ownHooks, 'alpha.lab.qualifiedLookup', 'alpha.lab.oneHop']) {
    assert.equal(globalThis[Symbol.for(name)], undefined, 'another lab session owns ' + name);
  }
}

export async function readCombinationInputs() {
  const fixtureBytes = await readFile(resolve(MODULE_ROOT, FIXTURE_PATH));
  const expectedBytes = await readFile(resolve(MODULE_ROOT, EXPECTED_PATH));
  assert.equal(sha256(fixtureBytes), FIXTURE_SHA256, 'frozen combination inputs changed');
  assert.equal(sha256(expectedBytes), EXPECTED_SHA256, 'frozen evaluator changed');
  const fixture = JSON.parse(fixtureBytes);
  assert.equal(fixture.inspection_ref, INSPECTION_REF);
  assert.deepEqual(fixture.arms, ['A', 'B', 'C', 'D', 'E']);
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), fixture.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256);
  assert.equal(pack.documents.length, fixture.corpus.document_count);
  return { fixture, fixtureBytes, expectedBytes, pack, packBytes };
}

/** Compile the pinned Worker implementation; modify only disposable emitted lab modules. */
export async function prepareCombinationRuntime() {
  assertNoLabHooks();
  const inputs = await readCombinationInputs();
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  const manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const pinnedRead = async path => {
    const expected = manifest.find(file => file.path === path);
    assert.ok(expected, 'source absent from pinned implementation: ' + path);
    assert.equal(sha256(await readFile(resolve(ROOT, path))), expected.sha256, 'production source changed: ' + path);
  };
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
  const temporary = await mkdtemp(resolve(MODULE_ROOT, '.artifacts/combination-'));
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"module"}\n');
    const start = performance.now();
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
    const compileMs = performance.now() - start;
    const enginePath = resolve(temporary, 'core/retrieval/engine.js');
    const originalEngine = await readFile(enginePath, 'utf8');
    const instrumentedEngine = instrumentCombinationEngine(instrumentCachedLexicalEngine(originalEngine));
    await writeFile(enginePath, instrumentedEngine);
    const selectionPath = resolve(temporary, 'core/retrieval/selection.js');
    const originalSelection = await readFile(selectionPath, 'utf8');
    const instrumentedSelection = instrumentSelection(originalSelection);
    await writeFile(selectionPath, instrumentedSelection);
    const load = path => import(pathToFileURL(resolve(temporary, path)));
    const worker = await load('worker/rag.worker.js');
    const protocol = await load('worker/protocol.js');
    const context = await load('application/contextPacket.js');
    const core = { ...await load('core/retrieval/engine.js'), ...await load('core/retrieval/scopes.js'),
      ...await load('core/retrieval/scoring.js'), ...await load('core/shared/types.js'),
      ...await load('reports/observations.js') };
    const { indexDocument } = await load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = await load('application/documentReferences.js');
    const importDocuments = async documents => {
      const records = [];
      for (const document of documents) records.push(...(await indexDocument(document.content, {
        format: document.format, path: document.path, pocket: 'browser', scopes: document.scopes ?? ['browser:local'],
        authority: document.authority ?? 'workspace_record', priority: 0 })).records);
      return resolveDocumentReferences(records);
    };
    const labPaths = ['scripts/retrieval-combination-run.mjs', 'scripts/retrieval-combination.mjs',
      'scripts/retrieval-combination-selection.mjs', 'scripts/retrieval-combination-cache.mjs',
      'scripts/retrieval-lexical-bm25.mjs', 'scripts/retrieval-one-hop.mjs', 'scripts/retrieval-qualified-lookup.mjs'];
    const labFiles = await Promise.all(labPaths.map(async path => ({ path, sha256: sha256(await readFile(resolve(MODULE_ROOT, path))) })));
    return { ...inputs, worker, protocol, context, core, importDocuments, load,
      proof: { implementation_manifest_sha256: manifestId, compiled_source_files: sources.length,
        typecheck: 'passed', compile_ms: compileMs, lab_files: labFiles,
        emitted_original_engine_sha256: sha256(originalEngine), emitted_lab_engine_sha256: sha256(instrumentedEngine),
        emitted_original_selection_sha256: sha256(originalSelection), emitted_lab_selection_sha256: sha256(instrumentedSelection),
        node: process.version, platform: process.platform, typescript: compiler.version },
      async verifyUnchanged() {
        for (const path of sources) await pinnedRead(path);
        for (const file of labFiles) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256);
      },
      async close() { clearCombinationHooks(); await rm(temporary, { recursive: true, force: true }); },
    };
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}

export function combinationOptions(fixture, testCase, arm) {
  return { ...fixture.options, include_scopes: fixture.scope_overrides?.[testCase.id] ?? fixture.options.include_scopes,
    expand: fixture.arm_settings[arm].expansion !== 'none' };
}

export function installCombinationArm(fixture, testCase, arm, lexical = null) {
  assertNoLabHooks();
  const settings = fixture.arm_settings[arm];
  assert.ok(settings, 'unknown frozen arm');
  const session = lexical ?? createLexicalSession(settings.lexical);
  const route = createCombinationSession(testCase.query, {
    qualified: settings.qualified_route, expand: settings.expansion !== 'none' });
  globalThis[Symbol.for(LEXICAL_HOOK)] = session;
  globalThis[Symbol.for(COMBINATION_HOOK)] = route;
  if (settings.selector === 'without_unseen_veto') globalThis[Symbol.for(SELECTOR_HOOK)] = true;
  return { lexical: session, route };
}

export function sourceDocuments(pack, revision) {
  return pack.documents.map(document => ({ ...document, origin: {
    revision, sha256: sha256(document.content) } }));
}

export function combinationPlan(fixture) {
  const full = fixture.cases.flatMap(testCase => fixture.arm_order_by_case[testCase.id]
    .map(arm => ({ size: 'full', id: testCase.id, arm })));
  const small = fixture.small_corpus.case_ids.flatMap(id => fixture.small_corpus.arm_order_by_case[id]
    .map(arm => ({ size: 'small', id, arm })));
  assert.equal(new Set(full.map(row => row.id + ':' + row.arm)).size, full.length);
  assert.equal(new Set(small.map(row => row.id + ':' + row.arm)).size, small.length);
  return [...full, ...small];
}

export function qualificationFromRows(fixture, rows) {
  const full = rows.filter(row => row.size === 'full');
  const result = (id, arm) => {
    const matches = full.filter(row => row.id === id && row.arm === arm);
    assert.equal(matches.length, 1, 'missing or duplicate qualification row');
    return matches[0];
  };
  const gate = fixture.qualification_gate;
  const fresh = fixture.cases.filter(value => value.group === 'fresh').map(value => value.id);
  const diagnostic = fixture.cases.filter(value => value.group === 'diagnostic').map(value => value.id);
  const freshGains = fresh.filter(id => result(id, 'A').evidence_passed === false && result(id, 'E').evidence_passed === true);
  const freshRegressions = fresh.filter(id => result(id, 'A').evidence_passed === true && result(id, 'E').evidence_passed !== true);
  const diagnosticRegressions = diagnostic.filter(id => ['A', 'B'].some(arm => result(id, arm).evidence_passed === true)
    && result(id, 'E').evidence_passed !== true);
  const controlsPass = ['S0', 'U0', 'A0'].every(id => result(id, 'E').control_passed === true)
    && fixture.arms.every(arm => result('S0', arm).control_passed === true);
  const fullI2 = result('I2', 'E').evidence_passed === true;
  return { fresh_gains: freshGains, fresh_regressions: freshRegressions,
    diagnostic_regressions_from_A_or_B: diagnosticRegressions, full_I2_complete: fullI2,
    controls_passed: controlsPass,
    passed: fresh.length === gate.fresh_denominator && diagnostic.length === gate.diagnostic_denominator
      && freshGains.length >= gate.minimum_complete_fresh_gains
      && freshRegressions.length <= gate.maximum_fresh_evidence_regressions
      && !diagnosticRegressions.length && fullI2 && controlsPass };
}

export function hydrateCombinationRun(raw, row) {
  const searchEvent = raw.native_journal.entries[row.search_event];
  const contextEvent = raw.native_journal.entries[row.context_event];
  const searchRequest = raw.native_journal.entries[row.search_event - 1];
  const contextRequest = raw.native_journal.entries[row.context_event - 1];
  assert.equal(searchEvent?.event, 'response');
  assert.equal(searchEvent.operation, 'search');
  assert.equal(searchEvent.response.status, 'ok');
  assert.equal(searchRequest?.event, 'request');
  assert.equal(searchRequest.request.operation, 'search');
  assert.equal(searchRequest.request.request_id, searchEvent.request_id);
  assert.equal(searchRequest.request.payload.query, row.query);
  assert.equal(contextEvent?.event, 'response');
  assert.equal(contextEvent?.operation, 'get-context');
  assert.equal(contextEvent.response.status, 'ok');
  assert.equal(contextRequest?.event, 'request');
  assert.equal(contextRequest.request.operation, 'get-context');
  assert.equal(contextRequest.request.request_id, contextEvent.request_id);
  assert.equal(contextEvent.response.request_id, contextEvent.request_id);
  assert.equal(searchEvent.response.request_id, row.query_id);
  assert.equal(searchEvent.request_id, row.query_id);
  assert.equal(contextRequest.request.payload.query_id, row.query_id);
  assert.equal(contextRequest.request.payload.expected_query, row.query);
  assert.deepEqual(contextRequest.request.payload.expected_record_ids, searchEvent.response.result.context_selected_ids);
  assert.equal(contextEvent.response.result.query_id, row.query_id);
  assert.equal(contextEvent.response.result.query, row.query);
  assert.deepEqual(contextEvent.response.result.chunks.map(chunk => chunk.id), searchEvent.response.result.context_selected_ids);
  return { ...row, observation: searchEvent.response.result, context: contextEvent.response.result };
}

export async function gradeCombinationCapture(raw, runtime) {
  const { fixture, expectedBytes, pack, importDocuments, core } = runtime;
  const expected = JSON.parse(expectedBytes); // Native capture must already be durable.
  const documents = sourceDocuments(pack, fixture.corpus.source_revision);
  const fullRecords = await importDocuments(pack.documents);
  const smallPaths = new Set(fixture.small_corpus.paths);
  const smallDocuments = pack.documents.filter(document => smallPaths.has(document.path));
  const smallRecords = await importDocuments(smallDocuments);
  const recordsBySize = { full: fullRecords, small: smallRecords };
  for (const size of ['full', 'small']) assert.deepEqual(summarize(recordsBySize[size].map(record => record.id).sort()), raw.loads[size].sorted_chunk_ids);
  const runs = raw.runs.map(row => {
    const run = hydrateCombinationRun(raw, row), records = recordsBySize[row.size];
    const testCase = fixture.cases.find(value => value.id === row.id);
    const options = combinationOptions(fixture, testCase, row.arm);
    const ids = records.filter(record => core.allowedByScope(record, options.include_scopes, options.exclude_scopes ?? [])
      && core.allowedByAuthority(record, options.authority_policy)).map(record => record.id).sort();
    assert.deepEqual(summarize(ids), run.observation.eligible_ids_summary, 'captured admission disagrees with frozen records');
    return { ...run, observation: { ...run.observation, eligible_ids: ids } };
  });
  const evaluation = [], rows = [];
  for (const size of ['full', 'small']) for (const arm of fixture.arms) {
    const armRuns = runs.filter(run => run.size === size && run.arm === arm);
    if (!armRuns.length) continue;
    const evidenceRuns = armRuns.filter(run => expected.cases.some(value => value.id === run.id));
    const ids = new Set(evidenceRuns.map(run => run.id));
    const expectedCases = expected.cases.filter(value => ids.has(value.id));
    const requiredPaths = new Set(expectedCases.flatMap(value => value.required_passages.map(passage => passage.path)));
    const selectedExpected = { ...expected, cases: expectedCases, sources: expected.sources.filter(source => requiredPaths.has(source.path)) };
    const queries = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
      cases: fixture.cases.filter(value => ids.has(value.id)).map(({ id, query }) => ({ id, query })) };
    // The subset is an admitted-view experiment within the same pinned source pack.
    const graded = evaluateRetrievalReach({ queries, expected: selectedExpected, cases: evidenceRuns,
      records: recordsBySize[size], corpus: { ...fixture.corpus, documents: pack.documents } });
    evaluation.push({ size, arm, evaluation: graded });
    for (const run of armRuns) {
      const testCase = fixture.cases.find(value => value.id === run.id);
      const citations = gradeLexicalCitations(run, documents, fixture.corpus.source_revision);
      const evidence = graded.results.find(result => result.id === run.id) ?? null;
      let control = null;
      if (run.id === 'S0') control = run.observation.eligible_ids.length === 0
        && run.observation.candidate_ids.length === 0 && run.context.chunks.length === 0;
      if (['U0', 'A0'].includes(run.id) && arm === 'E') control = run.context.chunks.length === 0
        && run.observation.candidate_ids.length === 0
        && run.route.decision.status === (run.id === 'U0' ? 'no_match' : 'ambiguous');
      rows.push({ size, arm, id: run.id, group: testCase.group,
        evidence_passed: evidence ? evidence.passed && citations.passed && !run.citation_errors.length : null,
        control_passed: control, citation_check: citations, passages: evidence?.passages ?? [],
        receipt_errors: evidence?.receipt_errors ?? [], bytes: run.bytes, timing: run.timing,
        candidate_ids: run.observation.candidate_ids, selected_ids: run.observation.context_selected_ids,
        selected_slots: run.context.chunks.length, estimated_tokens: run.context.estimated_tokens,
        route: run.route.decision });
    }
  }
  const full = rows.filter(row => row.size === 'full');
  const freshIds = fixture.cases.filter(value => value.group === 'fresh').map(value => value.id);
  const diagnosticIds = fixture.cases.filter(value => value.group === 'diagnostic').map(value => value.id);
  const result = (id, arm) => full.find(row => row.id === id && row.arm === arm);
  const totals = Object.fromEntries(fixture.arms.map(arm => [arm, {
    fresh_passes: freshIds.filter(id => result(id, arm).evidence_passed).length, fresh_cases: freshIds.length,
    diagnostic_passes: diagnosticIds.filter(id => result(id, arm).evidence_passed).length, diagnostic_cases: diagnosticIds.length,
    bodies_utf8: full.filter(row => row.arm === arm).reduce((sum, row) => sum + row.bytes.selected_bodies_utf8, 0),
    delivered_utf8: full.filter(row => row.arm === arm).reduce((sum, row) => sum + row.bytes.delivered_utf8, 0),
  }]));
  const qualification = qualificationFromRows(fixture, rows);
  const displacement = [];
  for (const testCase of fixture.cases) for (let i = 1; i < fixture.arms.length; i++) {
    const before = runs.find(run => run.size === 'full' && run.id === testCase.id && run.arm === fixture.arms[i - 1]);
    const after = runs.find(run => run.size === 'full' && run.id === testCase.id && run.arm === fixture.arms[i]);
    displacement.push({ id: testCase.id, from: before.arm, to: after.arm,
      ...lexicalDisplacement(before.observation, after.observation) });
  }
  const baselineParity = [];
  for (const path of ['retrieval-lexical-bm25.raw.json', 'retrieval-lexical-bm25-heldout.raw.json']) {
    const previous = JSON.parse(await readFile(resolve(ROOT, 'docs/dev/' + path)));
    for (const old of previous.runs) {
      const id = old.id === 'P1' ? 'I2' : old.id, arm = old.arm === 'overlap' ? 'A' : 'B';
      const current = runs.find(run => run.size === 'full' && run.id === id && run.arm === arm);
      if (!current) continue;
      assert.deepEqual(compactObservation(current.observation), old.observation, 'baseline observation drift ' + id + arm);
      assert.deepEqual(current.context.chunks, old.context.chunks, 'baseline delivered-text drift ' + id + arm);
      baselineParity.push({ prior: path, id, arm, passed: true });
    }
  }
  return { rows, evaluations: evaluation, totals, qualification, displacement, baseline_parity: baselineParity,
    no_solver: true, fresh_case_ids: freshIds, diagnostic_case_ids: diagnosticIds };
}

export async function runCombination(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json'), journalPath = resolve(output + '.partial.jsonl');
  for (const path of [rawPath, reportPath, journalPath]) assert.equal(await access(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false; throw error;
  }), false, 'refusing to overwrite retained combination output: ' + path);
  const runtime = await prepareCombinationRuntime();
  const { fixture, pack, worker, protocol, context } = runtime;
  const plan = combinationPlan(fixture), expectedSearches = plan.length;
  const journal = await createLexicalJournal(journalPath, { trial: 'combination-v1', inspection_ref: INSPECTION_REF,
    fixture_sha256: FIXTURE_SHA256, expected_sha256: EXPECTED_SHA256, expected_searches: expectedSearches });
  let sequence = 0, searches = 0, rawSaved = false, journalEvents = 1;
  const request = async (operation, payload) => {
    if (operation === 'search') assert.ok(++searches <= expectedSearches, 'unplanned native search');
    const message = { version: 1, request_id: 'combination-' + (++sequence), operation,
      ...(payload === undefined ? {} : { payload }) };
    const visible = operation === 'load-documents' ? { ...message, payload: {
      documents_omitted: { count: payload.documents.length, documents_sha256: sha256(JSON.stringify(payload.documents)) } } } : message;
    await journal.append({ event: 'request', request: visible });
    journalEvents += 1;
    const start = performance.now();
    let response;
    try { response = await worker.handleRequest(protocol.validateRequest(message)); }
    catch (error) { await journal.append({ event: 'request_error', request_id: message.request_id,
      operation, message: error.message }); throw error; }
    const elapsed = performance.now() - start;
    let captured = response;
    if (response.status === 'ok' && operation === 'search') captured = { ...response, result: compactObservation(response.result) };
    if (response.status === 'ok' && operation === 'load-documents') captured = { ...response, result: {
      documents: response.result.documents, records: response.result.records, source_utf8_bytes: response.result.source_utf8_bytes,
      sorted_chunk_ids: summarize(response.result.chunks.map(chunk => chunk.id).sort()) } };
    const responseEvent = journalEvents;
    await journal.append({ event: 'response', request_id: message.request_id, operation, elapsed_ms: elapsed,
      complete_response_sha256: sha256(JSON.stringify(response)), response: captured });
    journalEvents += 1;
    assert.equal(response.status, 'ok', JSON.stringify(response));
    return { request: message, response, elapsed_ms: elapsed, response_event: responseEvent };
  };
  const loads = {}, runs = [];
  const documents = sourceDocuments(pack, fixture.corpus.source_revision), byPath = new Map(documents.map(doc => [doc.path, doc]));
  try {
    const initialized = await request('initialize');
    try {
      for (const size of ['full', 'small']) {
        const paths = size === 'small' ? new Set(fixture.small_corpus.paths) : null;
        const source = paths ? pack.documents.filter(document => paths.has(document.path)) : pack.documents;
        if (size === 'small') {
          assert.equal(source.length, 64);
          assert.equal(sha256(JSON.stringify(source.map(document => document.path).sort())), fixture.small_corpus.paths_sha256);
        }
        const loaded = await request('load-documents', { documents: source });
        loads[size] = { documents: loaded.response.result.documents, records: loaded.response.result.records,
          source_utf8_bytes: loaded.response.result.source_utf8_bytes, elapsed_ms: loaded.elapsed_ms,
          sorted_chunk_ids: summarize(loaded.response.result.chunks.map(chunk => chunk.id).sort()) };
        const cases = size === 'full' ? fixture.cases : fixture.small_corpus.case_ids.map(id => fixture.cases.find(value => value.id === id));
        for (const testCase of cases) {
          const arms = size === 'full' ? fixture.arm_order_by_case[testCase.id] : fixture.small_corpus.arm_order_by_case[testCase.id];
          for (const arm of arms) {
            const hooks = installCombinationArm(fixture, testCase, arm);
            let searched;
            try { searched = await request('search', { query: testCase.query, options: combinationOptions(fixture, testCase, arm) }); }
            finally { clearCombinationHooks(); }
            const delivered = await request('get-context', { query_id: searched.request.request_id,
              expected_query: testCase.query, expected_record_ids: searched.response.result.context_selected_ids });
            context.assertContextMatches(delivered.response.result, searched.request.request_id, testCase.query, searched.response.result);
            const citations = [], citationErrors = [];
            for (const chunk of delivered.response.result.chunks) {
              try { citations.push(citeLexicalChunk(chunk, byPath.get(chunk.path), fixture.corpus.source_revision)); }
              catch (error) { citationErrors.push({ id: chunk.id, message: error.message }); }
            }
            const packet = context.formatContextPacket(delivered.response.result), frame = 'Citations: ' + JSON.stringify(citations) + '\n';
            const lexical = hooks.lexical.snapshot(searched.response.result.candidate_ids);
            runs.push({ id: testCase.id, size, arm, query: testCase.query, query_id: searched.request.request_id,
              search_event: searched.response_event, context_event: delivered.response_event,
              lexical, route: hooks.route.snapshot(), citations, citation_errors: citationErrors,
              delivery_sha256: sha256(packet + '\n\n' + frame),
              bytes: { selected_bodies_utf8: delivered.response.result.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
                context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(frame),
                delivered_utf8: Buffer.byteLength(packet + '\n\n' + frame),
                get_context_json_utf8: Buffer.byteLength(JSON.stringify(delivered.response)) },
              timing: { search_ms: searched.elapsed_ms, stats_setup_ms: lexical.setup_ms,
                search_minus_stats_ms: searched.elapsed_ms - lexical.setup_ms, get_context_ms: delivered.elapsed_ms } });
          }
          console.log('Captured ' + size + ' ' + testCase.id + '; searches=' + searches + '/' + expectedSearches);
        }
      }
    } finally { clearCombinationHooks(); await request('dispose'); }
    assert.equal(searches, expectedSearches);
    assert.deepEqual(runs.map(({ size, id, arm }) => ({ size, id, arm })), plan, 'native order differs from frozen plan');
    const snapshot = journal.snapshot();
    assert.deepEqual(snapshot.counts.search, { attempted: searches, responded: searches, succeeded: searches });
    assert.deepEqual(snapshot.counts['get-context'], { attempted: searches, responded: searches, succeeded: searches });
    assert.equal(sha256(await readFile(journalPath)), snapshot.sha256);
    const raw = { trial: 'combination-v1', inspection_ref: INSPECTION_REF,
      fixture_sha256: FIXTURE_SHA256, expected_sha256: EXPECTED_SHA256,
      lane: 'fresh-worker-implementation-under-node-with-opt-in-lab-hooks',
      proof: runtime.proof, rule: fixture.rule, corpus: fixture.corpus, options: fixture.options,
      arm_settings: fixture.arm_settings, native_journal: snapshot, runs, loads,
      searches, get_context_calls: searches, initialization: initialized.response.result.contracts,
      cold_named_input_bytes: { inputs: runtime.fixtureBytes.length, evaluator: runtime.expectedBytes.length,
        corpus_pack: runtime.packBytes.length },
      browser_transport: 'not_run', answer_model: 'not_run', tokens: 'estimates_only',
      note: 'Captured before grading. Full get-context responses retain exact selected text; lab packet/citations are reconstructible. Only eligible ID arrays and load detail are summarized. Raw search-response hashes cannot be independently reconstructed from summaries alone.' };
    await runtime.verifyUnchanged();
    const rawBytes = Buffer.from(JSON.stringify(raw) + '\n');
    await mkdir(dirname(rawPath), { recursive: true });
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    assert.deepEqual(await readFile(rawPath), rawBytes);
    rawSaved = true; journal.seal(); await rm(journalPath);
    console.log('Captured before grading: ' + rawPath + ' SHA256=' + sha256(rawBytes));
    const result = await gradeCombinationCapture(raw, runtime);
    const report = { inspection_ref: INSPECTION_REF, fixture_sha256: FIXTURE_SHA256, expected_sha256: EXPECTED_SHA256,
      raw_sha256: sha256(rawBytes), raw_bytes: rawBytes.length, ...result, loads, proof: runtime.proof,
      searches, get_context_calls: searches, journal: { events: snapshot.event_count, bytes: snapshot.utf8_bytes,
        sha256: snapshot.sha256, counts: snapshot.counts },
      limits: ['Fresh six cases are separate from thirteen reused diagnostic cases.',
        'Small vault is an evidence-enriched 64-document subset; full corpus is one Three.js vault, not arbitrary databases.',
        'No model answers, measured model tokens, live browser, shared-repo change or production rollout.',
        'Single instrumented pairs; setup/search and delivered bodies/framing are separate.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    await runtime.verifyUnchanged();
    console.log(JSON.stringify({ totals: report.totals, qualification: report.qualification }));
    return report;
  } catch (error) {
    if (!rawSaved) { await journal.append({ event: 'failure', message: error.message }); journal.seal(); }
    throw error;
  } finally { await runtime.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-combination-run.mjs --output <new-prefix>; all queries and rules are frozen');
    await runCombination(process.argv[3]);
  } catch (error) { console.error(error.stack ?? String(error)); process.exitCode = 1; }
}
