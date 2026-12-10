import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { evaluateRetrievalReach, sha256 } from './retrieval-reach-evaluator.mjs';
import { bindPassageSource } from './retrieval-candidate-menu.mjs';
import { createQualifiedLookup, LAB_HOOK } from './retrieval-qualified-lookup.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
export const FIXTURE_SHA256 = 'ef650b711206ff538ffcb4866178b1bad783bd2aed72eb9068318a1b738863dd';
const summarize = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });
const stage = status => ({ selected_context: 'selected', candidate_not_selected: 'candidate_only',
  eligible_not_candidate: 'eligible_only' })[status] ?? status;

/** Only temporary compiled modules get wrappers. No production file or Worker request changes. */
export const EMITTED_WRAPPERS = Object.freeze({
  'core/retrieval/references.js': `export * from './references.original.js';
import { referenceSignals as original } from './references.original.js';
export function referenceSignals(...args) {
  globalThis[Symbol.for(${JSON.stringify(LAB_HOOK)})]?.observeEligible(args[0], args[3]);
  return original(...args);
}
`,
  'core/retrieval/selection.js': `export * from './selection.original.js';
import { candidatePool as original } from './selection.original.js';
export function candidatePool(results, limits) {
  const hook = globalThis[Symbol.for(${JSON.stringify(LAB_HOOK)})];
  return hook ? hook.candidatePool(results, limits, original) : original(results, limits);
}
`,
});

