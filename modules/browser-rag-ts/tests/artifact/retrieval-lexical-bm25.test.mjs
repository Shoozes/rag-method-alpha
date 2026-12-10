import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { BM25_PARAMETERS, LEXICAL_HOOK, LEXICAL_FIXTURE_SHA256, LEXICAL_EXPECTED_SHA256,
  buildBinaryStats, binaryBm25, serializedStats, createLexicalSession,
  instrumentLexicalEngine, lexicalDisplacement, citeLexicalChunk, gradeLexicalCitations } from '../../scripts/retrieval-lexical-bm25.mjs';
import { evaluateRetrievalReach, sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';
import { readRecordedCase } from '../../scripts/retrieval-readback.mjs';

const MODULE = fileURLToPath(new URL('../..', import.meta.url));
const ROOT = resolve(MODULE, '../..');
const record = (id, text, extra = {}) => ({ id, text, scopes: ['browser:local'], authority: 'workspace_record', ...extra });
const unique = text => new Set(text.toLowerCase().split(/\s+/u).filter(Boolean));
const statsFor = records => buildBinaryStats(records, value => unique(value.text));
const score = (query, text, stats) => binaryBm25(unique(query), unique(text), stats);
let purePromise;
function pureCore() {
  purePromise ??= (async () => {
    const ts = createRequire(import.meta.url)('typescript');
    const modules = new Map();
    const allowed = new Set(['retrieval/scoring.ts', 'retrieval/scopes.ts', 'shared/errors.ts',
      'shared/fixedPoint.ts', 'shared/lowercase.ts', 'shared/unicode.ts', 'shared/generated/python-unicode-v1.ts']);
    const compile = async path => {
      const relative = path.slice(resolve(MODULE, 'src/core').length + 1).replaceAll('\\', '/');
      assert.ok(allowed.has(relative), 'unit loader attempted a non-pure module: ' + relative);
      if (modules.has(path)) return modules.get(path);
      const source = await readFile(path, 'utf8');
      let emitted = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
      const imports = [...emitted.matchAll(/from\s+['"](\.[^'"]+)['"]/gu)].map(match => match[1]);
      for (const specifier of new Set(imports)) {
        const target = resolve(dirname(path), specifier.replace(/\.js$/u, '.ts'));
        const url = await compile(target);
        emitted = emitted.replaceAll('"' + specifier + '"', '"' + url + '"')
          .replaceAll("'" + specifier + "'", "'" + url + "'");
      }
      const url = 'data:text/javascript;base64,' + Buffer.from(emitted).toString('base64');
      modules.set(path, url);
      return url;
    };
    const scoring = await import(await compile(resolve(MODULE, 'src/core/retrieval/scoring.ts')));
    const scopes = await import(await compile(resolve(MODULE, 'src/core/retrieval/scopes.ts')));
    return { ...scoring, ...scopes, ts };
  })();
  return purePromise;
}

test('freeze: exact rule, source key and immutable parameters bind this trial', async () => {
  const [input, key] = await Promise.all(['retrieval-lexical-bm25.json', 'retrieval-lexical-bm25-expected.json']
    .map(path => readFile(resolve(MODULE, 'tests/fixtures', path))));
  assert.equal(sha256(input), LEXICAL_FIXTURE_SHA256);
  assert.equal(sha256(key), LEXICAL_EXPECTED_SHA256);
  const fixture = JSON.parse(input), expected = JSON.parse(key);
  assert.equal(fixture.inspection_ref, 'fbeafff71d931d43a006ed3a8b461226e211340b');
  assert.deepEqual(BM25_PARAMETERS, { k1: 1.2, b: 0.75, normalization_scale: 1 });
  assert.ok(Object.isFrozen(BM25_PARAMETERS));
  assert.deepEqual(fixture.rule.arms, ['overlap', 'bm25_binary']);
  assert.deepEqual(fixture.rule.fields, ['record.text']);
  assert.deepEqual(fixture.options, { mode: 'keyword_only', top_k: 8, max_context_tokens: 1800,
    semantic_enabled: false, expand: false, authority_policy: 'all' });
  assert.equal(fixture.rule.bm25.k1, BM25_PARAMETERS.k1);
  assert.equal(fixture.rule.bm25.b, BM25_PARAMETERS.b);
  assert.equal(fixture.rule.bm25.normalization_scale, BM25_PARAMETERS.normalization_scale);
  assert.deepEqual(expected.corpus, fixture.corpus);
  assert.deepEqual(fixture.cases.map(value => value.id), ['K1', 'H1', 'H2', 'N1', 'P1', 'S0']);
  for (const value of expected.cases) assert.equal(value.query, fixture.cases.find(row => row.id === value.id).query);
  assert.equal(expected.cases.length, 5);
});

test('freeze: each exact required passage matches frozen source lines and hashes', async () => {
  const expected = JSON.parse(await readFile(resolve(MODULE, 'tests/fixtures/retrieval-lexical-bm25-expected.json')));
  const packBytes = await readFile(resolve(MODULE, 'demo/public/corpora/threejs-docs.pack.json'));
  assert.equal(sha256(packBytes), expected.corpus.pack_sha256);
  const pack = JSON.parse(packBytes);
  assert.equal(pack.manifest.identity_sha256, expected.corpus.identity_sha256);
  const documents = new Map(pack.documents.map(value => [value.path, value.content]));
  for (const source of expected.sources) assert.equal(sha256(documents.get(source.path)), source.content_sha256);
  for (const value of expected.cases) for (const passage of value.required_passages) {
    const text = documents.get(passage.path).split('\n').slice(passage.start_line - 1, passage.end_line).join('\n');
    assert.equal(text, passage.text, value.id + ' source span');
    assert.equal(sha256(text), passage.text_sha256, value.id + ' source hash');
  }
});

test('stats: every admitted record counts once, including empty records; lengths use unique terms', () => {
  const stats = statsFor([record('a', 'alpha alpha beta'), record('b', 'alpha gamma'), record('empty', '')]);
  assert.deepEqual({ N: stats.N, total_terms: stats.total_terms, avgdl: stats.avgdl }, { N: 3, total_terms: 4, avgdl: 4 / 3 });
  assert.deepEqual([...stats.df], [['alpha', 2], ['beta', 1], ['gamma', 1]]);
  assert.throws(() => statsFor([record('a', 'one'), record('a', 'two')]), /duplicate admitted record/u);
  assert.throws(() => buildBinaryStats([record('a', 'a')], () => ['a']), /invalid unique terms/u);
  assert.throws(() => buildBinaryStats([record('a', 'a')], () => new Set([''])), /invalid unique terms/u);
});

test('formula: binary term frequency and fixed positive IDF agree with independent arithmetic', () => {
  const stats = statsFor([record('a', 'alpha beta'), record('b', 'alpha gamma delta'), record('c', 'gamma')]);
  const actual = score('alpha beta', 'alpha beta', stats);
  const length = 2.2 / (1 + 1.2 * (0.25 + 0.75 * 2 / 2));
  const expected = (Math.log(1 + 1.5 / 2.5) + Math.log(1 + 2.5 / 1.5)) * length;
  assert.equal(actual.raw, expected);
  assert.equal(actual.micro, Math.floor(1_000_000 * expected / (1 + expected)));
  assert.ok(actual.micro > 0 && actual.micro < 1_000_000 && Number.isInteger(actual.micro));
});

test('formula: rarer terms score higher and extra distinct length receives the frozen penalty', () => {
  const stats = statsFor([record('a', 'rare common'), record('b', 'common'), record('c', 'common filler extra')]);
  assert.ok(score('rare', 'rare common', stats).raw > score('common', 'rare common', stats).raw);
  assert.ok(score('common', 'common', stats).raw > score('common', 'common filler extra', stats).raw);
  const one = score('common', 'rare common', stats), two = score('common rare', 'rare common', stats);
  assert.ok(two.raw > one.raw && two.micro > one.micro);
});

test('formula: repeated query or document terms cannot introduce a frequency advantage', () => {
  const original = statsFor([record('a', 'alpha beta'), record('b', 'gamma')]);
  const repeated = statsFor([record('a', 'alpha alpha beta beta'), record('b', 'gamma gamma')]);
  assert.equal(serializedStats(repeated), serializedStats(original));
  assert.deepEqual(score('alpha alpha beta', 'alpha alpha beta beta', repeated), score('alpha beta', 'alpha beta', original));
});

test('formula: empty and unmatched inputs return finite zero; missing admitted terms fail closed', () => {
  const stats = statsFor([record('a', 'one')]);
  for (const actual of [score('', 'one', stats), score('one', '', stats), score('two', 'one', stats),
    score('one', 'one', statsFor([])), score('one', 'one', statsFor([record('empty', '')]))]) {
    assert.deepEqual(actual, { raw: 0, micro: 0 });
  }
  assert.throws(() => score('two', 'two', stats), /not in admitted statistics/u);
});

test('stats: serialization is deterministic and byte/hash accounting measures UTF-8 separately', () => {
  const one = statsFor([record('a', 'é alpha'), record('b', 'alpha')]);
  const two = statsFor([record('b', 'alpha'), record('a', 'alpha é')]);
  const encoded = serializedStats(one);
  assert.equal(encoded, serializedStats(two));
  assert.deepEqual(JSON.parse(encoded).df, [['alpha', 2], ['é', 1]]);
  assert.ok(Buffer.byteLength(encoded) > encoded.length);
  assert.equal(sha256(encoded), sha256(Buffer.from(encoded, 'utf8')));
});

test('tokenizer: actual Alpha normalization and distinct terms remain the source of BM25 input', async () => {
  const { tokens, canonicalQueryText } = await pureCore();
  const text = '  ＡLPHA.alpha ALPHA\nß BETA beta  ';
  const terms = tokens(canonicalQueryText(text));
  assert.deepEqual(terms, ['alpha', 'beta', 'ß']);
  const stats = buildBinaryStats([record('a', text)], value => new Set(tokens(canonicalQueryText(value.text))));
  assert.equal(stats.N, 1);
  assert.equal(stats.total_terms, 3);
  assert.equal(stats.avgdl, 3);
  assert.deepEqual([...stats.df], [['alpha', 1], ['beta', 1], ['ß', 1]]);
});

test('admission: real scope and authority gates keep excluded text out of DF and scores', async () => {
  const { allowedByScope, allowedByAuthority, tokens, canonicalQueryText } = await pureCore();
  const allowed = record('a', 'alpha beta');
  const denied = [record('b', 'alpha excluded secret', { scopes: ['restricted'] }),
    record('c', 'alpha other secret', { authority: 'conversation_memory' }),
    record('d', 'alpha deny wins', { scopes: ['browser:local', 'denied'] })];
  const eligible = values => values.filter(value => allowedByScope(value, ['browser:local'], ['denied'])
    && allowedByAuthority(value, 'recorded_only'));
  const build = values => buildBinaryStats(eligible(values), value => new Set(tokens(canonicalQueryText(value.text))));
  const clean = build([allowed]), expanded = build([allowed, ...denied]);
  assert.equal(serializedStats(clean), serializedStats(expanded));
  assert.deepEqual(score('alpha', 'alpha beta', clean), score('alpha', 'alpha beta', expanded));
  assert.deepEqual(eligible([allowed, ...denied]).map(value => value.id), ['a']);
});

test('session: overlap delegates pure original term-set references and records no BM25 setup', async () => {
  const { tokens, canonicalQueryText, keywordScoreTerms } = await pureCore();
  const value = record('a', 'alpha beta'), query = new Set(['alpha', 'absent']), terms = new Set(['alpha', 'beta']);
  const before = JSON.stringify({ query: [...query], terms: [...terms], value });
  const session = createLexicalSession('overlap');
  session.prepare([value], canonicalQueryText, tokens);
  let calls = 0;
  const actual = session.score(value, query, terms, (q, d) => {
    calls++;
    assert.equal(q, query);
    assert.equal(d, terms);
    return keywordScoreTerms(q, d);
  });
  assert.equal(actual, 500000);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify({ query: [...query], terms: [...terms], value }), before);
  const snapshot = session.snapshot(['a']);
  assert.equal(snapshot.stats, null);
  assert.equal(snapshot.setup_ms, 0);
  assert.deepEqual(snapshot.candidate_lexical_rows, [{ id: 'a', raw: null, keyword_micro: 500000, unique_length: 2 }]);
});

