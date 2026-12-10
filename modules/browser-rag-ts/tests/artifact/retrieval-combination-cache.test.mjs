import assert from 'node:assert/strict';
import test from 'node:test';
import { createCachedLexicalSession, createGenerationCache, instrumentCachedLexicalEngine } from '../../scripts/retrieval-combination-cache.mjs';
import { createLexicalSession } from '../../scripts/retrieval-lexical-bm25.mjs';

const generation = 'frozen-corpus-sha256:tokenizer-implementation-sha256';
const canonical = text => text.toLowerCase();
const tokenize = text => [...new Set(text.match(/[\p{L}\p{N}_]+/gu) ?? [])];
const keyword = (query, terms) => query.size ? Math.floor(1_000_000 * [...query].filter(term => terms.has(term)).length / query.size) : 0;
const records = () => [
  { id: 'a', text: 'Camera near plane zero. Camera.', scopes: ['public'], authority: 'workspace_record' },
  { id: 'b', text: 'Camera near caveat: zero is not valid.', scopes: ['private'], authority: 'workspace_record' },
  { id: 'c', text: 'Texture needsUpdate defaults to false.', scopes: ['public'], authority: 'workspace_record' },
  { id: 'd', text: 'Camera private rumour near zero.', scopes: ['public'], authority: 'ephemeral_memory' },
  { id: 'e', text: 'Mañana Δ camera.', scopes: ['public'], authority: 'workspace_record' },
];

function run(session, admitted, query = 'camera near zero') {
  const queryTerms = new Set(tokenize(canonical(query)));
  session.prepare(admitted, canonical, tokenize, queryTerms);
  const scores = admitted.map(record => {
    const normalized = session.normalized ? session.normalized(record, canonical) : canonical(record.text);
    const terms = session.terms ? session.terms(record, normalized, tokenize) : new Set(tokenize(normalized));
    return session.score(record, queryTerms, terms, keyword);
  });
  return { scores, snapshot: session.snapshot(admitted.map(record => record.id)) };
}
function sameProof(actual, expected) {
  assert.deepEqual(actual.scores, expected.scores);
  for (const key of ['arm', 'query_terms', 'admitted_count', 'admitted_ids_sha256', 'scored_count',
    'complete_lexical_rows_sha256', 'candidate_lexical_rows', 'stats']) assert.deepEqual(actual.snapshot[key], expected.snapshot[key], key);
}
function session(cache, arm = 'bm25_binary', current = generation) {
  return createCachedLexicalSession(cache, arm, { generation: current });
}

test('cold and warm cached scores and statistics exactly match existing lexical sessions', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  for (const arm of ['overlap', 'bm25_binary']) for (const query of ['camera near zero', 'mañana Δ', 'unsupported quasar', '']) {
    for (const admitted of [all, [all[0], all[2], all[4]], []]) {
      const baseline = run(createLexicalSession(arm), admitted, query);
      sameProof(run(session(cache, arm), admitted, query), baseline);
      sameProof(run(session(cache, arm), admitted, query), baseline);
    }
  }
});

test('actual admitted sets isolate scope and authority contributions to DF', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  run(session(cache), all);
  const publicRecorded = all.filter(record => record.scopes.includes('public') && record.authority === 'workspace_record');
  const restricted = run(session(cache), publicRecorded);
  sameProof(restricted, run(createLexicalSession('bm25_binary'), publicRecorded));
  assert.equal(restricted.snapshot.stats.N, 3);
  assert.deepEqual(restricted.snapshot.stats.query_df, [{ term: 'camera', df: 2 }, { term: 'near', df: 1 }, { term: 'zero', df: 1 }]);
  const empty = run(session(cache), []);
  assert.equal(empty.snapshot.stats.N, 0);
  assert.equal(empty.snapshot.stats.total_terms, 0);
  assert.ok(empty.snapshot.stats.query_df.every(row => row.df === 0));
});

