import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { COMPLETION_RULE, completeContext, findCompletionTriggers } from '../../scripts/retrieval-completion.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const makeChunk = (id, path, heading, body, source = 'source:' + path) => ({
  id, source_id: source, path, heading, text: '### ' + heading + '\n\n' + body,
});
const anchor = (body = 'Use [Target#work](Target.md#work) for the supported operation.') =>
  makeChunk('anchor', 'api/Owner.md', '.run()', body);
const target = (body = 'The operation requires a stable frame.') =>
  makeChunk('target', 'api/Target.md', '.work()', body);
const descriptor = chunk => ({ id: chunk.id, source_id: chunk.source_id, path: chunk.path,
  metadata: { heading: chunk.heading } });
const citation = chunk => ({ record_id: chunk.id, path: chunk.path, start_line: 1, end_line: 3,
  text_sha256: hash(chunk.text), source_url: 'fixture://completion/' + chunk.path + '#L1-L3' });
function serialize(context, citations) {
  const packet = [`Query: ${context.query}`, ...context.chunks.map((chunk, index) =>
    `[${index + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`)].join('\n\n');
  return packet + '\n\nCitations: ' + JSON.stringify(citations) + '\n';
}

function setup({ baseChunks = [anchor()], additional = [target()], query = 'How does Owner.run work?',
  baseTokens = 100, passageTokens = 80, limits } = {}) {
  const baseContext = { query_id: 'synthetic-completion', query, estimated_tokens: baseTokens, chunks: baseChunks };
  const baseCitations = baseChunks.map(citation);
  const records = new Map([...baseChunks, ...additional].map(chunk => [chunk.id, chunk]));
  const reads = [];
  const options = { baseContext, baseCitations, eligibleHeadings: [...records.values()].map(descriptor), serialize,
    readPassage: async id => {
      reads.push(id);
      assert.ok(records.has(id), 'passage reader received an unadmitted ID');
      const chunk = records.get(id);
      return { chunk, citation: citation(chunk), estimated_tokens: passageTokens };
    }, ...(limits === undefined ? {} : { limits }) };
  return { options, reads, records, original: structuredClone({ baseContext, baseCitations }),
    delivery: serialize(baseContext, baseCitations) };
}

function unchanged(result, scenario, reason, reads = 0) {
  assert.deepEqual(result.context, scenario.original.baseContext);
  assert.deepEqual(result.citations, scenario.original.baseCitations);
  assert.equal(result.delivery, scenario.delivery);
  assert.equal(result.trace.reason, reason);
  assert.equal(result.trace.base_preserved, true);
  assert.deepEqual(result.trace.added_ids, []);
  assert.equal(result.trace.extra_passage_reads, reads);
  assert.equal(scenario.reads.length, reads);
  assert.equal(result.trace.final_framed_utf8, Buffer.byteLength(scenario.delivery));
}

test('completion rule freezes the original body estimate, independent framed cap and single-pass boundary', () => {
  assert.deepEqual(COMPLETION_RULE.limits, { max_context_tokens: 1800, max_delivered_utf8: 16384,
    max_per_source: 2, base_top_k: 8, max_added_passages: 1 });
  assert.equal(COMPLETION_RULE.target_depth, 1);
  assert.throws(() => { COMPLETION_RULE.limits.max_added_passages = 2; }, TypeError);
  assert.throws(() => { COMPLETION_RULE.normative_forms.push('fallback'); }, TypeError);
  assert.ok(!JSON.stringify(COMPLETION_RULE).includes('required_passages'));
});

test('only selected methods associated with owner and member tokens can emit a trigger', () => {
  const chunks = [anchor()];
  assert.equal(findCompletionTriggers('Ｏｗｎｅｒ．ｒｕｎ', chunks).length, 1);
  assert.equal(findCompletionTriggers('OWNER run', chunks).length, 1);
  for (const query of ['Other.run', 'Owner.stop', 'run', 'Owner', 'SuperOwner.run', 'Owner.runtime']) {
    assert.deepEqual(findCompletionTriggers(query, chunks), []);
  }
  assert.deepEqual(findCompletionTriggers('Owner run', [makeChunk('overview', 'api/Owner.md', 'Owner', chunks[0].text)]), []);
  assert.deepEqual(findCompletionTriggers('Owner run', [makeChunk('ctor', 'api/Owner.md', 'new Owner( run )', chunks[0].text)]), []);
});

