import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT } from './tool.mjs';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { citeLexicalChunk } from './retrieval-lexical-bm25.mjs';
import { createLexicalJournal } from './retrieval-lexical-bm25-run.mjs';
import { createCachedLexicalSession, createGenerationCache } from './retrieval-combination-cache.mjs';
import { prepareCombinationRuntime, combinationOptions, installCombinationArm, clearCombinationHooks,
  compactObservation, sourceDocuments, FIXTURE_SHA256, INSPECTION_REF } from './retrieval-combination-run.mjs';

export const SCALE_FIXTURE_PATH = 'tests/fixtures/retrieval-combination-scale.json';
export const SCALE_FIXTURE_SHA256 = '88f7ce0f80a76acda35fb85108e1e46e8b32f18ab4b464b91a6cfcd134919a83';
const SELF_PATH = 'scripts/retrieval-combination-scale.mjs';
const SYNTHETIC_SCHEMA = 'alpha-combination-scale-v1';
const memory = () => {
  const value = process.memoryUsage();
  return { heap_used_bytes: value.heapUsed, heap_total_bytes: value.heapTotal, rss_bytes: value.rss,
    external_bytes: value.external, array_buffers_bytes: value.arrayBuffers };
};

export function syntheticScaleRecord(template, index, variant, packSha256) {
  assert.ok(['large_denied', 'large_admitted'].includes(variant), 'unknown synthetic variant');
  assert.ok(Number.isInteger(index) && index >= 0 && index < 50000, 'invalid replica index');
  assert.ok(template && typeof template.id === 'string' && typeof template.text === 'string', 'invalid template');
  const digest = kind => sha256([SYNTHETIC_SCHEMA, kind, packSha256, index, template.id].join('\n'));
  const path = '__alpha_scale__/' + String(index).padStart(6, '0') + '/' + template.path;
  const scopes = variant === 'large_denied' ? ['alpha:stress-private'] : ['browser:local'];
  return { ...template, id: digest('record'), source_id: digest('source'), source_name: path, path,
    scopes, scope: scopes[0], references: [], metadata: { ...template.metadata,
      source_url: 'fixture://' + SYNTHETIC_SCHEMA + '/' + index,
      alpha_scale: { synthetic: true, replica_index: index, template_record_id: template.id } } };
}

export function buildSyntheticScaleRecords(originals, count, variant, packSha256) {
  assert.ok(Array.isArray(originals) && originals.length, 'original records are required');
  assert.ok(Number.isInteger(count) && count >= originals.length && count <= 50000, 'synthetic count exceeds frozen core boundary');
  const records = [...originals], synthetic = new Map();
  for (let index = 0; records.length < count; index += 1) {
    const record = syntheticScaleRecord(originals[index % originals.length], index, variant, packSha256);
    records.push(record); synthetic.set(record.id, record);
  }
  assert.equal(new Set(records.map(record => record.id)).size, records.length, 'synthetic record identity collision');
  return { records, synthetic };
}

/** Streaming identity avoids materializing a second complete serialized record set. */
export function scaleRecordIdentity(records) {
  const hash = createHash('sha256');
  let bytes = 0;
  for (const record of records) {
    const text = JSON.stringify(record) + '\n';
    bytes += Buffer.byteLength(text); hash.update(text);
  }
  return { sha256: hash.digest('hex'), serialized_record_stream_utf8_bytes: bytes,
    encoding: 'UTF8 JSON.stringify(record) followed by LF, in actual engine.records order.' };
}