test('session: BM25 uses admitted text statistics, preserves candidate order and never calls baseline', () => {
  const records = [record('a', 'alpha beta'), record('b', 'alpha')], q = new Set(['alpha']);
  const session = createLexicalSession('bm25_binary');
  session.prepare(records, value => value, value => [...unique(value)]);
  const expected = statsFor(records);
  for (const value of records) assert.equal(session.score(value, q, unique(value.text), () => {
    assert.fail('baseline scorer called in BM25 arm');
  }), binaryBm25(q, unique(value.text), expected).micro);
  const snapshot = session.snapshot(['b', 'a']);
  assert.deepEqual(snapshot.candidate_lexical_rows.map(value => value.id), ['b', 'a']);
  assert.equal(snapshot.scored_count, 2);
  assert.equal(snapshot.stats.serialized_sha256, sha256(serializedStats(expected)));
  assert.equal(snapshot.stats.serialized_utf8_bytes, Buffer.byteLength(serializedStats(expected)));
  assert.deepEqual(snapshot.stats.query_df, [{ term: 'alpha', df: 2 }]);
  assert.ok(Number.isFinite(snapshot.setup_ms) && snapshot.setup_ms >= 0);
});

test('session: no eligible records produces zero-size statistics and no candidate rows', () => {
  const session = createLexicalSession('bm25_binary');
  session.prepare([], value => value, value => [...unique(value)], new Set(['required']));
  const snapshot = session.snapshot([]);
  assert.deepEqual(snapshot.query_terms, ['required']);
  assert.equal(snapshot.admitted_count, 0);
  assert.equal(snapshot.scored_count, 0);
  assert.equal(snapshot.stats.N, 0);
  assert.equal(snapshot.stats.avgdl, 0);
  assert.deepEqual(snapshot.candidate_lexical_rows, []);
});

