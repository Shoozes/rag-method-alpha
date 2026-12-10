import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOP_HOOK, HOP_LIMITS, explicitLinks, resolvePreciseLink, preciseSignals,
  createHopSession, citeChunk, gradeHopEvidence } from '../../scripts/retrieval-one-hop.mjs';
import { sha256 } from '../../scripts/retrieval-reach-evaluator.mjs';
import { HOP_FIXTURE_SHA256, HOP_WRAPPER } from '../../scripts/retrieval-one-hop-run.mjs';
import { readRecordedCase } from '../../scripts/retrieval-readback.mjs';

const FIXTURE_SHA = 'bec532d541517e4e71c048a2a6b99e7f84fd06a8df2cd061ac26a732f4218751';
const INSPECTION_REF = 'd5336ddd3183d2a8d4a27058a86c4772d92ccaf3';
const record = (id, path = id + '.md', heading = 'Required', text = '## ' + heading + '\n\nEvidence.', extra = {}) => ({
  id, path, source_id: 'source:' + path, source_name: path.split('/').at(-1), text,
  metadata: { heading }, scopes: ['lab:allowed'], authority: 'workspace_record', references: [], ...extra });
const candidate = (value, positive = false) => ({ record: value, has_retrieval_signal: positive,
  score_micro: positive ? 300000 : 150000, keyword_micro: positive ? 1000000 : 0, cross_reference_micro: 0 });
const allowed = values => new Set(values.map(value => value.record.id));
const signal = values => preciseSignals(values, allowed(values), 4);
const link = (syntax, raw_target) => ({ syntax, raw_target });

let corePromise;
function pureCore() {
  corePromise ??= (async () => {
    const ts = createRequire(import.meta.url)('typescript');
    const load = async name => {
      const source = await readFile(new URL('../../src/core/retrieval/' + name + '.ts', import.meta.url), 'utf8');
      const emitted = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
      return import('data:text/javascript;base64,' + Buffer.from(emitted.outputText).toString('base64'));
    };
    // Isolated real gate/reference functions, compiled only in memory; no engine or search.
    const [scopes, references] = await Promise.all([load('scopes'), load('references')]);
    return { ...scopes, ...references };
  })();
  return corePromise;
}

test('rule: frozen preflight fixture binds separate arms, normalization and caps', async () => {
  const bytes = await readFile(new URL('../fixtures/retrieval-one-hop.json', import.meta.url));
  assert.equal(sha256(bytes), FIXTURE_SHA);
  const fixture = JSON.parse(bytes);
  assert.equal(fixture.inspection_ref, INSPECTION_REF);
  assert.deepEqual(fixture.rule.arms, ['no_expansion', 'current_expansion', 'precise_one_hop']);
  assert.deepEqual(HOP_LIMITS, { anchors: 48, attempts: 48, targets: 4, depth: 1 });
  assert.deepEqual(HOP_LIMITS, { anchors: fixture.rule.precise.max_signal_positive_anchors,
    attempts: fixture.rule.precise.max_link_attempts, targets: fixture.rule.precise.max_targets,
    depth: fixture.rule.precise.depth });
  assert.match(fixture.rule.precise.wiki, /NFKC plus lowercase exact heading/u);
  assert.equal(HOP_HOOK, 'alpha.lab.oneHop');
});

test('rule: Wiki requires the complete NFKC/lowercase heading and preserves its punctuation', () => {
  const anchor = record('a'), target = record('t', 'notes/decision.md', 'D-014 — Local durable storage');
  const [parsed] = explicitLinks('[[DECISION#Ｄ-014 — LOCAL DURABLE STORAGE|display label]]');
  const resolved = resolvePreciseLink(anchor, parsed, [anchor, target]);
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.method, 'whole_heading');
  assert.deepEqual(resolved.target_ids, ['t']);
  for (const fragment of ['d-014-local-durable-storage', 'Local durable storage', 'D-014']) {
    assert.equal(resolvePreciseLink(anchor, link('wiki', 'decision#' + fragment), [target]).status, 'missing_heading');
  }
  const sharpS = record('s', 'street.md', 'Straße');
  assert.equal(resolvePreciseLink(anchor, link('wiki', 'street#STRASSE'), [sharpS]).status, 'missing_heading');
});

test('rule: Markdown accepts full heading slugs and only its complete method alias', () => {
  const anchor = record('a'), target = record('t', 'api/Object3D.md', '.lookAt( vector : Vector3 )');
  const method = resolvePreciseLink(anchor, link('markdown', 'api/Object3D.md#lookAt'), [target]);
  assert.equal(method.status, 'resolved');
  assert.equal(method.method, 'existing_method_alias');
  assert.deepEqual(method.target_ids, ['t']);
  assert.equal(resolvePreciseLink(anchor, link('markdown', 'api/Object3D.html#lookat-vector-vector3'), [target]).method, 'whole_heading');
  assert.equal(resolvePreciseLink(anchor, link('wiki', 'Object3D#lookAt'), [target]).status, 'missing_heading');
  assert.equal(resolvePreciseLink(anchor, link('markdown', 'api/Object3D.md#look'), [target]).status, 'missing_heading');
  const property = record('p', 'api/Object3D.md', '.rotation : Euler');
  assert.equal(resolvePreciseLink(anchor, link('markdown', 'api/Object3D.md#rotation'), [property]).status, 'missing_heading');
  const whole = record('whole', 'api/Object3D.md', 'lookAt');
  assert.deepEqual(resolvePreciseLink(anchor, link('markdown', 'api/Object3D.md#lookAt'), [target, whole]).target_ids, ['whole']);
});

test('rule: missing headings and absent fragments never fall back to another chunk', () => {
  const anchor = record('a'), target = record('t', 'target.md', 'Existing heading');
  for (const syntax of ['wiki', 'markdown']) {
    assert.deepEqual(resolvePreciseLink(anchor, link(syntax, 'target.md#Missing'), [target]),
      { status: 'missing_heading', target_ids: [] });
    for (const raw of ['target.md', 'target.md#']) {
      assert.deepEqual(resolvePreciseLink(anchor, link(syntax, raw), [target]),
        { status: 'unsupported_no_heading', target_ids: [] });
    }
  }
});

