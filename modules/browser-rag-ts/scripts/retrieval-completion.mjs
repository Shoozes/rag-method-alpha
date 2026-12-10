import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { explicitLinks, resolvePreciseLink } from './retrieval-one-hop.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export const COMPLETION_RULE = freeze({
  rule_id: 'selected-method-referral-v1',
  base_arm: 'C',
  base_selection: 'Finish Arm C and preserve every selected chunk and citation in its original order.',
  association: 'NFKC lowercase query tokens must contain the selected method owner filename stem and method member.',
  query_tokens: '[\\p{L}\\p{N}_$]+',
  method_heading: '^\\.([\\p{L}\\p{N}_$]+)\\s*\\(',
  normative_forms: ['sentence-leading Use followed immediately by an explicit heading link',
    'sentence-leading See followed immediately by an explicit heading link',
    'line-leading **Overrides:** followed immediately by an explicit heading link'],
  trigger_gate: 'Exactly one distinct qualifying anchor and explicit target; repeated identical references are deduplicated.',
  heading_resolution: 'Existing resolvePreciseLink over only admitted heading descriptors; no resolver changes.',
  gap: 'The single resolved target is not already selected and its source has an available slot.',
  completion: 'Read at most one target passage and append it whole only if both budgets fit. Otherwise preserve the base delivery.',
  target_depth: 1,
  limits: { max_context_tokens: 1800, max_delivered_utf8: 16384, max_per_source: 2,
    base_top_k: 8, max_added_passages: 1 },
  estimated_budget: 'Use the unchanged production estimatedContextTokens(record), supplied with the fetched passage.',
  framed_budget: 'Measure the exact serialized context packet and citation frame in UTF-8 bytes.',
  exclusions: ['No eviction', 'No second hop', 'No scoring or selector changes',
    'No evaluator requirements or labels', 'No ambiguity fallback', 'No excluded heading metadata'],
});

const fold = value => value.normalize('NFKC').toLowerCase();
const tokenSet = value => new Set(fold(value).match(/[\p{L}\p{N}_$]+/gu) ?? []);
const bodyBytes = chunks => chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateChunk(chunk) {
  assert.ok(object(chunk), 'invalid context chunk');
  for (const key of ['id', 'source_id', 'path', 'heading', 'text']) {
    assert.equal(typeof chunk[key], 'string', 'invalid chunk ' + key);
    assert.ok(chunk[key].length, 'empty chunk ' + key);
  }
}

function validateCitation(citation, chunk) {
  assert.ok(object(citation), 'invalid citation');
  assert.equal(citation.record_id, chunk.id, 'citation record mismatch');
  assert.equal(citation.path, chunk.path, 'citation path mismatch');
}

function sourceCounts(chunks) {
  const counts = new Map();
  for (const chunk of chunks) counts.set(chunk.source_id, (counts.get(chunk.source_id) ?? 0) + 1);
  return counts;
}

function normativePrefix(text, offset) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const prefix = text.slice(lineStart, offset);
  if (/^\s*\*\*Overrides:\*\*\s*$/iu.test(prefix)) return 'overrides';
  const match = /(?:^\s*|[.!?]\s+)(Use|See)\s*$/iu.exec(prefix);
  return match ? match[1].toLowerCase() : null;
}

/** Only completed base passages participate; target bodies are never inspected for links. */
export function findCompletionTriggers(query, baseChunks) {
  assert.equal(typeof query, 'string', 'invalid completion query');
  assert.ok(Array.isArray(baseChunks), 'invalid base chunks');
  const terms = tokenSet(query), found = [], seen = new Set();
  for (const chunk of baseChunks) {
    validateChunk(chunk);
    const owner = fold(chunk.path.replaceAll('\\', '/').split('/').at(-1).replace(/\.(?:md|html)$/iu, ''));
    const member = /^\.([\p{L}\p{N}_$]+)\s*\(/u.exec(chunk.heading.normalize('NFKC'));
    if (!member || !terms.has(owner) || !terms.has(fold(member[1]))) continue;
    for (const link of explicitLinks(chunk.text)) {
      const hash = link.raw_target.indexOf('#');
      if (hash < 0 || !link.raw_target.slice(hash + 1)) continue;
      const form = normativePrefix(chunk.text, link.offset_utf16);
      if (!form) continue;
      const key = JSON.stringify([chunk.id, link.syntax, link.raw_target]);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ anchor_id: chunk.id, anchor_path: chunk.path, owner,
        member: fold(member[1]), form, link: { ...link } });
    }
  }
  return found;
}

