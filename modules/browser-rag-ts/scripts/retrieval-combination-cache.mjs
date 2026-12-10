import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { binaryBm25, buildBinaryStats, instrumentLexicalEngine, serializedStats } from './retrieval-lexical-bm25.mjs';

const states = new WeakMap();
const MAX_VIEWS = 2;
const emptyCounts = () => ({ setup_normalizations: 0, setup_tokenizations: 0,
  query_normalizations: 0, query_tokenizations: 0 });
const ordered = values => [...values].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

/** Temporary emitted-module instrumentation only; ordinary lexical sessions retain their original path. */
export function instrumentCachedLexicalEngine(source) {
  const normalized = 'const normalizedRecord = canonicalQueryText(record.text);';
  const terms = 'const terms = keywordEnabled ? new Set(tokens(normalizedRecord)) : new Set();';
  for (const seam of [normalized, terms]) assert.equal(source.split(seam).length, 2, 'unexpected cached lexical seam: ' + seam);
  return instrumentLexicalEngine(source)
    .replace(normalized, 'const normalizedRecord = __alphaLexical?.normalized ? __alphaLexical.normalized(record, canonicalQueryText) : canonicalQueryText(record.text);')
    .replace(terms, 'const terms = keywordEnabled ? (__alphaLexical?.terms ? __alphaLexical.terms(record, normalizedRecord, tokens) : new Set(tokens(normalizedRecord))) : new Set();');
}

function identity(record) {
  assert.ok(record && typeof record.id === 'string' && record.id.length && typeof record.text === 'string', 'cache requires exact record id and full text');
  return { id: record.id, text: record.text };
}

function live(state, generation) {
  assert.equal(state.closed, false, 'generation cache is closed');
  assert.equal(generation, state.generation, 'stale cache generation');
}

function unchanged(state) {
  assert.equal(state.input.length, state.identities.size, 'generation record collection mutated');
  for (let index = 0; index < state.input.length; index += 1) {
    const current = state.input[index], saved = state.orderedIdentity[index];
    assert.ok(current && current.id === saved.id && current.text === saved.text, 'generation record identity mutated');
  }
}

function exactRecord(state, record) {
  const value = identity(record), saved = state.identities.get(value.id);
  assert.ok(saved && saved.text === value.text, 'record is absent from generation or its text mutated');
  return value;
}

function describeCache(state) {
  live(state, state.generation);
  unchanged(state);
  const terms = ordered(state.terms).map(([id, entry]) => {
    if (entry.terms) assert.deepEqual([...entry.terms], entry.termList, 'cached terms mutated');
    return [id, { normalized: entry.normalized, terms: entry.terms ? [...entry.terms] : null }];
  });
  const views = ordered(state.views).map(([key, view]) => [key, { admitted_ids: view.ids, stats: JSON.parse(serializedStats(view.stats)) }]);
  return { generation: state.generation, record_count: state.identities.size,
    term_record_count: state.terms.size, view_count: state.views.size, max_views: MAX_VIEWS,
    ...state.counts, view_builds: state.viewBuilds, view_hits: state.viewHits, view_evictions: state.viewEvictions,
    serialized_terms_utf8_bytes: Buffer.byteLength(JSON.stringify(terms)),
    serialized_stats_views_utf8_bytes: Buffer.byteLength(JSON.stringify(views)),
    serialized_cache_utf8_bytes: Buffer.byteLength(JSON.stringify({ generation: state.generation, terms, views })),
    bytes_note: 'Serialized normalized-text/term and admitted-view payload only; excludes source records and JavaScript heap overhead.' };
}

/** Generation must identify the immutable corpus and tokenizer implementation. */
export function createGenerationCache(records, generation) {
  assert.ok(Array.isArray(records), 'generation records must be an array');
  assert.ok(typeof generation === 'string' && generation.length && generation.length <= 1024, 'explicit immutable generation is required');
  const identities = new Map(), orderedIdentity = records.map(record => {
    const saved = Object.freeze(identity(record));
    assert.equal(identities.has(saved.id), false, 'duplicate generation record');
    identities.set(saved.id, saved);
    return saved;
  });
  const state = { generation, input: records, identities, orderedIdentity, terms: new Map(), views: new Map(),
    canonical: null, tokenize: null, counts: emptyCounts(), viewBuilds: 0, viewHits: 0, viewEvictions: 0, closed: false };
  const cache = Object.freeze({ generation,
    snapshot() { return describeCache(state); },
    close() { state.closed = true; state.terms.clear(); state.views.clear(); },
  });
  states.set(cache, state);
  return cache;
}