export function scaleCitation(chunk, originals, synthetic, documents, revision) {
  const original = originals.get(chunk.id);
  if (original) {
    assert.equal(chunk.source_id, original.source_id);
    assert.equal(chunk.text, original.text);
    assert.equal(chunk.path, original.path || original.source_name);
    return { kind: 'pinned_source', ...citeLexicalChunk(chunk, documents.get(chunk.path), revision) };
  }
  const record = synthetic.get(chunk.id), meta = record?.metadata?.alpha_scale;
  assert.ok(record && meta?.synthetic === true, 'unknown selected source');
  assert.equal(chunk.source_id, record.source_id);
  assert.equal(chunk.text, record.text);
  assert.equal(chunk.path, record.path);
  return { kind: 'synthetic_fixture', record_id: chunk.id, source_id: chunk.source_id, path: chunk.path,
    fixture_locator: 'fixture://' + SYNTHETIC_SCHEMA + '/' + meta.replica_index,
    replica_index: meta.replica_index, template_record_id: meta.template_record_id,
    text_sha256: sha256(chunk.text), source_url: null };
}

function contextFromCore(response, requestId, query) {
  const heading = value => {
    const source = String(value || 'Overview');
    if (source.length <= 512) return source;
    let result = '';
    for (const scalar of source) { if (result.length + scalar.length + 1 > 512) break; result += scalar; }
    return result + '…';
  };
  return { query, query_id: requestId, estimated_tokens: response.context_tokens,
    chunks: response.results.map(({ record }) => ({ id: record.id, source_id: record.source_id,
      path: record.path || record.source_name, heading: heading(record.metadata.heading), text: record.text })) };
}

export function compactScaleRoute(route) { return structuredClone(route); }

export function hydrateScaleRun(raw, row) {
  const event = raw.core_journal.entries[row.response_event];
  assert.equal(event?.event, 'response', 'missing captured response');
  assert.equal(event.operation, 'search');
  assert.equal(event.request_id, row.query_id);
  assert.equal(event.response.status, 'ok');
  return { ...row, observation: event.response.result.observation, context: event.response.result.context };
}

export function scaleEquivalenceProjection(run) {
  const { core_context_json_utf8, ...stableBytes } = run.bytes;
  return { query: run.query, options: run.options, observation: run.observation,
    context: { query: run.context.query, estimated_tokens: run.context.estimated_tokens, chunks: run.context.chunks },
    citations: run.citations, citation_errors: run.citation_errors, context_packet: run.context_packet,
    citation_frame: run.citation_frame, delivery_sha256: run.delivery_sha256, bytes: stableBytes,
    lexical: Object.fromEntries(['arm', 'query_terms', 'admitted_count', 'admitted_ids_sha256', 'scored_count',
      'complete_lexical_rows_sha256', 'candidate_lexical_rows', 'stats'].map(key => [key, run.lexical[key]])),
    route: run.route };
}

export function scaleRequestSchedule(plan) {
  return plan.size_order.flatMap(size => plan.query_order.flatMap(id => plan.phase_order.map(phase => ({ size, id, phase }))));
}