test('Use, See and Overrides must introduce the explicit link in the frozen sentence or line forms', () => {
  for (const [body, form] of [
    ['Use [Target](Target.md#work) for details.', 'use'],
    ['Existing text. Use [Target](Target.md#work) instead.', 'use'],
    ['  See [Target](Target.md#work) for requirements.', 'see'],
    ['Existing text! See [Target](Target.md#work).', 'see'],
    ['**Overrides:** [Target](Target.md#work)', 'overrides'],
    ['Existing text.\n  **Overrides:** [Target](Target.md#work)', 'overrides'],
  ]) {
    const found = findCompletionTriggers('Owner.run', [anchor(body)]);
    assert.equal(found.length, 1, body);
    assert.equal(found[0].form, form);
    assert.equal(found[0].link.raw_target, 'Target.md#work');
  }
  for (const body of [
    'Do not use [Target](Target.md#work).',
    'You may use [Target](Target.md#work).',
    'See also [Target](Target.md#work).',
    'The reference is [Target](Target.md#work).',
    'The wording **Overrides:** [Target](Target.md#work) is incidental.',
    'Use another method [Target](Target.md#work).',
    'Use [Target](Target.md) without a heading.',
    'Use [Target](Target.md#) without a fragment.',
  ]) assert.deepEqual(findCompletionTriggers('Owner.run', [anchor(body)]), [], body);
});

test('code fences, inline code and images do not become normative links', () => {
  for (const body of [
    '```md\nUse [Target](Target.md#work).\n```',
    '~~~md\nSee [Target](Target.md#work).\n~~~',
    'Use `[Target](Target.md#work)`.',
    'Use ![Target](Target.md#work).',
    'Use ![[Target#work]].',
  ]) assert.deepEqual(findCompletionTriggers('Owner.run', [anchor(body)]), [], body);
});

test('repeated identical references deduplicate without selecting among distinct referrals', async () => {
  const duplicate = setup({ baseChunks: [anchor('Use [Target](Target.md#work). See [Target](Target.md#work).')] });
  const accepted = await completeContext(duplicate.options);
  assert.equal(accepted.trace.triggers.length, 1);
  assert.equal(accepted.trace.status, 'appended');
  assert.deepEqual(duplicate.reads, ['target']);

  const multiple = setup({ baseChunks: [anchor('Use [Target](Target.md#work). See [Next](Next.md#next).')],
    additional: [target(), makeChunk('next', 'api/Next.md', '.next()', 'Another requirement.')] });
  const rejected = await completeContext(multiple.options);
  unchanged(rejected, multiple, 'multiple_triggers');
  assert.equal(rejected.trace.metadata_lookup_count, 0);
});

test('one scoped unique heading appends a whole passage after every immutable base pick', async () => {
  const second = makeChunk('second', 'api/Unrelated.md', '.value()', 'Already delivered evidence.');
  const scenario = setup({ baseChunks: [anchor(), second] });
  const result = await completeContext(scenario.options);
  assert.equal(result.trace.status, 'appended');
  assert.deepEqual(result.context.chunks.slice(0, 2), scenario.original.baseContext.chunks);
  assert.deepEqual(result.citations.slice(0, 2), scenario.original.baseCitations);
  assert.deepEqual(result.context.chunks.map(chunk => chunk.id), ['anchor', 'second', 'target']);
  assert.deepEqual(result.trace.added_ids, ['target']);
  assert.deepEqual(scenario.reads, ['target']);
  assert.equal(result.context.estimated_tokens, 180);
  assert.equal(result.trace.base_estimated_tokens, 100);
  assert.equal(result.trace.final_estimated_tokens, 180);
  assert.equal(result.trace.extra_passage_utf8_bytes, Buffer.byteLength(target().text));
  assert.equal(result.trace.final_framed_utf8, Buffer.byteLength(serialize(result.context, result.citations)));
  assert.equal(result.trace.lookup_metadata_view_size, 3);
  assert.equal(result.trace.metadata_lookup_count, 1);
  for (const field of ['trigger_ms', 'lookup_ms', 'passage_read_ms', 'total_ms']) assert.ok(result.trace[field] >= 0);
  assert.deepEqual(scenario.options.baseContext, scenario.original.baseContext);
  assert.deepEqual(scenario.options.baseCitations, scenario.original.baseCitations);
  assert.ok(Object.isFrozen(result.context.chunks[0]));
});

