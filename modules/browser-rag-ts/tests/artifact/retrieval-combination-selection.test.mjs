import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, test} from 'node:test';
import {instrumentSelection, replayCombinationSelection, SELECTOR_HOOK} from '../../scripts/retrieval-combination-selection.mjs';
import {sha256} from '../../scripts/retrieval-reach-evaluator.mjs';

const MODULE = fileURLToPath(new URL('../..', import.meta.url));
const ROOT = resolve(MODULE, '../..');
const require = createRequire(resolve(MODULE, 'package.json'));
const hook = Symbol.for(SELECTOR_HOOK);
let compiledPromise;

function compiled() {
  compiledPromise ??= (async () => {
    const ts = require('typescript');
    assert.equal(ts.version, '5.9.3');
    const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-selection-controls-'));
    const config = ts.readConfigFile(resolve(MODULE, 'tsconfig.json'), ts.sys.readFile);
    const converted = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, MODULE);
    const program = ts.createProgram([resolve(MODULE, 'src/core/retrieval/selection.ts')], {
      ...converted.options, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE, 'src'), outDir: temporary,
    });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => ROOT, getNewLine: () => '\n',
    }));
    await writeFile(resolve(temporary, 'package.json'), '{"type":"commonjs"}\n');
    const originalPath = resolve(temporary, 'core/retrieval/selection.js');
    const source = await readFile(originalPath, 'utf8');
    const instrumentedPath = resolve(temporary, 'core/retrieval/selection-lab.js');
    await writeFile(instrumentedPath, instrumentSelection(source));
    return {temporary, source, original: require(originalPath), lab: require(instrumentedPath),
      scoring: require(resolve(temporary, 'core/retrieval/scoring.js')),
      types: require(resolve(temporary, 'core/shared/types.js'))};
  })();
  return compiledPromise;
}

after(async () => {
  delete globalThis[hook];
  if (compiledPromise) {
    const {temporary} = await compiledPromise;
    for (const path of Object.keys(require.cache)) if (path.startsWith(temporary)) delete require.cache[path];
    await rm(temporary, {recursive: true, force: true});
  }
});

function result(core, id, source, text, keyword = 1_000_000) {
  const record = {id, source_id: source, source_name: source, text, path: source + '.md',
    pocket: 'browser', scopes: ['browser:local'], priority: 0, authority: 'workspace_record',
    provenance: {file_source: true, chunk_source: true}, metadata: {}, is_memory: false};
  const item = {record, exact_micro: 0, semantic_micro: 0, keyword_micro: keyword, scope_micro: 1_000_000,
    provenance_micro: 1_000_000, authority_micro: 1_000_000, priority_micro: 0,
    aspect_coverage_micro: 0, cross_reference_micro: 0, scope_priority: 0, cross_reference_from_id: null,
    has_retrieval_signal: true, score_micro: 0};
  return {...item, score_micro: core.scoring.totalScore(item, core.types.DEFAULT_PROFILE)};
}

function args(core, pool, {query = 'anchor caveat', top = 8, budget = 1800} = {}) {
  return [pool, new Set(core.scoring.tokens(query)),
    new Map(pool.map(item => [item.record.id, new Set(core.scoring.tokens(item.record.text))])),
    top, budget, core.types.DEFAULT_LIMITS, core.types.DEFAULT_PROFILE];
}

function optIn(core, inputs) {
  assert.equal(globalThis[hook], undefined);
  globalThis[hook] = true;
  try { return core.lab.selectResults(...inputs); }
  finally { delete globalThis[hook]; }
}

test('selector lab replaces exactly one guard and rejects absent, repeated or already patched seams', async () => {
  const {source} = await compiled();
  const original = '(hasNewSource && sourceCount > 0)';
  const replacement = `(!globalThis[Symbol.for(${JSON.stringify(SELECTOR_HOOK)})] && hasNewSource && sourceCount > 0)`;
  const patched = instrumentSelection(source);
  assert.equal(patched.replace(replacement, original), source);
  assert.throws(() => instrumentSelection(source.replace(original, '(true)')), /unexpected emitted selector seam/);
  assert.throws(() => instrumentSelection(source + '\n' + original), /unexpected emitted selector seam/);
  assert.throws(() => instrumentSelection(patched), /unexpected emitted selector seam|already instrumented/);
});

test('absent or false lab hook preserves the complete original selector result', async () => {
  const core = await compiled();
  const pool = [result(core, 'a', 'source-a', 'anchor', 1_000_000),
    result(core, 'b', 'source-a', 'caveat', 900_000), result(core, 'c', 'source-c', 'other', 100_000)];
  for (const top of [1, 2, 8]) for (const budget of [50, 1800]) {
    const inputs = args(core, pool, {top, budget});
    const expected = core.original.selectResults(...inputs);
    assert.deepEqual(core.lab.selectResults(...inputs), expected);
    globalThis[hook] = false;
    try { assert.deepEqual(core.lab.selectResults(...inputs), expected); }
    finally { delete globalThis[hook]; }
  }
});

test('opt-in admits the necessary second passage from one source before a weaker new source', async () => {
  const core = await compiled();
  const pool = [result(core, 'anchor', 'source-a', 'anchor', 1_000_000),
    result(core, 'caveat', 'source-a', 'caveat', 900_000), result(core, 'distractor', 'source-b', 'other', 100_000)];
  const inputs = args(core, pool, {top: 2});
  const baseline = core.original.selectResults(...inputs), variant = optIn(core, inputs);
  assert.deepEqual(baseline.selected.map(item => item.record.id), ['anchor', 'distractor']);
  assert.deepEqual(variant.selected.map(item => item.record.id), ['anchor', 'caveat']);
  assert.deepEqual(variant.selected.map(item => item.record.text), ['anchor', 'caveat']);
  assert.equal(variant.contextTokens, variant.selected.reduce((sum, item) => sum + core.original.estimatedContextTokens(item), 0));
  assert.equal(core.types.DEFAULT_LIMITS.max_per_source, 2);
});