test('session: lifecycle and admission guards reject wrong text, query, repeat, and incomplete capture', () => {
  assert.throws(() => createLexicalSession('other'), /unsupported lexical arm/u);
  const value = record('a', 'one'), other = record('b', 'two'), q = new Set(['one']);
  const prepare = () => { const session = createLexicalSession('overlap'); session.prepare([value, other], x => x, x => [...unique(x)]); return session; };
  const empty = createLexicalSession('overlap');
  assert.throws(() => empty.score(value, q, unique(value.text), () => 1), /not admitted/u);
  assert.throws(() => empty.snapshot([]), /not prepared/u);
  const session = prepare();
  assert.throws(() => session.prepare([value], x => x, x => [...unique(x)]), /one search per session/u);
  assert.throws(() => session.score(record('a', 'changed'), q, unique('changed'), () => 1), /not admitted/u);
  assert.throws(() => session.score(record('outside', 'one'), q, unique('one'), () => 1), /not admitted/u);
  session.score(value, q, unique(value.text), () => 1);
  assert.throws(() => session.score(value, q, unique(value.text), () => 1), /scored twice/u);
  assert.throws(() => session.snapshot(['a']), /not every admitted/u);
  assert.throws(() => session.score(other, new Set(['two']), unique(other.text), () => 1), /query terms changed/u);
  const valid = prepare();
  for (const item of [value, other]) valid.score(item, q, unique(item.text), () => 1);
  assert.throws(() => valid.snapshot(['unknown']));
});