test('rule: duplicate headings and basename document collisions are ambiguous before selection', () => {
  const anchor = record('a'), first = record('t2', 'notes/target.md'), second = record('t1', 'notes/target.md');
  for (const syntax of ['wiki', 'markdown']) {
    const raw = syntax === 'wiki' ? 'target#Required' : 'notes/target.md#required';
    assert.deepEqual(resolvePreciseLink(anchor, link(syntax, raw), [first, second]),
      { status: 'ambiguous_heading', target_ids: ['t1', 't2'] });
  }
  const otherDocument = record('other', 'other/target.md', 'Different heading');
  assert.deepEqual(resolvePreciseLink(anchor, link('wiki', 'target#Required'), [first, otherDocument]),
    { status: 'ambiguous_document', target_ids: [] });
  assert.deepEqual(resolvePreciseLink(anchor, link('wiki', 'notes/target.md#Required'), [first, otherDocument]).target_ids, ['t2']);
  const otherMethod = record('m2', 'api/Target.md', '.run( other : number )');
  const method = record('m1', 'api/Target.md', '.run( value : string )');
  assert.equal(resolvePreciseLink(anchor, link('markdown', 'api/Target.md#run'), [method, otherMethod]).status, 'ambiguous_heading');
});

test('rule: malformed encoding, remote links and root escape cannot resolve local headings', () => {
  const anchor = record('a', 'notes/a.md'), target = record('t', 'target.md');
  assert.equal(resolvePreciseLink(anchor, link('wiki', 'target#%ZZ'), [target]).status, 'invalid_encoding');
  for (const raw of ['https://example.invalid/target.md#Required', '//example.invalid/target.md#Required',
    '../../target.md#Required', '%68ttps://example.invalid/target.md#Required']) {
    assert.equal(resolvePreciseLink(anchor, link('markdown', raw), [target]).status, 'invalid_path', raw);
  }
});

test('rule: actual deny-first scope and authority gates precede target matching and ambiguity', async () => {
  const { allowedByScope, allowedByAuthority } = await pureCore();
  const anchor = record('a', 'anchor.md', 'Anchor', '[[target#Required]]');
  const target = record('t', 'target.md'), privateCopy = record('private', 'private/target.md', 'Required', undefined,
    { scopes: ['lab:private'] });
  const memoryCopy = record('memory', 'memory/target.md', 'Required', undefined, { authority: 'conversation_memory' });
  const all = [candidate(anchor, true), candidate(target), candidate(privateCopy), candidate(memoryCopy)];
  const eligible = all.filter(value => allowedByScope(value.record, ['lab:allowed'], [])
    && allowedByAuthority(value.record, 'recorded_only'));
  assert.deepEqual([...signal(eligible).signals], [['t', 'a']]);
  assert.equal(resolvePreciseLink(anchor, link('wiki', 'target#Required'), all.map(value => value.record)).status, 'ambiguous_document');
  assert.equal(allowedByScope(target, ['all'], ['lab:allowed']), false);
  assert.equal(allowedByScope(target, ['lab:allowed'], ['all']), false);
  assert.equal(allowedByAuthority(memoryCopy, 'recorded_only'), false);
  const noTarget = signal([candidate(anchor, true)]);
  assert.equal(noTarget.signals.size, 0);
  assert.equal(noTarget.trace.attempts[0].status, 'not_eligible_or_missing_document');
});

test('rule: precise lookup never consults the unfiltered target map or legacy resolver', () => {
  const anchor = record('a', 'a.md', 'Anchor', '[[target#Required]]'), target = record('t', 'target.md');
  const values = [candidate(anchor, true), candidate(target)], session = createHopSession('precise_one_hop');
  const forbidden = { get() { assert.fail('unfiltered target access'); } };
  const result = session.referenceSignals(values, forbidden, 4, allowed(values), () => assert.fail('legacy resolution'));
  assert.deepEqual([...result], [['t', 'a']]);
  assert.throws(() => preciseSignals(values, new Set(['a']), 4), /eligible set count mismatch/u);
  assert.throws(() => preciseSignals(values, new Set(['a', 'excluded']), 4), /excluded record/u);
  assert.throws(() => preciseSignals([values[0], values[0]], new Set(['a', 't']), 4), /duplicate eligible records/u);
  assert.throws(() => preciseSignals(values, allowed(values), 5), /expansion cap changed/u);
});

test('rule: code and image links are skipped while visible links retain textual order and offsets', () => {
  const text = ['😀 [first](target.md#Required)', '`[[inline#Skip]]` ``[inline](target.md#Skip)``',
    '![image](target.md#Skip) ![[embed#Skip]]', '```md', '[[fenced#Skip]]', '```',
    '   ~~~~', '[fenced](target.md#Skip)', '   ~~~~', '[[last#Required|label]]'].join('\n');
  assert.deepEqual(explicitLinks(text), [
    { syntax: 'markdown', offset_utf16: text.indexOf('[first]'), raw_target: 'target.md#Required' },
    { syntax: 'wiki', offset_utf16: text.indexOf('[[last'), raw_target: 'last#Required' },
  ]);
});

test('rule: same-source links are ignored and repeated targets preserve the first anchor', () => {
  const first = record('a', 'a.md', 'Anchor', '[[a#Other]] [[target#Required]] [[target#Required]]');
  const own = record('own', 'a.md', 'Other'), target = record('t', 'target.md');
  const later = record('later', 'later.md', 'Anchor', '[again](target.md#Required)');
  const result = signal([candidate(first, true), candidate(later, true), candidate(own), candidate(target)]);
  assert.deepEqual([...result.signals], [['t', 'a']]);
  assert.deepEqual(result.trace.attempts.map(value => value.status),
    ['same_source', 'resolved', 'duplicate_target', 'duplicate_target']);
});