function checkedLimits(overrides) {
  assert.ok(object(overrides), 'invalid completion limits');
  for (const key of Object.keys(overrides)) assert.ok(Object.hasOwn(COMPLETION_RULE.limits, key), 'unknown completion limit');
  const limits = { ...COMPLETION_RULE.limits, ...overrides };
  for (const [key, maximum] of Object.entries(COMPLETION_RULE.limits)) {
    assert.ok(Number.isSafeInteger(limits[key]) && limits[key] >= 1 && limits[key] <= maximum,
      'invalid or increased completion limit: ' + key);
  }
  assert.equal(limits.max_added_passages, 1, 'completion must allow at most one passage');
  return freeze(limits);
}

/** Complete a sealed base result through one scope-filtered heading lookup and at most one passage read. */
export async function completeContext({ baseContext, baseCitations, eligibleHeadings,
  readPassage, serialize, limits: overrides = {} }) {
  const started = performance.now(), limits = checkedLimits(overrides);
  assert.ok(object(baseContext), 'invalid base context');
  assert.equal(typeof baseContext.query, 'string', 'invalid base query');
  assert.equal(typeof baseContext.query_id, 'string', 'invalid base query identity');
  assert.ok(Number.isSafeInteger(baseContext.estimated_tokens) && baseContext.estimated_tokens >= 0,
    'invalid base estimated tokens');
  assert.ok(Array.isArray(baseContext.chunks) && Array.isArray(baseCitations), 'invalid base arrays');
  assert.equal(typeof readPassage, 'function', 'missing scoped passage reader');
  assert.equal(typeof serialize, 'function', 'missing delivery serializer');
  assert.ok(Array.isArray(eligibleHeadings), 'invalid admitted heading view');

  const base = freeze(structuredClone(baseContext)), citations = freeze(structuredClone(baseCitations));
  const headings = freeze(structuredClone(eligibleHeadings)), byId = new Map();
  for (const descriptor of headings) {
    assert.ok(object(descriptor), 'invalid heading descriptor');
    assert.deepEqual(Object.keys(descriptor).sort(), ['id', 'metadata', 'path', 'source_id'],
      'heading view must contain only identity and heading metadata');
    for (const key of ['id', 'path', 'source_id']) assert.ok(typeof descriptor[key] === 'string' && descriptor[key], 'invalid heading ' + key);
    assert.ok(object(descriptor.metadata), 'invalid heading metadata');
    assert.deepEqual(Object.keys(descriptor.metadata), ['heading'], 'unexpected heading metadata');
    assert.equal(typeof descriptor.metadata.heading, 'string', 'invalid heading text');
    assert.ok(!byId.has(descriptor.id), 'duplicate admitted heading ID');
    byId.set(descriptor.id, descriptor);
  }
  assert.equal(citations.length, base.chunks.length, 'base citation count mismatch');
  const selected = new Set();
  for (let index = 0; index < base.chunks.length; index++) {
    const chunk = base.chunks[index];
    validateChunk(chunk);
    assert.ok(!selected.has(chunk.id), 'duplicate base chunk');
    selected.add(chunk.id);
    validateCitation(citations[index], chunk);
    const descriptor = byId.get(chunk.id);
    assert.ok(descriptor, 'base chunk absent from admitted headings');
    assert.deepEqual([chunk.path, chunk.source_id, chunk.heading],
      [descriptor.path, descriptor.source_id, descriptor.metadata.heading], 'base heading identity mismatch');
  }
  const baseDelivery = serialize(base, citations);
  assert.equal(typeof baseDelivery, 'string', 'invalid serialized base delivery');
  const framedBytes = Buffer.byteLength(baseDelivery), counts = sourceCounts(base.chunks);
  const invalidBase = [];
  if (base.chunks.length > limits.base_top_k) invalidBase.push('base_top_k');
  if ([...counts.values()].some(count => count > limits.max_per_source)) invalidBase.push('max_per_source');
  if (base.estimated_tokens > limits.max_context_tokens) invalidBase.push('estimated_budget');
  if (framedBytes > limits.max_delivered_utf8) invalidBase.push('framed_budget');
  const trace = { rule_id: COMPLETION_RULE.rule_id, status: 'unchanged', reason: null,
    limits, base_valid: invalidBase.length === 0, invalid_base: invalidBase,
    base_preserved: true, triggers: [], resolution: null, added_ids: [],
    base_selected_ids: base.chunks.map(chunk => chunk.id),
    base_estimated_tokens: base.estimated_tokens, final_estimated_tokens: base.estimated_tokens,
    base_body_utf8: bodyBytes(base.chunks), final_body_utf8: bodyBytes(base.chunks),
    base_framed_utf8: framedBytes, final_framed_utf8: framedBytes,
    remaining_estimated_tokens_before: limits.max_context_tokens - base.estimated_tokens,
    remaining_framed_utf8_before: limits.max_delivered_utf8 - framedBytes,
    eligible_heading_count: headings.length, trigger_scan_utf8: 0,
    metadata_lookup_count: 0, lookup_metadata_view_size: 0,
    lookup_metadata_cost: 'One existing resolver call scans the admitted heading view; exact comparison count is not instrumented.',
    extra_passage_reads: 0, extra_passage_utf8_bytes: 0,
    trigger_ms: 0, lookup_ms: 0, passage_read_ms: 0, total_ms: 0 };
  const finish = (reason, context = base, finalCitations = citations, delivery = baseDelivery) => {
    trace.reason = reason;
    trace.total_ms = performance.now() - started;
    return { context, citations: finalCitations, delivery, trace };
  };
  if (invalidBase.length) { trace.status = 'invalid_base'; return finish('invalid_base'); }
  trace.trigger_scan_utf8 = bodyBytes(base.chunks);
  const triggerStarted = performance.now();
  trace.triggers = findCompletionTriggers(base.query, base.chunks);
  trace.trigger_ms = performance.now() - triggerStarted;
  if (!trace.triggers.length) return finish('no_trigger');
  if (trace.triggers.length !== 1) return finish('multiple_triggers');
  const trigger = trace.triggers[0], anchor = base.chunks.find(chunk => chunk.id === trigger.anchor_id);
  trace.metadata_lookup_count = 1;
  trace.lookup_metadata_view_size = headings.length;
  const lookupStarted = performance.now();
  trace.resolution = resolvePreciseLink(anchor, trigger.link, headings);
  trace.lookup_ms = performance.now() - lookupStarted;
  if (trace.resolution.status !== 'resolved') return finish(trace.resolution.status);
  assert.equal(trace.resolution.target_ids.length, 1, 'resolved link did not identify one target');
  const targetId = trace.resolution.target_ids[0], target = byId.get(targetId);
  assert.ok(target, 'resolved heading absent from admitted view');
  if (selected.has(targetId)) return finish('already_selected');
  if ((counts.get(target.source_id) ?? 0) >= limits.max_per_source) return finish('source_cap');

  trace.extra_passage_reads = 1;
  const readStarted = performance.now();
  const passage = await readPassage(targetId);
  trace.passage_read_ms = performance.now() - readStarted;
  assert.ok(object(passage), 'invalid passage response');
  validateChunk(passage.chunk);
  assert.deepEqual([passage.chunk.id, passage.chunk.path, passage.chunk.source_id, passage.chunk.heading],
    [target.id, target.path, target.source_id, target.metadata.heading], 'passage does not match admitted heading');
  validateCitation(passage.citation, passage.chunk);
  assert.ok(Number.isSafeInteger(passage.estimated_tokens) && passage.estimated_tokens > 0,
    'invalid production passage estimate');
  trace.extra_passage_utf8_bytes = Buffer.byteLength(passage.chunk.text);
  const finalTokens = base.estimated_tokens + passage.estimated_tokens;
  if (finalTokens > limits.max_context_tokens) return finish('estimated_budget');
  const context = freeze({ ...base, estimated_tokens: finalTokens,
    chunks: [...base.chunks, structuredClone(passage.chunk)] });
  const finalCitations = freeze([...citations, structuredClone(passage.citation)]);
  const delivery = serialize(context, finalCitations);
  assert.equal(typeof delivery, 'string', 'invalid completed delivery');
  if (Buffer.byteLength(delivery) > limits.max_delivered_utf8) return finish('framed_budget');
  assert.deepEqual(context.chunks.slice(0, base.chunks.length), base.chunks, 'base chunks changed');
  assert.deepEqual(finalCitations.slice(0, citations.length), citations, 'base citations changed');
  trace.status = 'appended';
  trace.added_ids = [targetId];
  trace.final_estimated_tokens = finalTokens;
  trace.final_body_utf8 = bodyBytes(context.chunks);
  trace.final_framed_utf8 = Buffer.byteLength(delivery);
  return finish('one_passage_appended', context, finalCitations, delivery);
}