export function gradeScaleCapture(raw, plan, originals, documents) {
  assert.equal(raw.plan_sha256, SCALE_FIXTURE_SHA256);
  assert.equal(raw.combination_fixture_sha256, plan.combination_fixture_sha256);
  const schedule = scaleRequestSchedule(plan), runs = raw.runs.map(row => hydrateScaleRun(raw, row));
  assert.equal(schedule.length, 80);
  assert.equal(raw.searches, schedule.length);
  assert.deepEqual(runs.map(({ size, id, phase }) => ({ size, id, phase })), schedule, 'captured request schedule drift');
  const journalText = raw.core_journal.entries.map(entry => JSON.stringify(entry) + '\n').join('');
  assert.equal(sha256(journalText), raw.core_journal.sha256);
  assert.equal(Buffer.byteLength(journalText), raw.core_journal.utf8_bytes);
  assert.deepEqual(raw.core_journal.counts.search, { attempted: 80, responded: 80, succeeded: 80 });
  assert.deepEqual(raw.core_journal.counts['get-context'], { attempted: 0, responded: 0, succeeded: 0 });
  const requests = raw.core_journal.entries.filter(entry => entry.event === 'request');
  assert.equal(requests.length, 80);
  const originalMap = new Map(originals.map(record => [record.id, record]));
  const documentMap = new Map(documents.map(document => [document.path, document]));
  const bindingChecks = [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index], testCase = plan.cases.find(value => value.id === run.id), request = requests[index].request;
    assert.equal(request.request_id, run.query_id);
    assert.equal(request.operation, 'search');
    assert.equal(request.lane, 'core');
    assert.deepEqual(request.payload, { size: run.size, id: run.id, phase: run.phase,
      arm: 'E', query: testCase.query, options: testCase.options, generation: run.generation });
    assert.equal(run.query, testCase.query);
    assert.deepEqual(run.options, testCase.options);
    assert.equal(run.context.query_id, run.query_id);
    assert.deepEqual(run.context.chunks.map(chunk => chunk.id), run.observation.context_selected_ids);
    assert.ok(Number.isFinite(run.timing.core_search_ms) && run.timing.core_search_ms >= 0, 'invalid measured core search time');
    assert.ok(Number.isFinite(run.timing.iteration_ms) && run.timing.iteration_ms >= run.timing.core_search_ms,
      'iteration time must contain the measured core search');
    const synthetic = new Map();
    for (const citation of run.citations.filter(value => value.kind === 'synthetic_fixture')) {
      const replica = citation.replica_index;
      assert.ok(Number.isInteger(replica) && replica >= 0 && replica < plan.large.replica_count);
      const template = originals[replica % originals.length];
      const record = syntheticScaleRecord(template, replica, run.size, plan.corpus.pack_sha256);
      synthetic.set(record.id, record);
    }
    let sourcePassed = run.citation_errors.length === 0 && run.citations.length === run.context.chunks.length;
    for (let i = 0; i < run.context.chunks.length; i += 1) {
      try { assert.deepEqual(run.citations[i], scaleCitation(run.context.chunks[i], originalMap, synthetic, documentMap, plan.corpus.source_revision)); }
      catch { sourcePassed = false; }
    }
    bindingChecks.push({ query_id: run.query_id, selected: run.context.chunks.length, passed: sourcePassed });
  }
  const parity = [], wrongScope = [], deniedParity = [], warm = [];
  for (const size of plan.size_order) for (const id of plan.query_order) {
    const group = runs.filter(run => run.size === size && run.id === id), baseline = group[0];
    for (const run of group.slice(1)) parity.push({ size, id, phase: run.phase,
      passed: isDeepStrictEqual(scaleEquivalenceProjection(run), scaleEquivalenceProjection(baseline)) });
    for (const run of group.filter(row => row.phase.startsWith('cached_warm'))) {
      warm.push({ size, id, phase: run.phase, passed: run.lexical.cache.view_status === 'hit'
        && Object.values(run.lexical.cache.session_counts).every(count => count === 0)
        && run.lexical.cache.stats_build_ms === 0 });
    }
    if (id === 'S0') for (const run of group) wrongScope.push({ size, phase: run.phase,
      passed: run.observation.eligible_ids_summary.count === 0 && run.observation.candidate_ids.length === 0
        && run.context.chunks.length === 0 && run.lexical.stats.N === 0 });
  }
  for (const id of plan.query_order) for (const phase of plan.phase_order) {
    const full = runs.find(run => run.size === 'full' && run.id === id && run.phase === phase);
    const denied = runs.find(run => run.size === 'large_denied' && run.id === id && run.phase === phase);
    deniedParity.push({ id, phase, passed: isDeepStrictEqual(scaleEquivalenceProjection(full), scaleEquivalenceProjection(denied)) });
  }
  const invalidations = raw.cache_invalidations.map(value => ({ size: value.size, id: value.id,
    passed: value.stale_rejected && value.closed_rejected }));
  assert.equal(invalidations.length, 16);
  const rows = plan.size_order.flatMap(size => plan.query_order.map(id => {
    const group = runs.filter(run => run.size === size && run.id === id), uncached = group[0], cold = group[1], samples = group.slice(2);
    const times = samples.map(run => run.timing.core_search_ms).sort((a, b) => a - b);
    const iterationTimes = samples.map(run => run.timing.iteration_ms).sort((a, b) => a - b);
    return { size, id, query: uncached.query, records: raw.corpora[size].records,
      eligible: uncached.observation.eligible_ids_summary.count, selected_slots: uncached.context.chunks.length,
      synthetic_selected_slots: uncached.citations.filter(citation => citation.kind === 'synthetic_fixture').length,
      bytes: uncached.bytes, core_context_json_utf8_by_phase: Object.fromEntries(group.map(run => [run.phase, run.bytes.core_context_json_utf8])),
      uncached_search_ms: uncached.timing.core_search_ms,
      cold_cached_search_ms: cold.timing.core_search_ms, warm_search_ms: { count: 3, minimum: times[0], median: times[1], maximum: times[2], samples: samples.map(run => run.timing.core_search_ms) },
      uncached_iteration_ms: uncached.timing.iteration_ms, cold_cached_iteration_ms: cold.timing.iteration_ms,
      warm_iteration_ms: { count: 3, minimum: iterationTimes[0], median: iterationTimes[1], maximum: iterationTimes[2],
        samples: samples.map(run => run.timing.iteration_ms) },
      uncached_stats_setup_ms: uncached.lexical.setup_ms, cold_cached_setup_ms: cold.lexical.setup_ms,
      cold_cached_stats_build_ms: cold.lexical.cache.stats_build_ms,
      warm_cached_setup_ms: samples.map(run => run.lexical.setup_ms),
      cold_cache_identity_setup_ms: cold.cache_identity_setup_ms,
      cache_payload: samples.at(-1).lexical.cache.totals,
      equivalence_passed: parity.filter(value => value.size === size && value.id === id).every(value => value.passed) };
  }));
  const checks = { cache_equivalence: parity, source_bindings: bindingChecks, wrong_scope: wrongScope,
    denied_additions: deniedParity, warm_zero_tokenizations: warm, generation_invalidation: invalidations };
  return { passed: Object.values(checks).flat().every(check => check.passed), checks, rows,
    counts: Object.fromEntries(Object.entries(checks).map(([key, values]) => [key, { passed: values.filter(value => value.passed).length, total: values.length }])),
    quality_qualification: 'not_graded_here', answer_model: 'not_run', worker_requests: 0 };
}