test('rule: only the first 48 initial positive anchors can contribute links', () => {
  const anchors = Array.from({ length: 48 }, (_, index) => candidate(record('a' + index), true));
  const overflow = candidate(record('overflow', 'overflow.md', 'Anchor', '[[target#Required]]'), true);
  const result = signal([...anchors, overflow, candidate(record('t', 'target.md'))]);
  assert.equal(result.signals.size, 0);
  assert.equal(result.trace.positive_anchor_count, 49);
  assert.deepEqual(result.trace.anchor_ids, anchors.map(value => value.record.id));
  assert.equal(result.trace.anchor_cap_reached, true);
  assert.equal(result.trace.anchor_text_utf8_examined, anchors.reduce((sum, value) => sum + Buffer.byteLength(value.record.text), 0));
});

test('rule: failed and duplicate resolutions count toward the 48 attempted-link cap', () => {
  const text = ['[[target#Required]]', ...Array(47).fill('[[target#Required]]'), '[[other#Required]]'].join(' ');
  const result = signal([candidate(record('a', 'a.md', 'Anchor', text), true),
    candidate(record('t', 'target.md')), candidate(record('other', 'other.md'))]);
  assert.deepEqual([...result.signals], [['t', 'a']]);
  assert.equal(result.trace.attempts.length, 48);
  assert.equal(result.trace.attempts.filter(value => value.status === 'duplicate_target').length, 47);
  assert.equal(result.trace.link_cap_reached, true);
  const misses = [...Array(48).fill('[[target#Absent]]'), '[[target#Required]]'].join(' ');
  const missing = signal([candidate(record('a', 'a.md', 'Anchor', misses), true), candidate(record('t', 'target.md'))]);
  assert.equal(missing.signals.size, 0);
  assert.equal(missing.trace.attempts.length, 48);
  assert.ok(missing.trace.attempts.every(value => value.status === 'missing_heading'));
});

test('rule: at most four unique targets receive signals, including exact-cap trace state', () => {
  for (const count of [4, 5]) {
    const targets = Array.from({ length: count }, (_, index) => record('t' + index));
    const anchor = record('a', 'a.md', 'Anchor', targets.map(value => '[link](' + value.path + '#Required)').join(' '));
    const result = signal([candidate(anchor, true), ...targets.map(value => candidate(value))]);
    assert.deepEqual([...result.signals], targets.slice(0, 4).map(value => [value.id, 'a']));
    assert.equal(result.trace.attempts.length, 4);
    assert.equal(result.trace.target_cap_reached, true);
  }
});

test('rule: A-to-B-to-C never promotes newly reached zero-signal B into an anchor', () => {
  const a = record('a', 'a.md', 'Required', '[[b#Required]]'), b = record('b', 'b.md', 'Required', '[[c#Required]]');
  const c = record('c', 'c.md'), values = [candidate(a, true), candidate(b), candidate(c)];
  const before = structuredClone(values), result = signal(values);
  assert.deepEqual([...result.signals], [['b', 'a']]);
  assert.deepEqual(result.trace.anchor_ids, ['a']);
  assert.deepEqual(values, before);
  assert.deepEqual([...signal([candidate(a, true), candidate(b, true), candidate(c)]).signals], [['b', 'a'], ['c', 'b']]);
});

test('rule: no-link current and precise functions preserve inputs and emit no signal', async () => {
  const { referenceSignals } = await pureCore();
  const values = [candidate(record('z'), true), candidate(record('a'), true)], before = structuredClone(values);
  const byId = new Map(values.map(value => [value.record.id, value.record])), ids = allowed(values);
  const baseline = referenceSignals(values, byId, 4, ids), current = createHopSession('current_expansion');
  let returned;
  const observed = current.referenceSignals(values, byId, 4, ids, (...args) => (returned = referenceSignals(...args)));
  assert.equal(observed, returned, 'current wrapper must return the original map object');
  assert.deepEqual([...observed], [...baseline]);
  assert.deepEqual([...signal(values).signals], [...baseline]);
  assert.deepEqual(values, before);
  assert.deepEqual(current.snapshot().target_map_lookups, []);
  const disabled = createHopSession('no_expansion');
  assert.equal(disabled.snapshot().calls, 0);
  assert.throws(() => disabled.referenceSignals(values, byId, 4, ids, referenceSignals), /disabled arm invoked expansion/u);
  assert.throws(() => current.referenceSignals(values, byId, 4, ids, referenceSignals), /second expansion invocation/u);
});

function evidenceFixture(selected = ['anchor', 'target']) {
  const anchor = record('anchor', 'anchor.md', 'Anchor', '# Anchor\n\nFollow [target](target.md#Required).');
  const target = record('target', 'target.md', 'Required', '## Required\n\nUse bounded local files.');
  const documents = [{ path: anchor.path, content: anchor.text + '\n' },
    { path: target.path, content: '# Target\n\n' + target.text + '\n\n## Other\n\nUnrelated.' }];
  const records = [anchor, target], chunks = selected.map(id => records.find(value => value.id === id));
  const run = { query: 'local storage', query_id: 'unit-1', observation: { eligible_ids: ['anchor', 'target'],
    candidate_ids: ['anchor', 'target'], context_selected_ids: selected, context_tokens: 100, errors: [] },
    context: { query: 'local storage', query_id: 'unit-1', estimated_tokens: 100,
      chunks: chunks.map(({ id, source_id, path, text, metadata }) => ({ id, source_id, path, text, heading: metadata.heading })) },
    citations: chunks.map(chunk => citeChunk(chunk, documents.find(document => document.path === chunk.path), FIXTURE_SHA, INSPECTION_REF)) };
  return { run, records, documents, requirements: [{ id: 'required-rule', path: 'target.md', start_line: 3, end_line: 5 }],
    fixtureSha: FIXTURE_SHA, inspectionRef: INSPECTION_REF };
}

