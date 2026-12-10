import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { qualifiedSymbols, recordSymbol, eligibleSymbolLookup, createQualifiedLookup } from '../../scripts/retrieval-qualified-lookup.mjs';
import { FIXTURE_SHA256, EMITTED_WRAPPERS } from '../../scripts/retrieval-qualified-lookup-run.mjs';
import { sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';

const query = 'What is the default LoadingManager.onProgress value?';
const candidate = (id, path = 'api/LoadingManager.md', heading = '.onProgress : function | undefined') => ({
  record: { id, path, metadata: { heading }, scopes: ['browser:local'], authority: 'workspace_record' },
  score_micro: 214285, keyword_micro: 428571, cross_reference_micro: 0, has_retrieval_signal: true });
const lookup = (text, values) => eligibleSymbolLookup(text, values, new Set(values.map(value => value.record.id)));
const limits = { durable_candidate_limit: 48 };
const identityPool = values => ({ values: [...values], truncated: false });

test('rule: whole qualified identifiers, repetition and token boundaries', () => {
  assert.deepEqual(qualifiedSymbols(query), [{ owner: 'LoadingManager', member: 'onProgress' }]);
  assert.deepEqual(qualifiedSymbols('`LoadingManager.onProgress`. LoadingManager.onProgress()'), qualifiedSymbols(query));
  for (const text of ['TextureLoader manager', 'A.B.C', '/LoadingManager.onProgress',
    'ΩLoadingManager.onProgress', '𐐀LoadingManager.onProgress', 'LoadingManager.onProgressΩ']) {
    assert.deepEqual(qualifiedSymbols(text), [], text);
  }
});

test('rule: owner is the whole basename and member is the anchored heading identifier', () => {
  assert.deepEqual(recordSymbol(candidate('a').record), qualifiedSymbols(query)[0]);
  assert.equal(recordSymbol(candidate('a', 'api/LoadingManager.md', 'LoadingManager(onProgress)').record), null);
  assert.equal(recordSymbol(candidate('a', 'api/LoadingManager.md', '.onProgressExtra : function').record).member, 'onProgressExtra');
  assert.equal(recordSymbol(candidate('a', 'api/LoadingManager.md', '.onProgressΩ : function').record), null);
  assert.equal(recordSymbol(candidate('a', 'api/LoadingManager.txt').record), null);
  for (const text of ['NotLoadingManager.onProgress', 'LoadingManager.onProgressExtra', 'loadingmanager.onProgress']) {
    assert.equal(lookup(text, [candidate('a')]).status, 'no_match', text);
  }
});

test('rule: unique lookup routes the actual candidate without changing scores', () => {
  const value = candidate('a'), other = candidate('b', 'api/Other.md');
  const hook = createQualifiedLookup(query, true);
  hook.observeEligible([other, value], new Set(['a', 'b']));
  const result = hook.candidatePool([other, value], limits, identityPool);
  assert.equal(result.values.length, 1);
  assert.equal(result.values[0], value);
  assert.equal(result.values[0].score_micro, 214285);
  assert.equal(hook.snapshot().decision.status, 'unique');
  assert.equal(hook.snapshot().pool.broad_pool_replaced, true);
});

test('rule: duplicate eligible matches and multiple query symbols report ambiguity', () => {
  const values = [candidate('a'), candidate('b')], hook = createQualifiedLookup(query, true);
  hook.observeEligible(values, new Set(['a', 'b']));
  assert.deepEqual(hook.candidatePool(values, limits, identityPool).values, []);
  assert.equal(hook.snapshot().decision.reason, 'multiple_eligible_records');
  assert.deepEqual(hook.snapshot().decision.eligible_match_ids, ['a', 'b']);
  assert.equal(lookup('LoadingManager.onProgress and Object3D.visible', values).reason, 'multiple_query_symbols');
});

test('rule: actual scope and authority gates precede uniqueness, including deny-first scopes', async () => {
  // Synthetic records through the actual isolated gate functions; no corpus mutation or search.
  const source = await readFile(new URL('../../src/core/retrieval/scopes.ts', import.meta.url), 'utf8');
  const ts = createRequire(import.meta.url)('typescript');
  const emitted = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const { allowedByScope, allowedByAuthority } = await import('data:text/javascript;base64,' + Buffer.from(emitted.outputText).toString('base64'));
  const allowed = candidate('allowed'), privateCopy = candidate('private'), memoryCopy = candidate('memory');
  privateCopy.record.scopes = ['browser:private'];
  memoryCopy.record.authority = 'conversation_memory';
  const values = [allowed, privateCopy, memoryCopy];
  const eligible = values.filter(value => allowedByScope(value.record, ['browser:local'], [])
    && allowedByAuthority(value.record, 'recorded_only'));
  assert.deepEqual(lookup(query, eligible).eligible_match_ids, ['allowed']);
  assert.equal(lookup(query, eligible).status, 'unique');
  assert.equal(allowedByScope(allowed.record, ['browser:local'], ['browser:local']), false);
  assert.throws(() => eligibleSymbolLookup(query, values, new Set(['allowed'])), /eligible set mismatch/u);
});

test('rule: exact zero-keyword-signal candidate is not lost at the ordinary signal gate', () => {
  const value = candidate('a');
  Object.assign(value, { score_micro: 150000, keyword_micro: 0, has_retrieval_signal: false });
  const hook = createQualifiedLookup(query, true);
  hook.observeEligible([value], new Set(['a']));
  assert.equal(hook.candidatePool([], limits, identityPool).values[0], value);
  assert.equal(hook.snapshot().pool.broad_signal_positive_count, 0);
});

test('rule: disabled and unqualified requests delegate unchanged, including order', () => {
  const values = [candidate('z'), candidate('a')];
  for (const [text, enabled] of [[query, false], ['TextureLoader manager', true]]) {
    const hook = createQualifiedLookup(text, enabled);
    hook.observeEligible(values, new Set(['a', 'z']));
    const result = hook.candidatePool(values, limits, identityPool);
    assert.deepEqual(result.values, values);
    assert.equal(hook.snapshot().pool.broad_pool_replaced, false);
  }
});

test('rule: checked empty input returns no match; missing nonempty eligibility hook fails', () => {
  const empty = createQualifiedLookup(query, true);
  assert.deepEqual(empty.candidatePool([], limits, identityPool).values, []);
  assert.equal(empty.snapshot().decision.status, 'no_match');
  assert.equal(empty.snapshot().eligible_count, 0);
  const otherOwner = candidate('other', 'api/Other.md'), missing = createQualifiedLookup(query, true);
  missing.observeEligible([otherOwner], new Set(['other']));
  assert.deepEqual(missing.candidatePool([otherOwner], limits, identityPool).values, []);
  assert.equal(missing.snapshot().decision.status, 'no_match', 'no broad fallback on an exact miss');
  assert.throws(() => createQualifiedLookup(query, true).candidatePool([candidate('a')], limits, identityPool), /observation missing/u);
});

test('rule: command rejects query, scope and budget overrides before a run', () => {
  const script = fileURLToPath(new URL('../../scripts/retrieval-qualified-lookup-run.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [script, '--query', query], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /rule\/query\/options are frozen/u);
  assert.equal(child.stdout, '');
});

let receiptPromise;
function receipt() {
  receiptPromise ??= Promise.all([
    readFile(new URL('../../../../docs/dev/retrieval-qualified-lookup.raw.json', import.meta.url)),
    readFile(new URL('../../../../docs/dev/retrieval-qualified-lookup.json', import.meta.url)),
    readFile(new URL('../../tests/fixtures/retrieval-qualified-lookup.json', import.meta.url)),
  ]).then(([raw, report, fixture]) => ({ raw, capture: JSON.parse(raw), report: JSON.parse(report), fixture: JSON.parse(fixture), fixtureBytes: fixture }));
  return receiptPromise;
}

test('receipt: all paired requests and selected text were captured before grading', async () => {
  const { raw, capture, report, fixture, fixtureBytes } = await receipt();
  assert.equal(sha256(fixtureBytes), FIXTURE_SHA256);
  assert.equal(report.raw_capture_sha256, sha256(raw));
  assert.equal(report.raw_capture_bytes, raw.length);
  assert.equal(report.capture_before_grading, true);
  assert.equal(capture.runs.length, 10);
  assert.equal(capture.search_calls, 10);
  assert.equal(capture.corpus_loads, 1);
  assert.equal(capture.disposed, true);
  assert.equal(capture.typecheck, 'passed');
  assert.equal(capture.answer_model, 'not_run');
  assert.equal(capture.browser_transport, 'not_run');
  for (const run of capture.runs) {
    const testCase = fixture.cases.find(value => value.id === run.id);
    assert.deepEqual(run.search.request.payload, { query: testCase.query,
      options: { ...fixture.options, include_scopes: testCase.include_scopes } });
    const context = run.get_context.response.result, observation = run.search.response.result;
    assert.equal(context.query, testCase.query);
    assert.equal(context.query_id, run.search.request.request_id);
    assert.deepEqual(context.chunks.map(chunk => chunk.id), observation.context_selected_ids);
    assert.deepEqual(run.lookup.pool.candidate_ids, observation.candidate_ids);
    assert.ok(observation.candidate_ids.length <= 48);
    assert.ok(context.chunks.length <= 8);
    assert.ok(context.estimated_tokens <= 1800);
  }
});

test('receipt: baseline exactly preserves the retained property observation and selected text', async () => {
  const { capture, report } = await receipt();
  const retained = JSON.parse(await readFile(new URL('../../../../docs/dev/retrieval-loadingmanager-query.raw.json', import.meta.url)));
  const before = capture.runs.find(run => run.id === 'property' && run.arm === 'baseline');
  assert.deepEqual(before.search.response.result, retained.search.response.result);
  assert.deepEqual(before.get_context.response.result.chunks, retained.get_context.response.result.chunks);
  assert.equal(report.baseline_retained_observation_parity, true);
  assert.equal(report.results.find(value => value.id === 'property').arms[0].stage, 'eligible_only');
});

test('receipt: all three unique exact properties are selected with owner-specific source spans', async () => {
  const { capture, report, fixture } = await receipt();
  assert.deepEqual(report.evaluations.qualified_lookup.summary, { cases: 3, passed: 3, failed: 0 });
  for (const expected of fixture.cases.filter(value => value.required_passage)) {
    const run = capture.runs.find(value => value.id === expected.id && value.arm === 'qualified_lookup');
    const result = report.results.find(value => value.id === expected.id), passage = expected.required_passage;
    const chunks = run.get_context.response.result.chunks;
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].path, passage.path);
    assert.equal(chunks[0].text, passage.text);
    assert.equal(run.lookup.decision.status, 'unique');
    assert.deepEqual(run.lookup.decision.eligible_match_ids, [chunks[0].id]);
    assert.equal(result.source.start_line, passage.start_line);
    assert.equal(result.source.end_line, passage.end_line);
    assert.equal(result.source.text_sha256, passage.text_sha256);
    assert.equal(result.source.source_content_sha256, passage.source_content_sha256);
    assert.equal(result.source.source_url, 'https://github.com/Shoozes/rag-method-alpha/blob/' + fixture.corpus.source_revision
      + '/corpora/threejs-docs/vault/' + passage.path + '#L' + passage.start_line + '-L' + passage.end_line);
    assert.equal(result.arms[1].stage, 'selected');
  }
});

test('receipt: wrong scope admits nothing and the unqualified control retains the complete observation', async () => {
  const { capture, report } = await receipt();
  for (const run of capture.runs.filter(value => value.id === 'wrong-scope')) {
    assert.equal(run.search.response.result.eligible_ids_summary.count, 0);
    assert.deepEqual(run.search.response.result.candidate_ids, []);
    assert.deepEqual(run.get_context.response.result.chunks, []);
  }
  const [before, after] = capture.runs.filter(value => value.id === 'unqualified');
  assert.deepEqual(before.search.response.result, after.search.response.result);
  assert.deepEqual(before.get_context.response.result.chunks, after.get_context.response.result.chunks);
  assert.equal(after.lookup.decision.status, 'unqualified');
  for (const result of report.results.filter(value => value.control_passed !== null)) assert.equal(result.control_passed, true);
});

test('receipt: displacement and UTF-8 delivery costs are computed from captured outputs', async () => {
  const { capture, report } = await receipt();
  for (const run of capture.runs) {
    assert.equal(run.bytes.selected_bodies_utf8, run.get_context.response.result.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0));
    assert.equal(run.bytes.context_packet_utf8, Buffer.byteLength(run.context_packet));
    assert.equal(run.bytes.get_context_response_json_utf8, Buffer.byteLength(JSON.stringify(run.get_context.response)));
  }
  for (const result of report.results) {
    const [before, after] = capture.runs.filter(run => run.id === result.id).map(run => run.search.response.result);
    assert.deepEqual(result.displacement.removed_candidate_ids, before.candidate_ids.filter(id => !after.candidate_ids.includes(id)));
    assert.deepEqual(result.displacement.added_candidate_ids, after.candidate_ids.filter(id => !before.candidate_ids.includes(id)));
    assert.deepEqual(result.displacement.removed_selected_ids, before.context_selected_ids.filter(id => !after.context_selected_ids.includes(id)));
    assert.deepEqual(result.displacement.added_selected_ids, after.context_selected_ids.filter(id => !before.context_selected_ids.includes(id)));
  }
});

test('receipt: lab implementation hashes and temporary wrappers bind the experiment', async () => {
  const { capture, report } = await receipt();
  assert.equal(report.source_stable, true);
  for (const file of capture.lab_files) assert.equal(sha256(await readFile(new URL('../../' + file.path, import.meta.url))), file.sha256);
  assert.deepEqual(capture.emitted_wrappers_sha256,
    Object.fromEntries(Object.entries(EMITTED_WRAPPERS).map(([path, text]) => [path, sha256(text)])));
  const script = fileURLToPath(new URL('../../scripts/retrieval-qualified-lookup-run.mjs', import.meta.url));
  const prefix = fileURLToPath(new URL('../../../../docs/dev/retrieval-qualified-lookup', import.meta.url));
  const child = spawnSync(process.execPath, [script, '--output', prefix], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /refusing to overwrite a retained lookup capture/u);
  assert.equal(child.stdout, '');
});
