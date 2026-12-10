import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { sha256, evaluateRetrievalReach } from './retrieval-reach-evaluator.mjs';
import { readRecordedCase } from './retrieval-readback.mjs';

const REPO_ROOT = resolve(MODULE_ROOT, '../..');
const SOURCE_PREFIX = 'modules/browser-rag-ts/src/';
const COMPARISON_SHA = '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14';
export const I1_TARGET = 'e30d3fc8d69f5cc6dd3f30b4c64a60d4dbbe17e8908036502b0df63a0a56a78f';
const require = createRequire(import.meta.url);

/** Diagnostics from captured inputs and real selector prefixes, not a second selector. */
export function explainSelection(args, selection, targetId, core) {
  const [pool, queryTerms, knownTerms, topK, budget, limits, profile] = args;
  assert.ok(pool.some((item) => item.record.id === targetId), 'target absent from captured candidates');
  assert.ok(selection.selected.length <= topK, 'selection exceeds requested slots');
  const terms = (item) => knownTerms.get(item.record.id) ?? new Set(core.tokens(item.record.text));
  const compareKey = (a, b) => a[0] - b[0] || a[1] - b[1]
    || core.compareUnicodeScalars(a[2], b[2]) || core.compareUnicodeScalars(a[3], b[3]);
  const rounds = [];
  for (let round = 0; round < selection.selected.length; round += 1) {
    const prefix = core.selectResults(pool, queryTerms, knownTerms, round + 1, budget, limits, profile);
    assert.deepEqual(prefix.selected, selection.selected.slice(0, round + 1), 'real selector prefix mismatch');
    const before = selection.selected.slice(0, round);
    const chosen = new Set(before.map((item) => item.record.id));
    const remaining = pool.filter((item) => !chosen.has(item.record.id));
    const sourceCounts = new Map();
    const covered = new Set();
    let used = 0;
    for (const item of before) {
      sourceCounts.set(item.record.source_id, (sourceCounts.get(item.record.source_id) ?? 0) + 1);
      used += core.estimatedContextTokens(item);
      for (const term of terms(item)) if (queryTerms.has(term)) covered.add(term);
    }
    const hasNewSource = remaining.some((item) => (sourceCounts.get(item.record.source_id) ?? 0) === 0
      && used + core.estimatedContextTokens(item) <= budget);
    const inspect = (item) => {
      const sourceCount = sourceCounts.get(item.record.source_id) ?? 0;
      const estimated = core.estimatedContextTokens(item);
      const skip = sourceCount >= limits.max_per_source ? 'max_per_source'
        : hasNewSource && sourceCount > 0 ? 'prefer_new_source'
        : used + estimated > budget ? 'estimated_context_budget' : null;
      const aspect = skip === null ? core.aspectCoverageScore(queryTerms, terms(item), covered) : null;
      const rank = skip === null ? Math.min(1_000_000,
        item.score_micro + Math.floor(aspect * profile.aspect_coverage_weight / 1_000_000)) : null;
      return { id: item.record.id, path: item.record.path, source_id: item.record.source_id,
        source_count_before: sourceCount, max_per_source: limits.max_per_source,
        estimated_tokens: estimated, estimated_total_if_selected: used + estimated,
        fits: used + estimated <= budget, skip_reason: skip,
        base_score_micro: item.score_micro, aspect_coverage_micro: aspect, rank_score_micro: rank,
        rank_key: skip === null ? [-rank, -item.score_micro, item.record.source_id, item.record.id] : null };
    };
    const inspected = remaining.map(inspect);
    const target = inspected.find((item) => item.id === targetId);
    assert.ok(target, 'target was selected before the diagnostic round');
    const winner = inspected.find((item) => item.id === selection.selected[round].record.id);
    assert.ok(winner && winner.skip_reason === null, 'real winner fails derived gates');
    const admitted = inspected.filter((item) => item.skip_reason === null);
    assert.ok(admitted.every((item) => compareKey(winner.rank_key, item.rank_key) <= 0),
      'derived rank keys disagree with the real winner');
    const decisive = target.skip_reason ?? ['rank_score', 'base_score', 'source_id', 'record_id']
      .find((_, index) => winner.rank_key[index] !== target.rank_key[index]) ?? 'selected';
    rounds.push({ round: round + 1, used_tokens_before: used, has_new_source_that_fits: hasNewSource,
      covered_query_terms: [...covered].sort(), admissible_candidates: admitted.length,
      target_rank_among_admissible: target.skip_reason === null
        ? 1 + admitted.filter((item) => compareKey(item.rank_key, target.rank_key) < 0).length : null,
      decisive_field: decisive, target, winner });
  }
  return rounds;
}