test('evidence: citations bind exact complete source lines, hashes and repository or fixture origin', () => {
  const input = evidenceFixture(), chunk = input.records[1], document = input.documents[1];
  const citation = citeChunk(chunk, document, FIXTURE_SHA, INSPECTION_REF);
  assert.equal(citation.start_line, 3);
  assert.equal(citation.end_line, 5);
  assert.equal(citation.text_sha256, sha256(chunk.text));
  assert.equal(citation.source_content_sha256, sha256(document.content));
  assert.equal(citation.source_url, 'alpha-fixture://' + FIXTURE_SHA + '/target.md#L3-L5');
  const pinned = { ...document, origin: { kind: 'unchanged_repository_file', revision: INSPECTION_REF,
    path: 'examples/target.md', sha256: sha256(document.content) } };
  assert.equal(citeChunk(chunk, pinned, FIXTURE_SHA, INSPECTION_REF).source_url,
    'https://github.com/Shoozes/rag-method-alpha/blob/' + INSPECTION_REF + '/examples/target.md#L3-L5');
  assert.throws(() => citeChunk(chunk, { ...pinned, content: pinned.content + '\nchanged' }, FIXTURE_SHA, INSPECTION_REF), /pinned source bytes changed/u);
  assert.throws(() => citeChunk(chunk, { ...document, path: 'wrong.md' }, FIXTURE_SHA, INSPECTION_REF));
  assert.throws(() => citeChunk(chunk, { ...document, content: chunk.text + '\n' + chunk.text }, FIXTURE_SHA, INSPECTION_REF), /absent or ambiguous/u);
  assert.throws(() => citeChunk({ ...chunk, text: 'bounded local files.' }, document, FIXTURE_SHA, INSPECTION_REF), /starts inside a line/u);
});

test('evidence: only the delivered required passage earns credit; candidate or edge presence does not', () => {
  const complete = gradeHopEvidence(evidenceFixture());
  assert.equal(complete.passed, true);
  assert.deepEqual(complete.receipt_errors, []);
  const candidateOnly = evidenceFixture(['anchor']);
  candidateOnly.run.signals = [{ target_id: 'target', anchor_id: 'anchor' }];
  const missing = gradeHopEvidence(candidateOnly);
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.receipt_errors, []);
  assert.deepEqual(missing.passages[0].candidate_ids, ['target']);
  assert.deepEqual(missing.passages[0].selected_ids, []);
  const truncated = evidenceFixture();
  truncated.run.context.chunks[1].text = '## Required';
  const rejected = gradeHopEvidence(truncated);
  assert.equal(rejected.passed, false);
  assert.ok(rejected.receipt_errors.includes('context_text_or_source_mismatch'));
});

test('evidence: wrong source identity and tampered citation fields fail closed', () => {
  const wrongSource = evidenceFixture();
  wrongSource.run.context.chunks[1].source_id = 'unrelated-source';
  assert.ok(gradeHopEvidence(wrongSource).receipt_errors.includes('context_text_or_source_mismatch'));
  for (const [field, value] of [['source_url', 'https://example.invalid/forged'], ['source_content_sha256', '0'.repeat(64)],
    ['text_sha256', '0'.repeat(64)], ['start_line', 4], ['end_line', 6], ['path', 'other.md']]) {
    const changed = evidenceFixture();
    changed.run.citations[1][field] = value;
    const result = gradeHopEvidence(changed);
    assert.equal(result.passed, false, field);
    assert.ok(result.receipt_errors.includes('citation_binding_mismatch'), field);
  }
  const noCitation = evidenceFixture();
  noCitation.run.citations.pop();
  assert.ok(gradeHopEvidence(noCitation).receipt_errors.includes('citation_count_mismatch'));
});

test('evidence: query, selection, membership, IDs, estimates and retrieval errors bind the receipt', () => {
  const changes = [
    [input => { input.run.context.query = 'another query'; }, 'query_mismatch'],
    [input => { input.run.context.query_id = 'stale'; }, 'query_mismatch'],
    [input => { input.run.context.estimated_tokens++; }, 'estimate_mismatch'],
    [input => { input.run.observation.context_selected_ids.reverse(); }, 'selected_order_mismatch'],
    [input => { input.run.observation.candidate_ids = ['anchor']; }, 'membership_mismatch'],
    [input => { input.run.observation.eligible_ids = ['anchor']; }, 'membership_mismatch'],
    [input => { input.run.observation.errors = ['search failed']; }, 'retrieval_errors'],
  ];
  for (const field of ['eligible_ids', 'candidate_ids', 'context_selected_ids']) {
    changes.push([input => { input.run.observation[field].push('unknown'); }, 'invalid_' + field]);
    changes.push([input => { input.run.observation[field].push(input.run.observation[field][0]); }, 'invalid_' + field]);
  }
  for (const [change, expected] of changes) {
    const input = evidenceFixture();
    change(input);
    const result = gradeHopEvidence(input);
    assert.equal(result.passed, false, expected);
    assert.ok(result.receipt_errors.includes(expected), expected);
  }
});

const RAW_SHA = '0264e00caf089c1bdbf15321637652020d303be192cfda3692a468d920711890';
const MODULE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const summarizeIds = ids => ({ count: ids.length, sha256_of_compact_json: sha256(JSON.stringify(ids)) });
let receiptPromise;
function receipt() {
  receiptPromise ??= (async () => {
    const paths = ['docs/dev/retrieval-one-hop.raw.json', 'docs/dev/retrieval-one-hop.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-one-hop.json', 'docs/dev/retrieval-reach-pilot.json',
      'modules/browser-rag-ts/demo/public/corpora/threejs-docs.pack.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json',
      'modules/browser-rag-ts/tests/fixtures/retrieval-reach-expected.json'];
    const bytes = await Promise.all(paths.map(path => readFile(resolve(REPO_ROOT, path))));
    assert.equal(sha256(bytes[0]), RAW_SHA, 'retained raw capture changed');
    assert.equal(sha256(bytes[2]), FIXTURE_SHA, 'frozen one-hop fixture changed');
    assert.equal(sha256(bytes[3]), '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14');
    const [capture, report, fixture, comparison, pack, queries, expected] = bytes.map(value => JSON.parse(value));
    return { bytes, capture, report, fixture, comparison, pack, queries, expected };
  })();
  return receiptPromise;
}
const retainedRun = (capture, id, arm) => {
  const matches = capture.runs.filter(run => run.id === id && run.arm === arm);
  assert.equal(matches.length, 1, id + '/' + arm);
  return matches[0];
};
const retainedRow = (report, id, arm) => report.results.find(result => result.id === id).arms.find(row => row.arm === arm);