test('seam: only admitted preparation and lexical assignment differ in emitted real engine', async () => {
  const { ts } = await pureCore();
  const source = await readFile(resolve(MODULE, 'src/core/retrieval/engine.ts'), 'utf8');
  const original = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const changed = instrumentLexicalEngine(original);
  assert.ok(changed.indexOf('allowedByScope(record, includes, excludes) && allowedByAuthority(record, authorityPolicy)')
    < changed.indexOf('__alphaLexical.prepare(eligible, canonicalQueryText, tokens, queryTerms)'));
  assert.ok(changed.indexOf('__alphaLexical.prepare(eligible, canonicalQueryText, tokens, queryTerms)') < changed.indexOf('checkpoint(options.checkpoint, "rank.start")'));
  const preparation = `\n        const __alphaLexical = globalThis[Symbol.for(${JSON.stringify(LEXICAL_HOOK)})];\n        if (__alphaLexical && keywordEnabled) __alphaLexical.prepare(eligible, canonicalQueryText, tokens, queryTerms);`;
  const assignment = 'const keyword = keywordEnabled ? (__alphaLexical ? __alphaLexical.score(record, queryTerms, terms, keywordScoreTerms) : keywordScoreTerms(queryTerms, terms)) : 0;';
  const restored = changed.replace(preparation, '').replace(assignment,
    'const keyword = keywordEnabled ? keywordScoreTerms(queryTerms, terms) : 0;');
  assert.equal(restored, original, 'any non-lexical implementation changed');
  assert.equal(changed.includes('alpha.lab.qualifiedLookup'), false);
  assert.equal(changed.includes('alpha.lab.oneHop'), false);
  assert.throws(() => instrumentLexicalEngine(changed), /unexpected emitted engine seam|already instrumented/u);
  assert.throws(() => instrumentLexicalEngine(original.replace('const recordTerms = new Map();', 'const recordTerms = other;')), /unexpected emitted engine seam/u);
  assert.throws(() => instrumentLexicalEngine(original + '\nconst recordTerms = new Map();'), /unexpected emitted engine seam/u);
});

