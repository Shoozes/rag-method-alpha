import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {after, test} from 'node:test';
import {COMBINATION_HOOK, createCombinationSession, instrumentCombinationEngine} from '../../scripts/retrieval-combination.mjs';
import {preciseSignals} from '../../scripts/retrieval-one-hop.mjs';
import {sha256} from '../../scripts/retrieval-reach-evaluator.mjs';

const MODULE = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);
const hook = Symbol.for(COMBINATION_HOOK);
let corePromise;
function core() {
  corePromise ??= (async () => {
    const ts = require('typescript');
    assert.equal(ts.version, '5.9.3');
    const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-combination-controls-'));
    const config = ts.readConfigFile(resolve(MODULE, 'tsconfig.json'), ts.sys.readFile);
    const converted = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, MODULE);
    const program = ts.createProgram([resolve(MODULE, 'src/core/retrieval/engine.ts'), resolve(MODULE, 'src/core/runtime-globals.d.ts')], {
      ...converted.options, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE, 'src'), outDir: temporary,
    });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => MODULE, getNewLine: () => '\n',
    }));
    await writeFile(resolve(temporary, 'package.json'), '{"type":"module"}\n');
    const enginePath = resolve(temporary, 'core/retrieval/engine.js');
    const source = await readFile(enginePath, 'utf8');
    await writeFile(resolve(temporary, 'core/retrieval/engine-combination.js'), instrumentCombinationEngine(source));
    const load = path => import(pathToFileURL(resolve(temporary, path)).href);
    return {temporary, source, original: await load('core/retrieval/engine.js'), lab: await load('core/retrieval/engine-combination.js'),
      scoring: await load('core/retrieval/scoring.js'), selection: await load('core/retrieval/selection.js'),
      types: await load('core/shared/types.js'), scopes: await load('core/retrieval/scopes.js')};
  })();
  return corePromise;
}

after(async () => {
  delete globalThis[hook];
  if (corePromise) await rm((await corePromise).temporary, {recursive: true, force: true});
});

function record(c, id, path = id + '.md', heading = 'Required', text = '## ' + heading + '\n\nEvidence.', extra = {}) {
  return c.types.recordFromMapping({id, path, source_id: 'source:' + path, source_name: path,
    text, metadata: {heading}, scopes: ['lab:allowed'], authority: 'workspace_record',
    provenance: {file_source: true, chunk_source: true}, ...extra});
}
function candidate(c, value, keyword = 0) {
  const row = {record: value, score_micro: 0, exact_micro: 0, semantic_micro: 0, keyword_micro: keyword,
    scope_micro: 1_000_000, provenance_micro: 1_000_000, authority_micro: 1_000_000, priority_micro: 0,
    aspect_coverage_micro: 0, cross_reference_micro: 0, scope_priority: 0, cross_reference_from_id: null,
    has_retrieval_signal: Boolean(keyword)};
  return {...row, score_micro: c.scoring.totalScore(row, c.types.DEFAULT_PROFILE)};
}
function postExpansion(c, values, signals) {
  return values.map(value => {
    if (!signals.has(value.record.id)) return value;
    const row = {...value, cross_reference_micro: 1_000_000, cross_reference_from_id: signals.get(value.record.id), has_retrieval_signal: true};
    return {...row, score_micro: c.scoring.totalScore(row, c.types.DEFAULT_PROFILE)};
  });
}
function simulate(c, query, values, options) {
  const session = createCombinationSession(query, options), allowed = new Set(values.map(value => value.record.id));
  session.observeEligible(values, allowed);
  const signals = options.expand && values.length ? session.referenceSignals(c.selection.deterministicOrder(values),
    {get() { assert.fail('unfiltered map must not be consulted'); }}, 4, allowed,
    () => assert.fail('legacy resolver must not run')) : new Map();
  const expanded = postExpansion(c, values, signals);
  const result = session.candidatePool(expanded.filter(value => value.has_retrieval_signal), c.types.DEFAULT_LIMITS,
    c.selection.candidatePool);
  return {session, signals, result, snapshot: session.snapshot(), expanded};
}

