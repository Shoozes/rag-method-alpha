import assert from 'node:assert/strict';
import { access, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT } from './tool.mjs';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { citeLexicalChunk } from './retrieval-lexical-bm25.mjs';
import { prepareCombinationRuntime, installCombinationArm, clearCombinationHooks,
  compactObservation, hydrateCombinationRun, assertNoLabHooks } from './retrieval-combination-run.mjs';
import { capturedDelivery } from './retrieval-combination-audit.mjs';
import { completeContext, COMPLETION_RULE } from './retrieval-completion.mjs';
import { auditCompletion } from './retrieval-completion-audit.mjs';

export const ROOT = resolve(MODULE_ROOT, '../..');
export const INSPECTION_REF = 'ac77a2ffc62018a5db425c518ea0f11956cc0ebd';
export const INPUT_PATH = 'modules/browser-rag-ts/tests/fixtures/retrieval-completion.json';
export const EXPECTED_PATH = 'modules/browser-rag-ts/tests/fixtures/retrieval-completion-expected.json';
export const INPUT_SHA256 = '0829023bef2c302b481a74cf0067744d4dde16dacd9f4c27f25c386866ccb763';
export const EXPECTED_SHA256 = 'ae2208843b6aa5cb2632604a2ffd89e2da598e59a9bb4a0e31aff553d701ce0d';
export const FREEZE_PATH = 'docs/dev/retrieval-completion-freeze.json';
const sourcePaths = [
  'modules/browser-rag-ts/scripts/retrieval-completion.mjs',
  'modules/browser-rag-ts/scripts/retrieval-completion-run.mjs',
  'modules/browser-rag-ts/scripts/retrieval-completion-audit.mjs',
  'modules/browser-rag-ts/tests/artifact/retrieval-completion.test.mjs',
  'modules/browser-rag-ts/tests/artifact/retrieval-completion-audit.test.mjs',
  'modules/browser-rag-ts/tests/artifact/retrieval-completion-run.test.mjs',
  INPUT_PATH, EXPECTED_PATH, 'docs/dev/retrieval-completion-fresh-proposal.json',
];
const sortedSummary = ids => ({ count: ids.length,
  sha256_of_compact_json: sha256(JSON.stringify([...ids].sort())) });
const serialize = (context, citations) => capturedDelivery(context, citations).delivered;

export function deliveryBytes(context, citations) {
  const framed = capturedDelivery(context, citations);
  return {
    selected_bodies_utf8: context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
    context_packet_utf8: Buffer.byteLength(framed.packet),
    citation_frame_utf8: Buffer.byteLength(framed.citationFrame),
    delivered_utf8: Buffer.byteLength(framed.delivered),
  };
}

async function mustNotExist(path) {
  assert.equal(await access(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  }), false, 'refusing to overwrite retained completion artifact: ' + path);
}

async function sourceFiles(paths) {
  return Promise.all(paths.map(async path => {
    const bytes = await readFile(resolve(ROOT, path));
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  }));
}

async function inputs() {
  const fixtureBytes = await readFile(resolve(ROOT, INPUT_PATH));
  const expectedBytes = await readFile(resolve(ROOT, EXPECTED_PATH));
  assert.equal(sha256(fixtureBytes), INPUT_SHA256, 'frozen completion inputs changed');
  assert.equal(sha256(expectedBytes), EXPECTED_SHA256, 'frozen completion evaluator changed');
  const fixture = JSON.parse(fixtureBytes);
  assert.equal(fixture.inspection_ref, INSPECTION_REF);
  assert.deepEqual(fixture.budgets, COMPLETION_RULE.limits);
  assert.equal(fixture.planned_fresh_worker_searches, 4);
  assert.equal(fixture.planned_fresh_core_searches, 1);
  const retainedRawBytes = await readFile(resolve(ROOT, fixture.retained_inputs.raw_path));
  assert.equal(sha256(retainedRawBytes), fixture.retained_inputs.raw_sha256);
  const proposalBytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-completion-fresh-proposal.json'));
  assert.equal(sha256(proposalBytes), fixture.fresh_proposal_sha256);
  return { fixture, fixtureBytes, expectedBytes, retainedRawBytes,
    retainedRaw: JSON.parse(retainedRawBytes), proposalBytes };
}