test('seam: original engine, scoring, selection, gates and weights remain bound to retained source', async () => {
  const bytes = await readFile(resolve(ROOT, 'docs/dev/retrieval-reach-pilot.json'));
  assert.equal(sha256(bytes), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
  const comparison = JSON.parse(bytes);
  const identity = comparison.runs.find(value => value.id === 'after-k8').implementation_source_sha256;
  const manifest = comparison.implementation_files[identity];
  assert.equal(sha256(JSON.stringify(manifest)), identity);
  for (const path of ['core/retrieval/engine.ts', 'core/retrieval/scoring.ts', 'core/retrieval/selection.ts',
    'core/retrieval/scopes.ts', 'core/shared/frozenBehaviorPolicy.ts']) {
    const expected = manifest.find(value => value.path === 'modules/browser-rag-ts/src/' + path);
    assert.ok(expected, path);
    assert.equal(sha256(await readFile(resolve(MODULE, 'src', path))), expected.sha256, path);
  }
});

test('comparison: candidate and delivered displacement stay distinct and order changes are visible', () => {
  const result = lexicalDisplacement({ candidate_ids: ['a', 'b', 'c'], context_selected_ids: ['a', 'b'] },
    { candidate_ids: ['b', 'a', 'd'], context_selected_ids: ['a', 'd'] });
  assert.deepEqual(result, {
    candidates: { removed: ['c'], added: ['d'], same_order: false },
    selected: { removed: ['b'], added: ['d'], same_order: false },
  });
  assert.deepEqual(lexicalDisplacement({ candidate_ids: ['a'], context_selected_ids: ['a'] },
    { candidate_ids: ['a'], context_selected_ids: ['a'] }), {
    candidates: { removed: [], added: [], same_order: true },
    selected: { removed: [], added: [], same_order: true },
  });
});

const REVISION = 'ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2';
const citationFixture = () => {
  const text = 'Caveat 🧭: preserve café.\nSecond evidence line.';
  const content = '# Évidence\nPrefix α: ' + text + ' Suffix.\n';
  const document = { path: 'api/Unicode.md', content, origin: { sha256: sha256(content) } };
  const chunk = { id: 'unicode-chunk', path: document.path, text };
  return { document, chunk };
};

test('citation: Unicode midline chunk binds exact UTF-8 range and explicitly covering lines', () => {
  const { document, chunk } = citationFixture();
  const citation = citeLexicalChunk(chunk, document, REVISION);
  const before = '# Évidence\nPrefix α: ';
  assert.equal(citation.source_utf8_start, Buffer.byteLength(before));
  assert.equal(citation.source_utf8_end_exclusive, Buffer.byteLength(before) + Buffer.byteLength(chunk.text));
  assert.ok(citation.source_utf8_start > before.length);
  assert.deepEqual(Buffer.from(document.content).subarray(citation.source_utf8_start, citation.source_utf8_end_exclusive),
    Buffer.from(chunk.text));
  assert.equal(citation.whole_lines, false);
  assert.equal(citation.start_line, 2);
  assert.equal(citation.end_line, 3);
  assert.equal(citation.source_content_sha256, sha256(document.content));
  assert.equal(citation.text_sha256, sha256(chunk.text));
  assert.equal(citation.source_url, 'https://github.com/Shoozes/rag-method-alpha/blob/' + REVISION
    + '/corpora/threejs-docs/vault/api/Unicode.md#L2-L3');
  assert.equal(gradeLexicalCitations({ context: { chunks: [chunk] }, citations: [citation] }, [document], REVISION).passed, true);
});

test('citation: full-line chunks retain exact line binding and pinned path escaping', () => {
  const chunk = { id: 'whole', path: 'api/One space.md', text: '## Heading\n\nComplete evidence.' };
  const document = { path: chunk.path, content: '# Title\n\n' + chunk.text + '\n\nLater text.' };
  const citation = citeLexicalChunk(chunk, document, REVISION);
  assert.equal(citation.whole_lines, true);
  assert.equal(citation.start_line, 3);
  assert.equal(citation.end_line, 5);
  assert.equal(document.content.split('\n').slice(citation.start_line - 1, citation.end_line).join('\n'), chunk.text);
  assert.ok(citation.source_url.endsWith('/api/One%20space.md#L3-L5'));
  assert.equal(citation.source_utf8_end_exclusive - citation.source_utf8_start, Buffer.byteLength(chunk.text));
});

test('citation: missing, duplicate source occurrences, wrong path/hash and unpinned revisions reject', () => {
  const { chunk, document } = citationFixture();
  assert.throws(() => citeLexicalChunk({ ...chunk, text: 'absent' }, document, REVISION), /absent or ambiguous/u);
  assert.throws(() => citeLexicalChunk(chunk, { path: document.path, content: document.content + '\n' + chunk.text }, REVISION), /absent or ambiguous/u);
  assert.throws(() => citeLexicalChunk({ ...chunk, path: 'other.md' }, document, REVISION), /source path mismatch/u);
  assert.throws(() => citeLexicalChunk(chunk, { ...document, origin: { sha256: '0'.repeat(64) } }, REVISION), /source hash mismatch/u);
  assert.throws(() => citeLexicalChunk(chunk, document, 'main'), /must be pinned/u);
  assert.throws(() => citeLexicalChunk({ ...chunk, path: '../escape.md' }, { ...document, path: '../escape.md' }, REVISION), /invalid source path/u);
});

test('citation grade: wrong byte range, line range, source/hash or citation cannot pass', () => {
  const { chunk, document } = citationFixture();
  const citation = citeLexicalChunk(chunk, document, REVISION);
  const changes = [
    { source_utf8_start: citation.source_utf8_start + 1 },
    { source_utf8_end_exclusive: citation.source_utf8_end_exclusive - 1 },
    { start_line: citation.start_line + 1 }, { whole_lines: true },
    { source_content_sha256: '0'.repeat(64) }, { text_sha256: '0'.repeat(64) },
    { path: 'api/Other.md' }, { source_url: citation.source_url.replace(REVISION, '0'.repeat(40)) },
  ];
  for (const change of changes) {
    const grade = gradeLexicalCitations({ context: { chunks: [chunk] }, citations: [{ ...citation, ...change }] }, [document], REVISION);
    assert.equal(grade.passed, false, JSON.stringify(change));
    assert.ok(grade.receipt_errors.includes('citation_binding_mismatch'));
  }
  const altered = { ...document, content: document.content + '\nChanged source.', origin: undefined };
  assert.equal(gradeLexicalCitations({ context: { chunks: [chunk] }, citations: [citation] }, [altered], REVISION).passed, false);
});

test('citation grade: duplicate chunks, missing/duplicate citations and changed order reject', () => {
  const { chunk, document } = citationFixture();
  const second = { id: 'second', path: document.path, text: '# Évidence' };
  const firstCitation = citeLexicalChunk(chunk, document, REVISION), secondCitation = citeLexicalChunk(second, document, REVISION);
  assert.equal(gradeLexicalCitations({ context: { chunks: [chunk, second] }, citations: [firstCitation, secondCitation] }, [document], REVISION).passed, true);
  for (const run of [
    { context: { chunks: [chunk, chunk] }, citations: [firstCitation, firstCitation] },
    { context: { chunks: [chunk] }, citations: [] },
    { context: { chunks: [chunk] }, citations: [firstCitation, firstCitation] },
    { context: { chunks: [chunk, second] }, citations: [secondCitation, firstCitation] },
  ]) {
    const grade = gradeLexicalCitations(run, [document], REVISION);
    assert.equal(grade.passed, false);
    assert.ok(grade.receipt_errors.includes('citation_count_or_order_mismatch'));
  }
});

const CAPTURE_SHA256 = 'f0296dcc04d7da4a2f9dc5192031a9b515d5a7ee2fa13a0293182e9ec46ec92c';
let retainedPromise;
function retained() {
  retainedPromise ??= (async () => {
    const paths = ['docs/dev/retrieval-lexical-bm25.raw.json', 'docs/dev/retrieval-lexical-bm25.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-expected.json',
      'modules/browser-rag-ts/demo/public/corpora/threejs-docs.pack.json', 'docs/dev/retrieval-reach-pilot.json'];
    const bytes = await Promise.all(paths.map(path => readFile(resolve(ROOT, path))));
    assert.equal(sha256(bytes[0]), CAPTURE_SHA256);
    assert.equal(sha256(bytes[2]), LEXICAL_FIXTURE_SHA256);
    assert.equal(sha256(bytes[3]), LEXICAL_EXPECTED_SHA256);
    const [capture, report, fixture, expected, pack, comparison] = bytes.map(value => JSON.parse(value));
    assert.equal(sha256(bytes[4]), fixture.corpus.pack_sha256);
    assert.equal(sha256(bytes[5]), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
    return { bytes, capture, report, fixture, expected, pack, comparison };
  })();
  return retainedPromise;
}
const armRun = (capture, id, arm) => capture.runs.find(value => value.id === id && value.arm === arm);
const armRow = (report, id, arm) => report.results.find(value => value.id === id).arms.find(value => value.arm === arm);

test('receipt: retained capture, source identities and counterbalanced requests bind the completed invocation', async () => {
  const { bytes, capture, report, fixture } = await retained();
  assert.equal(report.raw_capture_sha256, CAPTURE_SHA256);
  assert.equal(report.raw_capture_bytes, bytes[0].length);
  assert.equal(capture.fixture_sha256, LEXICAL_FIXTURE_SHA256);
  assert.equal(capture.expected_sha256, LEXICAL_EXPECTED_SHA256);
  assert.equal(capture.inspection_ref, fixture.inspection_ref);
  assert.deepEqual(capture.rule, fixture.rule);
  assert.deepEqual(capture.options, fixture.options);
  assert.equal(capture.search_calls, 12);
  assert.equal(capture.corpus_loads, 1);
  assert.deepEqual(capture.operations, ['initialize', 'load-documents', ...Array.from({ length: 12 }, () => ['search', 'get-context']).flat(), 'dispose']);
  assert.deepEqual(capture.runs.map(run => [run.id, run.arm]), fixture.cases.flatMap(value => value.arm_order.map(arm => [value.id, arm])));
  assert.equal(capture.compiled_source_files, 44);
  assert.equal(capture.typecheck, 'passed');
  for (const file of [...capture.lab_files, ...capture.prior_experiment_files]) {
    const historicalRunner = file.path === 'scripts/retrieval-lexical-bm25-run.mjs';
    if (historicalRunner) assert.equal(file.sha256, '54142938b22e17ae0aa0278445648a7644343947b61b77d62aa39e5d533693b7');
    const path = historicalRunner ? 'tests/fixtures/retained/retrieval-lexical-bm25-run-40676f54.mjs.txt' : file.path;
    assert.equal(sha256(await readFile(resolve(MODULE, path))), file.sha256, file.path);
  }
  for (const run of capture.runs) {
    const input = fixture.cases.find(value => value.id === run.id);
    assert.equal(run.query, input.query);
    assert.deepEqual(run.search_request.payload, { query: input.query, options: { ...fixture.options, include_scopes: input.include_scopes } });
    assert.equal(run.search_request.request_id, run.query_id);
    assert.equal(run.search_request.operation, 'search');
    assert.equal(run.search_request.version, 1);
    assert.equal(run.get_context.request.payload.query_id, run.query_id);
    assert.equal(run.get_context.request.payload.expected_query, input.query);
    assert.deepEqual(run.get_context.request.payload.expected_record_ids, run.observation.context_selected_ids);
    assert.equal(run.get_context.response.request_id, run.get_context.request.request_id);
    assert.equal(run.get_context.response.status, 'ok');
  }
});

test('receipt: identical admission, fixed caps and disabled score components survive both arms', async () => {
  const { capture, fixture } = await retained();
  assert.equal(capture.production_limits.durable_candidate_limit, 48);
  assert.equal(capture.production_limits.max_per_source, 2);
  assert.equal(capture.production_profile.keyword_weight, 150000);
  assert.equal(capture.production_profile.aspect_coverage_weight, 50000);
  for (const input of fixture.cases) {
    const pair = fixture.rule.arms.map(arm => armRun(capture, input.id, arm));
    assert.deepEqual(pair[0].observation.eligible_ids_summary, pair[1].observation.eligible_ids_summary);
    for (const run of pair) {
      const observation = run.observation, trace = run.lexical_trace;
      assert.equal(trace.admitted_count, observation.eligible_ids_summary.count);
      assert.equal(trace.admitted_ids_sha256, observation.eligible_ids_summary.sha256_of_compact_json);
      assert.equal(trace.scored_count, trace.admitted_count);
      assert.ok(observation.candidate_ids.length <= 48);
      assert.ok(observation.context_selected_ids.length <= 8);
      assert.ok(observation.context_tokens <= 1800);
      assert.equal(observation.semantic_state, 'not_requested');
      assert.equal(observation.semantic_fallback_reason, null);
      assert.deepEqual(observation.errors, []);
      assert.deepEqual(trace.candidate_lexical_rows.map(value => value.id), observation.candidate_ids);
      for (const value of observation.scores) {
        assert.equal(value.components.exact_micro, 0);
        assert.equal(value.components.semantic_micro, 0);
        assert.equal(value.components.cross_reference_micro, 0);
        assert.equal(value.cross_reference_from_id, null);
      }
      if (input.id !== 'S0') assert.deepEqual(observation.eligible_ids_summary, capture.load.sorted_chunk_ids);
    }
  }
});

test('receipt: delivered chunks, exact source byte citations, framing and every byte total agree', async () => {
  const { capture, report, pack } = await retained();
  const documentByPath = new Map(pack.documents.map(value => [value.path, value]));
  let partialLines = 0;
  for (const run of capture.runs) {
    assert.deepEqual(run.citation_errors, []);
    assert.deepEqual(run.context, run.get_context.response.result);
    assert.equal(run.context.query, run.query);
    assert.equal(run.context.query_id, run.query_id);
    assert.equal(run.context.estimated_tokens, run.observation.context_tokens);
    const ids = run.context.chunks.map(chunk => chunk.id);
    assert.deepEqual(ids, run.observation.context_selected_ids);
    assert.deepEqual(ids, run.observation.ordered_ids);
    assert.deepEqual(ids, run.observation.scores.map(value => value.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every(id => run.observation.candidate_ids.includes(id)));
    assert.equal(gradeLexicalCitations(run, pack.documents, capture.corpus.source_revision).passed, true);
    for (const [index, chunk] of run.context.chunks.entries()) {
      const document = documentByPath.get(chunk.path), citation = run.citations[index];
      const bound = Buffer.from(document.content).subarray(citation.source_utf8_start, citation.source_utf8_end_exclusive);
      assert.deepEqual(bound, Buffer.from(chunk.text));
      assert.equal(sha256(bound), citation.text_sha256);
      assert.equal(sha256(document.content), citation.source_content_sha256);
      if (!citation.whole_lines) partialLines++;
    }
    const packet = [`Query: ${run.query}`, ...run.context.chunks.map((chunk, index) =>
      `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
    const frame = 'Citations: ' + JSON.stringify(run.citations) + '\n';
    assert.equal(run.context_packet, packet);
    assert.equal(run.citation_frame, frame);
    assert.equal(run.delivered_text, packet + '\n\n' + frame);
    assert.deepEqual(run.bytes, {
      selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
      context_packet_utf8: Buffer.byteLength(packet), citation_frame_utf8: Buffer.byteLength(frame),
      delivered_utf8: Buffer.byteLength(run.delivered_text),
      get_context_response_json_utf8: Buffer.byteLength(JSON.stringify(run.get_context.response)),
    });
    assert.deepEqual(armRow(report, run.id, run.arm).bytes, run.bytes);
  }
  assert.ok(partialLines > 0, 'actual midline-chunk capture failure must stay covered');
  for (const arm of ['overlap', 'bm25_binary']) {
    const rows = capture.runs.filter(value => value.arm === arm);
    assert.equal(report.totals[arm].selected_bodies_utf8, rows.reduce((sum, run) => sum + run.bytes.selected_bodies_utf8, 0));
    assert.equal(report.totals[arm].delivered_utf8, rows.reduce((sum, run) => sum + run.bytes.delivered_utf8, 0));
  }
});

test('receipt: exact source support distinguishes candidate-only improvement from the one completeness gain', async () => {
  const { capture, report, expected, pack } = await retained();
  const targetIds = {
    K1: 'cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c',
    H1: 'ca66ad5390f74ea4cd39fe30c3701f1695c547c07b5b34683e7682accbc0fe47',
    H2: 'cb11a01eb37f00b201fd373c3565c6255cba87b13247a7c2114e73730d4c84ac',
    N1: 'f7ff3a3eae42bf50d562eabbae36bc8137517eaaae09bd9611f17a4247cb47b2',
    P1: '24e964c52c69e2e5da0064f221c90b66fff42cbf6bc0f4a697983304445199c7',
  };
  const stages = {
    K1: ['eligible_not_candidate', 'candidate_not_selected'],
    H1: ['candidate_not_selected', 'selected_context'],
    H2: ['candidate_not_selected', 'candidate_not_selected'],
    N1: ['eligible_not_candidate', 'eligible_not_candidate'],
    P1: ['selected_context', 'selected_context'],
  };
  for (const key of expected.cases) for (const [index, arm] of ['overlap', 'bm25_binary'].entries()) {
    const run = armRun(capture, key.id, arm), row = armRow(report, key.id, arm);
    const required = key.required_passages[0], passage = row.passages[0];
    const document = pack.documents.find(value => value.path === required.path);
    assert.equal(document.content.split('\n').slice(required.start_line - 1, required.end_line).join('\n'), required.text);
    const found = run.context.chunks.filter(chunk => chunk.path === required.path && chunk.text.includes(required.text));
    const target = targetIds[key.id];
    assert.deepEqual(passage.indexed_record_ids, [target]);
    assert.deepEqual(passage.eligible_record_ids, [target]);
    assert.deepEqual(passage.context_chunk_ids, found.map(chunk => chunk.id));
    assert.deepEqual(passage.candidate_record_ids, run.observation.candidate_ids.includes(target) ? [target] : []);
    assert.deepEqual(passage.candidate_positions, passage.candidate_record_ids.map(id => run.observation.candidate_ids.indexOf(id) + 1));
    assert.deepEqual(passage.selected_positions, found.map(chunk => run.observation.context_selected_ids.indexOf(chunk.id) + 1));
    assert.equal(passage.status, stages[key.id][index]);
    assert.equal(row.evidence_passed, found.length > 0);
    assert.deepEqual(passage.delivered_citations, run.citations.filter(citation => found.some(chunk => chunk.id === citation.record_id)));
    for (const citation of passage.delivered_citations) {
      assert.ok(citation.start_line <= required.start_line && citation.end_line >= required.end_line);
      assert.equal(citation.source_content_sha256, sha256(document.content));
    }
  }
  assert.equal(armRow(report, 'K1', 'bm25_binary').passages[0].candidate_positions[0], 4);
  assert.equal(armRow(report, 'K1', 'bm25_binary').evidence_passed, false);
  assert.deepEqual(report.gains, ['H1']);
  assert.deepEqual(report.regressions, []);
  assert.equal(report.totals.overlap.evidence_passes, 1);
  assert.equal(report.totals.bm25_binary.evidence_passes, 2);
});

test('receipt: wrong scope stays empty and the original direct facet preserves complete baseline parity', async () => {
  const { capture, report, comparison } = await retained();
  const previous = readRecordedCase(comparison, 'I2', { expand: false });
  const direct = armRun(capture, 'P1', 'overlap');
  assert.deepEqual(direct.observation, previous.observation);
  assert.deepEqual(direct.context.chunks, previous.context.chunks);
  assert.equal(report.overlap_retained_P1_observation_parity, true);
  for (const arm of ['overlap', 'bm25_binary']) {
    const run = armRun(capture, 'S0', arm);
    assert.equal(run.observation.eligible_ids_summary.count, 0);
    assert.equal(run.observation.eligible_ids_summary.sha256_of_compact_json, sha256('[]'));
    assert.deepEqual(run.observation.candidate_ids, []);
    assert.deepEqual(run.observation.context_selected_ids, []);
    assert.deepEqual(run.context.chunks, []);
    assert.deepEqual(run.citations, []);
    assert.equal(run.bytes.selected_bodies_utf8, 0);
    assert.equal(armRow(report, 'S0', arm).control_passed, true);
    if (arm === 'bm25_binary') {
      assert.equal(run.lexical_trace.stats.N, 0);
      assert.ok(run.lexical_trace.stats.query_df.every(value => value.df === 0));
    }
  }
});

test('receipt: setup serialization and wall time remain separate from delivery and model measurements', async () => {
  const { capture, report, bytes } = await retained();
  assert.deepEqual(capture.cold_named_input_bytes, {
    rule_and_queries: bytes[2].length, evaluator_only_expected: bytes[3].length,
    corpus_pack: bytes[4].length, retained_manifest_comparison: bytes[5].length,
    prior_hop_capture: (await readFile(resolve(ROOT, 'docs/dev/retrieval-one-hop.raw.json'))).length,
  });
  assert.equal(capture.answer_model, 'not_run');
  assert.equal(capture.browser_transport, 'not_run');
  assert.equal(capture.persistent_index, 'not_created');
  for (const run of capture.runs) {
    const timing = run.timing, stats = run.lexical_trace.stats;
    assert.ok(Object.values(timing).every(value => Number.isFinite(value) && value >= 0));
    assert.equal(timing.bm25_stats_setup_ms, run.lexical_trace.setup_ms);
    assert.equal(timing.search_excluding_measured_setup_ms, timing.worker_search_elapsed_ms - timing.bm25_stats_setup_ms);
    assert.deepEqual(armRow(report, run.id, run.arm).timing, timing);
    if (run.arm === 'overlap') {
      assert.equal(timing.bm25_stats_setup_ms, 0);
      assert.equal(stats, null);
    } else if (run.id !== 'S0') {
      assert.equal(stats.N, 10967);
      assert.equal(stats.total_terms, 228562);
      assert.equal(stats.avgdl, 228562 / 10967);
      assert.equal(stats.unique_terms, 12581);
      assert.equal(stats.serialized_utf8_bytes, 213624);
      assert.equal(stats.serialized_sha256, '98e645e979790b6da3189a1cb3225548dfca67544bae38708295160d5e5643e5');
    }
  }
});

test('grader: derivatives of the retained H1 proof reject candidate-only, dropped caveat and wrong citation', async () => {
  const { capture, expected, pack } = await retained();
  const original = armRun(capture, 'H1', 'bm25_binary');
  const key = expected.cases.find(value => value.id === 'H1');
  const query = { schema: 'rag-method-retrieval-reach-queries-v1', corpus: expected.corpus, cases: [{ id: key.id, query: key.query }] };
  const answerKey = { ...expected, cases: [key], sources: expected.sources.filter(value => value.path === key.required_passages[0].path) };
  const records = original.context.chunks.map(value => ({ ...value }));
  const known = new Set(records.map(value => value.id));
  // Small derivative inputs exercise the independent grader, not a new native capture or corpus run.
  const base = structuredClone(original);
  base.observation.eligible_ids = [...known];
  base.observation.candidate_ids = base.observation.candidate_ids.filter(id => known.has(id));
  const grade = run => evaluateRetrievalReach({ queries: query, expected: answerKey,
    corpus: { ...expected.corpus, documents: pack.documents }, records, cases: [run] }).results[0];
  assert.equal(grade(base).passed, true);
  const required = key.required_passages[0];
  const target = base.context.chunks.find(chunk => chunk.path === required.path && chunk.text.includes(required.text));
  assert.ok(target);
  const candidateOnly = structuredClone(base);
  candidateOnly.context.chunks = candidateOnly.context.chunks.filter(chunk => chunk.id !== target.id);
  candidateOnly.observation.context_selected_ids = candidateOnly.observation.context_selected_ids.filter(id => id !== target.id);
  candidateOnly.observation.ordered_ids = candidateOnly.observation.ordered_ids.filter(id => id !== target.id);
  candidateOnly.observation.scores = candidateOnly.observation.scores.filter(value => value.id !== target.id);
  const missing = grade(candidateOnly);
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.receipt_errors, []);
  assert.equal(missing.passages[0].status, 'candidate_not_selected');
  const dropped = structuredClone(base);
  dropped.context.chunks.find(chunk => chunk.id === target.id).text = target.text.replace(
    'If the [Material#transparent](Material.md#transparent) is not set to `true`, the material will remain fully opaque and this value will only affect its color.', '');
  const unsupported = grade(dropped);
  assert.equal(unsupported.passed, false);
  assert.equal(unsupported.evidence_complete, false);
  assert.ok(unsupported.receipt_errors.some(value => value.includes('does not match its core record')));
  const wrongCitation = structuredClone(original);
  wrongCitation.citations.find(value => value.record_id === target.id).source_url += '-wrong';
  assert.equal(gradeLexicalCitations(wrongCitation, pack.documents, expected.corpus.source_revision).passed, false);
});