test('receipt: one frozen capture contains exactly three Worker and 24 core requests without retries', async () => {
  const { bytes, capture, report, fixture, queries } = await receipt();
  assert.equal(HOP_FIXTURE_SHA256, FIXTURE_SHA);
  assert.equal(capture.fixture_sha256, FIXTURE_SHA);
  assert.equal(report.fixture_sha256, FIXTURE_SHA);
  assert.equal(capture.inspection_ref, INSPECTION_REF);
  assert.equal(report.inspection_ref, INSPECTION_REF);
  assert.equal(report.raw_capture_sha256, RAW_SHA);
  assert.equal(report.raw_capture_bytes, bytes[0].length);
  assert.equal(report.capture_before_grading, true);
  assert.deepEqual(capture.rule, fixture.rule);
  assert.equal(capture.worker_searches, 3);
  assert.equal(capture.core_searches, 24);
  assert.deepEqual(report.searches, { worker: 3, core: 24 });
  assert.deepEqual(capture.worker_operations, ['initialize', 'load-documents', 'search', 'get-context',
    'search', 'get-context', 'search', 'get-context', 'dispose']);
  assert.equal(capture.worker_disposed, true);
  assert.equal(capture.typecheck, 'passed');
  assert.equal(capture.browser_transport, 'not_run');
  assert.equal(capture.answer_model, 'not_run');
  assert.equal(capture.persistent_index, 'not_created');
  assert.deepEqual(capture.corpus.threejs, queries.corpus);
  assert.deepEqual(capture.corpus.lab, { documents_sha256: sha256(JSON.stringify(fixture.documents)),
    document_count: 36, record_count: 39 });
  assert.equal(capture.worker_load.documents, 921);
  assert.equal(capture.worker_load.records, 10967);
  const cases = [{ ...fixture.known_positive, id: 'I2' }, ...fixture.cases];
  assert.deepEqual(capture.runs.map(run => [run.id, run.arm]),
    cases.flatMap(testCase => fixture.rule.arms.map(arm => [testCase.id, arm])));
  assert.equal(new Set(capture.runs.map(run => run.query_id)).size, 27);
  for (const run of capture.runs) {
    const testCase = cases.find(value => value.id === run.id);
    const expectedRequest = { query: testCase.query, options: { mode: 'keyword_only',
      include_scopes: testCase.include_scopes, top_k: 8, max_context_tokens: 1800,
      semantic_enabled: false, expand: run.arm !== 'no_expansion' } };
    assert.deepEqual(run.id === 'I2' ? run.search_request.payload : run.core_request, expectedRequest);
    assert.equal(run.query, testCase.query);
    assert.equal(run.context.query, run.query);
    assert.equal(run.context.query_id, run.query_id);
    assert.equal(run.context.estimated_tokens, run.observation.context_tokens);
    assert.deepEqual(run.context.chunks.map(chunk => chunk.id), run.observation.context_selected_ids);
    assert.deepEqual(run.observation.ordered_ids, run.observation.context_selected_ids);
    assert.deepEqual(run.observation.errors, []);
    assert.ok(run.observation.candidate_ids.length <= 48);
    assert.ok(run.context.chunks.length <= 8);
    assert.ok(run.context.estimated_tokens <= 1800);
    assert.ok(run.observation.context_selected_ids.every(id => run.observation.candidate_ids.includes(id)));
    assert.equal(run.trace.calls, run.arm === 'no_expansion' ? 0 : 1);
    if (run.id === 'I2') {
      assert.equal(run.lane, 'worker-implementation-under-node');
      assert.equal(run.search_request.operation, 'search');
      assert.equal(run.search_request.request_id, run.query_id);
      assert.match(run.search_response_sha256, /^[0-9a-f]{64}$/u);
      assert.deepEqual(run.get_context.request.payload, { query_id: run.query_id,
        expected_query: run.query, expected_record_ids: run.observation.context_selected_ids });
      assert.equal(run.get_context.response.status, 'ok');
      assert.deepEqual(run.get_context.response.result, run.context);
    } else {
      assert.equal(run.lane, 'real-core-under-node-selected-context-projection');
      assert.equal(Object.hasOwn(run, 'get_context'), false);
      assert.equal(Object.hasOwn(run, 'search_request'), false);
    }
    if (run.arm === 'precise_one_hop') {
      assert.ok(run.trace.anchor_ids.length <= 48);
      assert.ok(run.trace.attempts.length <= 48);
      assert.ok(run.trace.signals.length <= 4);
      assert.equal(new Set(run.trace.signals.map(value => value.target_id)).size, run.trace.signals.length);
    }
  }
});

test('receipt: expansion-off and current I2 preserve the full retained observation and selected text', async () => {
  const { capture, report, comparison } = await receipt();
  assert.equal(report.known_I2_no_expansion_and_current_observation_and_text_parity, true);
  for (const [arm, expand] of [['no_expansion', false], ['current_expansion', true]]) {
    const actual = retainedRun(capture, 'I2', arm), previous = readRecordedCase(comparison, 'I2', { expand });
    assert.deepEqual(actual.observation, previous.observation);
    assert.deepEqual(actual.context.chunks, previous.context.chunks);
    assert.equal(actual.context.estimated_tokens, previous.context.estimated_tokens);
    assert.deepEqual(actual.observation.eligible_ids_summary, capture.worker_load.sorted_chunk_ids);
  }
});

