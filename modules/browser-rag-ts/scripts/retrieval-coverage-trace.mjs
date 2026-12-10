import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT, packageBinaryInfo } from './tool.mjs';
import { evaluateRetrievalReach } from './retrieval-reach-evaluator.mjs';
import { readRecordedCase, projectReadback } from './retrieval-readback.mjs';
import { buildCandidateMenu, bindPassageSource, fetchMenuPassage } from './retrieval-candidate-menu.mjs';

const ROOT = resolve(MODULE_ROOT, '../..');
const PIN = '141745b397e56a8b6ce4dcc895aafa9140b64c21';
const PATH = 'api/LoadingManager.md';
const PHRASE = 'What is the default LoadingManager.onProgress value?';
const hash = value => createHash('sha256').update(value).digest('hex');

/** Mechanical lab diagnostic. Reconstruct import/eligibility; never run search. */
export async function traceLoadingManagerCoverage() {
  const reads = [];
  const read = async (path, kind) => {
    const bytes = await readFile(resolve(ROOT, path));
    reads.push({ path, kind, bytes: bytes.length, sha256: hash(bytes) });
    return bytes;
  };
  const comparisonBytes = await read('docs/dev/retrieval-reach-pilot.json', 'retained_evidence');
  assert.equal(hash(comparisonBytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(comparisonBytes);
  const retained = readRecordedCase(comparison, 'I1');
  const run = comparison.runs.find(value => value.id === 'after-k8');
  const manifest = comparison.implementation_files[run.implementation_source_sha256];
  assert.equal(hash(JSON.stringify(manifest)), run.implementation_source_sha256);
  const packBytes = await read('modules/browser-rag-ts/demo/public/corpora/threejs-docs.pack.json', 'corpus');
  assert.equal(hash(packBytes), '226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c');
  const pack = JSON.parse(packBytes);
  assert.equal(pack.documents.length, 921);
  const queries = JSON.parse(await read('modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json', 'frozen_fixture'));
  const expected = JSON.parse(await read('modules/browser-rag-ts/tests/fixtures/retrieval-reach-expected.json', 'frozen_fixture'));
  assert.equal(pack.manifest.identity_sha256, queries.corpus.identity_sha256);
  assert.equal(hash(packBytes), queries.corpus.pack_sha256);
  const menuBytes = await read('docs/dev/retrieval-candidate-menu-i1.json', 'retained_evidence');
  assert.equal(hash(menuBytes), '6d7745799e458a180970dff2fe5103e1bbbf36b24f79ecfdbf59d43e4f94298a');
  const priorMenu = JSON.parse(menuBytes).entries.find(entry => entry.control === 'I1');
  const intentBytes = await read('docs/dev/retrieval-intent-menu.json', 'retained_evidence');
  assert.equal(hash(intentBytes), '412a86f32665e4b544c987783e01eae5171fd15a861c881ef81e6ca87e048e94');
  const intent = JSON.parse(intentBytes);
  const missingTrials = intent.entries.filter(entry => entry.case_id === 'missing');
  assert.equal(missingTrials.length, 2);
  for (const entry of missingTrials) {
    assert.equal(entry.input.user_phrase, PHRASE);
    assert.equal(entry.input.query, retained.row.query);
    assert.deepEqual(entry.input.selected_context, retained.context);
    assert.deepEqual(entry.input.menu, priorMenu.input.menu);
  }
  const coreSources = manifest.filter(file => file.path.startsWith('modules/browser-rag-ts/src/core/')
    || file.path === 'modules/browser-rag-ts/src/application/documentReferences.ts');
  for (const file of coreSources) assert.equal(hash(await read(file.path, 'implementation')), file.sha256, file.path);
  const compiler = await packageBinaryInfo('typescript', 'lib/typescript.js');
  assert.equal(compiler.version, '5.9.3');
  const require = createRequire(import.meta.url);
  const ts = require(compiler.path);
  const config = JSON.parse(await read('modules/browser-rag-ts/tsconfig.json', 'configuration'));
  const options = ts.convertCompilerOptionsFromJson(config.compilerOptions, MODULE_ROOT);
  assert.deepEqual(options.errors, []);
  const temporary = await mkdtemp(resolve(tmpdir(), 'alpha-coverage-'));
  try {
    await writeFile(resolve(temporary, 'package.json'), '{"type":"commonjs"}\n');
    const program = ts.createProgram(coreSources.map(file => resolve(ROOT, file.path)), {
      ...options.options, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
      noEmit: false, noEmitOnError: true, rootDir: resolve(MODULE_ROOT, 'src'), outDir: temporary,
    });
    const emitted = program.emit();
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
    assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: path => path, getCurrentDirectory: () => ROOT, getNewLine: () => '\n',
    }));
    assert.equal(emitted.emitSkipped, false);
    const { indexDocument } = require(resolve(temporary, 'core/indexing/indexDocument.js'));
    const { documentObservation } = require(resolve(temporary, 'core/indexing/observations.js'));
    const { resolveDocumentReferences } = require(resolve(temporary, 'application/documentReferences.js'));
    const { allowedByScope, allowedByAuthority } = require(resolve(temporary, 'core/retrieval/scopes.js'));
    const { compareUnicodeScalars } = require(resolve(temporary, 'core/shared/unicode.js'));
    const { RagEngine } = require(resolve(temporary, 'core/retrieval/engine.js'));
    let searches = 0;
    const forbidden = () => { searches++; throw new Error('Search is forbidden in this retained-pool diagnostic'); };
    RagEngine.prototype.search = forbidden;
    RagEngine.prototype.searchAsync = forbidden;
    const imported = [];
    let targetDocument;
    for (const document of pack.documents) {
      const result = await indexDocument(document.content, { format: document.format, path: document.path,
        pocket: 'browser', scopes: ['browser:local'], authority: 'workspace_record', priority: 0 });
      const scalars = Array.from(result.canonical_text);
      for (const record of result.records) assert.equal(scalars.slice(record.metadata.text_start, record.metadata.text_end).join(''), record.text);
      imported.push(...result.records);
      if (document.path === PATH) targetDocument = result;
    }
    const records = resolveDocumentReferences(imported);
    assert.equal(records.length, 10967);
    const eligibleFor = row => records.filter(record => allowedByScope(record, row.options.include_scopes, row.options.exclude_scopes ?? [])
      && allowedByAuthority(record, row.options.authority_policy ?? 'all')).map(record => record.id).sort(compareUnicodeScalars);
    const fullObservation = recorded => {
      const eligible = eligibleFor(recorded.row);
      assert.deepEqual({ count: eligible.length, sha256_of_compact_json: hash(JSON.stringify(eligible)) }, recorded.observation.eligible_ids_summary);
      return { ...recorded.observation, eligible_ids: eligible };
    };
    const observation = fullObservation(retained);
    const source = pack.documents.find(document => document.path === PATH);
    assert.equal(hash(source.content), '0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6');
    const text = source.content.split('\n').slice(51, 56).join('\n');
    assert.equal(hash(text), 'fd07ff0776299c20b36913fc5893d992ca923e676f918e0a9ea5003cc1042940');
    const matches = records.filter(record => record.path === PATH && record.text === text);
    assert.equal(matches.length, 1, 'expected exactly one verbatim property record');
    const record = matches[0];
    const sourceBinding = bindPassageSource(record, { path: PATH, bytes: Buffer.from(source.content), revision: PIN, sha256: hash(source.content) });
    assert.equal(sourceBinding.start_line, 52);
    assert.equal(sourceBinding.end_line, 56);
    const importedObservation = documentObservation(targetDocument);
    const indexedRecord = importedObservation.records.find(value => value.id === record.id);
    assert.ok(indexedRecord);
    const sourceHashes = new Map(pack.documents.map(document => [document.path, hash(document.content)]));
    const menu = buildCandidateMenu({ query: retained.row.query, checkedScope: retained.row.options.include_scopes,
      context: retained.context, candidateIds: observation.candidate_ids, eligibleIds: observation.eligible_ids,
      records, sourceRevision: PIN, sourceHashes });
    assert.deepEqual(menu.input, priorMenu.input);
    // Reuse the evaluator in memory. No frozen fixture file is changed or added.
    const diagnosticId = 'loadingmanager-onprogress-diagnostic';
    const passage = { id: 'loadingmanager-onprogress-default', path: PATH, start_line: 52, end_line: 56, text, text_sha256: hash(text) };
    const diagnosticQueries = { ...queries, cases: [{ id: diagnosticId, query: retained.row.query }] };
    const diagnosticExpected = { ...expected, sources: [{ path: PATH, content_sha256: hash(source.content) }],
      cases: [{ id: diagnosticId, query: retained.row.query, required_passages: [passage] }] };
    const corpus = { ...queries.corpus, documents: pack.documents };
    const evaluation = evaluateRetrievalReach({ queries: diagnosticQueries, expected: diagnosticExpected,
      cases: [{ id: diagnosticId, context: retained.context, observation }], records, corpus }).results[0];
    assert.deepEqual(evaluation.receipt_errors, []);
    const projection = { requestedQuery: retained.row.query, requestedScope: retained.row.options.include_scopes,
      checkedScope: retained.row.options.include_scopes, checked: true, observation, context: retained.context,
      evaluation, evidencePointer: sourceBinding.source_url };
    const originalCases = ['D1', 'I1', 'I2'].map(id => {
      const captured = readRecordedCase(comparison, id);
      return { id, context: captured.context, observation: fullObservation(captured) };
    });
    const originalEvaluation = evaluateRetrievalReach({ queries, expected, cases: originalCases, records, corpus });
    for (const result of originalEvaluation.results) assert.deepEqual(result, readRecordedCase(comparison, result.id).evaluation);
    const diagnosticHandle = 'c_' + hash(JSON.stringify([retained.row.query, retained.row.options.include_scopes,
      hash(JSON.stringify(observation.candidate_ids)), record.id])).slice(0, 16);
    let guardReads = 0, guardError = null;
    try {
      await fetchMenuPassage(menu, { query: retained.row.query, scope: retained.row.options.include_scopes, handle: diagnosticHandle },
        async () => { guardReads++; throw new Error('diagnostic must not fetch an absent candidate'); });
    } catch (error) { guardError = error.message; }
    assert.match(guardError, /outside this query\/scope\/pool menu/u);
    assert.equal(guardReads, 0);
    assert.equal(searches, 0);
    return { inspection_ref: '399af514afcb4552348e35a526f9edf69b37b608',
      lane: 'pinned-import-and-eligibility-replay-with-retained-query-pool',
      corpus: queries.corpus, evidence_source_pin: PIN, comparison_sha256: hash(comparisonBytes),
      implementation_manifest_sha256: run.implementation_source_sha256,
      runtime: { node: process.version, typescript: ts.version }, typecheck: 'passed',
      fresh_import: true, fresh_searches: searches, worker: 'not_run', model: 'not_run',
      source: { path: PATH, source_utf8_bytes: Buffer.byteLength(source.content),
        source_git_blob: createHash('sha1').update('blob ' + Buffer.byteLength(source.content) + '\0' + source.content).digest('hex'),
        ...sourceBinding, text, passage_utf8_bytes: Buffer.byteLength(text) },
      indexed_record: indexedRecord,
      import: { records: records.length, target_document_records: targetDocument.records.length,
        source_id: importedObservation.source_id, source_content_id: importedObservation.source_content_id,
        canonical_content_id: importedObservation.canonical_content_id, normalization: importedObservation.normalization },
      retained_search: { query: retained.row.query, options: retained.row.options,
        observation_ref: retained.row.observation_ref, context_ref: retained.row.context_ref,
        eligible_ids_summary: retained.observation.eligible_ids_summary,
        candidate_count: observation.candidate_ids.length, selected_count: observation.context_selected_ids.length,
        menu_count: menu.input.menu.length, menu_sha256: hash(JSON.stringify(menu.input.menu) + '\n') },
      passage_evaluation: evaluation,
      readbacks: {
        retained_property: projectReadback(projection),
        current_phrase_unsearched: projectReadback({ ...projection, requestedQuery: PHRASE, checked: false }),
        unchecked_scope: projectReadback({ ...projection, requestedScope: ['browser:not-loaded'] }),
        original_controls: ['D1', 'I1', 'I2'].map(id => {
          const value = readRecordedCase(comparison, id);
          return { id, ...projectReadback({ ...value, requestedQuery: value.row.query,
            requestedScope: value.row.options.include_scopes, checkedScope: value.row.options.include_scopes, checked: true }) };
        }),
      },
      membership: { indexed: true, eligible: observation.eligible_ids.includes(record.id),
        candidate: observation.candidate_ids.includes(record.id), selected: observation.context_selected_ids.includes(record.id),
        menu: priorMenu.menu_records.some(value => value.id === record.id) },
      guard: { diagnostic_handle: diagnosticHandle, error: guardError, source_reads: guardReads },
      current_phrase: PHRASE,
      retained_followups: missingTrials.map(entry => ({ arm: entry.arm, candidate_id: entry.packet.evidence.candidate_id,
        path: entry.packet.evidence.path, start_line: entry.packet.evidence.start_line, end_line: entry.packet.evidence.end_line,
        contains_required_passage: entry.packet.evidence.text.includes(text) })),
      original_evaluation_summary: originalEvaluation.summary,
      reads,
      limits: ['Retained query is TextureLoader manager; the current property phrase was not searched.',
        'No candidate scoring, expansion traversal or selection was rerun; pool-admission subreason is not captured.',
        'Existing observations answer indexed-in-scope; no new summary registry or chooser context is created.'],
    };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    assert.equal(process.argv.length, 2, 'this frozen diagnostic accepts no query or scope overrides');
    console.log(JSON.stringify(await traceLoadingManagerCoverage()));
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