test('combination instrumentation requires three exact seams and rejects repeated instrumentation', async () => {
  const {source} = await core();
  const patched = instrumentCombinationEngine(source);
  assert.match(patched, /observeEligible\(candidates, new Set\(eligibleIds\)\)/);
  assert.ok(patched.indexOf('observeEligible(candidates') < patched.indexOf('if (expand && candidates.length)'));
  for (const seam of ['if (expand && candidates.length) {',
    'referenceSignals(deterministicOrder(candidates), this.recordsById, this.limits.max_reference_expansion, new Set(eligibleIds))',
    'candidatePool(candidates.filter((candidate) => candidate.has_retrieval_signal), this.limits)']) {
    assert.throws(() => instrumentCombinationEngine(source.replace(seam, 'changed_seam')), /unexpected emitted combination seam/);
    assert.throws(() => instrumentCombinationEngine(source + '\n' + seam), /unexpected emitted combination seam/);
  }
  assert.throws(() => instrumentCombinationEngine(patched), /unexpected emitted combination seam|already instrumented/);
});

test('absent combination hook preserves real engine output on synthetic inputs', async () => {
  const c = await core();
  const records = [record(c, 'a', 'Owner.md', '.run() : void', 'run action', {references: ['b']}),
    record(c, 'b', 'Other.md', 'Caveat', 'run caveat'), record(c, 'private', 'private.md', 'Private', 'run', {scopes: ['lab:private']})];
  const normal = new c.original.RagEngine(records), lab = new c.lab.RagEngine(records);
  assert.equal(globalThis[hook], undefined);
  for (const expand of [false, true]) {
    const options = {mode: 'keyword_only', include_scopes: ['lab:allowed'], expand, semantic_enabled: false, top_k: 8, max_context_tokens: 1800};
    assert.deepEqual(lab.search('run', options), normal.search('run', options));
  }
});

test('qualified seed outside the broad 48 carries its eligible zero-keyword linked caveat', async () => {
  const c = await core();
  const distractors = Array.from({length: 60}, (_, i) => candidate(c, record(c, 'd' + i), 1_000_000));
  const seed = candidate(c, record(c, 'seed', 'Owner.md', '.run() : void', '[[Target#Required]]'));
  const target = candidate(c, record(c, 'target', 'Target.md'));
  const values = [...distractors, target, seed];
  const broad = c.selection.candidatePool(values.filter(value => value.has_retrieval_signal), c.types.DEFAULT_LIMITS);
  assert.equal(broad.values.length, 48);
  assert.ok(!broad.values.some(value => ['seed', 'target'].includes(value.record.id)));
  const run = simulate(c, 'What does Owner.run require?', values, {qualified: true, expand: true});
  assert.deepEqual([...run.signals], [['target', 'seed']]);
  assert.deepEqual(run.snapshot.expansion.anchor_ids, ['seed']);
  assert.equal(run.snapshot.expansion.positive_anchor_count, 1);
  assert.deepEqual(new Set(run.result.values.map(value => value.record.id)), new Set(['seed', 'target']));
  assert.equal(run.snapshot.decision.status, 'unique');
  const deliveredTarget = run.result.values.find(value => value.record.id === 'target');
  assert.equal(deliveredTarget.keyword_micro, 0);
  assert.equal(deliveredTarget.cross_reference_micro, 1_000_000);
  assert.deepEqual(deliveredTarget, run.expanded.find(value => value.record.id === 'target'));
  assert.deepEqual(run.result.values.find(value => value.record.id === 'seed'), seed);
});

test('real admission removes private targets before exact composition and no private metadata is exported', async () => {
  const c = await core();
  const seed = record(c, 'seed', 'Owner.md', '.run() : void', '[[Target#Required]]');
  const publicTarget = record(c, 'target', 'Target.md');
  const privateTarget = record(c, 'secret-id', 'private/Target.md', 'Required', 'SECRET PRIVATE TEXT', {scopes: ['lab:private']});
  const rows = [seed, publicTarget, privateTarget].map(value => candidate(c, value));
  const eligible = rows.filter(value => c.scopes.allowedByScope(value.record, ['lab:allowed'], [])
    && c.scopes.allowedByAuthority(value.record, 'recorded_only'));
  const admitted = simulate(c, 'Owner.run', eligible, {qualified: true, expand: true});
  assert.deepEqual([...admitted.signals], [['target', 'seed']]);
  assert.ok(!JSON.stringify(admitted.snapshot).includes('secret-id'));
  assert.ok(!JSON.stringify(admitted.snapshot).includes('SECRET PRIVATE TEXT'));
  const blocked = simulate(c, 'Owner.run', eligible.filter(value => value.record.id !== 'target'), {qualified: true, expand: true});
  assert.equal(blocked.signals.size, 0);
  assert.deepEqual(blocked.result.values.map(value => value.record.id), ['seed']);
  assert.equal(blocked.snapshot.expansion.attempts[0].status, 'not_eligible_or_missing_document');
});