test('receipt: all three positive cases fail without expansion and deliver exact sources and caveats in both expanded arms', async () => {
  const { capture, report, fixture, pack, expected } = await receipt();
  for (const id of ['I2', 'wiki', 'markdown']) {
    const requirements = id === 'I2' ? expected.cases.find(value => value.id === 'I2').required_passages
      : fixture.cases.find(value => value.id === id).required_passages;
    const documents = id === 'I2' ? pack.documents : fixture.documents;
    for (const arm of fixture.rule.arms) {
      const run = retainedRun(capture, id, arm), row = retainedRow(report, id, arm);
      assert.equal(row.evidence.passed, arm !== 'no_expansion', id + '/' + arm);
      assert.deepEqual(row.evidence.receipt_errors, []);
      assert.deepEqual(row.receipt_errors, []);
      assert.equal(row.evidence.passages.length, requirements.length);
      for (const requirement of requirements) {
        const document = documents.find(value => value.path === requirement.path);
        const requiredText = document.content.split('\n').slice(requirement.start_line - 1, requirement.end_line).join('\n');
        if (requirement.text !== undefined) assert.equal(requiredText, requirement.text);
        if (requirement.text_sha256 !== undefined) assert.equal(sha256(requiredText), requirement.text_sha256);
        const selected = run.context.chunks.filter(chunk => chunk.path === requirement.path && chunk.text.includes(requiredText));
        const passage = row.evidence.passages.find(value => value.path === requirement.path
          && value.start_line === requirement.start_line && value.end_line === requirement.end_line);
        assert.equal(passage.text_sha256, sha256(requiredText));
        assert.equal(passage.matched, selected.length > 0);
        assert.deepEqual(passage.selected_ids, selected.map(chunk => chunk.id));
        if (arm !== 'no_expansion') {
          assert.equal(selected.length, 1, id + '/' + requirement.path);
          assert.ok(run.observation.candidate_ids.includes(selected[0].id));
          assert.ok(passage.candidate_ids.includes(selected[0].id));
          assert.equal(run.citations.filter(citation => citation.record_id === selected[0].id).length, 1);
        }
      }
      if (arm === 'no_expansion') {
        assert.equal(row.evidence.passages[0].matched, true);
        assert.equal(row.evidence.passages[1].matched, false);
      } else if (id === 'I2') {
        assert.ok(run.context.chunks.some(chunk => chunk.path === 'api/Object3D.md'
          && chunk.text.includes('This method does not support objects having non-uniformly-scaled parent(s).')));
        assert.ok(run.context.chunks.some(chunk => chunk.path === 'api/BufferGeometry.md'
          && chunk.text.includes('not during a loop. Use [Object3D#lookAt](Object3D.md#lookAt)')));
      } else {
        assert.ok(run.context.chunks.some(chunk => chunk.path === 'decision-log.md'
          && chunk.text.includes('A required cloud database\nor hosted vector dependency is prohibited for the default example.')));
      }
    }
  }
  for (const arm of fixture.rule.arms) {
    const original = report.original_I2_evaluations[arm];
    assert.deepEqual(original.summary, { cases: 1, passed: arm === 'no_expansion' ? 0 : 1, failed: arm === 'no_expansion' ? 1 : 0 });
    assert.deepEqual(original.results[0].receipt_errors, []);
  }
});

test('receipt: every selected citation is derived from exact frozen source bytes', async () => {
  const { capture, fixture, pack, queries } = await receipt();
  for (const run of capture.runs) {
    const documents = run.id === 'I2' ? pack.documents : fixture.documents;
    assert.equal(run.citations.length, run.context.chunks.length);
    assert.deepEqual(run.citations.map(value => value.record_id), run.context.chunks.map(value => value.id));
    for (const chunk of run.context.chunks) {
      const source = documents.find(document => document.path === chunk.path);
      assert.ok(source, chunk.path);
      const document = run.id === 'I2' ? { ...source, origin: { kind: 'unchanged_repository_file',
        revision: queries.corpus.source_revision, path: 'corpora/threejs-docs/vault/' + source.path, sha256: sha256(source.content) } } : source;
      const actual = run.citations.find(citation => citation.record_id === chunk.id);
      assert.deepEqual(actual, citeChunk(chunk, document, FIXTURE_SHA, INSPECTION_REF));
      assert.equal(source.content.split('\n').slice(actual.start_line - 1, actual.end_line).join('\n'), chunk.text);
      if (chunk.path === 'decision-log.md') {
        assert.equal(actual.source_url, 'https://github.com/Shoozes/rag-method-alpha/blob/' + INSPECTION_REF
          + '/examples/visual-rag-demo/decision-log.md#L3-L9');
        assert.equal(actual.source_content_sha256, '7f86956f1e64431161560fd600396349d9130a59fc94773c7b2a776b653dcfe2');
      }
    }
  }
});

test('receipt: current expansion accepts four invalid heading controls while precise resolution rejects target context', async () => {
  const { capture, report, fixture } = await receipt();
  for (const id of ['missing-wiki', 'missing-markdown', 'ambiguous-wiki', 'ambiguous-markdown']) {
    const testCase = fixture.cases.find(value => value.id === id);
    const requiredStatus = id.startsWith('missing') ? 'missing_heading' : 'ambiguous_heading';
    for (const arm of fixture.rule.arms) {
      const run = retainedRun(capture, id, arm), row = retainedRow(report, id, arm);
      const anchor = run.context.chunks.find(chunk => chunk.path === testCase.anchor_path);
      assert.ok(anchor, id + '/' + arm + ' must retain the real link anchor');
      const targets = run.context.chunks.filter(chunk => chunk.path === testCase.rejected_target_path);
      assert.equal(row.control.anchor_selected, true);
      assert.equal(row.control.passed, arm !== 'current_expansion');
      assert.deepEqual(row.receipt_errors, []);
      if (arm === 'current_expansion') {
        assert.equal(targets.length, 1);
        assert.deepEqual(row.control.target_selected_ids, targets.map(chunk => chunk.id));
        assert.ok(run.trace.signals.some(value => value.anchor_id === anchor.id && value.target_id === targets[0].id));
        assert.ok(run.trace.target_map_lookups.some(value => value.target_id === targets[0].id && value.eligible));
        assert.equal(row.control.context_gate_passed, false);
        assert.equal(row.control.resolution_gate_passed, false);
      } else {
        assert.deepEqual(targets, []);
        assert.deepEqual(run.trace.signals, []);
        assert.equal(row.control.context_gate_passed, true);
        if (arm === 'precise_one_hop') {
          assert.equal(row.control.resolution_gate_passed, true);
          const attempts = run.trace.attempts.filter(value => value.anchor_id === anchor.id);
          assert.equal(attempts.length, 1);
          assert.equal(attempts[0].status, requiredStatus);
          assert.equal(attempts[0].syntax, testCase.syntax);
          assert.equal(attempts[0].target_ids.length, requiredStatus === 'ambiguous_heading' ? 2 : 0);
        }
      }
    }
  }
});