test('warm BM25 view performs no setup or query normalization/tokenization', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  const cold = run(session(cache), all);
  assert.equal(cold.snapshot.cache.view_status, 'built');
  assert.deepEqual(cold.snapshot.cache.session_counts, { setup_normalizations: 5, setup_tokenizations: 5, query_normalizations: 0, query_tokenizations: 0 });
  const warm = run(session(cache), all, 'texture defaults');
  assert.equal(warm.snapshot.cache.view_status, 'hit');
  assert.deepEqual(warm.snapshot.cache.session_counts, { setup_normalizations: 0, setup_tokenizations: 0, query_normalizations: 0, query_tokenizations: 0 });
  assert.equal(warm.snapshot.cache.totals.setup_tokenizations, 5);
  assert.equal(warm.snapshot.cache.stats_build_ms, 0);
});

test('overlap fills terms during query and never builds DF', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  const cold = run(session(cache, 'overlap'), all);
  assert.equal(cold.snapshot.stats, null);
  assert.equal(cold.snapshot.cache.view_status, 'not_requested');
  assert.deepEqual(cold.snapshot.cache.session_counts, { setup_normalizations: 0, setup_tokenizations: 0, query_normalizations: 5, query_tokenizations: 5 });
  const warm = run(session(cache, 'overlap'), all);
  assert.deepEqual(warm.snapshot.cache.session_counts, { setup_normalizations: 0, setup_tokenizations: 0, query_normalizations: 0, query_tokenizations: 0 });
});

test('two-view LRU evicts only DF and rebuilding preserves exact proof', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  const a = [all[0]], b = [all[1]], c = [all[2]];
  run(session(cache), a); run(session(cache), b);
  assert.equal(run(session(cache), a).snapshot.cache.view_status, 'hit');
  run(session(cache), c);
  const rebuilt = run(session(cache), b);
  assert.equal(rebuilt.snapshot.cache.view_status, 'built');
  assert.equal(rebuilt.snapshot.cache.session_counts.setup_tokenizations, 0);
  sameProof(rebuilt, run(createLexicalSession('bm25_binary'), b));
  assert.equal(cache.snapshot().view_count, 2);
  assert.equal(cache.snapshot().view_evictions, 2);
});

test('a cached excluded record cannot be normalized, scored or cited in another admitted view', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  run(session(cache), all);
  const current = session(cache), terms = new Set(['camera']);
  current.prepare([all[0]], canonical, tokenize, terms);
  assert.throws(() => current.normalized(all[1]), /not admitted/);
  assert.throws(() => current.terms(all[1]), /not admitted/);
  assert.throws(() => current.score(all[1], terms, new Set(['camera']), keyword), /not admitted/);
  const normalized = current.normalized(all[0]);
  current.score(all[0], terms, current.terms(all[0], normalized), keyword);
  assert.throws(() => current.snapshot([all[1].id]), /candidate was not admitted/);
});

test('missing, stale and forged generation handles fail closed', () => {
  const cache = createGenerationCache(records(), generation);
  assert.throws(() => createCachedLexicalSession(cache, 'bm25_binary'), /current generation/);
  assert.throws(() => session(cache, 'bm25_binary', generation + '-new'), /stale cache generation/);
  assert.throws(() => createCachedLexicalSession({ generation }, 'bm25_binary', { generation }), /unknown generation cache/);
});

test('mutation of source text, source ID or generation array is rejected before reuse', () => {
  for (const mutate of [all => { all[0].text += ' changed'; }, all => { all[0].id = 'changed'; }, all => { all.push({ id: 'new', text: 'new' }); }]) {
    const all = records(), cache = createGenerationCache(all, generation);
    run(session(cache), all);
    mutate(all);
    assert.throws(() => run(session(cache), all), /generation record.*mutated/);
    assert.throws(() => cache.snapshot(), /generation record.*mutated/);
  }
});

test('a same-ID record with different text cannot enter a prepared generation', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  assert.throws(() => run(session(cache), [{ ...all[0], text: 'different text' }]), /text mutated/);
  assert.throws(() => run(session(cache), [{ id: 'foreign', text: all[0].text }]), /absent from generation/);
});

test('mutation after prepare is rejected on access and before receipt', () => {
  const all = records(), cache = createGenerationCache(all, generation), current = session(cache);
  current.prepare(all, canonical, tokenize, new Set(['camera']));
  all[0].text += ' changed';
  assert.throws(() => current.normalized(all[0]), /text mutated/);
  assert.throws(() => current.snapshot([]), /generation record identity mutated/);
});