export async function runQualifiedLookup(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json');
  for (const path of [rawPath, reportPath]) {
    const exists = await access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite a retained lookup capture: ' + path);
  }
  const fixtureBytes = await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-qualified-lookup.json'));
  assert.equal(sha256(fixtureBytes), FIXTURE_SHA256, 'pre-run rule or controls changed');
  const fixture = JSON.parse(fixtureBytes);
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), fixture.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256);
  assert.equal(pack.documents.length, fixture.corpus.document_count);
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  const manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const pinnedRead = async path => {
    const file = manifest.find(entry => entry.path === path);
    assert.ok(file, 'source absent from implementation identity: ' + path);
    const bytes = await readFile(resolve(ROOT, path));
    assert.equal(sha256(bytes), file.sha256, 'pinned implementation changed: ' + path);
    return bytes;
  };
  for (const file of ['retrieval-reach-queries.json', 'retrieval-reach-expected.json']) {
    await pinnedRead('modules/browser-rag-ts/tests/fixtures/' + file);
  }
  const labPaths = ['scripts/retrieval-qualified-lookup.mjs', 'scripts/retrieval-qualified-lookup-run.mjs'];
  const labFiles = await Promise.all(labPaths.map(async path => ({ path, sha256: sha256(await readFile(resolve(MODULE_ROOT, path))) })));
  const compiler = await packageBinaryInfo('typescript', 'lib/typescript.js');
  assert.equal(compiler.version, '5.9.3');
  const ts = createRequire(import.meta.url)(compiler.path);
  const vendor = await readFile(resolve(MODULE_ROOT, 'vendor/ours-forcegraph-tsl-0.3.0-alpha.1.tgz'));
  assert.equal(sha256(vendor), 'ff8fdd7167bf30dc0ab392c8054564bc83eb255c0f260b5a0a362f4b8fb9ebb8');
  const config = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tsconfig.json')));
  const testConfig = JSON.parse(await readFile(resolve(MODULE_ROOT, 'scripts/tsconfig.test.json')));
  const converted = ts.convertCompilerOptionsFromJson({ ...config.compilerOptions, ...testConfig.compilerOptions }, MODULE_ROOT);
  assert.deepEqual(converted.errors, []);
  const artifacts = resolve(MODULE_ROOT, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const temporary = await mkdtemp(resolve(artifacts, 'qualified-lookup-'));
  assert.equal(globalThis[Symbol.for(LAB_HOOK)], undefined, 'another lab session owns the hook');
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"module"}\n');
    const program = ts.createProgram(['src/worker/rag.worker.ts', 'src/application/contextPacket.ts', 'src/core/runtime-globals.d.ts']
      .map(path => resolve(MODULE_ROOT, path)), { ...converted.options,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE_ROOT, 'src'), outDir: temporary });
    const sources = program.getSourceFiles().map(file => relative(ROOT, file.fileName).replaceAll('\\', '/'))
      .filter(path => path.startsWith('modules/browser-rag-ts/src/')).sort();
    for (const path of sources) await pinnedRead(path);
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => ROOT, getNewLine: () => '\n' }));
    assert.equal(emitted.emitSkipped, false);
    for (const [path, contents] of Object.entries(EMITTED_WRAPPERS)) {
      await rename(resolve(temporary, path), resolve(temporary, path.replace(/\.js$/u, '.original.js')));
      await writeFile(resolve(temporary, path), contents, { flag: 'wx' });
    }
    const load = path => import(pathToFileURL(resolve(temporary, path)));
    const { handleRequest } = await load('worker/rag.worker.js');
    const { validateRequest } = await load('worker/protocol.js');
    const { assertContextMatches, formatContextPacket } = await load('application/contextPacket.js');
    let sequence = 0, searches = 0;
    const operations = [], runs = [], native = [];
    const request = async (operation, payload) => {
      if (operation === 'search') assert.ok(++searches <= fixture.cases.length * 2, 'unplanned search');
      const message = { version: 1, request_id: 'qualified-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const response = await handleRequest(validateRequest(message));
      operations.push(operation);
      assert.equal(response.status, 'ok', JSON.stringify(response));
      return { request: message, response };
    };
    let initialized, loaded, disposed;
    try {
      initialized = await request('initialize');
      loaded = await request('load-documents', { documents: pack.documents });
      for (const testCase of fixture.cases) for (const arm of ['baseline', 'qualified_lookup']) {
        const options = { ...fixture.options, include_scopes: testCase.include_scopes };
        const hook = createQualifiedLookup(testCase.query, arm === 'qualified_lookup');
        globalThis[Symbol.for(LAB_HOOK)] = hook;
        const search = await request('search', { query: testCase.query, options });
        delete globalThis[Symbol.for(LAB_HOOK)];
        const delivered = await request('get-context', { query_id: search.request.request_id,
          expected_query: testCase.query, expected_record_ids: search.response.result.context_selected_ids });
        assertContextMatches(delivered.response.result, search.request.request_id, testCase.query, search.response.result);
        const { eligible_ids, ...compact } = search.response.result;
        const packet = formatContextPacket(delivered.response.result);
        runs.push({ id: testCase.id, arm, lookup: hook.snapshot(),
          search: { request: search.request, response: { ...search.response,
            result: { ...compact, eligible_ids_summary: summarize(eligible_ids) } },
            complete_response_sha256: sha256(JSON.stringify(search.response)) },
          get_context: delivered, context_packet: packet,
          bytes: { selected_bodies_utf8: delivered.response.result.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
            context_packet_utf8: Buffer.byteLength(packet), get_context_response_json_utf8: Buffer.byteLength(JSON.stringify(delivered.response)) } });
        native.push({ id: testCase.id, arm, query: testCase.query, query_id: search.request.request_id,
          observation: search.response.result, context: delivered.response.result });
      }
    } finally {
      delete globalThis[Symbol.for(LAB_HOOK)];
      disposed = await request('dispose');
    }
    assert.equal(searches, fixture.cases.length * 2);
    const capture = { inspection_ref: fixture.inspection_ref, lane: 'fresh-worker-under-node-with-opt-in-lab-emission-wrapper',
      runtime: { node: process.version, platform: process.platform, typescript: compiler.version },
      fixture_sha256: FIXTURE_SHA256, implementation_manifest_sha256: manifestId, lab_files: labFiles,
      emitted_wrappers_sha256: Object.fromEntries(Object.entries(EMITTED_WRAPPERS).map(([path, text]) => [path, sha256(text)])),
      compiled_source_files: sources.length, typecheck: 'passed', corpus: fixture.corpus,
      operations, search_calls: searches, corpus_loads: 1, initialize_contracts: initialized.response.result.contracts,
      load: { documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes,
        sorted_chunk_ids: summarize(loaded.response.result.chunks.map(chunk => chunk.id).sort()) },
      cold_fixture_reads: { rule_and_controls: fixtureBytes.length, corpus_pack: packBytes.length,
        implementation_manifest_receipt: comparisonBytes.length },
      runs, disposed: disposed.response.result.disposed, browser_transport: 'not_run', answer_model: 'not_run',
      capture_note: 'All ten requests, candidate orders, selected text and lab decisions captured before grading. Only eligible IDs are summarized; production scoring, selection, expansion and contracts are unchanged.' };
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(capture) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    console.log('Captured before grading: ' + rawPath + ' sha256=' + sha256(rawBytes));

    // No more searches. Reconstruct records only for independent receipt/source verification.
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
        && allowedByAuthority(record, 'all')).map(record => record.id).sort();
      assert.deepEqual(eligible, run.observation.eligible_ids);
    }
    const positives = fixture.cases.filter(testCase => testCase.required_passage);
    const queries = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
      cases: positives.map(({ id, query }) => ({ id, query })) };
    const expected = { schema: 'rag-method-retrieval-reach-expected-v1', corpus: fixture.corpus,
      sources: positives.map(({ required_passage: passage }) => ({ path: passage.path, content_sha256: passage.source_content_sha256 })),
      cases: positives.map(({ id, query, required_passage: passage }) => ({ id, query, required_passages: [passage] })) };
    const evaluations = Object.fromEntries(['baseline', 'qualified_lookup'].map(arm => [arm, evaluateRetrievalReach({
      queries, expected, records, corpus: { ...fixture.corpus, documents: pack.documents },
      cases: native.filter(run => run.arm === arm && positives.some(testCase => testCase.id === run.id)) })]));
    for (const evaluation of Object.values(evaluations)) for (const result of evaluation.results) assert.deepEqual(result.receipt_errors, []);
    const retainedBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-loadingmanager-query.raw.json'));
    assert.equal(sha256(retainedBytes), 'c815371db704b9b2f70c122a4bbf0bb1cf9a4464e6808deaf5195b4b27cf57fb');
    const retained = JSON.parse(retainedBytes), baseline = runs.find(run => run.id === 'property' && run.arm === 'baseline');
    assert.deepEqual(baseline.search.response.result, retained.search.response.result, 'baseline Worker observation changed');
    assert.deepEqual(baseline.get_context.response.result.chunks, retained.get_context.response.result.chunks,
      'baseline Worker selected text changed');
    const results = fixture.cases.map(testCase => {
      const pair = runs.filter(run => run.id === testCase.id), [before, after] = pair;
      const beforeObservation = before.search.response.result, afterObservation = after.search.response.result;
      let source = null, control_passed = null;
      if (testCase.required_passage) {
        const passage = evaluations.qualified_lookup.results.find(result => result.id === testCase.id).passages[0];
        assert.equal(passage.indexed_record_ids.length, 1);
        const record = records.find(value => value.id === passage.indexed_record_ids[0]);
        const document = pack.documents.find(value => value.path === record.path);
        source = { record_id: record.id, text: record.text, ...bindPassageSource(record, { path: record.path,
          bytes: Buffer.from(document.content), revision: fixture.corpus.source_revision, sha256: sha256(document.content) }) };
      } else if (testCase.id === 'wrong-scope') {
        control_passed = pair.every(run => run.lookup.eligible_count === 0 && run.search.response.result.candidate_ids.length === 0
          && run.get_context.response.result.chunks.length === 0);
      } else {
        assert.deepEqual(afterObservation, beforeObservation, 'unqualified observation changed');
        assert.deepEqual(after.get_context.response.result.chunks, before.get_context.response.result.chunks,
          'unqualified selected text changed');
        control_passed = true;
      }
      return { id: testCase.id, query: testCase.query, include_scopes: testCase.include_scopes, source, control_passed,
        arms: pair.map(run => {
          const graded = evaluations[run.arm].results.find(result => result.id === testCase.id);
          return { arm: run.arm, decision: run.lookup.decision, stage: graded ? stage(graded.passages[0].status)
            : testCase.id === 'wrong-scope' ? 'checked_no_eligible_evidence' : 'unchanged',
          evidence_passed: graded?.passed ?? null, candidate_count: run.search.response.result.candidate_ids.length,
          selected_count: run.get_context.response.result.chunks.length, estimated_tokens: run.get_context.response.result.estimated_tokens,
          bytes: run.bytes };
        }),
        displacement: { removed_candidate_ids: beforeObservation.candidate_ids.filter(id => !afterObservation.candidate_ids.includes(id)),
          added_candidate_ids: afterObservation.candidate_ids.filter(id => !beforeObservation.candidate_ids.includes(id)),
          removed_selected_ids: beforeObservation.context_selected_ids.filter(id => !afterObservation.context_selected_ids.includes(id)),
          added_selected_ids: afterObservation.context_selected_ids.filter(id => !beforeObservation.context_selected_ids.includes(id)) } };
    });
    for (const path of sources) await pinnedRead(path);
    for (const file of labFiles) assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256);
    assert.deepEqual(await readFile(rawPath), rawBytes, 'capture changed during grading');
    const report = { inspection_ref: fixture.inspection_ref, lane: capture.lane, fixture_sha256: FIXTURE_SHA256,
      raw_capture_sha256: sha256(rawBytes), raw_capture_bytes: rawBytes.length, capture_before_grading: true,
      source_stable: true, baseline_retained_observation_parity: true, baseline_retained_selected_text_parity: true,
      retained_baseline_sha256: sha256(retainedBytes), search_calls: searches, corpus_loads: 1,
      evaluations, results, limits: ['Lookup-only pool for a unique qualified symbol; broad pool displacement is explicit.',
        'Actual Worker implementation under Node, using temporary emitted lab wrappers; browser transport untested.',
        'Token estimates are not measured model tokens. No answer model, persistent index, metadata store or production API change.',
        'The post-eligibility hook requires expansion on. Ambiguity and access-edge controls are synthetic unit checks, not corpus mutations.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    return report;
  } finally {
    delete globalThis[Symbol.for(LAB_HOOK)];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-qualified-lookup-run.mjs --output <new-output-prefix>; rule/query/options are frozen');
    const result = await runQualifiedLookup(process.argv[3]);
    console.log(JSON.stringify({ search_calls: result.search_calls,
      evaluations: Object.fromEntries(Object.entries(result.evaluations).map(([arm, value]) => [arm, value.summary])),
      controls: result.results.filter(value => value.control_passed !== null).map(({ id, control_passed }) => ({ id, control_passed })) }));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