test('ambiguous or unmatched explicit symbols return an empty pool without lexical fallback', async () => {
  const c = await core();
  const values = [candidate(c, record(c, 'a', 'Owner.md', '.run() : void', '[[Target#Required]]'), 1_000_000),
    candidate(c, record(c, 'b', 'other/Owner.md', '.run() : void'), 900_000),
    candidate(c, record(c, 'target', 'Target.md'), 500_000)];
  for (const [query, status] of [['Owner.run', 'ambiguous'], ['Missing.run', 'no_match'],
    ['Owner.run and Target.get', 'ambiguous']]) {
    const run = simulate(c, query, values, {qualified: true, expand: true});
    assert.equal(run.snapshot.decision.status, status);
    assert.equal(run.signals.size, 0);
    assert.deepEqual(run.result.values, []);
    assert.deepEqual(run.snapshot.expansion.anchor_ids, []);
  }
});

test('unqualified E matches D exactly and uses the original precise ordered eligible set', async () => {
  const c = await core();
  const seed = candidate(c, record(c, 'a', 'Anchor.md', 'Anchor', '[[Target#Required]]'), 800_000);
  const target = candidate(c, record(c, 'target', 'Target.md'));
  const other = candidate(c, record(c, 'other'), 900_000);
  const values = [seed, target, other], allowed = new Set(values.map(value => value.record.id));
  const direct = preciseSignals(c.selection.deterministicOrder(values), allowed, 4);
  const d = simulate(c, 'plain question', values, {qualified: false, expand: true});
  const e = simulate(c, 'plain question', values, {qualified: true, expand: true});
  assert.equal(e.snapshot.decision.status, 'unqualified');
  assert.deepEqual(e.result, d.result);
  assert.deepEqual(e.snapshot.expansion, d.snapshot.expansion);
  assert.deepEqual(d.snapshot.expansion, direct.trace);
  assert.deepEqual([...d.signals], [...direct.signals]);
});

test('qualified links obey four-target and forty-eight-attempt bounds without a second hop', async () => {
  const c = await core();
  const targets = Array.from({length: 6}, (_, i) => candidate(c,
    record(c, 't' + i, 'Target' + i + '.md', 'Required', '[[Deep#Required]]')));
  const seed = candidate(c, record(c, 'seed', 'Owner.md', '.run() : void',
    targets.map((_, i) => '[[Target' + i + '#Required]]').join(' ')));
  const deep = candidate(c, record(c, 'deep', 'Deep.md'));
  const result = simulate(c, 'Owner.run', [...targets, deep, seed], {qualified: true, expand: true});
  assert.equal(result.signals.size, 4);
  assert.equal(result.result.values.length, 5);
  assert.deepEqual([...result.signals.keys()], ['t0', 't1', 't2', 't3']);
  assert.equal(result.snapshot.expansion.target_cap_reached, true);
  assert.ok(!result.result.values.some(value => value.record.id === 'deep'));
  const misses = '[[Missing#Required]] '.repeat(48) + '[[Target0#Required]]';
  const capped = simulate(c, 'Owner.run', [candidate(c, record(c, 'seed', 'Owner.md', '.run() : void', misses)), targets[0]],
    {qualified: true, expand: true});
  assert.equal(capped.snapshot.expansion.attempts.length, 48);
  assert.equal(capped.snapshot.expansion.link_cap_reached, true);
  assert.equal(capped.signals.size, 0);
});

test('combination snapshot binds every pre-cap admission but retains only bounded candidate scores', async () => {
  const c = await core();
  const values = Array.from({length: 1000}, (_, index) => candidate(c,
    record(c, 'record-' + index), 1_000_000 - index));
  const run = simulate(c, 'plain query', values, {qualified: false, expand: false});
  const {pool} = run.snapshot;
  assert.deepEqual(run.result, c.selection.candidatePool(values, c.types.DEFAULT_LIMITS));
  assert.deepEqual(pool.admitted_ids_summary, {count: values.length,
    sha256_of_compact_json: sha256(JSON.stringify(values.map(value => value.record.id)))});
  assert.equal(pool.admission_input_count, 1000);
  assert.equal(pool.candidate_ids.length, 48);
  assert.equal(pool.candidate_scores.length, 48);
  assert.deepEqual(pool.candidate_scores.map(value => value.id), pool.candidate_ids);
  assert.deepEqual(pool.candidate_scores, run.result.values.map(value => ({id: value.record.id,
    score_micro: value.score_micro, keyword_micro: value.keyword_micro,
    cross_reference_micro: value.cross_reference_micro, has_retrieval_signal: value.has_retrieval_signal})));
  assert.equal(Object.hasOwn(pool, 'admitted_ids'), false);
  assert.equal(Object.hasOwn(pool, 'admitted_scores'), false);
});