test('opt-in keeps the existing two-per-source limit', async () => {
  const core = await compiled();
  const pool = [result(core, 'a', 'same', 'anchor', 1_000_000), result(core, 'b', 'same', 'caveat', 900_000),
    result(core, 'c', 'same', 'third', 800_000), result(core, 'd', 'other', 'other', 100_000)];
  const selected = optIn(core, args(core, pool)).selected;
  assert.deepEqual(selected.map(item => item.record.id), ['a', 'b', 'd']);
  assert.equal(selected.filter(item => item.record.source_id === 'same').length, 2);
});

test('opt-in cannot bypass estimated fit or the requested slot count', async () => {
  const core = await compiled();
  const a = result(core, 'a', 'same', 'anchor', 1_000_000);
  const b = result(core, 'b', 'same', 'caveat '.repeat(200), 900_000);
  const c = result(core, 'c', 'other', 'other', 100_000);
  const budget = core.original.estimatedContextTokens(a) + core.original.estimatedContextTokens(c);
  const selected = optIn(core, args(core, [a, b, c], {budget, top: 2}));
  assert.deepEqual(selected.selected.map(item => item.record.id), ['a', 'c']);
  assert.equal(selected.contextTokens, budget);
  assert.deepEqual(optIn(core, args(core, [a, b, c], {top: 1})).selected.map(item => item.record.id), ['a']);
});

test('opt-in preserves score, aspect and deterministic tie behavior when the veto is irrelevant', async () => {
  const core = await compiled();
  const unique = [result(core, 'z', 'b', 'anchor', 800_000), result(core, 'a', 'a', 'anchor', 800_000),
    result(core, 'y', 'c', 'caveat', 750_000)];
  const same = unique.map(item => ({...item, record: {...item.record, source_id: 'same', source_name: 'same'}}));
  for (const pool of [unique, same]) {
    const inputs = args(core, pool);
    assert.deepEqual(optIn(core, inputs), core.original.selectResults(...inputs));
  }
  const first = optIn(core, args(core, unique, {top: 1})).selected[0];
  assert.equal(first.record.id, 'a');
  assert.equal(first.aspect_coverage_micro, 500_000);
  assert.equal(first.score_micro, core.scoring.totalScore(first, core.types.DEFAULT_PROFILE));
});

test('baseline H3/H7 diagnostic reproduces captured selected order, text and scores without retrieval', async () => {
  const replay = await replayCombinationSelection();
  assert.equal(replay.query_calls, 0);
  assert.equal(replay.worker_calls, 0);
  assert.equal(replay.rows.length, 4);
  for (const row of replay.rows) {
    assert.equal(row.selected_order_parity, true);
    assert.equal(row.selected_text_and_score_parity, true);
  }
  const h7 = replay.rows.find(row => row.id === 'H7' && row.arm === 'bm25_binary');
  assert.equal(h7.target_pool_position, 3);
  assert.deepEqual(h7.rounds.map(round => round.decisive_field), ['rank_score', 'rank_score', 'rank_score',
    'prefer_new_source', 'prefer_new_source', 'prefer_new_source', 'prefer_new_source', 'prefer_new_source']);
  assert.ok(h7.rounds.every(round => round.target.fits && round.target.source_count_before < round.target.max_per_source));
  assert.equal(h7.rounds[2].target.rank_score_micro, 292143);
  assert.equal(h7.rounds[2].winner.rank_score_micro, 293966);
  assert.equal(h7.rounds[2].winner.path, 'api/InstancedMesh.md');
  const h3 = replay.rows.find(row => row.id === 'H3' && row.arm === 'bm25_binary');
  assert.deepEqual(h3.rounds.map(round => round.decisive_field), ['rank_score', ...Array(7).fill('prefer_new_source')]);
  assert.ok(h3.rounds.every(round => round.target.fits));
  assert.equal(h3.rounds[0].target.rank_score_micro, 313753);
  assert.equal(h3.rounds[0].winner.rank_score_micro, 314459);
  const retained = JSON.parse(await readFile(resolve(ROOT, 'docs/dev/retrieval-combination-selection.json')));
  assert.deepEqual(replay, retained);
});

test('selector trace binds the unchanged raw input and exact stop reasons in all four arms', async () => {
  const bytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-lexical-bm25-heldout.raw.json'));
  assert.equal(sha256(bytes), '316e84e1a5f2d5cf10cf81a8add5d98a6ede483b3d37e01d8e95fa5f6a2ba594');
  const raw = JSON.parse(bytes);
  const trace = JSON.parse(await readFile(resolve(ROOT, 'docs/dev/retrieval-combination-selection.json')));
  assert.equal(trace.capture_sha256, sha256(bytes));
  for (const row of trace.rows) {
    const captured = raw.runs.find(item => item.id === row.id && item.arm === row.arm);
    assert.deepEqual(row.selected_ids, captured.observation.context_selected_ids);
    assert.deepEqual(row.candidate_ids, captured.observation.candidate_ids);
    assert.equal(row.context_tokens_estimate, captured.context.estimated_tokens);
  }
  const h7 = trace.rows.find(row => row.id === 'H7' && row.arm === 'overlap');
  assert.equal(h7.rounds.at(-1).decisive_field, 'estimated_context_budget');
  assert.equal(h7.rounds.at(-1).target.estimated_total_if_selected, 1814);
});
