import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { sha256, validateRetrievalReachFixtures } from '../../scripts/retrieval-reach-evaluator.mjs';
import { ROOT, INPUT_PATH, EXPECTED_PATH, INPUT_SHA256, EXPECTED_SHA256, FREEZE_PATH,
  variantDocuments, runCompletion, verifyCompletionFreeze, auditRetainedCompletion } from '../../scripts/retrieval-completion-run.mjs';

const readJson = async path => JSON.parse(await readFile(resolve(ROOT, path)));
const fixtureBytes = await readFile(resolve(ROOT, INPUT_PATH));
const expectedBytes = await readFile(resolve(ROOT, EXPECTED_PATH));
const fixture = JSON.parse(fixtureBytes), expected = JSON.parse(expectedBytes);
const packBytes = await readFile(resolve(ROOT, 'modules/browser-rag-ts/demo/public/corpora/threejs-docs.pack.json'));
const pack = JSON.parse(packBytes);

test('completion freeze binds source spans and the exact bounded query plan before retrieval', () => {
  assert.equal(sha256(fixtureBytes), INPUT_SHA256);
  assert.equal(sha256(expectedBytes), EXPECTED_SHA256);
  assert.equal(sha256(packBytes), fixture.corpus.pack_sha256);
  validateRetrievalReachFixtures({
    queries: { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
      cases: fixture.cases.map(({ id, query }) => ({ id, query })) },
    expected, corpus: { ...fixture.corpus, documents: pack.documents },
  });
  assert.deepEqual(fixture.cases.map(row => row.id), ['I2', 'H5', 'F5', 'H3', 'F6', 'N1', 'N2', 'N3', 'N4', 'N5']);
  assert.equal(fixture.cases.filter(row => row.base_source === 'retained-C').length, 5);
  assert.equal(fixture.cases.filter(row => row.base_source === 'fresh-worker').length, 4);
  assert.equal(fixture.cases.filter(row => row.base_source === 'fresh-core').length, 1);
  assert.equal(fixture.derived_controls.length, 4);
  assert.equal(fixture.completion_calls, 14);
  for (const row of fixture.cases) assert.deepEqual(Object.keys(row), ['id', 'query', 'base_source', 'variant']);
});

test('fresh source proposal is preserved independently and every proposed citation matches pinned source bytes', async () => {
  const bytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-completion-fresh-proposal.json'));
  assert.equal(sha256(bytes), fixture.fresh_proposal_sha256);
  const proposal = JSON.parse(bytes), documents = new Map(pack.documents.map(row => [row.path, row]));
  for (const source of proposal.sources) {
    const document = documents.get(source.path);
    assert.equal(sha256(document.content), source.source_sha256);
    assert.equal(Buffer.byteLength(document.content), source.utf8_bytes);
  }
  for (const sourceCase of proposal.cases) {
    const frozen = expected.cases.find(row => row.id === sourceCase.id);
    assert.equal(frozen.query, sourceCase.query);
    for (const passage of sourceCase.required_passages) {
      assert.equal(sha256(passage.text), passage.text_sha256);
      assert.equal(documents.get(passage.path).content.split('\n')
        .slice(passage.start_line - 1, passage.end_line).join('\n'), passage.text);
    }
  }
});

test('base Arm C scorer and selector settings remain pinned; delivery budgets are separate', async () => {
  const prior = await readJson('modules/browser-rag-ts/tests/fixtures/retrieval-combination.json');
  assert.deepEqual(fixture.base_arm_settings, prior.arm_settings.C);
  assert.deepEqual(fixture.options, { ...prior.options, expand: false });
  assert.equal(fixture.options.semantic_enabled, false);
  assert.equal(fixture.options.top_k, 8);
  assert.equal(fixture.budgets.max_context_tokens, 1800);
  assert.equal(fixture.budgets.max_delivered_utf8, 16384);
  assert.equal(fixture.budgets.max_added_passages, 1);
  assert.equal(fixture.budgets.max_per_source, 2);
});

test('scope control changes only the frozen target admission and never its source bytes', () => {
  const before = JSON.stringify(pack);
  const full = variantDocuments(pack, fixture, 'full');
  assert.deepEqual(full, pack.documents);
  const denied = variantDocuments(pack, fixture, 'target_denied');
  assert.equal(denied.length, full.length);
  let changed = 0;
  for (let i = 0; i < full.length; i++) {
    if (full[i].path === 'api/WebXRDepthSensing.md') {
      changed++;
      assert.deepEqual(denied[i], { ...full[i], scopes: ['completion:denied'] });
    } else assert.deepEqual(denied[i], full[i]);
  }
  assert.equal(changed, 1);
  assert.equal(JSON.stringify(pack), before);
  assert.equal(fixture.cases.find(row => row.id === 'N5').base_source, 'fresh-core');
});

test('runner refuses a sealed historical output before preparing a runtime or altering receipts', async () => {
  const oldPath = resolve(ROOT, fixture.retained_inputs.raw_path);
  const before = await readFile(oldPath);
  await assert.rejects(runCompletion(resolve(ROOT, 'docs/dev/retrieval-combination')),
    /refusing to overwrite retained completion artifact/);
  assert.deepEqual(await readFile(oldPath), before);
});

test('CLI rejects unplanned query, scoring, budget and trigger overrides before execution', () => {
  const runner = resolve(ROOT, 'modules/browser-rag-ts/scripts/retrieval-completion-run.mjs');
  for (const args of [
    ['--query', 'tuned question'], ['--top-k', '9'], ['--semantic-weight', '0.2'],
    ['--output', 'unused', '--max-context-tokens', '2000'],
    ['--output', 'unused', '--trigger', 'all-links'],
  ]) {
    const result = spawnSync(process.execPath, [runner, ...args], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no query, scorer, trigger or budget overrides/);
    assert.equal(existsSync(resolve(ROOT, 'unused.raw.json')), false);
  }
});

test('sealed source identity still matches the pre-execution freeze',
  { skip: !existsSync(resolve(ROOT, FREEZE_PATH)) }, async () => {
    const result = await verifyCompletionFreeze();
    assert.equal(result.freeze.planned_fresh_worker_searches, 4);
    assert.equal(result.freeze.planned_fresh_core_searches, 1);
    assert.equal(result.freeze.fresh_queries_executed_before_freeze, 0);
  });

test('retained completion capture independently regrades without searches or Worker requests',
  { skip: !existsSync(resolve(ROOT, 'docs/dev/retrieval-completion.raw.json')) }, async t => {
    const result = await auditRetainedCompletion(resolve(ROOT, 'docs/dev/retrieval-completion.raw.json'),
      resolve(ROOT, 'docs/dev/retrieval-completion.json'));
    assert.equal(result.passed, true);
    assert.equal(result.new_searches, 0);
    assert.equal(result.worker_requests, 0);
    assert.equal(result.audited_rows, 10);
    assert.equal(result.audited_source_controls, 4);
    t.diagnostic(JSON.stringify(result));
  });
