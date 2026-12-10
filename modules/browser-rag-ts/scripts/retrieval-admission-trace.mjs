import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { bindPassageSource } from './retrieval-candidate-menu.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
const REF = '74e5c8e78615494c880176b49a039c7f9924a7e5';
const TARGET = 'cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c';
const CAPTURE_SHA = 'c815371db704b9b2f70c122a4bbf0bb1cf9a4464e6808deaf5195b4b27cf57fb';
const summary = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });

/** Refuse to interpret an admission trace unless the actual replay matches the Worker receipt. */
export function requireAdmissionParity(response, capture, retrievalObservation) {
  const full = retrievalObservation(response);
  const { eligible_ids, ...compact } = full;
  compact.eligible_ids_summary = summary(eligible_ids);
  assert.deepEqual(compact, capture.search.response.result, 'candidate/order/score observation differs from retained Worker');
  const chunks = response.results.map(({ record }) => ({ id: record.id, source_id: record.source_id,
    path: record.path, heading: String(record.metadata.heading ?? ''), text: record.text }));
  assert.deepEqual(chunks, capture.get_context.response.result.chunks, 'selected chunks differ from retained Worker');
  assert.equal(sha256(JSON.stringify({ ...capture.search.response, result: full })),
    capture.search.complete_response_sha256, 'complete Worker response hash differs');
  return { candidate_order: true, selected_order: true, selected_text: true, complete_observation: true,
    candidate_ids: [...response.candidate_ids], selected_ids: response.results.map(result => result.record.id),
    selected_chunks_sha256: sha256(JSON.stringify(chunks)),
    complete_worker_response_sha256: capture.search.complete_response_sha256,
    eligible_ids_summary: compact.eligible_ids_summary, context_tokens_estimate: response.context_tokens };
}

