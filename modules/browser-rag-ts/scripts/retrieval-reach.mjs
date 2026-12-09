import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';

const REPO_ROOT = resolve(MODULE_ROOT, '../..');
const FIXTURES = resolve(MODULE_ROOT, 'tests/fixtures');
const PACK = resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function options(argv) {
  const settings = { topK: 2, budget: 1800, check: false, output: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--check') settings.check = true;
    else if (flag === '--top-k') settings.topK = Number(argv[++i]);
    else if (flag === '--max-context-tokens') settings.budget = Number(argv[++i]);
    else if (flag === '--output') settings.output = argv[++i];
    else throw new Error(`Unknown argument: ${flag}`);
  }
  if (!Number.isInteger(settings.topK) || settings.topK < 1 || settings.topK > 100) throw new Error('--top-k must be 1..100');
  if (!Number.isInteger(settings.budget) || settings.budget < 1 || settings.budget > 1800) throw new Error('--max-context-tokens must be 1..1800');
  if (settings.output !== null && (typeof settings.output !== 'string' || !settings.output)) throw new Error('--output requires a path');
  settings.output ??= resolve(MODULE_ROOT, `.artifacts/proof/retrieval-reach/k${settings.topK}-budget${settings.budget}.json`);
  return settings;
}

async function sourceFiles(directory) {
  const paths = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await sourceFiles(path));
    else if (entry.isFile()) paths.push(path);
  }
  return paths;
}

async function sourceIdentity() {
  const paths = [
    ...await sourceFiles(resolve(MODULE_ROOT, 'src')),
    ...['package.json', 'package-lock.json', 'scripts/retrieval-reach.mjs', 'scripts/retrieval-reach-evaluator.mjs',
      'tests/fixtures/retrieval-reach-queries.json', 'tests/fixtures/retrieval-reach-expected.json'].map((path) => resolve(MODULE_ROOT, path)),
  ].sort();
  const files = [];
  for (const path of paths) files.push({ path: relative(REPO_ROOT, path).replaceAll('\\', '/'), sha256: sha256(await readFile(path)) });
  return { sha256: sha256(JSON.stringify(files)), files };
}

function gitState() {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', 'modules/browser-rag-ts', 'corpora/threejs-docs'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    return { head, dirty: Boolean(status), status };
  } catch {
    return { head: null, dirty: null, status: 'Git identity unavailable; source hashes bind this execution.' };
  }
}

function recordTrace(record) {
  return { id: record.id, source_id: record.source_id, path: record.path, heading: String(record.metadata.heading ?? ''), text: record.text };
}