test('receipt: wrong-scope control keeps an actual eligible anchor and denies its existing target', async () => {
  const { capture, report, fixture } = await receipt(), { allowedByScope } = await pureCore();
  const testCase = fixture.cases.find(value => value.id === 'wrong-scope');
  const source = fixture.documents.find(value => value.path === testCase.anchor_path);
  const restricted = fixture.documents.find(value => value.path === testCase.forbidden_target_path);
  assert.ok(source && restricted);
  assert.equal(allowedByScope(source, testCase.include_scopes, []), true);
  assert.equal(allowedByScope(restricted, testCase.include_scopes, []), false);
  const current = retainedRun(capture, 'wrong-scope', 'current_expansion');
  assert.equal(current.trace.target_map_lookups.length, 1);
  const denied = current.trace.target_map_lookups[0];
  assert.equal(denied.target_path, restricted.path);
  assert.equal(denied.eligible, false);
  for (const arm of fixture.rule.arms) {
    const run = retainedRun(capture, 'wrong-scope', arm), row = retainedRow(report, 'wrong-scope', arm);
    assert.deepEqual(run.context.chunks.map(chunk => chunk.path), [testCase.anchor_path]);
    const anchor = run.context.chunks[0];
    assert.ok(anchor.text.includes('[[restricted-decision#D-014 — Local durable storage]]'));
    assert.deepEqual(run.observation.eligible_ids_summary, summarizeIds([anchor.id]));
    assert.deepEqual(run.observation.candidate_ids, [anchor.id]);
    assert.equal(run.observation.candidate_ids.includes(denied.target_id), false);
    assert.deepEqual(run.trace.signals, []);
    assert.equal(row.control.passed, true);
    if (arm === 'precise_one_hop') {
      assert.deepEqual(run.trace.attempts.map(value => value.status), ['not_eligible_or_missing_document']);
      assert.equal(Object.hasOwn(run.trace, 'target_map_lookups'), false);
    }
  }
});

test('receipt: twelve eligible backlinks without query terms do not admit or select the popular distractor', async () => {
  const { capture, report, fixture } = await receipt(), { allowedByScope } = await pureCore();
  const hubId = '4bc3b28b3763c72a48d4bc68d4c4f50346e51ca7830d00e06c9b044c5cc1bcad';
  for (const id of ['wiki', 'markdown']) {
    const testCase = fixture.cases.find(value => value.id === id), queryWords = testCase.query.split(' ');
    const incoming = fixture.documents.filter(document => allowedByScope(document, testCase.include_scopes, [])
      && explicitLinks(document.content).some(value => value.raw_target === 'popular-board'));
    assert.equal(incoming.length, 12);
    for (const document of incoming) {
      const words = new Set(document.content.toLowerCase().split(/[^\p{L}\p{N}]+/u));
      assert.ok(queryWords.every(word => !words.has(word)), document.path);
    }
    for (const arm of fixture.rule.arms) {
      const run = retainedRun(capture, id, arm), row = retainedRow(report, id, arm);
      assert.deepEqual(row.high_backlink_distractor, { target_ids: [hubId], incoming_eligible_record_count: 12,
        candidate: false, selected: false, signalled: false, passed: true });
      assert.equal(run.observation.candidate_ids.includes(hubId), false);
      assert.equal(run.context.chunks.some(chunk => chunk.path === testCase.distractor_path), false);
      assert.equal(run.trace.signals.some(value => value.target_id === hubId), false);
    }
  }
});

test('receipt: no-link control preserves complete observations, selected text, citations and framed output', async () => {
  const { capture, report, fixture } = await receipt();
  const baseline = retainedRun(capture, 'no-link', 'no_expansion');
  for (const arm of fixture.rule.arms) {
    const run = retainedRun(capture, 'no-link', arm), row = retainedRow(report, 'no-link', arm);
    assert.deepEqual(run.observation, baseline.observation);
    assert.deepEqual(run.context.chunks, baseline.context.chunks);
    assert.deepEqual(run.citations, baseline.citations);
    assert.deepEqual(run.bytes, baseline.bytes);
    assert.equal(run.context_packet, baseline.context_packet);
    assert.equal(run.delivered_text, baseline.delivered_text);
    assert.deepEqual(run.trace.signals, []);
    assert.deepEqual(run.trace.attempts ?? [], []);
    assert.deepEqual(run.trace.target_map_lookups ?? [], []);
    assert.deepEqual(row.control, { gate: 'no_link_parity', complete_observation_parity: true,
      selected_text_parity: true, target_signals: 0, passed: true });
  }
});