/** Reconstruct only the frozen in-memory fixture; no persistent index or changed records. */
export async function tracePropertyAdmission() {
  const captureBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-loadingmanager-query.raw.json'));
  assert.equal(sha256(captureBytes), CAPTURE_SHA);
  const capture = JSON.parse(captureBytes);
  const { query, options } = capture.search.request.payload;
  assert.equal(query, 'What is the default LoadingManager.onProgress value?');
  assert.deepEqual(options, { mode: 'keyword_only', include_scopes: ['browser:local'], top_k: 8,
    max_context_tokens: 1800, semantic_enabled: false, expand: true });
  const returned = capture.get_context.response.result.chunks.find(chunk => chunk.path === 'api/LoadingManager.md');
  assert.equal(returned.heading, '.addHandler( regex : string, loader : Loader ) : LoadingManager');
  const watched = new Set([TARGET, returned.id]);
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), capture.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, capture.corpus.identity_sha256);
  assert.equal(pack.documents.length, capture.corpus.document_count);
  const comparisonBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  const manifest = comparison.implementation_files[capture.implementation_manifest_sha256];
  assert.equal(sha256(JSON.stringify(manifest)), capture.implementation_manifest_sha256);
  const sources = manifest.filter(file => file.path.startsWith('modules/browser-rag-ts/src/core/')
    || file.path.startsWith('modules/browser-rag-ts/src/reports/')
    || file.path === 'modules/browser-rag-ts/src/application/documentReferences.ts');
  const verifySources = async () => {
    for (const source of sources) assert.equal(sha256(await readFile(resolve(ROOT, source.path))), source.sha256,
      'pinned implementation changed: ' + source.path);
  };
  await verifySources();
  const compiler = await packageBinaryInfo('typescript', 'lib/typescript.js');
  assert.equal(compiler.version, '5.9.3');
  const require = createRequire(import.meta.url), ts = require(compiler.path);
  const config = JSON.parse(await readFile(resolve(MODULE_ROOT, 'tsconfig.json')));
  const converted = ts.convertCompilerOptionsFromJson(config.compilerOptions, MODULE_ROOT);
  assert.deepEqual(converted.errors, []);
  const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-admission-'));
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"commonjs"}\n');
    const program = ts.createProgram(sources.map(file => resolve(ROOT, file.path)), {
      ...converted.options, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE_ROOT, 'src'), outDir: temporary });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => ROOT, getNewLine: () => '\n' }));
    assert.equal(emitted.emitSkipped, false);
    const load = path => require(resolve(temporary, path));
    const scoring = load('core/retrieval/scoring.js');
    const selection = load('core/retrieval/selection.js');
    const references = load('core/retrieval/references.js');
    const real = { canonical: scoring.canonicalQueryText, references: references.referenceSignals,
      pool: selection.candidatePool, select: selection.selectResults, order: selection.deterministicOrder };
    let normalizedQuery, expansion, pooling, selectionCall;
    const calls = { search: 0, reference_signals: 0, candidate_pool: 0, selection: 0 };
    scoring.canonicalQueryText = value => {
      const result = real.canonical(value);
      normalizedQuery ??= result;
      return result;
    };
    references.referenceSignals = (ordered, records, maximum, allowed) => {
      calls.reference_signals++;
      const lookups = Object.fromEntries([...watched].map(id => [id, 0]));
      const observedRecords = new Proxy(records, { get(target, key) {
        if (key === 'get') return id => { if (watched.has(id)) lookups[id]++; return target.get(id); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
      const signals = real.references(ordered, observedRecords, maximum, allowed);
      expansion = { ordered: [...ordered], maximum, lookups, signals };
      return signals;
    };
    selection.candidatePool = (input, limits) => {
      calls.candidate_pool++;
      const values = [...input], result = real.pool(values, limits);
      pooling = { input: values, limits, result };
      return result;
    };
    selection.selectResults = (...args) => {
      calls.selection++;
      const result = real.select(...args);
      selectionCall = { args, result };
      return result;
    };
    const { indexDocument } = load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = load('application/documentReferences.js');
    const { RagEngine } = load('core/retrieval/engine.js');
    const { retrievalObservation } = load('reports/observations.js');
    const imported = [];
    for (const document of pack.documents) imported.push(...(await indexDocument(document.content, {
      format: document.format, path: document.path, pocket: 'browser', scopes: ['browser:local'],
      authority: 'workspace_record', priority: 0 })).records);
    const records = resolveDocumentReferences(imported);
    assert.deepEqual(summary(records.map(record => record.id).sort()), capture.load.sorted_chunk_ids);
    const engine = new RagEngine(records);
    calls.search++;
    const response = await engine.searchAsync(query, options, async () => {});
    const parity = requireAdmissionParity(response, capture, retrievalObservation);
    assert.deepEqual(calls, { search: 1, reference_signals: 1, candidate_pool: 1, selection: 1 });
    assert.deepEqual(pooling.result.values.map(result => result.record.id), response.candidate_ids);
    assert.deepEqual(selectionCall.args[0].map(result => result.record.id), response.candidate_ids);
    console.error('Parity verified before interpretation: 48 candidate IDs, eight selected chunks, complete Worker response hash.');

    // Interpret only after exact Worker receipt parity has succeeded.
    const queryTerms = [...selectionCall.args[1]];
    assert.deepEqual(queryTerms, scoring.tokens(normalizedQuery));
    const before = expansion.ordered;
    const durable = real.order(pooling.input.filter(result => !result.record.is_memory));
    const memory = real.order(pooling.input.filter(result => result.record.is_memory));
    const sourceByPath = new Map(pack.documents.map(document => [document.path, document]));
    const parts = result => Object.fromEntries(['exact', 'semantic', 'keyword', 'scope', 'provenance', 'authority',
      'priority', 'aspect_coverage', 'cross_reference'].map(name => [name + '_micro', result[name + '_micro']]));
    const orderKey = result => [-result.score_micro, -result.scope_priority, result.record.source_name,
      result.record.text, result.record.source_id, result.record.id];
    const rank = (values, id) => values.findIndex(result => result.record.id === id) + 1 || null;
    const detail = id => {
      const initial = before.find(result => result.record.id === id);
      const pooledInput = pooling.input.find(result => result.record.id === id);
      assert.ok(initial, 'tracked record was not eligible');
      const record = initial.record;
      const actualTerms = [...selectionCall.args[2].get(id)];
      assert.deepEqual(actualTerms, scoring.tokens(real.canonical(record.text)));
      const matching = value => queryTerms.filter(term => scoring.tokens(real.canonical(value)).includes(term));
      const firstNewline = record.text.indexOf('\n');
      const headingLine = firstNewline < 0 ? record.text : record.text.slice(0, firstNewline);
      const body = firstNewline < 0 ? '' : record.text.slice(firstNewline + 1);
      const source = sourceByPath.get(record.path);
      const sourceBinding = bindPassageSource(record, { path: record.path, bytes: Buffer.from(source.content),
        revision: capture.corpus.source_revision, sha256: sha256(source.content) });
      const incoming = before.filter(anchor => anchor.record.references.includes(id));
      return { id, path: record.path, source_id: record.source_id, source_name: record.source_name,
        heading: String(record.metadata.heading ?? ''), text: record.text, source: sourceBinding,
        normalized_text: real.canonical(record.text), actual_record_terms: actualTerms,
        matched_query_terms: queryTerms.filter(term => actualTerms.includes(term)),
        missing_query_terms: queryTerms.filter(term => !actualTerms.includes(term)),
        fields: { text_heading: { scored: true, matches: matching(headingLine) },
          text_body: { scored: true, matches: matching(body) },
          path: { scored: false, matches: matching(record.path) },
          source_name: { scored: false, matches: matching(record.source_name) },
          metadata_heading: { scored: false, matches: matching(String(record.metadata.heading ?? '')) } },
        before_expansion: { score_micro: initial.score_micro, components: parts(initial),
          has_retrieval_signal: initial.has_retrieval_signal, eligible_rank: rank(before, id), rank_key: orderKey(initial) },
        expansion: { actual_target_lookups: expansion.lookups[id] ?? null,
          incoming_eligible_anchor_count: incoming.length,
          incoming_signal_positive_anchor_count: incoming.filter(anchor => anchor.has_retrieval_signal).length,
          signal_received: expansion.signals.has(id), anchor_id: expansion.signals.get(id) ?? null },
        before_candidate_cap: pooledInput ? { score_micro: pooledInput.score_micro, components: parts(pooledInput),
          has_retrieval_signal: pooledInput.has_retrieval_signal, durable_rank: rank(durable, id), rank_key: orderKey(pooledInput) } : null,
        candidate_position: rank(pooling.result.values, id), selected_position: rank(response.results, id) };
    };
    const cutoff = durable[pooling.limits.durable_candidate_limit - 1];
    const excluded = durable[pooling.limits.durable_candidate_limit];
    const target = detail(TARGET), addHandler = detail(returned.id);
    assert.equal(target.before_expansion.has_retrieval_signal, true);
    assert.ok(target.before_candidate_cap, 'target failed the signal gate before the candidate cap');
    assert.ok(target.before_candidate_cap.durable_rank > pooling.limits.durable_candidate_limit);
    assert.equal(target.candidate_position, null);
    await verifySources();
    return { inspection_ref: REF, lane: 'real-core-admission-replay-matched-to-retained-worker',
      runtime: { node: process.version, typescript: compiler.version }, typecheck: 'passed',
      capture_sha256: CAPTURE_SHA, corpus: capture.corpus,
      implementation_manifest_sha256: capture.implementation_manifest_sha256,
      compiled_source_files: sources.length, request: capture.search.request, calls, parity,
      normalization: { normalized_query: normalizedQuery, actual_query_terms: queryTerms,
        stop_words: [], lexical_input: 'record.text only; metadata is not concatenated' },
      counts: { eligible: response.eligible_ids.length, signal_positive_before_cap: pooling.input.length,
        durable_before_cap: durable.length, memory_before_cap: memory.length, candidates: response.candidate_ids.length,
        selected: response.results.length },
      scoring_profile: engine.profile, limits: engine.limits,
      expansion: { maximum: expansion.maximum, emitted_unique_targets: expansion.signals.size,
        target_looked_up: target.expansion.actual_target_lookups > 0, target_signal_received: target.expansion.signal_received,
        lookup_definition: 'records.get(targetId) during the real referenceSignals call; the cap check precedes lookup' },
      target, add_handler: addHandler,
      cutoff: { limit: pooling.limits.durable_candidate_limit, last_retained: detail(cutoff.record.id),
        first_excluded: detail(excluded.record.id), truncated: pooling.result.truncated },
      first_exclusion: { stage: 'durable_candidate_cap', function: 'candidatePool',
        decision: 'deterministicOrder(durable).slice(0, 48)', target_rank: target.before_candidate_cap.durable_rank,
        limit: pooling.limits.durable_candidate_limit },
      unchanged: { frozen_records: true, ranking: true, options: true, production_source: true },
      persistent_index: 'not_created', fresh_worker: 'not_run', chooser: 'not_run', answer_model: 'not_run',
      limits_of_proof: ['Core replay matched the retained Worker observation and selected text; no new Worker request.',
        'Only the two requested records and the two sides of the candidate cutoff are described.',
        'No alternative query, metadata injection, ranker change or candidate-limit change was tested.'] };
  } finally {
    for (const path of Object.keys(require.cache)) if (path.startsWith(temporary + '/') || path.startsWith(temporary + '\\')) delete require.cache[path];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.equal(process.argv.length, 2, 'this frozen admission replay accepts no query/options overrides');
    console.log(JSON.stringify(await tracePropertyAdmission()));
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