/** Run before any fresh search. Later execution refuses changed rule, inputs or source bytes. */
export async function freezeCompletion() {
  const path = resolve(ROOT, FREEZE_PATH);
  await mustNotExist(path);
  const data = await inputs();
  const proof = {
    schema: 'alpha-conditional-completion-freeze-v1',
    inspection_ref: INSPECTION_REF, frozen_at_utc: new Date().toISOString(),
    fixture_sha256: INPUT_SHA256, expected_sha256: EXPECTED_SHA256,
    rule: COMPLETION_RULE, rule_sha256: sha256(JSON.stringify(COMPLETION_RULE)),
    source_files: await sourceFiles(sourcePaths),
    retained_raw_sha256: sha256(data.retainedRawBytes),
    fresh_proposal_sha256: sha256(data.proposalBytes),
    fresh_queries_executed_before_freeze: 0,
    planned_cases: data.fixture.cases.map(({ id, base_source, variant }) => ({ id, base_source, variant })),
    planned_source_controls: data.fixture.derived_controls.map(row => row.id),
    planned_fresh_worker_searches: 4, planned_fresh_core_searches: 1,
    note: 'Cases, exact required spans, trigger and budgets fixed before fresh retrieval. Source-only proposal is separate from retrieval inputs.',
  };
  await writeFile(path, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
  return proof;
}

export async function verifyCompletionFreeze() {
  const data = await inputs(), bytes = await readFile(resolve(ROOT, FREEZE_PATH));
  const freeze = JSON.parse(bytes);
  assert.equal(freeze.schema, 'alpha-conditional-completion-freeze-v1');
  assert.equal(freeze.inspection_ref, INSPECTION_REF);
  assert.equal(freeze.fixture_sha256, INPUT_SHA256);
  assert.equal(freeze.expected_sha256, EXPECTED_SHA256);
  assert.equal(freeze.fresh_queries_executed_before_freeze, 0);
  assert.deepEqual(freeze.rule, COMPLETION_RULE);
  assert.equal(freeze.rule_sha256, sha256(JSON.stringify(COMPLETION_RULE)));
  assert.deepEqual(freeze.source_files, await sourceFiles(sourcePaths), 'completion source changed after freeze');
  assert.equal(freeze.retained_raw_sha256, sha256(data.retainedRawBytes));
  return { ...data, freeze, freezeBytes: bytes };
}

export function variantDocuments(pack, fixture, variant) {
  const settings = fixture.variants[variant];
  assert.ok(settings, 'unknown frozen corpus view');
  const overrides = new Map(settings.scope_changes.map(row => [row.path, row.scopes]));
  for (const path of overrides.keys()) assert.equal(pack.documents.filter(row => row.path === path).length, 1);
  return pack.documents.map(document => overrides.has(document.path)
    ? { ...document, scopes: [...overrides.get(document.path)] } : document);
}

export async function prepareCompletionRecords(runtime, fixture) {
  const selection = await runtime.load('core/retrieval/selection.js');
  const recordsByVariant = {}, views = {}, indexes = {};
  for (const variant of Object.keys(fixture.variants)) {
    const started = performance.now(), documents = variantDocuments(runtime.pack, fixture, variant);
    const imported = await runtime.importDocuments(documents);
    const engine = new runtime.core.RagEngine(imported);
    const records = engine.records, importMs = performance.now() - started;
    recordsByVariant[variant] = records;
    const viewStarted = performance.now();
    const admitted = records.filter(record =>
      runtime.core.allowedByScope(record, fixture.options.include_scopes, fixture.options.exclude_scopes ?? [])
      && runtime.core.allowedByAuthority(record, fixture.options.authority_policy));
    const headings = admitted.map(record => ({ id: record.id, source_id: record.source_id,
      path: record.path, metadata: { heading: String(record.metadata.heading ?? '') } }));
    const metadata = { count: headings.length, build_ms: performance.now() - viewStarted,
      sha256: sha256(JSON.stringify(headings)) };
    views[variant] = { engine, admitted, headings, byId: new Map(admitted.map(record => [record.id, record])),
      metadata };
    indexes[variant] = { documents: documents.length, records: records.length,
      stored_ids: sortedSummary(records.map(record => record.id)),
      admitted_ids: sortedSummary(admitted.map(record => record.id)),
      record_stream_sha256: sha256(JSON.stringify(records)), import_and_core_construction_ms: importMs,
      metadata_view: metadata,
      note: 'Records reindexed from the pinned pack for scoped lookup and source verification; no corpus search in this setup.' };
  }
  return { recordsByVariant, views, indexes, selection };
}

function chunkOf(record) {
  return { id: record.id, source_id: record.source_id, path: record.path || record.source_name,
    heading: String(record.metadata.heading ?? 'Overview'), text: record.text };
}

async function createJournal(path, header) {
  const handle = await open(path, 'wx'), entries = [];
  let closed = false;
  const append = async entry => {
    assert.equal(closed, false, 'journal closed');
    const value = { sequence: entries.length, ...entry };
    await handle.write(JSON.stringify(value) + '\n');
    await handle.sync();
    entries.push(value);
    return value.sequence;
  };
  const snapshot = () => {
    const bytes = Buffer.from(entries.map(row => JSON.stringify(row) + '\n').join(''));
    return { entries: structuredClone(entries), event_count: entries.length,
      utf8_bytes: bytes.length, sha256: sha256(bytes) };
  };
  const close = async () => { if (!closed) { closed = true; await handle.close(); } };
  await append({ event: 'header', ...header });
  return { append, snapshot, close };
}

export async function runCompletion(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json');
  const partialPath = resolve(output + '.partial.jsonl');
  for (const path of [rawPath, reportPath, partialPath]) await mustNotExist(path);
  const data = await verifyCompletionFreeze();
  const runtime = await prepareCombinationRuntime(), { fixture } = data;
  let journal;
  try {
    assert.deepEqual(fixture.corpus, runtime.fixture.corpus);
    assert.deepEqual(fixture.base_arm_settings, runtime.fixture.arm_settings.C);
    assert.deepEqual(fixture.options, { ...runtime.fixture.options, expand: false });
    assert.equal(runtime.proof.implementation_manifest_sha256, data.retainedRaw.proof.implementation_manifest_sha256);
    assert.deepEqual(runtime.proof.lab_files, data.retainedRaw.proof.lab_files);
    const prepared = await prepareCompletionRecords(runtime, fixture);
    const { recordsByVariant, views, indexes, selection } = prepared;
    assert.deepEqual(indexes.full.stored_ids, data.retainedRaw.loads.full.sorted_chunk_ids);
    const documentsByPath = new Map(runtime.pack.documents.map(document => [document.path, document]));
    await mkdir(dirname(partialPath), { recursive: true });
    journal = await createJournal(partialPath, { trial: 'conditional-completion-v1',
      inspection_ref: INSPECTION_REF, fixture_sha256: INPUT_SHA256, expected_sha256: EXPECTED_SHA256,
      freeze_sha256: sha256(data.freezeBytes), expected_worker_searches: 4, expected_core_searches: 1 });
    let sequence = 0, workerSearches = 0, coreSearches = 0, initialized = false, disposed = false, rawSaved = false;
    const runs = [], controls = [], loads = [];
    const request = async (operation, payload) => {
      if (operation === 'search') assert.ok(++workerSearches <= fixture.planned_fresh_worker_searches);
      const message = { version: 1, request_id: 'completion-' + (++sequence), operation,
        ...(payload === undefined ? {} : { payload }) };
      const visible = operation === 'load-documents' ? { ...message, payload: {
        documents_omitted: { count: payload.documents.length,
          documents_sha256: sha256(JSON.stringify(payload.documents)) } } } : message;
      await journal.append({ event: 'request', request: visible });
      const started = performance.now();
      const response = await runtime.worker.handleRequest(runtime.protocol.validateRequest(message));
      const elapsed = performance.now() - started;
      let saved = response;
      if (response.status === 'ok' && operation === 'search') saved = { ...response, result: compactObservation(response.result) };
      if (response.status === 'ok' && operation === 'load-documents') saved = { ...response, result: {
        documents: response.result.documents, records: response.result.records,
        source_utf8_bytes: response.result.source_utf8_bytes,
        sorted_chunk_ids: sortedSummary(response.result.chunks.map(row => row.id)) } };
      const event = await journal.append({ event: 'response', request_id: message.request_id, operation,
        response: saved, stored_response_sha256: sha256(JSON.stringify(saved)),
        complete_response_sha256: sha256(JSON.stringify(response)), elapsed_ms: elapsed });
      assert.equal(response.status, 'ok', 'Worker request failed: ' + JSON.stringify(response));
      runtime.protocol.validateResponse(response, operation);
      return { request: message, response, event, elapsed_ms: elapsed };
    };
    const sealAndComplete = async (spec, base) => {
      const view = views[spec.variant], reads = [];
      const baseHash = sha256(JSON.stringify(base));
      await journal.append({ event: 'base_sealed', id: spec.id, base_sha256: baseHash, base });
      await journal.append({ event: 'completion_request', id: spec.id, query: spec.query, base_sha256: baseHash });
      const result = await completeContext({
        baseContext: base.context, baseCitations: base.citations, eligibleHeadings: view.headings,
        limits: fixture.budgets, serialize,
        readPassage: async id => {
          assert.equal(reads.length, 0, 'second passage read');
          const record = view.byId.get(id);
          assert.ok(record, 'passage is outside admitted view');
          assert.ok(runtime.core.allowedByScope(record, fixture.options.include_scopes, fixture.options.exclude_scopes ?? []));
          assert.ok(runtime.core.allowedByAuthority(record, fixture.options.authority_policy));
          const chunk = chunkOf(record), started = performance.now(), source = documentsByPath.get(record.path);
          assert.ok(source, 'missing pinned source');
          const citation = citeLexicalChunk(chunk, source, fixture.corpus.source_revision);
          const read = { record_id: id, utf8_bytes: Buffer.byteLength(chunk.text), text_sha256: sha256(chunk.text),
            source_binding_reads: 1, source_binding_utf8_bytes: Buffer.byteLength(source.content),
            source_binding_ms: performance.now() - started,
            passage: { chunk, citation, estimated_tokens: selection.estimatedContextTokens({ record }) },
            note: 'One in-memory indexed passage fetch plus one binding against an already-loaded source document; not disk I/O.' };
          reads.push(read);
          await journal.append({ event: 'passage_read', id: spec.id, ...read });
          return read.passage;
        },
      });
      assert.equal(sha256(JSON.stringify(base)), baseHash, 'completion mutated sealed base');
      const completion = { context: result.context, citations: result.citations,
        delivery_sha256: sha256(result.delivery), bytes: deliveryBytes(result.context, result.citations),
        trace: result.trace };
      assert.equal(completion.trace.extra_passage_reads, reads.length);
      await journal.append({ event: 'completion_response', id: spec.id,
        result_sha256: sha256(JSON.stringify(completion)), result: completion });
      return { id: spec.id, kind: spec.base_source ?? 'source-anchored-control', variant: spec.variant,
        query: spec.query, options: fixture.options, base, completion, reads,
        metadata_view: view.metadata };
    };
    try {
      await request('initialize'); initialized = true;
      const loaded = await request('load-documents', { documents: runtime.pack.documents });
      assert.deepEqual(sortedSummary(loaded.response.result.chunks.map(row => row.id)), indexes.full.stored_ids);
      loads.push({ variant: 'full', operation: 'Worker load-documents', elapsed_ms: loaded.elapsed_ms,
        documents: loaded.response.result.documents, records: loaded.response.result.records,
        source_utf8_bytes: loaded.response.result.source_utf8_bytes, response_event: loaded.event });
      for (const spec of fixture.cases) {
        let base;
        if (spec.base_source === 'retained-C') {
          const matches = data.retainedRaw.runs.filter(row => row.id === spec.id && row.size === 'full' && row.arm === 'C');
          assert.equal(matches.length, 1);
          const old = hydrateCombinationRun(data.retainedRaw, matches[0]);
          assert.equal(old.query, spec.query);
          assert.deepEqual(old.observation.eligible_ids_summary, indexes.full.admitted_ids);
          base = { observation: old.observation, context: old.context, citations: old.citations,
            delivery_sha256: old.delivery_sha256, bytes: deliveryBytes(old.context, old.citations),
            timing: { kind: 'historical-retained-C', ...old.timing },
            lexical: old.lexical, route: old.route,
            origin: { kind: 'retained-C', source_path: fixture.retained_inputs.raw_path,
              source_sha256: sha256(data.retainedRawBytes), source_key: { id: spec.id, size: 'full', arm: 'C' },
              search_event: old.search_event, context_event: old.context_event } };
        } else if (spec.base_source === 'fresh-worker') {
          assert.equal(spec.variant, 'full', 'Worker does not support per-document scope overrides');
          const hooks = installCombinationArm({ arm_settings: { C: fixture.base_arm_settings } }, { query: spec.query }, 'C');
          let searched;
          try { searched = await request('search', { query: spec.query, options: fixture.options }); }
          finally { clearCombinationHooks(); }
          const delivered = await request('get-context', { query_id: searched.request.request_id,
            expected_query: spec.query, expected_record_ids: searched.response.result.context_selected_ids });
          runtime.context.assertContextMatches(delivered.response.result, searched.request.request_id,
            spec.query, searched.response.result);
          assert.deepEqual(sortedSummary(searched.response.result.eligible_ids), indexes.full.admitted_ids);
          const started = performance.now();
          const citations = delivered.response.result.chunks.map(chunk =>
            citeLexicalChunk(chunk, documentsByPath.get(chunk.path), fixture.corpus.source_revision));
          base = { observation: compactObservation(searched.response.result), context: delivered.response.result,
            citations, delivery_sha256: sha256(serialize(delivered.response.result, citations)),
            bytes: deliveryBytes(delivered.response.result, citations),
            timing: { kind: 'fresh-worker', search_ms: searched.elapsed_ms, get_context_ms: delivered.elapsed_ms,
              citation_binding_ms: performance.now() - started },
            lexical: hooks.lexical.snapshot(searched.response.result.candidate_ids), route: hooks.route.snapshot(),
            origin: { kind: 'fresh-worker', search_event: searched.event, context_event: delivered.event } };
        } else {
          assert.equal(spec.base_source, 'fresh-core');
          assert.ok(++coreSearches <= fixture.planned_fresh_core_searches);
          const queryId = 'completion-core-' + coreSearches;
          await journal.append({ event: 'core_request', request: { query_id: queryId,
            query: spec.query, options: fixture.options } });
          const hooks = installCombinationArm({ arm_settings: { C: fixture.base_arm_settings } }, { query: spec.query }, 'C');
          const started = performance.now();
          let response;
          try { response = views[spec.variant].engine.search(spec.query, fixture.options); }
          finally { clearCombinationHooks(); }
          const elapsed = performance.now() - started, observation = runtime.core.retrievalObservation(response);
          const context = { query: spec.query, query_id: queryId, estimated_tokens: response.context_tokens,
            chunks: response.results.map(value => chunkOf(value.record)) };
          assert.deepEqual(sortedSummary(response.eligible_ids), indexes[spec.variant].admitted_ids);
          const event = await journal.append({ event: 'core_response', request_id: queryId,
            response: { observation: compactObservation(observation), context },
            complete_core_response_sha256: sha256(JSON.stringify(response)), elapsed_ms: elapsed });
          const citations = context.chunks.map(chunk =>
            citeLexicalChunk(chunk, documentsByPath.get(chunk.path), fixture.corpus.source_revision));
          base = { observation: compactObservation(observation), context, citations,
            delivery_sha256: sha256(serialize(context, citations)), bytes: deliveryBytes(context, citations),
            timing: { kind: 'fresh-core-target-scope-control', search_ms: elapsed },
            lexical: hooks.lexical.snapshot(observation.candidate_ids), route: hooks.route.snapshot(),
            origin: { kind: 'fresh-core', core_event: event } };
        }
        runs.push(await sealAndComplete(spec, base));
        console.log('Captured frozen case ' + spec.id + ' (' + spec.base_source + ')');
      }
      for (const spec of fixture.derived_controls) {
        const view = views[spec.variant];
        const records = spec.anchors.map(anchor => {
          const matches = view.admitted.filter(record => record.path === anchor.path
            && String(record.metadata.heading ?? '') === anchor.heading);
          assert.equal(matches.length, 1, 'source control anchor is not unique: ' + spec.id);
          return matches[0];
        });
        const context = { query_id: 'completion-source-control-' + spec.id, query: spec.query,
          estimated_tokens: records.reduce((sum, record) => sum + selection.estimatedContextTokens({ record }), 0),
          chunks: records.map(chunkOf) };
        const citations = context.chunks.map(chunk =>
          citeLexicalChunk(chunk, documentsByPath.get(chunk.path), fixture.corpus.source_revision));
        const base = { observation: null, context, citations,
          delivery_sha256: sha256(serialize(context, citations)), bytes: deliveryBytes(context, citations),
          timing: { kind: 'source-anchored-control-not-retrieval' },
          origin: { kind: 'source-anchored-control', anchors: spec.anchors } };
        controls.push(await sealAndComplete(spec, base));
      }
      await request('dispose'); disposed = true;
      assert.equal(workerSearches, fixture.planned_fresh_worker_searches);
      assert.equal(coreSearches, fixture.planned_fresh_core_searches);
      assert.equal(runs.length + controls.length, fixture.completion_calls);
      await runtime.verifyUnchanged(); await verifyCompletionFreeze(); assertNoLabHooks();
      const raw = { schema: 'alpha-conditional-completion-raw-v1', inspection_ref: INSPECTION_REF,
        fixture_sha256: INPUT_SHA256, expected_sha256: EXPECTED_SHA256,
        freeze_sha256: sha256(data.freezeBytes), freeze: data.freeze,
        proof: runtime.proof, source_files: data.freeze.source_files, rule: COMPLETION_RULE,
        options: fixture.options, budgets: fixture.budgets, corpus: fixture.corpus,
        retained_raw_sha256: sha256(data.retainedRawBytes), indexes, loads,
        native_journal: journal.snapshot(), runs, controls,
        counts: { retained_C_bases: fixture.retained_base_count, fresh_worker_searches: workerSearches,
          fresh_worker_get_contexts: workerSearches, fresh_core_searches: coreSearches,
          completion_calls: runs.length + controls.length,
          extra_passage_reads: [...runs, ...controls].reduce((sum, row) => sum + row.reads.length, 0) },
        cold_named_input_bytes: { fixture: data.fixtureBytes.length, evaluator_unparsed: data.expectedBytes.length,
          corpus_pack: runtime.packBytes.length, retained_raw: data.retainedRawBytes.length,
          source_proposal: data.proposalBytes.length, freeze: data.freezeBytes.length,
          prior_runtime_fixture: runtime.fixtureBytes.length, prior_runtime_evaluator_unused: runtime.expectedBytes.length },
        initialized, worker_disposed: disposed, historical_campaigns_rerun: false,
        browser_transport: 'not_run', answer_model: 'not_run',
        note: 'Raw capture saved before parsing the new evaluator. Retained bases are reused; completion is separate from Worker selection. Source binding is in-memory, not disk I/O. Body estimates and framed UTF8 caps are distinct. Full core/search/load hashes remain recorded where responses are compacted.' };
      const rawBytes = Buffer.from(JSON.stringify(raw) + '\n');
      await mkdir(dirname(rawPath), { recursive: true });
      const saved = await open(rawPath, 'wx');
      try { await saved.write(rawBytes); await saved.sync(); } finally { await saved.close(); }
      assert.deepEqual(await readFile(rawPath), rawBytes);
      rawSaved = true; await journal.close(); await rm(partialPath);
      console.log('Raw completion capture sealed: ' + sha256(rawBytes));
      const audit = auditCompletion({ raw, fixture, expected: JSON.parse(data.expectedBytes), pack: runtime.pack,
        recordsByVariant, retainedRaw: data.retainedRaw, fixtureBytes: data.fixtureBytes,
        expectedBytes: data.expectedBytes, retainedRawBytes: data.retainedRawBytes });
      const report = { ...audit, schema: 'alpha-conditional-completion-report-v1', inspection_ref: INSPECTION_REF,
        raw_sha256: sha256(rawBytes), raw_bytes: rawBytes.length,
        fixture_sha256: INPUT_SHA256, expected_sha256: EXPECTED_SHA256 };
      await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      console.log(JSON.stringify({ qualification: report.qualification, counts: raw.counts }));
      return report;
    } catch (error) {
      if (!rawSaved) {
        await journal.append({ event: 'failure', message: error.stack ?? String(error) });
      }
      throw error;
    } finally {
      clearCombinationHooks();
      if (initialized && !disposed) {
        try {
          await journal.append({ event: 'cleanup_attempt', operation: 'dispose' });
          await request('dispose');
          disposed = true;
          await journal.append({ event: 'cleanup_result', operation: 'dispose', passed: true });
        } catch (error) {
          await journal.append({ event: 'cleanup_result', operation: 'dispose', passed: false,
            message: error.stack ?? String(error) });
        }
      }
    }
  } finally {
    try { if (journal) await journal.close(); }
    finally { await runtime.close(); }
  }
}

/** Reindex frozen source for an independent audit; issue no searches or Worker requests. */
export async function auditRetainedCompletion(rawPath, reportPath) {
  const data = await verifyCompletionFreeze(), runtime = await prepareCombinationRuntime();
  try {
    const prepared = await prepareCompletionRecords(runtime, data.fixture);
    const rawBytes = await readFile(resolve(rawPath)), raw = JSON.parse(rawBytes);
    const report = JSON.parse(await readFile(resolve(reportPath)));
    assert.equal(report.raw_sha256, sha256(rawBytes));
    assert.equal(raw.freeze_sha256, sha256(data.freezeBytes), 'capture freeze identity mismatch');
    assert.deepEqual(raw.freeze, data.freeze, 'captured freeze differs from sealed freeze');
    assert.deepEqual(raw.source_files, data.freeze.source_files);
    assert.deepEqual(raw.rule, COMPLETION_RULE);
    for (const key of ['implementation_manifest_sha256', 'compiled_source_files', 'typecheck',
      'lab_files', 'emitted_original_engine_sha256', 'emitted_lab_engine_sha256',
      'emitted_original_selection_sha256', 'emitted_lab_selection_sha256', 'typescript']) {
      assert.deepEqual(raw.proof[key], runtime.proof[key], 'runtime proof changed: ' + key);
    }
    const audit = auditCompletion({ raw, fixture: data.fixture, expected: JSON.parse(data.expectedBytes),
      pack: runtime.pack, recordsByVariant: prepared.recordsByVariant, retainedRaw: data.retainedRaw,
      fixtureBytes: data.fixtureBytes, expectedBytes: data.expectedBytes, retainedRawBytes: data.retainedRawBytes });
    assert.deepEqual(report, { ...audit, schema: 'alpha-conditional-completion-report-v1', inspection_ref: INSPECTION_REF,
      raw_sha256: sha256(rawBytes), raw_bytes: rawBytes.length,
      fixture_sha256: INPUT_SHA256, expected_sha256: EXPECTED_SHA256 });
    await runtime.verifyUnchanged();
    return { passed: true, new_searches: 0, worker_requests: 0, qualification: audit.qualification,
      raw_sha256: sha256(rawBytes), audited_rows: raw.runs.length, audited_source_controls: raw.controls.length };
  } finally { await runtime.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--freeze') {
      const result = await freezeCompletion();
      console.log(JSON.stringify({ freeze: FREEZE_PATH, sources: result.source_files.length,
        fixture_sha256: result.fixture_sha256, expected_sha256: result.expected_sha256 }));
    } else if (args.length === 2 && args[0] === '--output' && args[1]) {
      await runCompletion(args[1]);
    } else if (args.length === 5 && args[0] === '--audit' && args[1] === '--raw' && args[3] === '--report') {
      console.log(JSON.stringify(await auditRetainedCompletion(args[2], args[4]), null, 2));
    } else throw new Error('usage: retrieval-completion-run.mjs --freeze | --output <new-prefix> | --audit --raw <capture> --report <report>; no query, scorer, trigger or budget overrides');
  } catch (error) { console.error(error.stack ?? String(error)); process.exitCode = 1; }
}
