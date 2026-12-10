import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { sha256 } from './retrieval-reach-evaluator.mjs';

export const LEXICAL_HOOK = 'alpha.lab.lexicalBm25';
export const BM25_PARAMETERS = Object.freeze({ k1: 1.2, b: 0.75, normalization_scale: 1 });
export const LEXICAL_FIXTURE_SHA256 = '612f040adb8255fe6eeea2be0058177428f0a56786c587982072238352be50e2';
export const LEXICAL_EXPECTED_SHA256 = 'eef81708cdf9cf2c797a34f233fde6054b852805dfd13daf37abb4826a68aa2b';

// Patch only a disposable emitted module. Real admission and every later stage remain in place.
export function instrumentLexicalEngine(source) {
  const prepare = 'const recordTerms = new Map();';
  const score = 'const keyword = keywordEnabled ? keywordScoreTerms(queryTerms, terms) : 0;';
  for (const token of [prepare, score]) assert.equal(source.split(token).length, 2, 'unexpected emitted engine seam: ' + token);
  assert.ok(!source.includes('__alphaLexical'), 'already instrumented');
  return source.replace(prepare, prepare + `
        const __alphaLexical = globalThis[Symbol.for(${JSON.stringify(LEXICAL_HOOK)})];
        if (__alphaLexical && keywordEnabled) __alphaLexical.prepare(eligible, canonicalQueryText, tokens, queryTerms);`)
    .replace(score, 'const keyword = keywordEnabled ? (__alphaLexical ? __alphaLexical.score(record, queryTerms, terms, keywordScoreTerms) : keywordScoreTerms(queryTerms, terms)) : 0;');
}

/** Statistics over the actual admitted records, using the unchanged unique-token output. */
export function buildBinaryStats(records, termsFor) {
  const df = new Map(), seen = new Set();
  let totalTerms = 0;
  for (const record of records) {
    assert.ok(!seen.has(record.id), 'duplicate admitted record');
    seen.add(record.id);
    const terms = termsFor(record);
    assert.ok(terms instanceof Set && [...terms].every(term => typeof term === 'string' && term.length), 'invalid unique terms');
    totalTerms += terms.size;
    for (const term of terms) df.set(term, (df.get(term) ?? 0) + 1);
  }
  return { N: records.length, total_terms: totalTerms, avgdl: records.length ? totalTerms / records.length : 0, df };
}

export function binaryBm25(queryTerms, recordTerms, stats) {
  const { k1, b } = BM25_PARAMETERS;
  if (!stats.N || !stats.avgdl || !queryTerms.size || !recordTerms.size) return { raw: 0, micro: 0 };
  const lengthFactor = (k1 + 1) / (1 + k1 * (1 - b + b * recordTerms.size / stats.avgdl));
  let raw = 0;
  for (const term of queryTerms) {
    if (!recordTerms.has(term)) continue;
    const df = stats.df.get(term);
    assert.ok(Number.isInteger(df) && df > 0 && df <= stats.N, 'record term not in admitted statistics');
    raw += Math.log(1 + (stats.N - df + 0.5) / (df + 0.5)) * lengthFactor;
  }
  assert.ok(Number.isFinite(raw) && raw >= 0, 'invalid BM25 score');
  return { raw, micro: Math.floor(1_000_000 * raw / (BM25_PARAMETERS.normalization_scale + raw)) };
}

export function serializedStats(stats) {
  return JSON.stringify({ N: stats.N, total_terms: stats.total_terms, avgdl: stats.avgdl,
    df: [...stats.df].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) });
}