test('receipt: displacement and UTF-8 accounting derive from captured candidates and delivered strings', async () => {
  const { bytes, capture, report } = await receipt();
  assert.deepEqual(capture.cold_named_input_bytes, { lab_fixture: bytes[2].length, threejs_pack: bytes[4].length,
    retained_comparison_and_manifest: bytes[3].length, original_query_fixture: bytes[5].length });
  for (const run of capture.runs) {
    const row = retainedRow(report, run.id, run.arm), baseline = retainedRun(capture, run.id, 'no_expansion');
    assert.equal(run.citation_frame, 'Citations: ' + JSON.stringify(run.citations) + '\n');
    assert.equal(run.delivered_text, run.context_packet + '\n\n' + run.citation_frame);
    assert.deepEqual(run.bytes, {
      selected_bodies_utf8: run.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0),
      context_packet_utf8: Buffer.byteLength(run.context_packet), citation_frame_utf8: Buffer.byteLength(run.citation_frame),
      delivered_utf8: Buffer.byteLength(run.delivered_text) });
    assert.equal(run.bytes.delivered_utf8, run.bytes.context_packet_utf8 + 2 + run.bytes.citation_frame_utf8);
    assert.deepEqual(row.bytes, run.bytes);
    assert.equal(row.candidate_count, run.observation.candidate_ids.length);
    assert.equal(row.selected_count, run.context.chunks.length);
    assert.equal(row.context_tokens_estimate, run.context.estimated_tokens);
    const changes = field => ({ removed: baseline.observation[field].filter(id => !run.observation[field].includes(id)),
      added: run.observation[field].filter(id => !baseline.observation[field].includes(id)) });
    assert.deepEqual(row.displacement_from_no_expansion,
      { candidates: changes('candidate_ids'), selected: changes('context_selected_ids') });
    assert.deepEqual(row.expansion, { calls: run.trace.calls, anchors_examined: run.trace.anchor_ids.length,
      accepted_targets: run.trace.signals.length, explicit_link_attempts: run.trace.attempts?.length ?? null,
      current_target_map_lookups: run.trace.target_map_lookups?.length ?? null });
  }
});

test('receipt: compiled production dependencies, frozen inputs and old exact-symbol experiment stay pinned', async () => {
  const { bytes, capture, report, comparison, pack, queries } = await receipt();
  assert.equal(report.production_sources_stable, true);
  assert.equal(report.exact_symbol_experiment_unchanged, true);
  assert.equal(sha256(bytes[4]), queries.corpus.pack_sha256);
  assert.equal(pack.manifest.identity_sha256, queries.corpus.identity_sha256);
  const manifestId = comparison.runs.find(run => run.id === 'after-k8').implementation_source_sha256;
  assert.equal(capture.implementation_manifest_sha256, manifestId);
  const manifest = comparison.implementation_files[manifestId];
  assert.equal(sha256(JSON.stringify(manifest)), manifestId);
  const ts = createRequire(import.meta.url)('typescript');
  const [config, testConfig] = await Promise.all(['tsconfig.json', 'scripts/tsconfig.test.json']
    .map(async path => JSON.parse(await readFile(resolve(MODULE_ROOT, path)))));
  const converted = ts.convertCompilerOptionsFromJson({ ...config.compilerOptions, ...testConfig.compilerOptions }, MODULE_ROOT);
  assert.deepEqual(converted.errors, []);
  // Inspect the same compiler dependency graph without emitting or executing anything.
  const program = ts.createProgram(['src/worker/rag.worker.ts', 'src/application/contextPacket.ts', 'src/core/runtime-globals.d.ts']
    .map(path => resolve(MODULE_ROOT, path)), { ...converted.options, noEmit: true, rootDir: resolve(MODULE_ROOT, 'src') });
  const sources = program.getSourceFiles().map(file => relative(REPO_ROOT, file.fileName).replaceAll('\\', '/'))
    .filter(path => path.startsWith('modules/browser-rag-ts/src/')).sort();
  assert.equal(sources.length, capture.compiled_source_files);
  assert.equal(sources.length, 44);
  for (const path of [...sources, 'modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json',
    'modules/browser-rag-ts/tests/fixtures/retrieval-reach-expected.json']) {
    const pinned = manifest.find(value => value.path === path);
    assert.ok(pinned, path);
    assert.equal(sha256(await readFile(resolve(REPO_ROOT, path))), pinned.sha256, path);
  }
  for (const file of [...capture.lab_files, ...capture.previous_experiment_files]) {
    assert.equal(sha256(await readFile(resolve(MODULE_ROOT, file.path))), file.sha256, file.path);
  }
  assert.equal(capture.emitted_wrapper_sha256, sha256(HOP_WRAPPER));
  assert.deepEqual(capture.previous_experiment_files, [
    { path: 'scripts/retrieval-qualified-lookup.mjs', sha256: 'fcb63fac33b36fbfcd70bbe77ef2ef21449172b5e8ba8cfc46a3d0d7614a86c9' },
    { path: 'scripts/retrieval-qualified-lookup-run.mjs', sha256: 'c895cacf061f61955c443a904d4dca04757422104a35a7c2f99d0cbf18f9a73f' },
    { path: 'tests/artifact/retrieval-qualified-lookup.test.mjs', sha256: '9ece90de34ce5c9b42703dbc8b7ff7955a2e3a02d6c05b5bc14c91360008f899' },
    { path: 'tests/fixtures/retrieval-qualified-lookup.json', sha256: 'ef650b711206ff538ffcb4866178b1bad783bd2aed72eb9068318a1b738863dd' },
  ]);
  const priorRaw = await readFile(resolve(REPO_ROOT, 'docs/dev/retrieval-qualified-lookup.raw.json'));
  const priorReport = await readFile(resolve(REPO_ROOT, 'docs/dev/retrieval-qualified-lookup.json'));
  assert.equal(sha256(priorRaw), '40d554375aa1d29fb3a36f300b7dde6f9f090c7eb29b10b1dbad96ff7a388e67');
  assert.equal(sha256(priorReport), '4542fc804e2851b1734e187c81cffc889a0582772b175b6d1baf6d5631b81b4c');
});

test('receipt: CLI rejects overrides and an existing output before any new capture', async () => {
  const { bytes } = await receipt();
  const script = resolve(MODULE_ROOT, 'scripts/retrieval-one-hop-run.mjs');
  const existing = resolve(REPO_ROOT, 'docs/dev/retrieval-one-hop');
  // Every invocation either fails CLI parsing or points only at these existing retained outputs.
  for (const args of [['--query', 'another query'], ['--output', existing, '--top-k', '9'], ['--output', existing]]) {
    const child = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.match(child.stderr, args.length === 2 && args[0] === '--output'
      ? /refusing to overwrite retained one-hop output/u : /rule\/cases\/options are frozen/u);
  }
  assert.deepEqual(await readFile(existing + '.raw.json'), bytes[0]);
  assert.deepEqual(await readFile(existing + '.json'), bytes[1]);
});