test('target links are never followed, and feeding the result back cannot start a second hop', async () => {
  const scenario = setup({ query: 'Owner.run and Target.work',
    additional: [target('Use [Next](Next.md#next) for a further dependency.'),
      makeChunk('next', 'api/Next.md', '.next()', 'Third-level dependency.')] });
  const first = await completeContext(scenario.options);
  assert.deepEqual(scenario.reads, ['target']);
  assert.equal(first.trace.metadata_lookup_count, 1);
  const second = await completeContext({ ...scenario.options, baseContext: first.context, baseCitations: first.citations });
  assert.equal(second.trace.reason, 'multiple_triggers');
  assert.equal(second.delivery, first.delivery);
  assert.deepEqual(scenario.reads, ['target']);
  assert.equal(second.trace.extra_passage_reads, 0);
});

test('no trigger and already-selected targets preserve exactly the base delivery without passage reads', async () => {
  const noTrigger = setup({ baseChunks: [anchor('The method is fully described here.')] });
  unchanged(await completeContext(noTrigger.options), noTrigger, 'no_trigger');
  const complete = setup({ baseChunks: [anchor(), target()], additional: [] });
  const result = await completeContext(complete.options);
  unchanged(result, complete, 'already_selected');
  assert.equal(result.trace.metadata_lookup_count, 1);
});

test('an empty base is unchanged and cannot initiate a lookup', async () => {
  const scenario = setup({ baseChunks: [], baseTokens: 0 });
  const result = await completeContext(scenario.options);
  unchanged(result, scenario, 'no_trigger');
  assert.equal(result.trace.trigger_scan_utf8, 0);
  assert.equal(result.trace.metadata_lookup_count, 0);
});

test('method/event heading ambiguity returns the base with zero reads', async () => {
  const scenario = setup({ baseChunks: [anchor('Use [Target](Target.md#dispose) when finished.')],
    additional: [makeChunk('method', 'api/Target.md', '.dispose()', 'Disposal method.'),
      makeChunk('event', 'api/Target.md', '.dispose', 'Disposal event.')] });
  const result = await completeContext(scenario.options);
  unchanged(result, scenario, 'ambiguous_heading');
  assert.deepEqual(result.trace.resolution.target_ids, ['event', 'method']);
});

test('the heading view alone governs availability and excluded target metadata is never returned', async () => {
  const scenario = setup({ additional: [] });
  scenario.options.readPassage = async () => assert.fail('denied target must not be read');
  const result = await completeContext(scenario.options);
  unchanged(result, scenario, 'not_eligible_or_missing_document');
  assert.equal(result.trace.lookup_metadata_view_size, 1);
  assert.deepEqual(result.trace.resolution.target_ids, []);
  assert.ok(!JSON.stringify(result).includes('private-target-id'));
});

test('same-source and exhausted source-slot targets are rejected before reading their bodies', async () => {
  const same = setup({ additional: [{ ...target(), source_id: anchor().source_id }] });
  unchanged(await completeContext(same.options), same, 'same_source');
  const targetSource = target().source_id;
  const capped = setup({ baseChunks: [anchor(),
    makeChunk('slot1', 'api/Target.md', '.one()', 'First source slot.', targetSource),
    makeChunk('slot2', 'api/Target.md', '.two()', 'Second source slot.', targetSource)] });
  unchanged(await completeContext(capped.options), capped, 'source_cap');
});

test('estimated-context equality is allowed and one additional unit is rejected after one counted read', async () => {
  const exact = setup({ baseTokens: 1790, passageTokens: 10 });
  const exactResult = await completeContext(exact.options);
  assert.equal(exactResult.trace.status, 'appended');
  assert.equal(exactResult.context.estimated_tokens, 1800);
  const over = setup({ baseTokens: 1790, passageTokens: 11 });
  const rejected = await completeContext(over.options);
  unchanged(rejected, over, 'estimated_budget', 1);
  assert.equal(rejected.trace.extra_passage_utf8_bytes, Buffer.byteLength(target().text));
});