export function createLexicalSession(arm) {
  assert.ok(['overlap', 'bm25_binary'].includes(arm), 'unsupported lexical arm');
  let admitted, stats = null, setupMs = 0, prepared = false, query = null;
  const rows = [], scored = new Set();
  return {
    prepare(records, canonical, tokenize, queryTerms) {
      assert.equal(prepared, false, 'one search per session');
      prepared = true;
      if (queryTerms !== undefined) query = [...queryTerms];
      admitted = new Map(records.map(record => [record.id, record.text]));
      assert.equal(admitted.size, records.length);
      if (arm === 'bm25_binary') {
        const start = performance.now();
        stats = buildBinaryStats(records, record => new Set(tokenize(canonical(record.text))));
        setupMs = performance.now() - start;
      }
    },
    score(record, queryTerms, recordTerms, original) {
      assert.ok(prepared && admitted.get(record.id) === record.text, 'scored record was not admitted');
      assert.ok(!scored.has(record.id), 'record scored twice');
      scored.add(record.id);
      const terms = [...queryTerms];
      if (query === null) query = terms;
      else assert.deepEqual(terms, query, 'query terms changed within search');
      const value = arm === 'overlap' ? { raw: null, micro: original(queryTerms, recordTerms) }
        : binaryBm25(queryTerms, recordTerms, stats);
      rows.push({ id: record.id, raw: value.raw, keyword_micro: value.micro, unique_length: recordTerms.size });
      return value.micro;
    },
    snapshot(candidateIds) {
      assert.ok(prepared, 'session was not prepared');
      assert.equal(rows.length, admitted.size, 'not every admitted record scored');
      const table = stats ? serializedStats(stats) : null;
      const byId = new Map(rows.map(row => [row.id, row]));
      return { arm, query_terms: query ?? [], admitted_count: admitted.size,
        admitted_ids_sha256: sha256(JSON.stringify([...admitted.keys()].sort())),
        scored_count: rows.length, complete_lexical_rows_sha256: sha256(JSON.stringify(rows)),
        candidate_lexical_rows: candidateIds.map(id => { assert.ok(byId.has(id)); return byId.get(id); }),
        setup_ms: setupMs, stats: stats ? { N: stats.N, total_terms: stats.total_terms, avgdl: stats.avgdl,
          unique_terms: stats.df.size, serialized_utf8_bytes: Buffer.byteLength(table), serialized_sha256: sha256(table),
          query_df: (query ?? []).map(term => ({ term, df: stats.df.get(term) ?? 0 })) } : null };
    },
  };
}

export function lexicalDisplacement(before, after) {
  const diff = key => ({ removed: before[key].filter(id => !after[key].includes(id)),
    added: after[key].filter(id => !before[key].includes(id)), same_order: JSON.stringify(before[key]) === JSON.stringify(after[key]) });
  return { candidates: diff('candidate_ids'), selected: diff('context_selected_ids') };
}

/** A normal chunk may start inside a line. Bind its exact bytes as well as covering lines. */
export function citeLexicalChunk(chunk, document, revision) {
  assert.ok(/^[0-9a-f]{40}$/u.test(revision), 'source revision must be pinned');
  assert.equal(chunk.path, document.path, 'source path mismatch');
  assert.ok(chunk.path && !chunk.path.startsWith('/') && !chunk.path.split('/').some(part => !part || part === '.' || part === '..'),
    'invalid source path');
  const source = document.content, sourceHash = sha256(source);
  if (document.origin?.sha256 !== undefined) assert.equal(sourceHash, document.origin.sha256, 'source hash mismatch');
  const at = source.indexOf(chunk.text), end = at + chunk.text.length;
  assert.ok(chunk.text.length && at >= 0 && source.indexOf(chunk.text, at + 1) < 0, 'source match is absent or ambiguous');
  const startByte = Buffer.byteLength(source.slice(0, at)), endByte = Buffer.byteLength(source.slice(0, end));
  assert.deepEqual(Buffer.from(source).subarray(startByte, endByte), Buffer.from(chunk.text), 'source-byte text mismatch');
  const startLine = source.slice(0, at).split('\n').length, endLine = startLine + chunk.text.split('\n').length - 1;
  const wholeLines = (at === 0 || source[at - 1] === '\n') && (end === source.length || source[end] === '\n');
  if (wholeLines) assert.equal(source.split('\n').slice(startLine - 1, endLine).join('\n'), chunk.text);
  return { record_id: chunk.id, path: chunk.path, start_line: startLine, end_line: endLine,
    whole_lines: wholeLines, source_utf8_start: startByte, source_utf8_end_exclusive: endByte,
    source_content_sha256: sourceHash, text_sha256: sha256(chunk.text),
    source_url: 'https://github.com/Shoozes/rag-method-alpha/blob/' + revision + '/corpora/threejs-docs/vault/'
      + chunk.path.split('/').map(encodeURIComponent).join('/') + '#L' + startLine + '-L' + endLine };
}

export function gradeLexicalCitations(run, documents, revision) {
  const errors = [], byPath = new Map(documents.map(document => [document.path, document]));
  const ids = run.context.chunks.map(chunk => chunk.id);
  if (new Set(ids).size !== ids.length || JSON.stringify(ids) !== JSON.stringify(run.citations.map(citation => citation.record_id))) {
    errors.push('citation_count_or_order_mismatch');
  }
  for (const chunk of run.context.chunks) {
    try { assert.deepEqual(run.citations.find(citation => citation.record_id === chunk.id),
      citeLexicalChunk(chunk, byPath.get(chunk.path), revision)); }
    catch { errors.push('citation_binding_mismatch'); }
  }
  return { passed: errors.length === 0, receipt_errors: [...new Set(errors)] };
}
