import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT } from './tool.mjs';
import { sha256, validateRetrievalReachFixtures } from './retrieval-reach-evaluator.mjs';
import { gradeLexicalCitations, lexicalDisplacement } from './retrieval-lexical-bm25.mjs';
import { FIXTURE_SHA256, EXPECTED_SHA256, INSPECTION_REF, FIXTURE_PATH, EXPECTED_PATH,
  combinationPlan, combinationOptions, hydrateCombinationRun, qualificationFromRows } from './retrieval-combination-run.mjs';

const unique = (values, label) => assert.equal(new Set(values).size, values.length, label + ' contains duplicates');
const emptySummary = { count: 0, sha256_of_compact_json: sha256('[]') };
const key = row => [row.size, row.id, row.arm].join(':');

/** Mirrors the pinned application packet for independent byte accounting; never retrieves evidence. */
export function capturedDelivery(context, citations) {
  const packet = [`Query: ${context.query}`, ...context.chunks.map((chunk, index) =>
    `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
  const citationFrame = 'Citations: ' + JSON.stringify(citations) + '\n';
  return { packet, citationFrame, delivered: packet + '\n\n' + citationFrame };
}

/** Empty answer evidence includes citations and receipt errors, not just the passage list. */
export function verifyCapturedControl(run, fixture) {
  const controlled = run.id === 'S0' || run.arm === 'E' && ['U0', 'A0'].includes(run.id);
  if (!controlled) return null;
  assert.deepEqual(run.citation_errors, [], 'control citation errors');
  assert.deepEqual(run.observation.errors, [], 'control retrieval errors');
  assert.deepEqual(run.citations, [], 'control contains citations');
  assert.deepEqual(run.context.chunks, [], 'control contains answer evidence');
  assert.deepEqual(run.observation.context_selected_ids, [], 'control selected IDs are not empty');
  assert.deepEqual(run.observation.candidate_ids, [], 'control candidates are not empty');
  if (run.id === 'S0') {
    assert.deepEqual(run.observation.eligible_ids_summary, emptySummary, 'wrong scope admitted evidence');
    assert.equal(run.lexical.admitted_count, 0);
    assert.equal(run.lexical.scored_count, 0);
    if (fixture.arm_settings[run.arm].lexical === 'bm25_binary') assert.equal(run.lexical.stats.N, 0, 'wrong-scope statistics are not empty');
    else assert.equal(run.lexical.stats, null);
  } else if (run.id === 'U0') assert.equal(run.route.decision.status, 'no_match');
  else {
    assert.equal(run.route.decision.status, 'ambiguous');
    assert.equal(run.route.decision.reason, 'multiple_query_symbols', 'wrong ambiguity reason');
  }
  return true;
}

/** Independently audit captured source spans, protocol pairing and final grades without indexing. */
export function verifyCombinationCapture(raw, report, fixture, expected, pack) {
  assert.equal(sha256(JSON.stringify(fixture, null, 2) + '\n'), FIXTURE_SHA256, 'input fixture identity changed');
  assert.equal(sha256(JSON.stringify(expected, null, 2) + '\n'), EXPECTED_SHA256, 'expected fixture identity changed');
  assert.equal(raw.inspection_ref, INSPECTION_REF);
  assert.equal(raw.fixture_sha256, FIXTURE_SHA256); assert.equal(raw.expected_sha256, EXPECTED_SHA256);
  assert.equal(report.fixture_sha256, FIXTURE_SHA256); assert.equal(report.expected_sha256, EXPECTED_SHA256);
  assert.equal(report.inspection_ref, INSPECTION_REF);
  assert.deepEqual(raw.rule, fixture.rule); assert.deepEqual(raw.options, fixture.options);
  assert.deepEqual(raw.arm_settings, fixture.arm_settings); assert.deepEqual(raw.corpus, fixture.corpus);
  assert.equal(raw.proof.typecheck, 'passed'); assert.equal(raw.proof.compiled_source_files, 44);
  assert.deepEqual(report.proof, raw.proof);
  assert.equal(raw.answer_model, 'not_run'); assert.equal(raw.browser_transport, 'not_run');
  assert.equal(sha256(JSON.stringify(pack, null, 2) + '\n'), fixture.corpus.pack_sha256, 'frozen source pack identity changed');
  assert.equal(pack.manifest.identity_sha256, fixture.corpus.identity_sha256);
  assert.equal(pack.documents.length, fixture.corpus.document_count);
  validateRetrievalReachFixtures({
    queries: { schema: 'rag-method-retrieval-reach-queries-v1', corpus: fixture.corpus,
      cases: fixture.cases.filter(row => row.group !== 'control').map(({ id, query }) => ({ id, query })) },
    expected, corpus: { ...fixture.corpus, documents: pack.documents },
  });
  const rawBytes = Buffer.from(JSON.stringify(raw) + '\n');
  assert.equal(report.raw_sha256, sha256(rawBytes), 'raw/report identity mismatch');
  assert.equal(report.raw_bytes, rawBytes.length);
  const plan = combinationPlan(fixture);
  assert.deepEqual(raw.runs.map(({ size, id, arm }) => ({ size, id, arm })), plan, 'captured plan/order differs from freeze');
  assert.equal(raw.searches, plan.length); assert.equal(raw.get_context_calls, plan.length);
  assert.equal(report.searches, plan.length); assert.equal(report.get_context_calls, plan.length);
  assert.equal(raw.runs.length, 128);
  unique(raw.runs.map(key), 'captured run keys'); unique(report.rows.map(key), 'graded row keys');
  assert.deepEqual(report.rows.map(key).sort(), raw.runs.map(key).sort(), 'graded case set differs');
  const reportRows = new Map(report.rows.map(row => [key(row), row]));
  const entries = raw.native_journal.entries;
  const journalBytes = Buffer.from(entries.map(entry => JSON.stringify(entry) + '\n').join(''));
  assert.equal(raw.native_journal.sha256, sha256(journalBytes));
  assert.equal(raw.native_journal.utf8_bytes, journalBytes.length);
  assert.equal(raw.native_journal.event_count, entries.length);
  assert.equal(entries.length, 521, 'unplanned journal event count');
  assert.equal(entries[0].event, 'header');
  assert.equal(entries[0].fixture_sha256, FIXTURE_SHA256);
  assert.equal(entries[0].expected_sha256, EXPECTED_SHA256);
  assert.equal(entries[0].expected_searches, 128);
  const operations = [], requestIds = [], fullResponseDigests = [];
  const counts = { search: { attempted: 0, responded: 0, succeeded: 0 },
    'get-context': { attempted: 0, responded: 0, succeeded: 0 } };
  for (let index = 1; index < entries.length; index += 2) {
    const request = entries[index], response = entries[index + 1];
    assert.equal(request.event, 'request'); assert.equal(response.event, 'response');
    assert.equal(request.request.request_id, 'combination-' + ((index + 1) / 2));
    assert.equal(response.request_id, request.request.request_id);
    assert.equal(response.response.request_id, request.request.request_id);
    assert.equal(response.operation, request.request.operation);
    assert.equal(response.response.status, 'ok');
    assert.ok(Number.isFinite(response.elapsed_ms) && response.elapsed_ms >= 0);
    operations.push(response.operation); requestIds.push(response.request_id);
    if (Object.hasOwn(counts, response.operation)) {
      counts[response.operation].attempted++; counts[response.operation].responded++; counts[response.operation].succeeded++;
    }
    if (!['search', 'load-documents'].includes(response.operation)) {
      assert.equal(response.complete_response_sha256, sha256(JSON.stringify(response.response)), 'full response digest mismatch');
      fullResponseDigests.push(response.request_id);
    }
  }
  unique(requestIds, 'native request IDs');
  assert.deepEqual(operations, ['initialize', 'load-documents',
    ...Array.from({ length: 110 }, () => ['search', 'get-context']).flat(), 'load-documents',
    ...Array.from({ length: 18 }, () => ['search', 'get-context']).flat(), 'dispose']);
  assert.deepEqual(counts, { search: { attempted: 128, responded: 128, succeeded: 128 },
    'get-context': { attempted: 128, responded: 128, succeeded: 128 } });
  assert.deepEqual(raw.native_journal.counts, counts);
  assert.deepEqual(report.journal, { events: entries.length, bytes: journalBytes.length,
    sha256: sha256(journalBytes), counts });
  const smallPaths = new Set(fixture.small_corpus.paths), documentsBySize = {
    full: pack.documents,
    small: pack.documents.filter(document => smallPaths.has(document.path)),
  };
  const loadEvents = entries.filter(entry => entry.event === 'response' && entry.operation === 'load-documents');
  for (const [index, size] of ['full', 'small'].entries()) {
    const docs = documentsBySize[size], event = loadEvents[index];
    const request = entries[entries.indexOf(event) - 1];
    assert.deepEqual(request.request.payload.documents_omitted, { count: docs.length,
      documents_sha256: sha256(JSON.stringify(docs)) });
    assert.equal(raw.loads[size].documents, docs.length);
    assert.equal(raw.loads[size].source_utf8_bytes, docs.reduce((sum, doc) => sum + Buffer.byteLength(doc.content), 0));
    assert.deepEqual(raw.loads[size], { documents: event.response.result.documents,
      records: event.response.result.records, source_utf8_bytes: event.response.result.source_utf8_bytes,
      elapsed_ms: event.elapsed_ms, sorted_chunk_ids: event.response.result.sorted_chunk_ids });
  }
  assert.deepEqual(report.loads, raw.loads);
  let selectedChunks = 0, partialLineChunks = 0;
  const verified = [], hydrated = [];
  for (const row of raw.runs) {
    const run = hydrateCombinationRun(raw, row), spec = fixture.cases.find(testCase => testCase.id === run.id);
    assert.ok(spec); assert.equal(run.query, spec.query, 'row query differs from frozen query');
    const searchRequest = entries[run.search_event - 1].request;
    assert.deepEqual(searchRequest.payload, { query: spec.query, options: combinationOptions(fixture, spec, run.arm) },
      'native options/query differ from freeze');
    assert.deepEqual(run.citation_errors, [], 'captured citation errors');
    assert.deepEqual(run.observation.errors, [], 'captured retrieval errors');
    assert.equal(run.observation.semantic_state, 'not_requested');
    const ids = run.context.chunks.map(chunk => chunk.id), candidates = run.observation.candidate_ids;
    unique(ids, 'selected IDs'); unique(candidates, 'candidate IDs');
    assert.deepEqual(ids, run.observation.context_selected_ids);
    assert.deepEqual(ids, run.observation.ordered_ids);
    assert.deepEqual(ids, run.observation.scores.map(score => score.id));
    assert.ok(ids.every(id => candidates.includes(id)), 'selected record was not a candidate');
    assert.ok(ids.length <= fixture.options.top_k && candidates.length <= fixture.rule.fixed_limits.durable_candidate_limit);
    assert.equal(run.context.estimated_tokens, run.observation.context_tokens);
    assert.ok(Number.isInteger(run.context.estimated_tokens) && run.context.estimated_tokens >= 0
      && run.context.estimated_tokens <= fixture.options.max_context_tokens);
    const sourceCounts = new Map();
    for (const chunk of run.context.chunks) sourceCounts.set(chunk.source_id, (sourceCounts.get(chunk.source_id) ?? 0) + 1);
    assert.ok([...sourceCounts.values()].every(count => count <= fixture.rule.fixed_limits.max_per_source));
    assert.equal(run.lexical.admitted_count, run.observation.eligible_ids_summary.count);
    assert.equal(run.lexical.scored_count, run.lexical.admitted_count);
    assert.equal(run.lexical.admitted_ids_sha256, run.observation.eligible_ids_summary.sha256_of_compact_json);
    assert.deepEqual(run.lexical.candidate_lexical_rows.map(value => value.id), candidates);
    assert.equal(run.route.eligible_count, run.lexical.admitted_count);
    assert.equal(run.route.qualified, fixture.arm_settings[run.arm].qualified_route);
    assert.equal(run.route.expand, fixture.arm_settings[run.arm].expansion !== 'none');
    assert.deepEqual(run.route.pool.candidate_ids, candidates);
    if (run.id !== 'S0') assert.deepEqual(run.observation.eligible_ids_summary, raw.loads[run.size].sorted_chunk_ids);
    if (fixture.arm_settings[run.arm].lexical === 'bm25_binary') assert.equal(run.lexical.stats.N, run.lexical.admitted_count);
    else assert.equal(run.lexical.stats, null);
    const citationCheck = gradeLexicalCitations(run, documentsBySize[run.size], fixture.corpus.source_revision);
    assert.equal(citationCheck.passed, true, 'captured citation/source binding failed');
    selectedChunks += ids.length; partialLineChunks += run.citations.filter(citation => !citation.whole_lines).length;
    const delivery = capturedDelivery(run.context, run.citations);
    assert.equal(sha256(delivery.delivered), run.delivery_sha256, 'delivered text digest differs');
    const contextEvent = entries[run.context_event];
    const bytes = { selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
      context_packet_utf8: Buffer.byteLength(delivery.packet), citation_frame_utf8: Buffer.byteLength(delivery.citationFrame),
      delivered_utf8: Buffer.byteLength(delivery.delivered), get_context_json_utf8: Buffer.byteLength(JSON.stringify(contextEvent.response)) };
    assert.deepEqual(run.bytes, bytes, 'delivered UTF8 costs differ');
    assert.deepEqual(run.timing, { search_ms: entries[run.search_event].elapsed_ms, stats_setup_ms: run.lexical.setup_ms,
      search_minus_stats_ms: entries[run.search_event].elapsed_ms - run.lexical.setup_ms,
      get_context_ms: contextEvent.elapsed_ms });
    const answerKey = expected.cases.find(item => item.id === run.id), reportRow = reportRows.get(key(run));
    const passageResults = answerKey?.required_passages.map(passage => ({ passage,
      selected: run.context.chunks.filter(chunk => chunk.path === passage.path && chunk.text.includes(passage.text)).map(chunk => chunk.id) })) ?? [];
    const passed = answerKey ? passageResults.every(item => item.selected.length > 0) : null;
    const control = verifyCapturedControl(run, fixture);
    assert.equal(reportRow.group, spec.group);
    assert.equal(reportRow.evidence_passed, passed, 'reported support differs from actual selected text');
    assert.equal(reportRow.control_passed, control);
    assert.deepEqual(reportRow.citation_check, citationCheck);
    assert.deepEqual(reportRow.receipt_errors, []);
    assert.deepEqual(reportRow.bytes, bytes); assert.deepEqual(reportRow.timing, run.timing);
    assert.deepEqual(reportRow.candidate_ids, candidates); assert.deepEqual(reportRow.selected_ids, ids);
    assert.equal(reportRow.selected_slots, ids.length); assert.equal(reportRow.estimated_tokens, run.context.estimated_tokens);
    assert.deepEqual(reportRow.route, run.route.decision);
    assert.equal(reportRow.passages.length, passageResults.length);
    for (const item of passageResults) {
      const graded = reportRow.passages.find(passage => passage.id === item.passage.id);
      assert.ok(graded); assert.equal(graded.path, item.passage.path);
      assert.equal(graded.start_line, item.passage.start_line); assert.equal(graded.end_line, item.passage.end_line);
      assert.equal(graded.text_sha256, item.passage.text_sha256);
      assert.equal(graded.source_content_sha256, expected.sources.find(source => source.path === graded.path).content_sha256);
      assert.deepEqual(graded.context_chunk_ids, item.selected);
      assert.equal(graded.matched, item.selected.length > 0);
      assert.deepEqual(graded.candidate_record_ids, graded.indexed_record_ids.filter(id => candidates.includes(id)));
      assert.deepEqual(graded.selected_record_ids, graded.indexed_record_ids.filter(id => ids.includes(id)));
      if (item.selected.length) assert.equal(graded.status, 'selected_context');
    }
    verified.push({ ...reportRow, evidence_passed: passed, control_passed: control }); hydrated.push(run);
  }
  const qualification = qualificationFromRows(fixture, verified);
  assert.deepEqual(report.qualification, qualification, 'qualification differs from independently audited rows');
  for (const arm of fixture.arms) {
    const rows = verified.filter(row => row.size === 'full' && row.arm === arm);
    assert.deepEqual(report.totals[arm], {
      fresh_passes: rows.filter(row => row.group === 'fresh' && row.evidence_passed).length, fresh_cases: 6,
      diagnostic_passes: rows.filter(row => row.group === 'diagnostic' && row.evidence_passed).length, diagnostic_cases: 13,
      bodies_utf8: rows.reduce((sum, row) => sum + row.bytes.selected_bodies_utf8, 0),
      delivered_utf8: rows.reduce((sum, row) => sum + row.bytes.delivered_utf8, 0),
    });
  }
  const displacement = [];
  for (const testCase of fixture.cases) for (let index = 1; index < fixture.arms.length; index++) {
    const before = hydrated.find(run => run.size === 'full' && run.id === testCase.id && run.arm === fixture.arms[index - 1]);
    const after = hydrated.find(run => run.size === 'full' && run.id === testCase.id && run.arm === fixture.arms[index]);
    displacement.push({ id: testCase.id, from: before.arm, to: after.arm,
      ...lexicalDisplacement(before.observation, after.observation) });
  }
  assert.deepEqual(report.displacement, displacement);
  for (const run of hydrated.filter(row => row.size === 'full' && row.arm === 'E' && row.route.decision.status === 'unqualified')) {
    const prior = hydrated.find(row => row.size === run.size && row.id === run.id && row.arm === 'D');
    assert.deepEqual(run.observation, prior.observation, 'unqualified E changed D observation');
    assert.deepEqual(run.context.chunks, prior.context.chunks, 'unqualified E changed D evidence');
    assert.deepEqual(run.citations, prior.citations, 'unqualified E changed D citations');
  }
  return { passed: true, native_queries_replayed: 0, records_imported: 0, model_calls: 0,
    runs: plan.length, journal_events: entries.length, paired_searches: counts.search.succeeded,
    paired_get_contexts: counts['get-context'].succeeded, independently_recomputed_full_response_digests: fullResponseDigests.length,
    selected_chunks: selectedChunks, partial_line_chunks: partialLineChunks, qualification,
    limits: ['No indexing or native retrieval was rerun.',
      'Full search/load response digests and corpus-index record identities cannot be reconstructed from their compact summaries; selected text, exact source bytes, citations and the journal are checked independently.'] };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 6 && process.argv[2] === '--raw' && process.argv[4] === '--report',
      'usage: retrieval-combination-audit.mjs --raw <capture.raw.json> --report <receipt.json>');
    const [raw, report, fixture, expected, pack] = await Promise.all([
      process.argv[3], process.argv[5], resolve(MODULE_ROOT, FIXTURE_PATH), resolve(MODULE_ROOT, EXPECTED_PATH),
      resolve(MODULE_ROOT, 'demo/public/corpora/threejs-docs.pack.json'),
    ].map(async path => JSON.parse(await readFile(path, 'utf8'))));
    console.log(JSON.stringify(verifyCombinationCapture(raw, report, fixture, expected, pack), null, 2));
  } catch (error) { console.error(error.stack ?? String(error)); process.exitCode = 1; }
}