test('disabled expansion retains only the exact seed and handles an empty admitted scope', async () => {
  const c = await core();
  const seed = candidate(c, record(c, 'seed', 'Owner.md', '.run() : void', '[[Target#Required]]'));
  const target = candidate(c, record(c, 'target', 'Target.md'), 1_000_000);
  const run = simulate(c, 'Owner.run', [seed, target], {qualified: true, expand: false});
  assert.deepEqual(run.result.values, [seed]);
  assert.equal(run.snapshot.expansion_calls, 0);
  const empty = simulate(c, 'Owner.run', [], {qualified: true, expand: true});
  assert.equal(empty.snapshot.decision.status, 'no_match');
  assert.equal(empty.snapshot.eligible_count, 0);
  assert.equal(empty.snapshot.expansion_calls, 0);
  assert.deepEqual(empty.result.values, []);
});

test('composition guards reject missing, changed or repeated admission and expansion boundaries', async () => {
  const c = await core();
  const seed = candidate(c, record(c, 'seed', 'Owner.md', '.run() : void'));
  const values = [seed], allowed = new Set(['seed']);
  const fresh = () => createCombinationSession('Owner.run', {qualified: true, expand: true});
  assert.throws(() => fresh().candidatePool([], c.types.DEFAULT_LIMITS, c.selection.candidatePool), /eligible observation missing/);
  assert.throws(() => fresh().observeEligible(values, new Set()), /eligible set count mismatch/);
  assert.throws(() => fresh().observeEligible([seed, seed], allowed), /duplicate eligible IDs/);
  const session = fresh(); session.observeEligible(values, allowed);
  assert.throws(() => session.observeEligible(values, allowed), /eligible observation repeated/);
  assert.throws(() => session.candidatePool([], c.types.DEFAULT_LIMITS, c.selection.candidatePool), /expansion observation missing/);
  const changed = fresh(); changed.observeEligible(values, allowed);
  assert.throws(() => changed.referenceSignals(values, null, 4, new Set(['wrong']), null), /eligible allowed set changed/);
  const badRecord = fresh(); badRecord.observeEligible(values, allowed);
  assert.throws(() => badRecord.referenceSignals([{...seed, record: {...seed.record, text: 'altered'}}], null, 4, allowed, null), /eligible record changed/);
  const excluded = createCombinationSession('plain', {qualified: false, expand: false}); excluded.observeEligible(values, allowed);
  const outsider = candidate(c, record(c, 'outsider'));
  assert.throws(() => excluded.candidatePool([outsider], c.types.DEFAULT_LIMITS, c.selection.candidatePool), /excluded record/);
  const noExpand = createCombinationSession('Owner.run', {qualified: true, expand: false}); noExpand.observeEligible(values, allowed);
  assert.throws(() => noExpand.referenceSignals(values, null, 4, allowed, null), /disabled expansion/);
  const wrongCap = fresh(); wrongCap.observeEligible(values, allowed);
  assert.throws(() => wrongCap.referenceSignals(values, null, 5, allowed, null), /expansion cap changed/);
});

test('real synthetic engine route delivers the exact seed and linked target after actual scope checks', async () => {
  const c = await core();
  const records = [record(c, 'seed', 'Owner.md', '.run() : void', '### .run() : void\n\nSee [[Target#Required]].'),
    record(c, 'target', 'Target.md', 'Required', '## Required\n\nKeep this caveat.'),
    record(c, 'private', 'private/Target.md', 'Required', '## Required\n\nPrivate copy.', {scopes: ['lab:private']})];
  const engine = new c.lab.RagEngine(records), session = createCombinationSession('Owner.run', {qualified: true, expand: true});
  globalThis[hook] = session;
  try {
    const response = engine.search('Owner.run', {mode: 'keyword_only', include_scopes: ['lab:allowed'],
      authority_policy: 'recorded_only', expand: true, semantic_enabled: false, top_k: 8, max_context_tokens: 1800});
    assert.deepEqual(new Set(response.candidate_ids), new Set(['seed', 'target']));
    assert.deepEqual(new Set(response.results.map(value => value.record.id)), new Set(['seed', 'target']));
    assert.deepEqual(response.eligible_ids, ['seed', 'target']);
    assert.equal(response.results.find(value => value.record.id === 'target').keyword_micro, 0);
    assert.ok(!JSON.stringify(session.snapshot()).includes('private/Target.md'));
  } finally { delete globalThis[hook]; }
});