/** The caller supplies the current generation on every session; scope admission stays upstream. */
export function createCachedLexicalSession(cache, arm, options) {
  const state = states.get(cache);
  assert.ok(state, 'unknown generation cache');
  assert.ok(['overlap', 'bm25_binary'].includes(arm), 'unsupported lexical arm');
  assert.ok(options && typeof options.generation === 'string' && options.generation.length, 'current generation is required');
  const generation = options.generation;
  live(state, generation);
  let admitted = null, query = null, stats = null, setupMs = 0, statsBuildMs = 0, viewKey = null, viewStatus = 'not_requested';
  const rows = [], scored = new Set(), counts = emptyCounts();
  function accepted(record) {
    live(state, generation);
    assert.ok(admitted, 'session was not prepared');
    const value = exactRecord(state, record);
    assert.equal(admitted.get(value.id), value.text, 'record was not admitted to this session');
    return value;
  }
  function count(phase, operation) { counts[phase + '_' + operation] += 1; state.counts[phase + '_' + operation] += 1; }
  function normalized(record, phase) {
    const value = accepted(record);
    let entry = state.terms.get(value.id);
    if (!entry) {
      entry = { normalized: state.canonical(value.text), terms: null, termList: null };
      assert.equal(typeof entry.normalized, 'string', 'canonical text must be a string');
      state.terms.set(value.id, entry);
      count(phase, 'normalizations');
    }
    return entry;
  }
  function terms(record, phase) {
    const entry = normalized(record, phase);
    if (!entry.terms) {
      entry.terms = new Set(state.tokenize(entry.normalized));
      assert.ok([...entry.terms].every(term => typeof term === 'string' && term.length), 'invalid unique terms');
      entry.termList = Object.freeze([...entry.terms]);
      count(phase, 'tokenizations');
    }
    assert.deepEqual([...entry.terms], entry.termList, 'cached terms mutated');
    return entry.terms;
  }
  return {
    prepare(records, canonical, tokenize, queryTerms) {
      const started = performance.now();
      live(state, generation);
      unchanged(state);
      assert.equal(admitted, null, 'one search per session');
      assert.ok(typeof canonical === 'function' && typeof tokenize === 'function', 'canonicalizer and tokenizer are required');
      if (state.canonical === null) { state.canonical = canonical; state.tokenize = tokenize; }
      else {
        assert.equal(canonical, state.canonical, 'canonicalizer changed within generation');
        assert.equal(tokenize, state.tokenize, 'tokenizer changed within generation');
      }
      admitted = new Map();
      for (const record of records) {
        const value = exactRecord(state, record);
        assert.equal(admitted.has(value.id), false, 'duplicate admitted record');
        admitted.set(value.id, value.text);
      }
      if (queryTerms !== undefined) query = [...queryTerms];
      if (arm === 'bm25_binary') {
        const ids = [...admitted.keys()].sort();
        viewKey = sha256(JSON.stringify(ids));
        const prior = state.views.get(viewKey);
        if (prior) {
          assert.deepEqual(prior.ids, ids, 'admitted view identity collision');
          stats = prior.stats;
          state.views.delete(viewKey); state.views.set(viewKey, prior);
          state.viewHits += 1; viewStatus = 'hit';
        } else {
          const buildStarted = performance.now();
          stats = buildBinaryStats(records, record => terms(record, 'setup'));
          statsBuildMs = performance.now() - buildStarted;
          if (state.views.size === MAX_VIEWS) { state.views.delete(state.views.keys().next().value); state.viewEvictions += 1; }
          state.views.set(viewKey, { ids, stats });
          state.viewBuilds += 1; viewStatus = 'built';
        }
      }
      setupMs = performance.now() - started;
    },
    normalized(record, canonical = state.canonical) {
      assert.equal(canonical, state.canonical, 'canonicalizer changed within query');
      return normalized(record, 'query').normalized;
    },
    terms(record, normalizedText, tokenize = state.tokenize) {
      assert.equal(tokenize, state.tokenize, 'tokenizer changed within query');
      const entry = normalized(record, 'query');
      if (normalizedText !== undefined) assert.equal(normalizedText, entry.normalized, 'normalized text mismatch');
      return terms(record, 'query');
    },
    score(record, queryTerms, recordTerms, original) {
      accepted(record);
      assert.equal(scored.has(record.id), false, 'record scored twice');
      assert.deepEqual([...recordTerms], [...terms(record, 'query')], 'record terms do not match the generation cache');
      const actualQuery = [...queryTerms];
      if (query === null) query = actualQuery;
      else assert.deepEqual(actualQuery, query, 'query terms changed within search');
      const value = arm === 'overlap' ? { raw: null, micro: original(queryTerms, recordTerms) }
        : binaryBm25(queryTerms, recordTerms, stats);
      scored.add(record.id);
      rows.push({ id: record.id, raw: value.raw, keyword_micro: value.micro, unique_length: recordTerms.size });
      return value.micro;
    },
    snapshot(candidateIds) {
      live(state, generation);
      unchanged(state);
      assert.ok(admitted, 'session was not prepared');
      assert.equal(rows.length, admitted.size, 'not every admitted record scored');
      const table = stats ? serializedStats(stats) : null, byId = new Map(rows.map(row => [row.id, row]));
      return { arm, query_terms: query ?? [], admitted_count: admitted.size,
        admitted_ids_sha256: sha256(JSON.stringify([...admitted.keys()].sort())),
        scored_count: rows.length, complete_lexical_rows_sha256: sha256(JSON.stringify(rows)),
        candidate_lexical_rows: candidateIds.map(id => { assert.ok(byId.has(id), 'candidate was not admitted and scored'); return byId.get(id); }),
        setup_ms: setupMs, stats: stats ? { N: stats.N, total_terms: stats.total_terms, avgdl: stats.avgdl,
          unique_terms: stats.df.size, serialized_utf8_bytes: Buffer.byteLength(table), serialized_sha256: sha256(table),
          query_df: (query ?? []).map(term => ({ term, df: stats.df.get(term) ?? 0 })) } : null,
        cache: { generation, admitted_view_key: viewKey, view_status: viewStatus, stats_build_ms: statsBuildMs,
          session_counts: { ...counts }, totals: describeCache(state),
          timing_note: 'setup_ms includes generation/admission validation and cache lookup; stats_build_ms is its DF construction subset. Serialization happens during snapshot, outside search.' } };
    },
  };
}
