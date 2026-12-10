import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const MENU_LIMITS = Object.freeze({ rows: 48, utf8_bytes: 8192 });
const digest = value => createHash('sha256').update(value).digest('hex');
const serialized = value => JSON.stringify(value) + '\n';
const scalarOrder = (left, right) => {
  const a = Array.from(left, char => char.codePointAt(0));
  const b = Array.from(right, char => char.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};
const sessions = new WeakMap();
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

function uniqueStrings(values, label) {
  assert.ok(Array.isArray(values) && values.every(value => typeof value === 'string' && value.length), label);
  assert.equal(new Set(values).size, values.length, label + ' contains duplicates');
  return values;
}

export function enforceMenuCapacity(rows) {
  assert.ok(rows.length <= MENU_LIMITS.rows, 'menu row cap exceeded');
  assert.ok(Buffer.byteLength(serialized(rows), 'utf8') <= MENU_LIMITS.utf8_bytes, 'menu byte cap exceeded');
}

/** Only this visible allowlist is given to the chooser; records remain server-side. */
export function buildCandidateMenu({ query, checkedScope, context, candidateIds, eligibleIds, records, sourceRevision, sourceHashes }) {
  assert.ok(typeof query === 'string' && query.length && context.query === query, 'query/context mismatch');
  const scope = [...uniqueStrings(checkedScope, 'checked scope')].sort(scalarOrder);
  assert.ok(scope.length, 'checked scope is required');
  uniqueStrings(candidateIds, 'candidate IDs');
  const eligible = new Set(uniqueStrings(eligibleIds, 'eligible IDs'));
  const selected = new Set(uniqueStrings(context.chunks.map(chunk => chunk.id), 'selected IDs'));
  const byId = new Map(records.map(record => [record.id, record]));
  assert.equal(byId.size, records.length, 'duplicate record IDs');
  assert.ok(/^[0-9a-f]{40}$/u.test(sourceRevision), 'source revision must be pinned');
  assert.ok(sourceHashes instanceof Map, 'frozen source hashes are required');
  for (const id of candidateIds) assert.ok(eligible.has(id) && byId.has(id), 'candidate is not eligible or present');
  for (const chunk of context.chunks) {
    assert.ok(candidateIds.includes(chunk.id), 'selected record is not a candidate');
    const record = byId.get(chunk.id);
    assert.equal(record.path, chunk.path, 'selected path mismatch');
    assert.equal(record.source_id, chunk.source_id, 'selected source mismatch');
    assert.equal(record.text, chunk.text, 'selected text mismatch');
    assert.equal(String(record.metadata.heading ?? ''), chunk.heading, 'selected heading mismatch');
  }
  const poolHash = digest(JSON.stringify(candidateIds));
  const contextHash = digest(JSON.stringify(context));
  const candidates = candidateIds.filter(id => !selected.has(id)).map(id => byId.get(id));
  for (const record of candidates) {
    assert.ok(record.scopes.some(item => scope.includes(item)), 'candidate is outside checked scope');
    assert.ok(typeof record.path === 'string' && record.path.length, 'candidate path missing');
    assert.ok(typeof record.metadata.heading === 'string', 'candidate heading missing');
    assert.ok(/^[0-9a-f]{64}$/u.test(sourceHashes.get(record.path)), 'frozen source hash missing');
  }
  candidates.sort((a, b) => scalarOrder(a.path, b.path)
    || scalarOrder(a.metadata.heading, b.metadata.heading) || scalarOrder(a.id, b.id));
  const handles = new Map();
  const menu = candidates.map(record => {
    const handle = 'c_' + digest(JSON.stringify([query, scope, poolHash, record.id])).slice(0, 16);
    assert.ok(!handles.has(handle), 'opaque handle collision');
    handles.set(handle, structuredClone(record));
    return { handle, path: record.path, heading: record.metadata.heading };
  });
  enforceMenuCapacity(menu);
  const input = freeze({ query, checked_scope: scope, selected_context: structuredClone(context), menu });
  const session = Object.freeze({ input });
  sessions.set(session, { query, scope: [...scope], contextHash, poolHash,
    inputBytes: serialized(input), handles, sourceRevision, sourceHashes: new Map(sourceHashes),
    attempted: false, packet: null });
  return session;
}

function boundState(session) {
  const state = sessions.get(session);
  assert.ok(state, 'unknown menu session');
  assert.equal(serialized(session.input), state.inputBytes, 'emitted menu/input changed');
  return state;
}

export function menuBinding(session) {
  const state = boundState(session);
  return { query: state.query, checked_scope: [...state.scope],
    original_context_sha256: state.contextHash, candidate_pool_sha256: state.poolHash };
}

/** Require a unique complete-line raw-source match; never use expected passage spans. */
export function bindPassageSource(record, source) {
  assert.ok(/^[0-9a-f]{40}$/u.test(source.revision), 'source revision must be pinned');
  assert.equal(source.path, record.path, 'source path mismatch');
  assert.equal(digest(source.bytes), source.sha256, 'source hash mismatch');
  const text = source.bytes.toString('utf8');
  const at = text.indexOf(record.text);
  assert.ok(record.text.length && at >= 0 && text.indexOf(record.text, at + 1) < 0, 'source match is absent or ambiguous');
  assert.ok(at === 0 || text[at - 1] === '\n', 'source match starts inside a line');
  const end = at + record.text.length;
  assert.ok(end === text.length || text[end] === '\n', 'source match ends inside a line');
  const startLine = text.slice(0, at).split('\n').length;
  const endLine = startLine + record.text.split('\n').length - 1;
  assert.equal(text.split('\n').slice(startLine - 1, endLine).join('\n'), record.text, 'source-line text mismatch');
  assert.ok(!record.path.startsWith('/') && !record.path.split('/').some(part => !part || part === '.' || part === '..'),
    'invalid source path');
  const sourcePath = record.path.split('/').map(encodeURIComponent).join('/');
  return { start_line: startLine, end_line: endLine, source_content_sha256: source.sha256,
    text_sha256: digest(record.text),
    source_url: 'https://github.com/Shoozes/rag-method-alpha/blob/' + source.revision
      + '/corpora/threejs-docs/vault/' + sourcePath + '#L' + startLine + '-L' + endLine };
}

/** One attempted passage read per emitted menu; malformed pointers fail before source access. */
export async function fetchMenuPassage(session, request, readSource) {
  const state = boundState(session);
  assert.ok(isDeepStrictEqual(Object.keys(request).sort(), ['handle', 'query', 'scope']), 'invalid request fields');
  assert.equal(request.query, state.query, 'fetch query mismatch');
  assert.deepEqual(request.scope, state.scope, 'fetch scope mismatch');
  assert.ok(state.handles.has(request.handle), 'handle is outside this query/scope/pool menu');
  assert.equal(state.attempted, false, 'passage fetch already attempted');
  const handle = request.handle;
  state.attempted = true;
  const record = state.handles.get(handle);
  const source = { bytes: await readSource(record.path), path: record.path,
    revision: state.sourceRevision, sha256: state.sourceHashes.get(record.path) };
  const citation = bindPassageSource(record, source);
  const packet = { ...menuBinding(session), delivery: 'follow_up',
    evidence: { handle, candidate_id: record.id, source_id: record.source_id,
      path: record.path, heading: record.metadata.heading, text: record.text, ...citation } };
  state.packet = structuredClone(packet);
  return packet;
}

export function verifyMenuPacket(session, request, packet) {
  const state = boundState(session);
  assert.ok(state.packet, 'no verified passage was delivered');
  assert.deepEqual(request, { query: state.query, scope: state.scope, handle: state.packet.evidence.handle },
    'packet request mismatch');
  assert.ok(isDeepStrictEqual(packet, state.packet), 'packet evidence/citation binding mismatch');
  return packet;
}