test('tokenizer or canonicalizer replacement requires a new generation cache', () => {
  const all = records(), cache = createGenerationCache(all, generation);
  run(session(cache), all);
  assert.throws(() => session(cache).prepare(all, value => canonical(value), tokenize), /canonicalizer changed/);
  assert.throws(() => session(cache).prepare(all, canonical, value => tokenize(value)), /tokenizer changed/);
  const active = session(cache); active.prepare(all, canonical, tokenize);
  assert.throws(() => active.normalized(all[0], value => canonical(value)), /canonicalizer changed/);
  assert.throws(() => active.terms(all[0], canonical(all[0].text), value => tokenize(value)), /tokenizer changed/);
});

test('close invalidates active sessions and future use', () => {
  const all = records(), cache = createGenerationCache(all, generation), current = session(cache);
  current.prepare(all, canonical, tokenize, new Set(['camera']));
  cache.close(); cache.close();
  assert.throws(() => current.normalized(all[0]), /cache is closed/);
  assert.throws(() => current.snapshot([]), /cache is closed/);
  assert.throws(() => session(cache), /cache is closed/);
  assert.throws(() => cache.snapshot(), /cache is closed/);
});

test('a mutated returned term set is rejected before cached scoring or reuse', () => {
  const all = records(), cache = createGenerationCache(all, generation), current = session(cache);
  current.prepare([all[0]], canonical, tokenize, new Set(['camera']));
  const terms = current.terms(all[0]);
  terms.add('injected');
  assert.throws(() => current.score(all[0], new Set(['camera']), terms, keyword), /cached terms mutated/);
  assert.throws(() => run(session(cache), [all[0]]), /cached terms mutated/);
  assert.throws(() => cache.snapshot(), /cached terms mutated/);
});

test('duplicate identities, wrong normalized text and duplicate scoring are rejected', () => {
  const all = records();
  assert.throws(() => createGenerationCache([all[0], all[0]], generation), /duplicate generation/);
  const cache = createGenerationCache(all, generation);
  assert.throws(() => run(session(cache), [all[0], all[0]]), /duplicate admitted/);
  const active = session(cache), query = new Set(['camera']);
  active.prepare([all[0]], canonical, tokenize, query);
  assert.throws(() => active.terms(all[0], 'wrong'), /normalized text mismatch/);
  const terms = active.terms(all[0]);
  assert.throws(() => active.score(all[0], query, new Set(['wrong']), keyword), /record terms do not match/);
  active.score(all[0], query, terms, keyword);
  assert.throws(() => active.score(all[0], query, terms, keyword), /record scored twice/);
});

test('serialized payload bytes are explicit and distinct from source bytes or heap size', () => {
  const all = records(), cache = createGenerationCache(all, generation), before = cache.snapshot();
  assert.equal(before.serialized_terms_utf8_bytes, 2);
  assert.equal(before.serialized_stats_views_utf8_bytes, 2);
  run(session(cache), all);
  const after = cache.snapshot();
  assert.ok(after.serialized_cache_utf8_bytes > after.serialized_terms_utf8_bytes + after.serialized_stats_views_utf8_bytes);
  assert.match(after.bytes_note, /excludes source records and JavaScript heap overhead/);
  assert.equal(after.term_record_count, all.length);
});

test('emitted instrumentation is bounded and preserves fallback to ordinary sessions', () => {
  const original = `const recordTerms = new Map();
const normalizedRecord = canonicalQueryText(record.text);
const terms = keywordEnabled ? new Set(tokens(normalizedRecord)) : new Set();
const keyword = keywordEnabled ? keywordScoreTerms(queryTerms, terms) : 0;`;
  const instrumented = instrumentCachedLexicalEngine(original);
  assert.match(instrumented, /__alphaLexical\?\.normalized/);
  assert.match(instrumented, /__alphaLexical\?\.terms/);
  assert.match(instrumented, /: canonicalQueryText\(record.text\)/);
  assert.match(instrumented, /: new Set\(tokens\(normalizedRecord\)\)/);
  assert.throws(() => instrumentCachedLexicalEngine(instrumented), /unexpected cached lexical seam/);
  assert.throws(() => instrumentCachedLexicalEngine(original.replace('const normalizedRecord', 'let normalizedRecord')), /unexpected cached lexical seam/);
  const plain = createLexicalSession('overlap');
  assert.equal(plain.normalized, undefined);
  assert.equal(plain.terms, undefined);
});
