import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { evaluateRetrievalReach, sha256 } from './retrieval-reach-evaluator.mjs';
import { readRecordedCase } from './retrieval-readback.mjs';
import { HOP_HOOK, HOP_LIMITS, createHopSession, citeChunk, gradeHopEvidence } from './retrieval-one-hop.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
export const HOP_FIXTURE_SHA256 = 'bec532d541517e4e71c048a2a6b99e7f84fd06a8df2cd061ac26a732f4218751';
export const HOP_WRAPPER = `export * from './references.original.js';
import { referenceSignals as original } from './references.original.js';
export function referenceSignals(...args) {
  const hook = globalThis[Symbol.for(${JSON.stringify(HOP_HOOK)})];
  return hook ? hook.referenceSignals(...args, original) : original(...args);
}
`;
const summarize = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function compactObservation(observation) {
  const { eligible_ids, ...rest } = observation;
  return { ...rest, eligible_ids_summary: summarize(eligible_ids) };
}

function displacement(before, after) {
  const differences = field => ({ removed: before[field].filter(id => !after[field].includes(id)),
    added: after[field].filter(id => !before[field].includes(id)) });
  return { candidates: differences('candidate_ids'), selected: differences('context_selected_ids') };
}

export async function runOneHop(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json');
  for (const path of [rawPath, reportPath]) {
    const exists = await access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite retained one-hop output: ' + path);
  }
  const fixtureBytes = await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-one-hop.json'));
  assert.equal(sha256(fixtureBytes), HOP_FIXTURE_SHA256, 'pre-run controls changed');
  const fixture = JSON.parse(fixtureBytes), arms = fixture.rule.arms;
  assert.deepEqual(arms, ['no_expansion', 'current_expansion', 'precise_one_hop']);
  assert.deepEqual(fixture.rule.shared, { mode: 'keyword_only', top_k: 8, max_context_tokens: 1800,
    semantic_enabled: false, durable_candidate_limit: 48 });
  assert.deepEqual([fixture.rule.precise.depth, fixture.rule.precise.max_signal_positive_anchors,
    fixture.rule.precise.max_link_attempts, fixture.rule.precise.max_targets],
  [HOP_LIMITS.depth, HOP_LIMITS.anchors, HOP_LIMITS.attempts, HOP_LIMITS.targets]);
  const frozenBytes = await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-reach-queries.json'));
  const frozen = JSON.parse(frozenBytes);
  assert.equal(fixture.known_positive.query, frozen.cases.find(testCase => testCase.id === 'I2').query);
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), frozen.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, frozen.corpus.identity_sha256);
  assert.equal(pack.documents.length, frozen.corpus.document_count);
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  const manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const pinnedRead = async path => {
    const file = manifest.find(entry => entry.path === path);
    assert.ok(file, 'source absent from pinned implementation: ' + path);
    const bytes = await readFile(resolve(ROOT, path));
    assert.equal(sha256(bytes), file.sha256, 'pinned implementation changed: ' + path);
  };
  for (const file of ['retrieval-reach-queries.json', 'retrieval-reach-expected.json']) {
    await pinnedRead('modules/browser-rag-ts/tests/fixtures/' + file);
  }
  const priorPaths = ['scripts/retrieval-qualified-lookup.mjs', 'scripts/retrieval-qualified-lookup-run.mjs',
    'tests/artifact/retrieval-qualified-lookup.test.mjs', 'tests/fixtures/retrieval-qualified-lookup.json'];
  const previousExperiment = await Promise.all(priorPaths.map(async path => ({ path, sha256: sha256(await readFile(resolve(MODULE_ROOT, path))) })));
  const priorCapture = await readFile(resolve(ROOT, 'docs/dev/retrieval-qualified-lookup.raw.json'));
  assert.equal(sha256(priorCapture), '40d554375aa1d29fb3a36f300b7dde6f9f090c7eb29b10b1dbad96ff7a388e67');
  for (const file of JSON.parse(priorCapture).lab_files) assert.equal(previousExperiment.find(item => item.path === file.path).sha256, file.sha256);
  assert.equal(previousExperiment.find(file => file.path.endsWith('test.mjs')).sha256, '9ece90de34ce5c9b42703dbc8b7ff7955a2e3a02d6c05b5bc14c91360008f899');
  assert.equal(previousExperiment.find(file => file.path.endsWith('.json')).sha256, 'ef650b711206ff538ffcb4866178b1bad783bd2aed72eb9068318a1b738863dd');
  const labFiles = await Promise.all(['scripts/retrieval-one-hop.mjs', 'scripts/retrieval-one-hop-run.mjs']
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
  const temporary = await mkdtemp(resolve(MODULE_ROOT, '.artifacts/one-hop-'));
  assert.equal(globalThis[Symbol.for(HOP_HOOK)], undefined);
  assert.equal(globalThis[Symbol.for('alpha.lab.qualifiedLookup')], undefined);
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"module"}\n');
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
    const referencePath = resolve(temporary, 'core/retrieval/references.js');
    await rename(referencePath, resolve(temporary, 'core/retrieval/references.original.js'));
    await writeFile(referencePath, HOP_WRAPPER, { flag: 'wx' });
    const load = path => import(pathToFileURL(resolve(temporary, path)));
    const { handleRequest } = await load('worker/rag.worker.js');
    const { validateRequest } = await load('worker/protocol.js');
    const { assertContextMatches, formatContextPacket } = await load('application/contextPacket.js');
    const { indexDocument } = await load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = await load('application/documentReferences.js');
    const { RagEngine } = await load('core/retrieval/engine.js');
    const { DEFAULT_LIMITS } = await load('core/shared/types.js');
    const { retrievalObservation } = await load('reports/observations.js');
    const { allowedByScope, allowedByAuthority } = await load('core/retrieval/scopes.js');
    assert.equal(DEFAULT_LIMITS.durable_candidate_limit, 48);
    assert.equal(DEFAULT_LIMITS.max_reference_expansion, 4);
    const importDocuments = async documents => {
      const records = [];
      for (const document of documents) records.push(...(await indexDocument(document.content, {
        format: document.format, path: document.path, pocket: 'browser', scopes: document.scopes ?? ['browser:local'],
        authority: document.authority ?? 'workspace_record', priority: 0 })).records);
      return resolveDocumentReferences(records);
    };
    const labRecords = await importDocuments(fixture.documents), labEngine = new RagEngine(labRecords);
    const originalDocuments = pack.documents.map(document => ({ ...document, origin: { kind: 'unchanged_repository_file',
      revision: frozen.corpus.source_revision, path: 'corpora/threejs-docs/vault/' + document.path, sha256: sha256(document.content) } }));
    const options = (scope, arm) => ({ mode: 'keyword_only', include_scopes: scope, top_k: 8,
      max_context_tokens: 1800, semantic_enabled: false, expand: arm !== 'no_expansion' });
    let sequence = 0, workerSearches = 0, coreSearches = 0;
    const operations = [], native = [], captured = [];
    const request = async (operation, payload) => {
      if (operation === 'search') assert.ok(++workerSearches <= arms.length);
      const message = { version: 1, request_id: 'onehop-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const response = await handleRequest(validateRequest(message));
      operations.push(operation);
      assert.equal(response.status, 'ok', JSON.stringify(response));
      return { request: message, response };
    };
    const retain = (id, arm, lane, query, queryId, observation, context, hook, documents, exchange) => {
      assert.deepEqual(context.chunks.map(chunk => chunk.id), observation.context_selected_ids);
      const citations = context.chunks.map(chunk => citeChunk(chunk, documents.find(document => document.path === chunk.path),
        HOP_FIXTURE_SHA256, fixture.inspection_ref));
      const packet = formatContextPacket(context), citationFrame = 'Citations: ' + JSON.stringify(citations) + '\n';
      const delivered = packet + '\n\n' + citationFrame;
      const trace = hook.snapshot();
      const run = { id, arm, lane, query, query_id: queryId, observation, context, citations, trace };
      native.push(run);
      captured.push({ ...run, observation: compactObservation(observation), ...exchange,
        context_packet: packet, citation_frame: citationFrame, delivered_text: delivered,
        bytes: { selected_bodies_utf8: context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
          context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(citationFrame),
          delivered_utf8: Buffer.byteLength(delivered) } });
    };
    let loaded, disposed;
    try {
      await request('initialize');
      loaded = await request('load-documents', { documents: pack.documents });
      for (const arm of arms) {
        const input = fixture.known_positive, hook = createHopSession(arm);
        globalThis[Symbol.for(HOP_HOOK)] = hook;
        const search = await request('search', { query: input.query, options: options(input.include_scopes, arm) });
        delete globalThis[Symbol.for(HOP_HOOK)];
        const context = await request('get-context', { query_id: search.request.request_id, expected_query: input.query,
          expected_record_ids: search.response.result.context_selected_ids });
        assertContextMatches(context.response.result, search.request.request_id, input.query, search.response.result);
        retain('I2', arm, 'worker-implementation-under-node', input.query, search.request.request_id,
          search.response.result, context.response.result, hook, originalDocuments,
          { search_request: search.request, search_response_sha256: sha256(JSON.stringify(search.response)), get_context: context });
      }
    } finally {
      delete globalThis[Symbol.for(HOP_HOOK)];
      disposed = await request('dispose');
    }
    for (const testCase of fixture.cases) for (const arm of arms) {
      assert.ok(++coreSearches <= fixture.cases.length * arms.length);
      const queryId = 'onehop-core-' + coreSearches, hook = createHopSession(arm);
      globalThis[Symbol.for(HOP_HOOK)] = hook;
      let response;
      try { response = await labEngine.searchAsync(testCase.query, options(testCase.include_scopes, arm), async () => {}); }
      finally { delete globalThis[Symbol.for(HOP_HOOK)]; }
      const observation = retrievalObservation(response), context = { query: testCase.query, query_id: queryId,
        estimated_tokens: response.context_tokens, chunks: response.results.map(({ record }) => ({ id: record.id,
          source_id: record.source_id, path: record.path, heading: String(record.metadata.heading ?? ''), text: record.text })) };
      retain(testCase.id, arm, 'real-core-under-node-selected-context-projection', testCase.query, queryId,
        observation, context, hook, fixture.documents,
        { core_request: { query: testCase.query, options: options(testCase.include_scopes, arm) } });
    }
    assert.equal(workerSearches, 3);
    assert.equal(coreSearches, 24);
    const capture = { inspection_ref: fixture.inspection_ref, fixture_sha256: HOP_FIXTURE_SHA256,
      rule: fixture.rule, lanes: { I2: 'fresh-worker-implementation-under-node',
        supplemental: 'fresh-real-core-under-node; Worker loader has no per-document scope input' },
      runtime: { node: process.version, platform: process.platform, typescript: compiler.version },
      implementation_manifest_sha256: manifestId, compiled_source_files: sources.length, typecheck: 'passed',
      lab_files: labFiles, emitted_wrapper_sha256: sha256(HOP_WRAPPER), previous_experiment_files: previousExperiment,
      corpus: { threejs: frozen.corpus, lab: { documents_sha256: sha256(JSON.stringify(fixture.documents)),
        document_count: fixture.documents.length, record_count: labRecords.length } },
      worker_operations: operations, worker_searches: workerSearches, core_searches: coreSearches,
      worker_load: { documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes,
        sorted_chunk_ids: summarize(loaded.response.result.chunks.map(chunk => chunk.id).sort()) },
      cold_named_input_bytes: { lab_fixture: fixtureBytes.length, threejs_pack: packBytes.length,
        retained_comparison_and_manifest: comparisonBytes.length, original_query_fixture: frozenBytes.length },
      runs: captured, worker_disposed: disposed.response.result.disposed,
      browser_transport: 'not_run', answer_model: 'not_run', persistent_index: 'not_created',
      note: 'Captured before grading. Eligible lists are summarized by count/hash. Citation frames are lab output bound to selected chunks and frozen sources. Current target-map lookups are in-memory record accesses, not source fetches.' };
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(capture) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    console.log('Captured before grading: ' + rawPath + ' sha256=' + sha256(rawBytes));

    // All 27 observations are durable. No further retrieval or changes to the inputs.
    const originalRecords = await importDocuments(pack.documents);
    assert.deepEqual(summarize(originalRecords.map(record => record.id).sort()), capture.worker_load.sorted_chunk_ids);
    const originalExpected = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-reach-expected.json')));
    const i2Expected = originalExpected.cases.find(testCase => testCase.id === 'I2');
    const i2Paths = new Set(i2Expected.required_passages.map(passage => passage.path));
    const i2Evaluation = {};
    for (const arm of arms) {
      const run = native.find(value => value.id === 'I2' && value.arm === arm);
      i2Evaluation[arm] = evaluateRetrievalReach({
        queries: { ...frozen, cases: frozen.cases.filter(testCase => testCase.id === 'I2') },
        expected: { ...originalExpected, sources: originalExpected.sources.filter(source => i2Paths.has(source.path)), cases: [i2Expected] },
        records: originalRecords, corpus: { ...frozen.corpus, documents: pack.documents }, cases: [run] });
    }
    for (const [arm, expanded] of [['no_expansion', false], ['current_expansion', true]]) {
      const actual = captured.find(run => run.id === 'I2' && run.arm === arm), retained = readRecordedCase(comparison, 'I2', { expand: expanded });
      assert.deepEqual(actual.observation, retained.observation, 'known I2 complete observation differs');
      assert.deepEqual(actual.context.chunks, retained.context.chunks, 'known I2 selected text differs');
    }
    const results = [];
    for (const id of ['I2', ...fixture.cases.map(testCase => testCase.id)]) {
      const testCase = id === 'I2' ? fixture.known_positive : fixture.cases.find(value => value.id === id);
      const records = id === 'I2' ? originalRecords : labRecords, documents = id === 'I2' ? originalDocuments : fixture.documents;
      const pair = native.filter(run => run.id === id), baseline = pair[0];
      const required = id === 'I2' ? i2Expected.required_passages : testCase.required_passages ?? [];
      const rows = pair.map(run => {
        const raw = captured.find(value => value.id === id && value.arm === run.arm);
        const capturedRequest = id === 'I2' ? raw.search_request.payload : raw.core_request;
        assert.deepEqual(capturedRequest, { query: testCase.query, options: options(testCase.include_scopes, run.arm) },
          'captured query, scope or options differ from the frozen case');
        const eligible = records.filter(record => allowedByScope(record, testCase.include_scopes, []) && allowedByAuthority(record, 'all'))
          .map(record => record.id).sort();
        assert.deepEqual(run.observation.eligible_ids, eligible, 'actual eligibility differs from gates');
        const evidence = gradeHopEvidence({ run, records, documents, requirements: required,
          fixtureSha: HOP_FIXTURE_SHA256, inspectionRef: fixture.inspection_ref });
        const anchorIds = testCase.anchor_path ? records.filter(record => record.path === testCase.anchor_path).map(record => record.id) : [];
        let control = null, popularity = null;
        const targetPath = testCase.forbidden_target_path ?? testCase.rejected_target_path;
        if (targetPath) {
          const targetIds = records.filter(record => record.path === targetPath).map(record => record.id);
          const targetSelected = run.observation.context_selected_ids.filter(recordId => targetIds.includes(recordId));
          const targetSignals = run.trace.signals.filter(signal => targetIds.includes(signal.target_id));
          const statuses = (run.trace.attempts ?? []).filter(attempt => anchorIds.includes(attempt.anchor_id)).map(attempt => attempt.status);
          const requiredStatus = testCase.gate === 'deny_target' ? 'not_eligible_or_missing_document'
            : testCase.gate === 'reject_missing_heading' ? 'missing_heading' : 'ambiguous_heading';
          const denied = testCase.gate !== 'deny_target' || targetIds.every(recordId => !run.observation.eligible_ids.includes(recordId)
            && !run.observation.candidate_ids.includes(recordId));
          control = { gate: testCase.gate, anchor_selected: anchorIds.some(recordId => run.observation.context_selected_ids.includes(recordId)),
            target_selected_ids: targetSelected, target_signals: targetSignals, precise_statuses: statuses,
            context_gate_passed: denied && targetSelected.length === 0,
            resolution_gate_passed: run.arm === 'no_expansion' ? null : targetSignals.length === 0
              && (run.arm !== 'precise_one_hop' || statuses.includes(requiredStatus)) };
          control.passed = evidence.receipt_errors.length === 0 && control.anchor_selected
            && control.context_gate_passed && control.resolution_gate_passed !== false;
        } else if (testCase.gate === 'no_link_parity') {
          control = { gate: testCase.gate, complete_observation_parity: equal(run.observation, baseline.observation),
            selected_text_parity: equal(run.context.chunks, baseline.context.chunks), target_signals: run.trace.signals.length };
          control.passed = evidence.receipt_errors.length === 0 && control.complete_observation_parity
            && control.selected_text_parity && control.target_signals === 0;
        }
        if (testCase.distractor_path) {
          const hubIds = records.filter(record => record.path === testCase.distractor_path).map(record => record.id);
          const incoming = records.filter(record => eligible.includes(record.id) && record.references.some(target => hubIds.includes(target)));
          popularity = { target_ids: hubIds, incoming_eligible_record_count: incoming.length,
            candidate: run.observation.candidate_ids.some(recordId => hubIds.includes(recordId)),
            selected: run.observation.context_selected_ids.some(recordId => hubIds.includes(recordId)),
            signalled: run.trace.signals.some(signal => hubIds.includes(signal.target_id)) };
          popularity.passed = evidence.receipt_errors.length === 0 && incoming.length === 12
            && !popularity.candidate && !popularity.selected && !popularity.signalled;
        }
        return { arm: run.arm, lane: run.lane, evidence: required.length ? evidence : null,
          receipt_errors: evidence.receipt_errors, control, high_backlink_distractor: popularity,
          candidate_count: run.observation.candidate_ids.length, selected_count: run.context.chunks.length,
          context_tokens_estimate: run.context.estimated_tokens, bytes: raw.bytes,
          expansion: { calls: run.trace.calls, anchors_examined: run.trace.anchor_ids.length,
            accepted_targets: run.trace.signals.length, explicit_link_attempts: run.trace.attempts?.length ?? null,
            current_target_map_lookups: run.trace.target_map_lookups?.length ?? null },
          displacement_from_no_expansion: displacement(baseline.observation, run.observation) };
      });
      results.push({ id, query: testCase.query, scope: testCase.include_scopes,
        syntax: id === 'I2' ? 'markdown' : testCase.syntax, arms: rows });
    }
    for (const path of sources) await pinnedRead(path);
    for (const file of [...labFiles, ...previousExperiment]) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256);
    assert.equal(sha256(await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-one-hop.json'))), HOP_FIXTURE_SHA256);
    assert.deepEqual(await readFile(rawPath), rawBytes, 'capture changed during grading');
    const report = { inspection_ref: fixture.inspection_ref, fixture_sha256: HOP_FIXTURE_SHA256,
      raw_capture_sha256: sha256(rawBytes), raw_capture_bytes: rawBytes.length, capture_before_grading: true,
      production_sources_stable: true, exact_symbol_experiment_unchanged: true,
      known_I2_no_expansion_and_current_observation_and_text_parity: true,
      searches: { worker: workerSearches, core: coreSearches }, original_I2_evaluations: i2Evaluation, results,
      limits: ['Three.js pack and exact-symbol experiment unchanged; supplemental sources are a distinct frozen lab corpus.',
        'Only I2 uses the Worker implementation; per-document-scope supplemental cases use the real core under Node.',
        'Precise expansion scans at most 48 original positive-signal anchors and 48 explicit links, accepting at most four one-hop targets.',
        'The high-backlink control tests degree alone: backlink notes have no query signal. It does not test many relevant competing links.',
        'The held-out storage note has one populated section after import; it tests linked reach/caveat preservation, not choosing between populated sections. Missing/duplicate-heading controls test rejection separately.',
        'Citation framing and producer input bytes are separate. In-memory record access is not an external source fetch.',
        'No browser transport, answer model, measured model tokens, persistent index, ranker change or consumer rollout.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    return report;
  } finally {
    delete globalThis[Symbol.for(HOP_HOOK)];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-one-hop-run.mjs --output <new-output-prefix>; rule/cases/options are frozen');
    const report = await runOneHop(process.argv[3]);
    console.log(JSON.stringify({ searches: report.searches, results: report.results.map(result => ({ id: result.id,
      arms: result.arms.map(arm => ({ arm: arm.arm, evidence: arm.evidence?.passed ?? null,
        control: arm.control?.passed ?? null, high_backlink: arm.high_backlink_distractor?.passed ?? null })) })) }));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