export async function runCombinationScale(output) {
  const rawPath = resolve(output + '.raw.json'), reportPath = resolve(output + '.json'), journalPath = resolve(output + '.partial.jsonl');
  for (const path of [rawPath, reportPath, journalPath]) assert.equal(await access(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false; throw error;
  }), false, 'refusing to overwrite retained scale output: ' + path);
  const planBytes = await readFile(resolve(MODULE_ROOT, SCALE_FIXTURE_PATH));
  assert.equal(sha256(planBytes), SCALE_FIXTURE_SHA256, 'frozen scale plan changed');
  const plan = JSON.parse(planBytes), selfBytes = await readFile(resolve(MODULE_ROOT, SELF_PATH));
  assert.equal(plan.combination_fixture_sha256, FIXTURE_SHA256);
  assert.equal(plan.inspection_ref, INSPECTION_REF);
  assert.equal(scaleRequestSchedule(plan).length, plan.maximum_core_searches);
  const runtime = await prepareCombinationRuntime();
  const { fixture, pack, core, context, importDocuments } = runtime;
  assert.deepEqual(fixture.arm_settings.E, plan.fixed_arm_settings);
  for (const item of plan.cases) {
    const actual = fixture.cases.find(value => value.id === item.id);
    assert.equal(actual.query, item.query);
    assert.deepEqual(combinationOptions(fixture, actual, 'E'), item.options);
  }
  const journal = await createLexicalJournal(journalPath, { trial: SYNTHETIC_SCHEMA, lane: 'core',
    plan_sha256: SCALE_FIXTURE_SHA256, combination_fixture_sha256: FIXTURE_SHA256, expected_searches: 80 });
  let rawSaved = false, searches = 0, eventIndex = 1;
  const append = async entry => { const index = eventIndex; await journal.append(entry); eventIndex += 1; return index; };
  const runs = [], corpora = {}, invalidations = [], imports = {};
  const documents = sourceDocuments(pack, fixture.corpus.source_revision), documentMap = new Map(documents.map(value => [value.path, value]));
  let originalRecords;
  try {
    const fullImportStart = performance.now(), beforeFull = memory();
    const importedFull = await importDocuments(pack.documents);
    imports.full = { elapsed_ms: performance.now() - fullImportStart, documents: pack.documents.length,
      source_utf8_bytes: pack.manifest.counts.source_utf8_bytes, memory_before: beforeFull, memory_after: memory() };
    const originalEngineStart = performance.now(), originalEngine = new core.RagEngine(importedFull);
    imports.full.original_engine_construction_ms = performance.now() - originalEngineStart;
    originalRecords = originalEngine.records;
    assert.equal(originalRecords.length, plan.large.original_record_count);
    assert.equal(core.DEFAULT_LIMITS.max_records, 50000);
    const originalMap = new Map(originalRecords.map(record => [record.id, record]));
    const smallPaths = new Set(fixture.small_corpus.paths), smallDocuments = pack.documents.filter(document => smallPaths.has(document.path));
    assert.equal(smallDocuments.length, plan.small.document_count);
    const smallImportStart = performance.now(), beforeSmall = memory();
    const importedSmall = await importDocuments(smallDocuments);
    imports.small = { elapsed_ms: performance.now() - smallImportStart, documents: smallDocuments.length,
      source_utf8_bytes: smallDocuments.reduce((sum, doc) => sum + Buffer.byteLength(doc.content), 0), memory_before: beforeSmall, memory_after: memory() };
    for (const size of plan.size_order) {
      const beforeSetup = memory(), setupStart = performance.now();
      let records, synthetic = new Map(), generationMs = 0;
      if (size === 'small') records = importedSmall;
      else if (size === 'full') records = originalRecords;
      else {
        const start = performance.now();
        ({ records, synthetic } = buildSyntheticScaleRecords(originalRecords, plan.large.record_count, size, plan.corpus.pack_sha256));
        generationMs = performance.now() - start;
      }
      const engineStart = performance.now(), engine = new core.RagEngine(records), engineMs = performance.now() - engineStart;
      const identityStart = performance.now(), identity = scaleRecordIdentity(engine.records), identityMs = performance.now() - identityStart;
      const generation = sha256(JSON.stringify({ schema: 'alpha-scale-generation-v1', record_set_sha256: identity.sha256,
        original_engine_sha256: runtime.proof.emitted_original_engine_sha256,
        instrumented_engine_sha256: runtime.proof.emitted_lab_engine_sha256, lab_files: runtime.proof.lab_files }));
      corpora[size] = { kind: size.startsWith('large_') ? 'synthetic_core_stress' : 'real_document_core',
        records: engine.records.length, original_records: size === 'small' ? engine.records.length : originalRecords.length,
        synthetic_records: synthetic.size, generation, record_identity: identity,
        record_text_utf8_bytes: engine.records.reduce((sum, record) => sum + Buffer.byteLength(record.text), 0),
        synthetic_generation_ms: generationMs, engine_construction_ms: engineMs, identity_construction_ms: identityMs,
        total_setup_ms: performance.now() - setupStart, memory_before: beforeSetup, memory_after: memory() };
      await append({ event: 'corpus_ready', size, ...corpora[size] });
      for (const id of plan.query_order) {
        const testCase = fixture.cases.find(value => value.id === id), options = combinationOptions(fixture, testCase, 'E');
        let cache = null, cacheIdentityMs = 0;
        try {
          for (const phase of plan.phase_order) {
            const iterationStart = performance.now();
            assert.ok(++searches <= plan.maximum_core_searches, 'core search budget exceeded');
            if (phase === 'cached_cold') {
              const start = performance.now(); cache = createGenerationCache(engine.records, generation); cacheIdentityMs = performance.now() - start;
            }
            const lexical = phase === 'uncached' ? null : createCachedLexicalSession(cache, 'bm25_binary', { generation });
            const hooks = installCombinationArm(fixture, testCase, 'E', lexical), requestId = 'combination-scale-' + searches;
            const request = { request_id: requestId, operation: 'search', lane: 'core',
              payload: { size, id, phase, arm: 'E', query: testCase.query, options, generation } };
            await append({ event: 'request', request });
            const before = memory(), start = performance.now();
            let response;
            try { response = engine.search(testCase.query, options); }
            catch (error) { await append({ event: 'request_error', request_id: requestId, operation: 'search', message: error.message }); throw error; }
            finally { clearCombinationHooks(); }
            const elapsed = performance.now() - start, after = memory();
            const observation = core.retrievalObservation(response), delivered = contextFromCore(response, requestId, testCase.query);
            const responseEvent = await append({ event: 'response', request_id: requestId, operation: 'search', elapsed_ms: elapsed,
              complete_core_response_sha256: sha256(JSON.stringify(response)), response: { request_id: requestId, status: 'ok',
                result: { observation: compactObservation(observation), context: delivered } } });
            const citations = [], citationErrors = [];
            for (const chunk of delivered.chunks) {
              try { citations.push(scaleCitation(chunk, originalMap, synthetic, documentMap, plan.corpus.source_revision)); }
              catch (error) { citationErrors.push({ id: chunk.id, message: error.message }); }
            }
            const packet = context.formatContextPacket(delivered), frame = 'Citations: ' + JSON.stringify(citations) + '\n';
            runs.push({ size, id, phase, arm: 'E', query: testCase.query, query_id: requestId, options, generation,
              response_event: responseEvent, lexical: hooks.lexical.snapshot(observation.candidate_ids), route: compactScaleRoute(hooks.route.snapshot()),
              citations, citation_errors: citationErrors, context_packet: packet, citation_frame: frame, delivery_sha256: sha256(packet + '\n\n' + frame),
              bytes: { selected_bodies_utf8: delivered.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
                core_context_json_utf8: Buffer.byteLength(JSON.stringify(delivered)),
                context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(frame), delivered_utf8: Buffer.byteLength(packet + '\n\n' + frame) },
              cache_identity_setup_ms: phase === 'cached_cold' ? cacheIdentityMs : 0,
              timing: { core_search_ms: elapsed }, memory_before_search: before, memory_after_search: after, memory_after_receipt: memory() });
            runs.at(-1).timing.iteration_ms = performance.now() - iterationStart;
          }
          let staleRejected = false, staleError = null, closedRejected = false, closedError = null;
          try { createCachedLexicalSession(cache, 'bm25_binary', { generation: generation + '-replaced' }); }
          catch (error) { staleRejected = /stale cache generation/.test(error.message); staleError = error.message; }
          cache.close();
          try { createCachedLexicalSession(cache, 'bm25_binary', { generation }); }
          catch (error) { closedRejected = /cache is closed/.test(error.message); closedError = error.message; }
          const invalidation = { size, id, generation, stale_rejected: staleRejected, stale_error: staleError,
            closed_rejected: closedRejected, closed_error: closedError };
          invalidations.push(invalidation); await append({ event: 'generation_invalidation', ...invalidation });
          console.log('Captured scale ' + size + ' ' + id + '; core searches=' + searches + '/80');
        } finally { clearCombinationHooks(); cache?.close(); }
      }
    }
    const journalSnapshot = journal.snapshot();
    assert.equal(sha256(await readFile(journalPath)), journalSnapshot.sha256);
    await runtime.verifyUnchanged();
    assert.deepEqual(await readFile(resolve(MODULE_ROOT, SCALE_FIXTURE_PATH)), planBytes);
    assert.deepEqual(await readFile(resolve(MODULE_ROOT, SELF_PATH)), selfBytes);
    const raw = { trial: SYNTHETIC_SCHEMA, inspection_ref: INSPECTION_REF,
      lane: 'fresh-core-under-node-with-fixed-E-lab-method', plan_sha256: SCALE_FIXTURE_SHA256,
      combination_fixture_sha256: FIXTURE_SHA256, self_source_sha256: sha256(selfBytes), fixed_arm: 'E',
      proof: runtime.proof, plan, imports, corpora, core_journal: journalSnapshot, runs, cache_invalidations: invalidations,
      searches, worker_requests: 0, worker_get_context_calls: 0, answer_model: 'not_run',
      cold_named_input_bytes: { scale_plan: planBytes.length, combination_fixture: runtime.fixtureBytes.length,
        evaluator_read_by_shared_runtime_but_unused: runtime.expectedBytes.length, corpus_pack: runtime.packBytes.length },
      memory_note: 'Snapshots of the complete Node process, including retained templates/compiler/captures; not peaks or isolated cache memory.',
      iteration_timing_note: 'Each iteration starts before cache identity/session/journal setup and ends after its complete receipt/snapshot construction. It includes capture, cache serialization and validation overhead, but excludes final archive writing, grading and group-level invalidation controls.',
      note: 'All 80 core requests and selected context texts are captured before equivalence grading. Eligibility ID arrays are compacted; full core response hashes cannot be reconstructed from summaries alone. Synthetic locators are fixture provenance, not pinned original source evidence. No Worker requests or answer model.' };
    await mkdir(dirname(rawPath), { recursive: true });
    const rawBytes = Buffer.from(JSON.stringify(raw) + '\n');
    await writeFile(rawPath, rawBytes, { flag: 'wx' });
    assert.deepEqual(await readFile(rawPath), rawBytes);
    rawSaved = true; journal.seal(); await rm(journalPath);
    console.log('Captured before grading: ' + rawPath + ' SHA256=' + sha256(rawBytes));
    const verdict = gradeScaleCapture(raw, plan, originalRecords, documents);
    const report = { trial: SYNTHETIC_SCHEMA, inspection_ref: INSPECTION_REF, plan_sha256: SCALE_FIXTURE_SHA256,
      raw_sha256: sha256(rawBytes), raw_bytes: rawBytes.length, ...verdict, imports, corpora, proof: runtime.proof,
      searches, journal: { events: journalSnapshot.event_count, utf8_bytes: journalSnapshot.utf8_bytes,
        sha256: journalSnapshot.sha256, counts: journalSnapshot.counts },
      limits: ['Fixed E regardless of quality results; cache equivalence/performance only, no new evidence-reach qualification.',
        'Real core small/full measurements are separate from Worker quality captures; no browser transport.',
        '50,000-record variants are deterministic synthetic stress within the existing frozen core cap; not real large-vault or DB proof.',
        'One uncached/cold sample and three ordered warm samples; not p95, peak-memory, or production latency claims.',
        'Iteration wall time includes cache identity/session setup, journal capture, receipt construction, serialization and validation; final archive write/grading and group invalidation controls are excluded.',
        'Admission still scans all records and scoring scans all admitted records; no postings index or permission shortcut.',
        'Serialized cache payload excludes source bodies and JavaScript heap overhead. No model-token estimate is a measurement.'] };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ passed: verdict.passed, counts: verdict.counts, core_searches: searches }));
    return report;
  } catch (error) {
    if (!rawSaved) { await append({ event: 'failure', message: error.message }); journal.seal(); }
    throw error;
  } finally { clearCombinationHooks(); await runtime.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-combination-scale.mjs --output <new-prefix>; scale, methods and queries are frozen');
    await runCombinationScale(process.argv[3]);
  } catch (error) { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1; }
}
