import assert from 'node:assert/strict';
import {access, readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
const root = process.cwd();
const {prepareCombinationRuntime, assertNoLabHooks} = await import(pathToFileURL(resolve(root,
  'modules/browser-rag-ts/scripts/retrieval-combination-run.mjs')).href);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const blob = bytes => createHash('sha1').update(Buffer.from('blob ' + bytes.length + '\0')).update(bytes).digest('hex');
const output = resolve(root, 'docs/dev/recovery-2026-12-10/default-contracts.json');
assert.equal(await access(output).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }),
  false, 'refusing to overwrite retained contract receipt');
const expectedFiles = [
  ['contracts/rag-behavior-v2/expected/exact-only.json', '6e9372342474c2e8e4e5d92e4792bad5350beb07'],
  ['contracts/rag-behavior-v2/expected/hybrid.json', '86a1752b00f0cd5f2524db2c3b2e1416083f46ec'],
  ['contracts/rag-behavior-v2/expected/keyword-only.json', '65619bff099297cf65445c96d6bb45545e0fc2a5'],
  ['contracts/rag-behavior-v2/expected/scoped-hybrid.json', '84bfba647ecff1e738cc38d8a80d07aac7d8e79c'],
  ['contracts/rag-behavior-v2/expected/semantic-only.json', '821f043a25acace65b020dd398debb15f6ac3f98'],
  ['contracts/rag-indexing-v1/expected.json', '3da776786a39a4282da1ccdfa68568c885460557'],
];
const source = await readFile(fileURLToPath(import.meta.url), 'utf8');
const receipt = {
  source_ref: '490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589',
  lane: 'default-frozen-contracts-through-instrumented-worker-under-node-with-all-lab-hooks-absent',
  status: 'preparing',
  command: 'node docs/dev/recovery-2026-12-10/verify-default-contracts.mjs',
  command_cwd: '.',
  reproduction: 'Save command_source as a .mjs file and execute it from the repository root. The receipt path must not already exist.',
  command_source: source, command_source_sha256: sha256(source),
  operations: [], expected_files: [], source_proof: null, grading: null,
  hooks: {names: ['alpha.lab.lexicalBm25', 'alpha.lab.allowRepeatedSource', 'alpha.lab.combination',
    'alpha.lab.qualifiedLookup', 'alpha.lab.oneHop'], asserted_absent_before_each_request: true},
  explicit_corpus_search_requests: 0, corpus_load_requests: 0, get_context_requests: 0,
  limits: ['Frozen fixture conformance only; separate from the combination quality campaign.',
    'No Three.js corpus search, answer model, browser transport or consumer behavior is qualified.'],
};
const expectedBytes = new Map();
for (const [path, git] of expectedFiles) {
  const bytes = await readFile(resolve(root, path));
  assert.equal(blob(bytes), git, 'frozen expected Git blob changed: ' + path);
  expectedBytes.set(path, bytes);
  receipt.expected_files.push({path, git_blob_sha: git, utf8_bytes: bytes.length, sha256: sha256(bytes)});
}
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', {flag: 'wx'});
const save = async () => { await writeFile(output, JSON.stringify(receipt, null, 2) + '\n'); };
let runtime = null, initialized = false, disposed = false, failure = null;
try {
  assertNoLabHooks();
  runtime = await prepareCombinationRuntime();
  receipt.source_proof = runtime.proof;
  receipt.status = 'capturing';
  await save();
  const call = async operation => {
    assertNoLabHooks();
    const request = {version: 1, request_id: 'combination-contract-' + (receipt.operations.length + 1), operation};
    const entry = {request, attempted: true};
    receipt.operations.push(entry);
    await save();
    const start = performance.now();
    try {
      const response = await runtime.worker.handleRequest(runtime.protocol.validateRequest(request));
      entry.elapsed_ms = performance.now() - start;
      entry.response = response;
      const serialized = JSON.stringify(response);
      entry.response_serialized_utf8_bytes = Buffer.byteLength(serialized);
      entry.response_sha256 = sha256(serialized);
      await save();
      runtime.protocol.validateResponse(response, operation);
      assert.equal(response.request_id, request.request_id);
      assert.equal(response.status, 'ok', operation + ' failed');
      assertNoLabHooks();
      return response;
    } catch (error) {
      entry.error = error instanceof Error ? error.stack : String(error);
      await save();
      throw error;
    }
  };
  try {
    await call('initialize'); initialized = true;
    await call('run-retrieval-contract');
    await call('run-indexing-contract');
  } finally {
    if (initialized) {
      const response = await call('dispose');
      assert.equal(response.result.disposed, true);
      disposed = true;
    }
  }
  receipt.status = 'captured-before-grading';
  await save();
  const capturedBytes = await readFile(output);
  assert.equal(JSON.parse(capturedBytes).status, 'captured-before-grading');
  receipt.pregrading_capture_sha256 = sha256(capturedBytes);
  receipt.pregrading_capture_utf8_bytes = capturedBytes.length;
  const retrieval = receipt.operations.find(entry => entry.request.operation === 'run-retrieval-contract').response.result;
  const indexing = receipt.operations.find(entry => entry.request.operation === 'run-indexing-contract').response.result;
  assert.equal(retrieval.kind, 'retrieval'); assert.equal(indexing.kind, 'indexing');
  assert.equal(retrieval.results.length, 15); assert.equal(indexing.results.length, 12);
  const expectedRetrieval = new Map();
  for (const [path, bytes] of expectedBytes) {
    if (!path.startsWith('contracts/rag-behavior-v2/')) continue;
    const file = JSON.parse(bytes);
    for (const [id, actual] of Object.entries(file.cases)) {
      const key = file.mode + ':' + id;
      assert.equal(expectedRetrieval.has(key), false);
      expectedRetrieval.set(key, {path, actual});
    }
  }
  assert.equal(expectedRetrieval.size, 15);
  assert.equal(new Set(retrieval.results.map(row => row.mode + ':' + row.id)).size, 15);
  const retrievalRows = retrieval.results.map(row => {
    const key = row.mode + ':' + row.id, expected = expectedRetrieval.get(key);
    assert.ok(expected, 'unexpected retrieval case ' + key);
    assert.deepEqual(row.actual, expected.actual, key);
    return {id: row.id, mode: row.mode, expected_path: expected.path, passed: true,
      actual_sha256: sha256(JSON.stringify(row.actual)), expected_sha256: sha256(JSON.stringify(expected.actual))};
  });
  const expectedIndexing = JSON.parse(expectedBytes.get('contracts/rag-indexing-v1/expected.json')).observations;
  assert.equal(Object.keys(expectedIndexing).length, 12);
  assert.equal(new Set(indexing.results.map(row => row.id)).size, 12);
  const indexingRows = indexing.results.map(row => {
    assert.ok(Object.hasOwn(expectedIndexing, row.id), 'unexpected indexing case ' + row.id);
    assert.deepEqual(row.actual, expectedIndexing[row.id], row.id);
    return {id: row.id, expected_path: 'contracts/rag-indexing-v1/expected.json', passed: true,
      expected_error_case: expectedIndexing[row.id].status === 'error', actual_sha256: sha256(JSON.stringify(row.actual)),
      expected_sha256: sha256(JSON.stringify(expectedIndexing[row.id]))};
  });
  for (const file of receipt.expected_files) assert.equal(sha256(await readFile(resolve(root, file.path))), file.sha256);
  await runtime.verifyUnchanged();
  assertNoLabHooks();
  receipt.grading = {retrieval: {passed: retrievalRows.length, total: 15, cases: retrievalRows},
    indexing: {passed: indexingRows.length, total: 12, cases: indexingRows},
    all_passed: true, exact_actual_expected_equality: true};
  receipt.status = 'passed';
} catch (error) {
  failure = error;
  receipt.status = 'blocked-or-failed';
  receipt.failure = error instanceof Error ? error.stack : String(error);
} finally {
  receipt.initialized = initialized;
  receipt.worker_disposed = disposed;
  if (runtime) {
    try { await runtime.verifyUnchanged(); receipt.sources_unchanged_after_run = true; }
    catch (error) { receipt.sources_unchanged_after_run = false; receipt.source_verification_error = String(error); failure ??= error; receipt.status = 'blocked-or-failed'; }
    await runtime.close();
  }
  receipt.counts = {worker_requests: receipt.operations.length,
    responses: receipt.operations.filter(entry => entry.response).length,
    successful_responses: receipt.operations.filter(entry => entry.response?.status === 'ok').length,
    retrieval_contract_operations: receipt.operations.filter(entry => entry.request.operation === 'run-retrieval-contract').length,
    indexing_contract_operations: receipt.operations.filter(entry => entry.request.operation === 'run-indexing-contract').length,
    explicit_search_operations: receipt.operations.filter(entry => entry.request.operation === 'search').length};
  await save();
}
const finalBytes = await readFile(output);
console.log(JSON.stringify({output, status: receipt.status, utf8_bytes: finalBytes.length, sha256: sha256(finalBytes),
  counts: receipt.counts, retrieval_passed: receipt.grading?.retrieval.passed ?? null,
  indexing_passed: receipt.grading?.indexing.passed ?? null, worker_disposed: disposed}));
if (failure) {console.error(failure instanceof Error ? failure.stack : String(failure)); process.exitCode = 1;}