test('exact full framed-byte equality fits; one byte less rejects without clipping or eviction', async () => {
  const unicodeTarget = target('A Unicode requirement: λ🙂λ🙂.');
  const prepare = () => {
    const scenario = setup({ additional: [unicodeTarget] });
    scenario.options.readPassage = async id => {
      scenario.reads.push(id);
      return { chunk: unicodeTarget, citation: { ...citation(unicodeTarget), note: '引用🙂' }, estimated_tokens: 80 };
    };
    const context = { ...scenario.options.baseContext, estimated_tokens: 180,
      chunks: [...scenario.options.baseContext.chunks, unicodeTarget] };
    const citations = [...scenario.options.baseCitations, { ...citation(unicodeTarget), note: '引用🙂' }];
    return { scenario, bytes: Buffer.byteLength(serialize(context, citations)), characters: serialize(context, citations).length };
  };
  const { scenario: exact, bytes, characters } = prepare();
  assert.ok(bytes > characters, 'UTF-8 accounting must differ from JS length here');
  exact.options.limits = { max_delivered_utf8: bytes };
  const accepted = await completeContext(exact.options);
  assert.equal(accepted.trace.status, 'appended');
  assert.equal(accepted.trace.final_framed_utf8, bytes);
  const { scenario: over } = prepare();
  over.options.limits = { max_delivered_utf8: bytes - 1 };
  const rejected = await completeContext(over.options);
  unchanged(rejected, over, 'framed_budget', 1);
  assert.equal(rejected.trace.extra_passage_utf8_bytes, Buffer.byteLength(unicodeTarget.text));
});

test('citation-frame bytes participate in the delivery gate instead of only passage bodies', async () => {
  const scenario = setup();
  const extra = target(), final = { ...scenario.options.baseContext, estimated_tokens: 180,
    chunks: [...scenario.options.baseContext.chunks, extra] };
  const complete = serialize(final, [...scenario.options.baseCitations, citation(extra)]);
  scenario.options.limits = { max_delivered_utf8: Buffer.byteLength(complete) - 1 };
  assert.ok(final.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0)
    < scenario.options.limits.max_delivered_utf8);
  unchanged(await completeContext(scenario.options), scenario, 'framed_budget', 1);
});

test('base over either budget remains byte-identical and is explicitly invalid without a lookup', async () => {
  const estimated = setup({ baseTokens: 1801 });
  const first = await completeContext(estimated.options);
  unchanged(first, estimated, 'invalid_base');
  assert.equal(first.trace.status, 'invalid_base');
  assert.deepEqual(first.trace.invalid_base, ['estimated_budget']);
  const framed = setup();
  framed.options.limits = { max_delivered_utf8: Buffer.byteLength(framed.delivery) - 1 };
  const second = await completeContext(framed.options);
  unchanged(second, framed, 'invalid_base');
  assert.deepEqual(second.trace.invalid_base, ['framed_budget']);
  assert.equal(second.trace.metadata_lookup_count, 0);
});

test('base top-k and source-cap violations cannot be repaired by completion', async () => {
  const tooMany = setup({ baseChunks: Array.from({ length: 9 }, (_, i) =>
    makeChunk('b' + i, 'api/Owner' + i + '.md', '.run()', 'Complete.')) });
  const first = await completeContext(tooMany.options);
  unchanged(first, tooMany, 'invalid_base');
  assert.deepEqual(first.trace.invalid_base, ['base_top_k']);
  const source = setup({ baseChunks: Array.from({ length: 3 }, (_, i) =>
    makeChunk('s' + i, 'api/Owner.md', '.run' + i + '()', 'Complete.')) });
  const second = await completeContext(source.options);
  unchanged(second, source, 'invalid_base');
  assert.deepEqual(second.trace.invalid_base, ['max_per_source']);
});

