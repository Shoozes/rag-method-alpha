import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { evaluateRetrievalReach, sha256 } from './retrieval-reach-evaluator.mjs';
import { bindPassageSource } from './retrieval-candidate-menu.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
const REF = 'eeb86aa0daddc6de19f9819c5df58a1b6565ad6d';
export const PROPERTY_QUERY = 'What is the default LoadingManager.onProgress value?';
export const PROPERTY_OPTIONS = Object.freeze({ mode: 'keyword_only', include_scopes: ['browser:local'],
  top_k: 8, max_context_tokens: 1800, semantic_enabled: false, expand: true });
const summary = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });

/** One fresh Worker search. Persist the ungraded capture before building the requirement. */
export async function runPropertyQuery(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json');
  for (const path of [rawPath, reportPath]) {
    const exists = await access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite a retained query capture: ' + path);
  }
  const frozen = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tests/fixtures/retrieval-reach-queries.json')));
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), frozen.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, frozen.corpus.identity_sha256);
  assert.equal(pack.documents.length, frozen.corpus.document_count);
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  // Reuse only the existing implementation identity, never an old query/pool/context.
  const manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const pinnedRead = async path => {
    const file = manifest.find(entry => entry.path === path);
    assert.ok(file, 'source is absent from the existing implementation identity: ' + path);
    const bytes = await readFile(resolve(ROOT, path));
    assert.equal(sha256(bytes), file.sha256, 'pinned implementation changed: ' + path);
    return bytes;
  };
  await pinnedRead('modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json');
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
  const temporary = await mkdtemp(resolve(artifacts, 'property-query-'));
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
    const load = path => import(pathToFileURL(resolve(temporary, path)));
    const { handleRequest } = await load('worker/rag.worker.js');
    const { validateRequest } = await load('worker/protocol.js');
    const { assertContextMatches, formatContextPacket } = await load('application/contextPacket.js');
    let sequence = 0, searches = 0;
    const operations = [];
    const request = async (operation, payload) => {
      if (operation === 'search') assert.equal(++searches, 1, 'a second search is forbidden');
      const message = { version: 1, request_id: 'property-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const response = await handleRequest(validateRequest(message));
      operations.push(operation);
      assert.equal(response.status, 'ok', JSON.stringify(response));
      return { request: message, response };
    };
    let initialized, loaded, searched, delivered, disposed;
    try {
      initialized = await request('initialize');
      loaded = await request('load-documents', { documents: pack.documents });
      assert.equal(loaded.response.result.documents, pack.documents.length);
      searched = await request('search', { query: PROPERTY_QUERY, options: PROPERTY_OPTIONS });
      delivered = await request('get-context', { query_id: searched.request.request_id,
        expected_query: PROPERTY_QUERY, expected_record_ids: searched.response.result.context_selected_ids });
      assertContextMatches(delivered.response.result, searched.request.request_id, PROPERTY_QUERY, searched.response.result);
    } finally { disposed = await request('dispose'); }
    assert.equal(searches, 1);
    const { eligible_ids, ...observation } = searched.response.result;
    const context = delivered.response.result;
    const packet = formatContextPacket(context);
    const capture = { inspection_ref: REF, lane: 'fresh-alpha-worker-implementation-under-node',
      runtime: { node: process.version, platform: process.platform, typescript: compiler.version },
      implementation_manifest_sha256: manifestId, compiled_source_files: sources.length,
      typecheck: 'passed', corpus: frozen.corpus, operations, search_calls: searches,
      initialize_contracts: initialized.response.result.contracts,
      load: { documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes,
        sorted_chunk_ids: summary(loaded.response.result.chunks.map(chunk => chunk.id).sort()) },
      search: { request: searched.request, response: { ...searched.response,
        result: { ...observation, eligible_ids_summary: summary(eligible_ids) } },
        complete_response_sha256: sha256(JSON.stringify(searched.response)) },
      get_context: delivered, context_packet: packet, disposed: disposed.response.result.disposed,
      bytes: { selected_bodies_utf8: context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
        context_packet_utf8: Buffer.byteLength(packet), get_context_response_json_utf8: Buffer.byteLength(JSON.stringify(delivered.response)) },
      capture_note: 'Only eligible_ids are summarized by count/hash. Requests, candidate IDs, selected IDs and delivered text are exact.',
      browser_transport: 'not_run', core_parity_search: 'not_run', answer_model: 'not_run' };
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(capture) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    console.log('Captured before grading: ' + rawPath + ' sha256=' + sha256(rawBytes));

    // The Worker is disposed and the capture is durable before evaluator-only import/requirements.
    const { indexDocument } = await load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = await load('application/documentReferences.js');
    const indexed = [];
    for (const document of pack.documents) indexed.push(...(await indexDocument(document.content, {
      format: document.format, path: document.path, pocket: 'browser', scopes: ['browser:local'],
      authority: 'workspace_record', priority: 0 })).records);
    const records = resolveDocumentReferences(indexed);
    assert.deepEqual(summary(records.map(record => record.id).sort()), capture.load.sorted_chunk_ids);
    const { allowedByScope, allowedByAuthority } = await load('core/retrieval/scopes.js');
    const eligible = records.filter(record => allowedByScope(record, PROPERTY_OPTIONS.include_scopes, [])
      && allowedByAuthority(record, 'all')).map(record => record.id).sort();
    assert.deepEqual(summary(eligible), capture.search.response.result.eligible_ids_summary);
    const path = 'api/LoadingManager.md', source = pack.documents.find(document => document.path === path);
    assert.equal(sha256(source.content), '0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6');
    const text = source.content.split('\n').slice(51, 56).join('\n');
    assert.equal(sha256(text), 'fd07ff0776299c20b36913fc5893d992ca923e676f918e0a9ea5003cc1042940');
    const id = 'loadingmanager-property-explicit', query = PROPERTY_QUERY;
    const queries = { ...frozen, cases: [{ id, query }] };
    const expected = { schema: 'rag-method-retrieval-reach-expected-v1', corpus: frozen.corpus,
      sources: [{ path, content_sha256: sha256(source.content) }], cases: [{ id, query, required_passages: [
        { id: 'loadingmanager-onprogress-default', path, start_line: 52, end_line: 56, text, text_sha256: sha256(text) }] }] };
    const evaluation = evaluateRetrievalReach({ queries, expected, records,
      corpus: { ...frozen.corpus, documents: pack.documents }, cases: [{ id, query,
        query_id: searched.request.request_id, observation: searched.response.result, context }] });
    assert.deepEqual(evaluation.results[0].receipt_errors, []);
    const passage = evaluation.results[0].passages[0];
    const record = records.find(item => item.id === passage.indexed_record_ids[0]);
    const sourceBinding = record ? bindPassageSource(record, { path, bytes: Buffer.from(source.content),
      revision: frozen.corpus.source_revision, sha256: sha256(source.content) }) : null;
    for (const path of sources) await pinnedRead(path);
    assert.deepEqual(await readFile(rawPath), rawBytes, 'capture changed during grading');
    const result = { inspection_ref: REF, lane: capture.lane, query, options: PROPERTY_OPTIONS,
      raw_capture_sha256: sha256(rawBytes), raw_capture_bytes: rawBytes.length,
      capture_before_grading: true, source_stable: true, evaluation,
      source: { ...sourceBinding, text, passage_utf8_bytes: Buffer.byteLength(text) },
      stage: passage.status === 'selected_context' ? 'selected' : passage.status === 'candidate_not_selected'
        ? 'candidate_only' : passage.status === 'eligible_not_candidate' ? 'eligible_only' : passage.status,
      candidate_count: observation.candidate_ids.length, selected_count: observation.context_selected_ids.length,
      target_candidate_position: observation.candidate_ids.indexOf(record?.id) + 1 || null,
      target_selected_position: observation.context_selected_ids.indexOf(record?.id) + 1 || null,
      bytes: capture.bytes, estimated_tokens: context.estimated_tokens, search_calls: searches,
      limits: ['Worker implementation under Node; browser transport not run.',
        'One fresh search; no core parity search, retry, follow-up, or answer model.',
        'Token count is the existing scalar estimate, not a tokenizer measurement.'] };
    await writeFile(reportPath, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    return result;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-property-query.mjs --output <new-output-prefix>; query/scope/options are fixed');
    const result = await runPropertyQuery(process.argv[3]);
    console.log(JSON.stringify({ stage: result.stage, ...result.evaluation.summary, search_calls: result.search_calls,
      candidate_count: result.candidate_count, selected_count: result.selected_count, source: result.source.source_url }));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