function assertParity(response, captured, observationOf) {
  const { eligible_ids, ...actual } = observationOf(response);
  actual.eligible_ids_summary = { count: eligible_ids.length, sha256_of_compact_json: sha256(JSON.stringify(eligible_ids)) };
  assert.deepEqual(actual, captured.observation, 'core observation differs from retained Worker receipt');
  assert.deepEqual(response.results.map(({ record }) => ({ id: record.id, source_id: record.source_id,
    path: record.path, heading: String(record.metadata.heading ?? ''), text: record.text })),
  captured.context.chunks, 'selected context text/order differs from retained receipt');
}

export async function replaySelection() {
  const comparisonBytes = await readFile(resolve(REPO_ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(comparisonBytes), COMPARISON_SHA, 'retained comparison bytes changed');
  const comparison = JSON.parse(comparisonBytes);
  const run = comparison.runs.find((item) => item.id === 'after-k8');
  const manifest = comparison.implementation_files[run.implementation_source_sha256];
  assert.equal(sha256(JSON.stringify(manifest)), run.implementation_source_sha256, 'implementation manifest changed');
  const pinnedRead = async (path) => {
    const expected = manifest.find((item) => item.path === path);
    assert.ok(expected, 'source not bound by retained implementation: ' + path);
    const bytes = await readFile(resolve(REPO_ROOT, path));
    assert.equal(sha256(bytes), expected.sha256, 'pinned source bytes changed: ' + path);
    return bytes;
  };
  const queries = JSON.parse(await pinnedRead('modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json'));
  const packBytes = await readFile(resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), queries.corpus.pack_sha256, 'frozen pack changed');
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, queries.corpus.identity_sha256);
  assert.equal(pack.documents.length, queries.corpus.document_count);
  const compiler = await packageBinaryInfo('typescript', 'bin/tsc');
  assert.equal(compiler.version, '5.9.3', 'use the locked TypeScript compiler');
  const ts = require(resolve(dirname(compiler.path), '../lib/typescript.js'));
  assert.equal(ts.version, compiler.version);
  const sources = manifest.filter((item) => item.path.startsWith(SOURCE_PREFIX + 'core/')
    || item.path === SOURCE_PREFIX + 'application/documentReferences.ts'
    || item.path.startsWith(SOURCE_PREFIX + 'reports/'));
  for (const source of sources) await pinnedRead(source.path);
  const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-selection-replay-'));
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"commonjs"}\n');
    // Compile the real pinned modules without changing their algorithms or adding hooks to their source.
    const config = ts.readConfigFile(resolve(MODULE_ROOT, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined);
    const converted = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, MODULE_ROOT);
    assert.deepEqual(converted.errors, []);
    const program = ts.createProgram(sources.map((item) => resolve(REPO_ROOT, item.path)), {
      ...converted.options, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE_ROOT, 'src'), outDir: temporary,
    });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (path) => path, getCurrentDirectory: () => REPO_ROOT, getNewLine: () => '\n',
    }));
    assert.equal(emitted.emitSkipped, false);
    const load = (path) => require(resolve(temporary, path));
    const selector = load('core/retrieval/selection.js');
    const realSelect = selector.selectResults;
    let calls = [];
    selector.selectResults = (...args) => {
      const selection = realSelect(...args);
      calls.push({ args, selection });
      return selection;
    };
    const core = { ...selector, ...load('core/retrieval/scoring.js'),
      ...load('core/shared/unicode.js'), selectResults: realSelect };
    const { indexDocument } = load('core/indexing/indexDocument.js');
    const { resolveDocumentReferences } = load('application/documentReferences.js');
    const { RagEngine } = load('core/retrieval/engine.js');
    const { retrievalObservation } = load('reports/observations.js');
    const indexed = [];
    for (const document of pack.documents) {
      indexed.push(...(await indexDocument(document.content, { format: document.format, path: document.path,
        pocket: 'browser', scopes: ['browser:local'], authority: 'workspace_record', priority: 0 })).records);
    }
    const records = resolveDocumentReferences(indexed);
    assert.equal(records.length, 10967);
    const engine = new RagEngine(records);
    const cases = [];
    const evaluatorCases = [];
    let trace;
    for (const queryCase of queries.cases) {
      const captured = readRecordedCase(comparison, queryCase.id);
      assert.equal(captured.row.query, queryCase.query);
      assert.deepEqual(captured.row.options, { mode: 'keyword_only', include_scopes: ['browser:local'],
        top_k: 8, max_context_tokens: 1800, semantic_enabled: false, expand: true });
      calls = [];
      const response = engine.search(queryCase.query, captured.row.options);
      assert.equal(calls.length, 1, 'the real engine must call the captured selector exactly once');
      assertParity(response, captured, retrievalObservation);
      assert.deepEqual(calls[0].args[0].map((item) => item.record.id), response.candidate_ids);
      const selected = response.results.map(({ record }) => ({ id: record.id, source_id: record.source_id,
        path: record.path, heading: String(record.metadata.heading ?? ''), text: record.text }));
      evaluatorCases.push({ id: queryCase.id, query: queryCase.query, options: captured.row.options,
        observation: retrievalObservation(response), context: { ...captured.context, chunks: selected } });
      cases.push({ id: queryCase.id, query: queryCase.query, selected_order_parity: true,
        observation_and_text_parity: true, selected_ids: response.results.map((item) => item.record.id),
        context_tokens_estimate: response.context_tokens });
      if (queryCase.id === 'I1') {
        const { args, selection } = calls[0];
        const target = args[0].find((item) => item.record.id === I1_TARGET);
        assert.ok(target, 'required manager record never reached selection input');
        const document = pack.documents.find((item) => item.path === 'api/Loader.md');
        assert.equal(target.record.path, document.path);
        assert.equal(target.record.text, document.content.split('\n').slice(22, 27).join('\n'));
        trace = { target_id: I1_TARGET, target_source_url:
          'https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27',
          candidate_pool_position: args[0].findIndex((item) => item.record.id === I1_TARGET) + 1,
          candidate_count: args[0].length, query_terms: [...args[1]], options: captured.row.options,
          target_base_score_micro: target.score_micro, target_cross_reference_micro: target.cross_reference_micro,
          target_context_token_estimate: core.estimatedContextTokens(target),
          rounds: explainSelection(args, selection, I1_TARGET, core),
          stop_condition: selection.selected.length === args[3] ? 'top_k' : 'no_admissible_candidate' };
      }
    }
    const expected = JSON.parse(await pinnedRead('modules/browser-rag-ts/tests/fixtures/retrieval-reach-expected.json'));
    const evaluation = await evaluateRetrievalReach({ queries, expected, cases: evaluatorCases, records,
      corpus: { ...queries.corpus, documents: pack.documents } });
    for (const result of evaluation.results) {
      assert.deepEqual(result.receipt_errors, [], 'replayed receipt failed independent validation');
      assert.deepEqual(result, readRecordedCase(comparison, result.id).evaluation, 'required-passage control changed');
    }
    assert.deepEqual(evaluation.results.map((item) => item.evidence_complete), [false, false, true]);
    for (const source of sources) await pinnedRead(source.path);
    return { lane: 'alpha-core-selector-replay', source_ref: 'c152fa366671fcde87381edd13895a11137ad940',
      comparison_sha256: COMPARISON_SHA, implementation_manifest_sha256: run.implementation_source_sha256,
      compiled_source_files: sources.length, compiled_sources_sha256: sha256(JSON.stringify(sources)),
      corpus_sha256: queries.corpus.pack_sha256, records: records.length,
      runtime: { node: process.version, typescript: compiler.version }, typecheck: 'passed',
      trace_method: 'Captured real selector inputs; diagnostics derived from verified real prefixes k1..k8.',
      worker_run: 'not_run', answer_model: 'not_run', cases, trace,
      evidence_complete: evaluation.results.map(({ id, evidence_complete }) => ({ id, evidence_complete })) };
  } finally {
    for (const path of Object.keys(require.cache)) if (path.startsWith(temporary + '/')
      || path.startsWith(temporary + '\\')) delete require.cache[path];
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.equal(process.argv.length, 2, 'This frozen replay accepts no query, ranking, k or budget overrides.');
    console.log(JSON.stringify(await replaySelection(), null, 2));
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