test('body-bearing, duplicate, or inconsistent admitted descriptors are rejected before passage access', async () => {
  for (const change of [
    options => { options.eligibleHeadings[0].text = 'Unexpected full body'; },
    options => { options.eligibleHeadings.push(structuredClone(options.eligibleHeadings[0])); },
    options => { options.eligibleHeadings[0].metadata.authority = 'private'; },
    options => { options.eligibleHeadings[0].metadata.heading = '.different()'; },
    options => { options.eligibleHeadings = options.eligibleHeadings.filter(value => value.id !== 'anchor'); },
  ]) {
    const scenario = setup(); change(scenario.options);
    await assert.rejects(completeContext(scenario.options), /heading|descriptor/);
    assert.deepEqual(scenario.reads, []);
    assert.deepEqual(scenario.options.baseContext, scenario.original.baseContext);
  }
});

test('base citation mismatch and duplicate picks reject explicitly without modifying inputs', async () => {
  for (const change of [
    options => { options.baseCitations[0].record_id = 'wrong'; },
    options => { options.baseCitations[0].path = 'wrong.md'; },
    options => { options.baseCitations.pop(); },
    options => { options.baseContext.chunks.push(structuredClone(options.baseContext.chunks[0]));
      options.baseCitations.push(structuredClone(options.baseCitations[0])); },
  ]) {
    const scenario = setup(); change(scenario.options);
    const before = structuredClone(scenario.options.baseContext);
    await assert.rejects(completeContext(scenario.options), /citation|duplicate base/);
    assert.deepEqual(scenario.reads, []);
    assert.deepEqual(scenario.options.baseContext, before);
  }
});

test('passage responses cannot change admitted identity, citation binding or estimate validity', async () => {
  for (const change of [
    passage => { passage.chunk.id = 'wrong'; },
    passage => { passage.chunk.path = 'private/Target.md'; },
    passage => { passage.chunk.source_id = 'private-source'; },
    passage => { passage.chunk.heading = '.wrong()'; },
    passage => { passage.citation.record_id = 'wrong'; },
    passage => { passage.citation.path = 'private/Target.md'; },
    passage => { passage.estimated_tokens = 0; },
    passage => { passage.estimated_tokens = 1.5; },
  ]) {
    const scenario = setup();
    scenario.options.readPassage = async id => {
      scenario.reads.push(id);
      const chunk = target(), passage = { chunk, citation: citation(chunk), estimated_tokens: 80 };
      change(passage); return passage;
    };
    await assert.rejects(completeContext(scenario.options), /passage|citation/);
    assert.deepEqual(scenario.reads, ['target']);
    assert.deepEqual(scenario.options.baseContext, scenario.original.baseContext);
  }
});

test('serializers receive immutable copies and returned passages are detached from the callback storage', async () => {
  const mutation = setup();
  mutation.options.serialize = context => { context.chunks[0].text = 'corrupted'; return ''; };
  await assert.rejects(completeContext(mutation.options), TypeError);
  assert.deepEqual(mutation.options.baseContext, mutation.original.baseContext);
  const detached = setup();
  const completed = await completeContext(detached.options);
  detached.records.get('target').text = 'later store mutation';
  assert.notEqual(completed.context.chunks.at(-1).text, 'later store mutation');
});

test('passage-reader errors propagate without retries or alteration of the completed base', async () => {
  const scenario = setup();
  scenario.options.readPassage = async id => { scenario.reads.push(id); throw new Error('scoped store unavailable'); };
  await assert.rejects(completeContext(scenario.options), /scoped store unavailable/);
  assert.deepEqual(scenario.reads, ['target']);
  assert.deepEqual(scenario.options.baseContext, scenario.original.baseContext);
  assert.deepEqual(scenario.options.baseCitations, scenario.original.baseCitations);
});

test('limits cannot expand the frozen envelope or introduce undeclared retrieval switches', async () => {
  for (const limits of [{ max_context_tokens: 1801 }, { max_delivered_utf8: 16385 },
    { max_per_source: 3 }, { base_top_k: 9 }, { max_added_passages: 2 },
    { max_context_tokens: 0 }, { semantic_weight: 0.5 }]) {
    const scenario = setup({ limits });
    await assert.rejects(completeContext(scenario.options), /limit/);
    assert.deepEqual(scenario.reads, []);
  }
});