async function main() {
  const config = options(process.argv.slice(2));
  const input = JSON.parse(await readFile(resolve(FIXTURES, 'retrieval-reach-queries.json'), 'utf8'));
  const packBytes = await readFile(PACK);
  const pack = JSON.parse(packBytes.toString('utf8'));
  assert.equal(pack.manifest.identity_sha256, input.corpus.identity_sha256, 'Frozen corpus identity changed');
  assert.equal(sha256(packBytes), input.corpus.pack_sha256, 'Frozen corpus bytes changed');
  assert.equal(pack.documents.length, 921, 'The reach comparison requires the complete frozen corpus');
  const sourceBefore = await sourceIdentity();
  const compiler = await packageBinaryInfo('typescript', 'bin/tsc');

  // Use the existing compiler and focused core tests; never trust stale emitted code.
  const compiled = spawnSync(process.execPath, [resolve(MODULE_ROOT, 'scripts/test.mjs'), 'retrieval'], { cwd: MODULE_ROOT, stdio: 'inherit' });
  if (compiled.error) throw compiled.error;
  if (compiled.status !== 0) throw new Error(`Retrieval test compilation/check failed (${compiled.status})`);
  const built = resolve(MODULE_ROOT, '.artifacts/test-dist/src');
  const [{ handleRequest }, { indexDocument }, { resolveDocumentReferences }, { RagEngine }, { retrievalObservation }, { assertContextMatches, formatContextPacket }] = await Promise.all([
    import(pathToFileURL(resolve(built, 'worker/rag.worker.js'))),
    import(pathToFileURL(resolve(built, 'core/indexing/indexDocument.js'))),
    import(pathToFileURL(resolve(built, 'application/documentReferences.js'))),
    import(pathToFileURL(resolve(built, 'core/retrieval/engine.js'))),
    import(pathToFileURL(resolve(built, 'reports/observations.js'))),
    import(pathToFileURL(resolve(built, 'application/contextPacket.js'))),
  ]);
  let sequence = 0;
  async function request(operation, payload) {
    const request_id = `reach-${++sequence}`;
    const response = await handleRequest({ version: 1, request_id, operation, payload });
    assert.equal(response.status, 'ok', JSON.stringify(response));
    return { id: request_id, result: response.result };
  }

  const diagnosticStarted = performance.now();
  const indexed = [];
  for (const document of pack.documents) {
    const result = await indexDocument(document.content, { format: document.format, path: document.path,
      pocket: 'browser', scopes: ['browser:local'], authority: 'workspace_record', priority: 0 });
    indexed.push(...result.records);
  }
  const records = resolveDocumentReferences(indexed);
  const engine = new RagEngine(records);
  const byId = new Map(records.map((record) => [record.id, record]));
  const diagnosticBuildMs = performance.now() - diagnosticStarted;
  const arms = [{ expand: false, cases: [] }, { expand: true, cases: [] }];
  let importMs;
  let workerDisposed = false;
  let captureError;
  try {
    await request('initialize', undefined);
    const started = performance.now();
    const loaded = (await request('load-documents', { documents: pack.documents })).result;
    importMs = performance.now() - started;
    assert.equal(loaded.documents, pack.documents.length);
    assert.equal(loaded.records, records.length);
    assert.deepEqual(loaded.chunks.map(({ id }) => id).sort(), records.map(({ id }) => id).sort(), 'Worker/core snapshot mismatch');
    for (const queryCase of input.cases) {
      for (const arm of arms) {
        const searchOptions = { mode: 'keyword_only', include_scopes: ['browser:local'], top_k: config.topK,
          max_context_tokens: config.budget, semantic_enabled: false, expand: arm.expand };
        const captured = { id: queryCase.id, query: queryCase.query, options: searchOptions };
        arm.cases.push(captured);
        const core = engine.search(queryCase.query, searchOptions);
        const started = performance.now();
        const search = await request('search', { query: queryCase.query, options: searchOptions });
        const requestMs = performance.now() - started;
        captured.observation = search.result;
        assert.deepEqual(search.result, retrievalObservation(core), 'Worker/core retrieval mismatch');
        const context = (await request('get-context', { query_id: search.id, expected_query: queryCase.query,
          expected_record_ids: search.result.context_selected_ids })).result;
        captured.context = context;
        assertContextMatches(context, search.id, queryCase.query, search.result);
        assert.deepEqual(context.chunks.map(({ id, path, text }) => ({ id, path, text })),
          core.results.map(({ record }) => ({ id: record.id, path: record.path, text: record.text })), 'Worker/core selected text mismatch');
        const references = search.result.candidate_ids.flatMap((id) => {
          const anchor = byId.get(id);
          return anchor.references.map((targetId) => ({ anchor: recordTrace(anchor), target: recordTrace(byId.get(targetId)) }));
        });
        Object.assign(captured, { resolved_references: references,
          selected_text_utf8_bytes: context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text, 'utf8'), 0),
          context_packet_utf8_bytes: Buffer.byteLength(formatContextPacket(context), 'utf8'),
          worker_search_request_ms: requestMs });
      }
    }
  } catch (error) {
    captureError = error;
  } finally {
    try {
      await request('dispose', undefined);
      workerDisposed = true;
    } catch (error) {
      captureError ??= error;
    }
  }
  let sourceStable = false;
  try {
    assert.deepEqual(await sourceIdentity(), sourceBefore, 'Source changed during execution');
    sourceStable = true;
  } catch (error) {
    captureError ??= error;
  }
  const report = {
    schema: 'rag-method-retrieval-reach-v1',
    lane: 'alpha-worker-implementation-under-node-with-core-parity',
    generated_at: new Date().toISOString(), implementation: { ...gitState(), source: sourceBefore },
    runtime: { node: process.version, platform: process.platform, typescript: compiler },
    corpus: { ...pack.manifest, pack_sha256: sha256(packBytes), source_revision: input.corpus.source_revision, records: records.length },
    experiment: { variable: 'expand', top_k: config.topK, mode: 'keyword_only', include_scopes: ['browser:local'], max_context_tokens: config.budget },
    timings: { diagnostic_snapshot_ms: diagnosticBuildMs, worker_import_ms: importMs, note: 'Individual request durations; no repeated latency benchmark.' },
    answer_generation: 'not_run', connector_results: 'not_used', worker_disposed: workerDisposed,
    source_stable: sourceStable,
    capture_error: captureError ? String(captureError.stack ?? captureError) : null,
    resolved_references: 'All outgoing edges of pooled candidates, not an ordered expansion-execution trace.',
    context_tokens: 'Core scalar-count estimates, not tokenizer measurements.', arms,
  };
  await mkdir(dirname(resolve(config.output)), { recursive: true });
  const rawOutput = resolve(config.output).replace(/\.json$/u, '') + '.raw.json';
  await rm(resolve(config.output), { force: true });
  await writeFile(rawOutput, JSON.stringify(report, null, 2) + '\n');
  console.log(`Raw retrieval reach receipt: ${rawOutput}`);
  if (captureError) throw captureError;
  // Persist observations before parsing the evaluator-only answer requirements.
  const expected = JSON.parse(await readFile(resolve(FIXTURES, 'retrieval-reach-expected.json'), 'utf8'));
  const { evaluateRetrievalReach } = await import('./retrieval-reach-evaluator.mjs');
  const corpus = { ...input.corpus, documents: pack.documents };
  for (const arm of arms) arm.evaluation = await evaluateRetrievalReach({ queries: input, expected, cases: arm.cases, records, corpus });
  await writeFile(resolve(config.output), JSON.stringify(report, null, 2) + '\n');
  for (const arm of arms) console.log(JSON.stringify({ expand: arm.expand, top_k: config.topK, ...arm.evaluation.summary,
    cases: arm.evaluation.results.map(({ id, evidence_complete, missing_passage_ids }) => ({ id, evidence_complete, missing_passage_ids })) }));
  console.log(`Retrieval reach receipt: ${resolve(config.output)}`);
  if (config.check && arms.find((arm) => arm.expand).evaluation.summary.failed > 0) process.exitCode = 1;
}

await main();
