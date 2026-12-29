// Real browser workspace, RAG bundle and context manager. The synthetic
// meter below only exercises admission logic. These tests do not load weights.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createStaticServer } from '../../../modules/browser-rag-ts/scripts/static-server.mjs';
import { readBase, assemble, changes } from '../stage.mjs';
import { currentExchanges, isRevision, joinedRanges, preferredRevision, rankFacts, superseded } from '../memory/recall.mjs';
import { answerEvidence, groundedReply, memoryStatement } from '../memory/grounding.mjs';
import { clarifySubject, noEvidence, noteParts, readNote } from '../memory/fields.mjs';
import { noteRequest } from '../memory/followups.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const base = readBase();
const { files, manifest } = assemble(base);
const root = mkdtempSync(join(tmpdir(), 'memory-chat-'));
const modules = join(root, 'memory');
const written = [];
after(() => {
  for (const [path, data] of written) {
    assert.ok(readFileSync(path).equals(data));
    unlinkSync(path);
  }
  rmdirSync(modules);
  rmdirSync(root);
});
mkdirSync(modules);
for (const [name, bytes] of files) {
  if (!/^(?:memory\/)?[a-z-]+\.mjs$/.test(name)) continue;
  const path = join(root, name);
  writeFileSync(path, bytes, { flag: 'wx' });
  written.push([path, bytes]);
}
const load = name => import(pathToFileURL(join(modules, name)));
const core = await load('rag-core.mjs');
const { createWorkspace } = await load('workspace.mjs');
const { replyProblem } = await load('../app.mjs');
const { extractAutomaticContext } = await load('automatic-context.mjs');

test('standalone release changes only the declared modules and binds their exact bytes', () => {
  assert.deepEqual(manifest.model, base.original.model);
  const { identitySha256, ...body } = manifest;
  assert.equal(identitySha256, sha(JSON.stringify(body)));
  const updates = manifest.files.filter(f => !base.assets.get(f.path)?.equals(files.get(f.path)));
  assert.deepEqual(updates.map(f => f.path), changes.slice().sort());
  for (const { path, bytes, sha256 } of manifest.files) {
    assert.equal(files.get(path).length, bytes);
    assert.equal(sha(files.get(path)), sha256);
  }
  assert.ok([...base.assets.keys()].every(key => files.has(key)));
});

const original = 'The Indigo studio cabinet has tag 314.';
const revised = 'Correction: I moved the Indigo studio cabinet. Its new tag is 602.';
const revisedAgain = 'Update: the Indigo studio cabinet has a new tag. The new tag is 438.';
const alternate = 'The Coral studio cabinet has tag 904.';
const current = 'What is the current Indigo studio cabinet tag?';
const first = 'What was the original Indigo studio cabinet tag?';
const text = prepared => prepared.messages.map(m => m.content).join('\n');
const user = (ws, content) => ws.conversation.append({ role: 'user', content });
function exchange(ws, question, answer) {
  const u = user(ws, question);
  ws.conversation.append({ role: 'assistant', content: answer });
  return u;
}
function workspace(t, storage, overflow = false) {
  const adapter = {
    async measure() {
      const count = overflow ? 1900 : 300;
      overflow = false;
      return { meter: 'synthetic', actualNativeTokenization: false, promptTokens: count, contextTokens: 2048, overflow: false };
    },
    async reply(messages, options) {
      options.beforeDispatch();
      options.onDispatch();
      return 'Test reply.';
    },
  };
  return createWorkspace({ adapter, storage, core, graphEnabled: false, getControllerState: () => ({ phase: 'ready' }) })
    .then(ws => { t.after(() => ws.dispose()); return ws; });
}

test('current requests omit superseded answers only in the inference copy, and preserve the other cabinet and explicit history', async t => {
  const ws = await workspace(t);
  exchange(ws, original, 'Tag 314.');
  exchange(ws, alternate, 'Tag 904.');
  exchange(ws, current + ' Just the number.', 'The previous answer was 314.');
  exchange(ws, revised, 'Tag 602.');
  exchange(ws, revisedAgain, 'Tag 438.');
  const request = current + ' Give only the number.';
  user(ws, request);
  const canonical = ws.conversation.exportState();
  const prepared = await ws.prepare();
  assert.doesNotMatch(text(prepared), /314|602/);
  assert.match(text(prepared), /438/);
  assert.match(text(prepared), /904/);
  assert.equal(prepared.messages.at(-1).content, request);
  assert.equal(ws.conversation.exportState(), canonical);
  ws.conversation.append({ role: 'assistant', content: 'Test reply.' });
  user(ws, first);
  const asOf = text(await ws.prepare());
  assert.match(asOf, /314/); assert.doesNotMatch(asOf, /602|438/);
  ws.conversation.append({ role: 'assistant', content: 'The first tag was 314.' });
  user(ws, current);
  const next = text(await ws.prepare());
  assert.doesNotMatch(next, /314|602/); assert.match(next, /438/);
});

test('a correction keeps the neighboring exchange in the prompt and never changes the stored transcript', async t => {
  const ws = await workspace(t);
  exchange(ws, 'The copper cabinet has tag 314.', 'Tag 314.');
  exchange(ws, 'The pine cabinet has tag 458.', 'Tag 458.');
  exchange(ws, 'Correction, I changed the copper cabinet tag. It is now 602.', 'Tag 602.');
  user(ws, 'What is the current tag on the copper cabinet?');
  const unchanged = ws.conversation.exportState();
  const prepared = await ws.prepare();
  assert.doesNotMatch(text(prepared), /314/);
  assert.match(text(prepared), /602/);
  assert.ok(prepared.messages.some(m => m.role === 'assistant' && m.content === 'Tag 458.'));
  assert.equal(ws.conversation.exportState(), unchanged);
});

test('a newer update about a different subject cannot take the preferred revision slot', () => {
  for (const [a, b] of [['copper', 'pine'], ['zone 1', 'zone 2'], ['team A', 'team B'], ['Studio Alpha', 'Studio Beta']]) {
    const query = 'What is the current ' + a + ' cabinet tag?';
    const rows = [a, b].map((name, turnIndex) => ({
      quote: 'Correction, the ' + name + ' cabinet tag is now ' + (900 + turnIndex) + '.', turnIndex,
    }));
    assert.equal(preferredRevision(rows, query), rows[0], a);
    assert.equal(preferredRevision([rows[1]], query), undefined, b);
    assert.equal(rankFacts([rows[1], rows[0]], query, row => row.quote)[0], rows[0], a);
  }
});

test('the supported part of a reply survives, with its exact recent correction linked after reload', async t => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const ws = await workspace(t, storage);
  exchange(ws, original, 'The tag identifies the product line.');
  exchange(ws, alternate, 'Tag 904.');
  const change = exchange(ws, revised, 'The tag is likely used to identify the product or series.');
  user(ws, current);
  const { messages, measurement, grounding, extractiveSources } = await ws.prepare();
  const answer = 'The current tag on the Indigo studio cabinet is 602.';
  assert.equal(groundedReply(answer + ' This tag is likely used to identify the product or series.', grounding), answer);
  assert.equal(groundedReply('**602**. It is located downstairs.', grounding), '602.');
  for (const wrong of ['Sure.', 'The Coral studio cabinet tag is 602.', 'The current tag is 314.',
    'The tag in the basement is 602.', 'The original tag is 602.', 'The tag is 602 because it is on sale.']) {
    assert.equal(groundedReply(wrong, grounding), 'You wrote: “' + revised + '”');
  }
  assert.deepEqual(extractiveSources.map(ref => ref.turnId), [change.id]);
  assert.equal(extractiveSources[0].lineHash, sha(revised));
  await ws.provider.reply(messages);
  const accepted = ws.conversation.append({ role: 'assistant', content: answer });
  await ws.captureAnswerSources({ answerTurnId: accepted.id, requestSha256: measurement.requestSha256 });
  assert.ok((await ws.persist()).durable);
  const restored = await workspace(t, storage);
  assert.deepEqual(restored.sourcesForAnswer(accepted.id), [{ kind: 'extractive', ...extractiveSources[0] }]);
});

test('links distinguish the original from a correction in a comparison', async t => {
  const ws = await workspace(t);
  const first = exchange(ws, original, '314');
  exchange(ws, alternate, '904');
  const update = exchange(ws, revised, '602');
  user(ws, 'What were the original and current tags on the Indigo studio cabinet?');
  const { grounding, extractiveSources } = await ws.prepare();
  assert.deepEqual(extractiveSources.map(s => s.turnId), [first.id, update.id]);
  const answer = 'The original tag was 314. The current tag is 602.';
  assert.equal(groundedReply(answer + ' They were made in June.', grounding), answer);
  assert.match(groundedReply('The original tag was 602. The current tag is 314.', grounding), /^You wrote/);
});

test('no grounding from a different field, an assistant, a missing turn or a pin from another chat', async t => {
  const ws = await workspace(t);
  exchange(ws, alternate, revised);
  exchange(ws, revised, '602');
  user(ws, 'What is the weight of the Indigo studio cabinet?');
  assert.equal((await ws.prepare()).grounding, undefined);
  const state = ws.conversation.snapshot();
  const change = state.turns[2];
  const ref = { actorId: state.actorId, conversationId: state.conversationId, turnId: change.id, turnHash: sha(revised),
    lineHash: sha(revised), offsets: { start: 0, end: revised.length, unit: 'utf16' } };
  const input = { state, recent: [], queryTurn: { content: current }, hashText: sha };
  for (const overrides of [{ conversationId: 'other' }, { actorId: 'another' }, { turnId: state.turns[1].id },
    { turnId: 'missing' }, { lineHash: sha('stale') }, { offsets: { ...ref.offsets, end: 9 } }]) {
    const hit = { scope: 'persona', role: 'user', text: revised, quoteSource: { ...ref, ...overrides } };
    assert.equal(await answerEvidence({ ...input, hits: [hit] }), undefined);
  }
  assert.equal(groundedReply('Here is an explanation.', undefined), 'Here is an explanation.');
  for (const text of ['Update my order to 45.', 'I need to calculate 123.', 'What is 3 plus 4?', 'Imagine the new tag is 602.']) {
    assert.equal(memoryStatement(text), false);
  }
});

test('labels after a noun identify the subject, but changing the value still supersedes the older statement', () => {
  for (const [a, b] of [['1', '2'], ['A', 'B'], ['14', '15']]) {
    const rows = ['The cabinet ' + a + ' has tag 314.', 'The cabinet ' + b + ' has tag 458.',
      'Correction, cabinet ' + b + ' now has tag 602.'].map((text, at) => ({ text, item: at, at }));
    const query = 'What is the current cabinet ' + a + ' tag?';
    assert.deepEqual([...superseded(query, rows)], []);
    assert.deepEqual([...superseded('What is the tag for cabinet ' + b + '?', rows)], [1]);
    assert.equal(rankFacts([rows[2], rows[0]], query, row => row.text)[0], rows[0]);
  }
  for (const [query, old, update] of [
    ['Where is the spare key?', 'I put the spare key in locker 714.', 'Correction: I moved the spare key. Its location is locker 829.'],
    ['Where is the book club meeting?', 'The book club meeting is in the red room.', 'Correction: the book club meeting is in the green room.'],
    ['What is the cabinet tag?', 'The cabinet has tag 314.', 'Correction: the cabinet has tag 902.'],
  ]) {
    const rows = [old, update].map((text, at) => ({ text, item: at, at }));
    assert.deepEqual([...superseded(query, rows)], [0], query);
  }
});

test('one extractive slot selects the requested correction, preserving its exact source', async () => {
  const turns = [
    { id: 'u1', role: 'user', content: 'Correction, I changed the copper cabinet tag. It is now 602.' },
    { id: 'u2', role: 'user', content: 'Correction, I changed the pine cabinet tag. It is now 709.' },
  ];
  for (const [index, subject] of ['copper', 'pine'].entries()) {
    const query = 'What is the current tag on the ' + subject + ' cabinet?';
    const summary = await extractAutomaticContext(turns, { core, hashText: sha, query, maxItems: 1, preferFacts: true });
    assert.deepEqual(summary.items.map(item => [item.turnId, item.quote]), [[turns[index].id, turns[index].content]]);
  }
});

test('an extracted correction contains the value, exact UTF-16 offsets and a real citation after compaction and reload', async t => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const ws = await workspace(t, storage, true);
  exchange(ws, original, 'The original tag was 314.');
  exchange(ws, alternate, 'The other tag was 904.');
  const change = exchange(ws, '🗝️ Note.\n\n' + revised, 'Tag 602.');
  for (let i = 0; i < 5; i++) exchange(ws, current, 'A generated answer with no authority.');
  exchange(ws, 'A separate subject.', 'Understood.');
  user(ws, current);
  const prepared = await ws.prepare();
  assert.ok(prepared.compaction);
  assert.equal(prepared.grounding.sources[0].reference.turnId, change.id);
  assert.match(text(prepared), /602/);
  assert.doesNotMatch(text(prepared), /314/);
  const summary = ws.context.summarySnapshot();
  const item = summary.items.find(v => v.turnId === change.id);
  assert.equal(item.quote, revised);
  assert.equal(change.content.slice(item.offsets.start, item.offsets.end), revised);
  assert.equal(item.turnHash, sha(change.content));
  assert.equal(item.sourceRefs[0].lineHash, sha(revised));
  assert.equal(sha(summary.text), summary.summaryHash);
  assert.equal(prepared.messages.filter(m => m.role === 'system' && m.content === summary.text).length, 1);
  const record = ws.context.inspectionSnapshot().latestPrepared;
  assert.equal(record.capacity, 2048);
  assert.equal(record.reserve, 160);
  assert.ok(prepared.memorySources.length <= 3 && prepared.extractiveSources.length <= 8);
  assert.equal(sha(JSON.stringify(prepared.messages)), record.requestSha256);
  const answer = ws.conversation.append({ role: 'assistant', content: await ws.provider.reply(prepared.messages) });
  await ws.captureAnswerSources({ answerTurnId: answer.id, requestSha256: record.requestSha256 });
  assert.ok((await ws.persist()).durable);
  const reloaded = await workspace(t, storage);
  assert.ok(reloaded.sourcesForAnswer(answer.id).some(source => source.turnId === change.id && source.lineHash === sha(revised)));
  assert.equal(reloaded.context.summarySnapshot().summaryHash, summary.summaryHash);
  user(reloaded, current);
  assert.match(text(await reloaded.prepare()), /602/);
});

test('a saved correction wins over repeated questions, scoped exclusion and forgetting still win over recall', async t => {
  const ws = await workspace(t);
  exchange(ws, original, '314');
  const change = exchange(ws, revised, '602');
  for (let i = 0; i < 6; i++) exchange(ws, current, 'No answer.');
  await ws.automaticMemory.pinPersona({ turnId: change.id, text: revised });
  user(ws, current);
  const prepared = await ws.prepare();
  assert.match(text(prepared), /602/);
  assert.doesNotMatch(text(prepared), /314/);
  const pin = prepared.memorySources.find(hit => hit.scope === 'persona');
  assert.equal(pin.quoteSource.turnId, change.id);
  assert.equal(pin.quoteSource.lineHash, sha(revised));
  assert.equal(prepared.grounding.sources[0].reference.lineHash, sha(revised));
  await ws.automaticMemory.setScope('global');
  assert.doesNotMatch(text(await ws.prepare()), /314|602/);
  assert.deepEqual(ws.automaticMemory.mapInputs(), { messages: [], pins: [] });
  await ws.automaticMemory.setScope('persona');
  const persona = await ws.prepare();
  assert.match(text(persona), /602/);
  assert.deepEqual(persona.extractiveSources.map(s => s.turnId), [change.id]);
  await ws.automaticMemory.forget(ws.automaticMemory.snapshot().nodes.find(n => n.id === pin.nodeId));
  const forgotten = await ws.prepare();
  assert.doesNotMatch(text(forgotten), /602/);
  assert.equal(forgotten.grounding, undefined);
  await ws.automaticMemory.setScope('all');
  assert.ok(!ws.automaticMemory.mapInputs().messages.some(m => m.turnId === change.id));
  assert.doesNotMatch(text(await ws.prepare()), /602/);
});

test('a partial update preserves the other facts, including through compaction and a fresh workspace', async t => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const ws = await workspace(t, storage, true);
  const original = exchange(ws, 'For the gallery opening, Val Lin is the host. The venue is Hall 8. The start time is 6 PM.', 'Understood.');
  const other = exchange(ws, 'For the gallery rehearsal, the venue is Hall 4. The host is Jo Bell.', 'The host is Val Lin.');
  const update = exchange(ws, 'Correction for the gallery opening: the venue is now Atrium 3.', 'Noted.');
  for (let i = 0; i < 5; i++) exchange(ws, 'What is two plus two?', 'Four.');
  const query = 'Give me the current venue and host for the gallery opening.';
  user(ws, query);
  const prepared = await ws.prepare();
  assert.ok(prepared.compaction);
  const reply = groundedReply('The host is Jo Bell. The venue is Hall 8. Free drinks are included.', prepared.grounding);
  assert.match(reply, /host — Val Lin \[1\]/);
  assert.match(reply, /venue — Atrium 3 \[5\]/);
  assert.doesNotMatch(reply, /Jo Bell|Hall|drinks|6 PM/);
  const ids = [original.id, update.id];
  assert.deepEqual(prepared.grounding.sources.map(s => s.reference.turnId), ids);
  for (const source of prepared.grounding.sources) {
    assert.ok(prepared.messages.some(m => m.role !== 'assistant' && m.content.includes(source.quote)));
    assert.equal(sha(source.quote), source.reference.lineHash);
  }
  assert.ok(prepared.extractiveSources.length <= 8);
  await ws.provider.reply(prepared.messages);
  const answer = ws.conversation.append({ role: 'assistant', content: reply });
  await ws.captureAnswerSources({ answerTurnId: answer.id, requestSha256: prepared.measurement.requestSha256 });
  assert.ok((await ws.persist()).durable);
  const restored = await workspace(t, storage);
  const links = restored.sourcesForAnswer(answer.id).filter(s => /^(?:note|correction)\./u.test(s.key));
  assert.deepEqual(links.map(s => s.turnId), ids);
  assert.ok(!links.some(s => s.turnId === other.id));
});

test('compare two owners with overlapping names, qualifying each answer and reporting incomplete requests', async t => {
  const ws = await workspace(t);
  exchange(ws, 'For Atlas, the room is Wren. The budget is 400.', 'Got it.');
  exchange(ws, 'For Atlas West, the room is Robin.', 'Got it.');
  const ask = async query => {
    user(ws, query);
    const { grounding } = await ws.prepare();
    const output = groundedReply('Room: Wren. The budget is 400.', grounding);
    ws.conversation.append({ role: 'assistant', content: output });
    return output;
  };
  const partial = await ask('What are the room and budget for Atlas West?');
  assert.match(partial, /Robin \[3\]/);
  assert.match(partial, /not confirmed/);
  assert.doesNotMatch(partial, /Wren|400/);
  const both = await ask('Compare the rooms for Atlas and Atlas West.');
  assert.match(both, /Atlas\*\*[\s\S]*Wren \[1\][\s\S]*Atlas West\*\*[\s\S]*Robin \[3\]/);
  assert.doesNotMatch(both, /400|not confirmed/);
  assert.equal(await ask('What is the room for Solstice?'), noEvidence);
  assert.equal(await ask('Who approved the budget for Atlas West?'), noEvidence);
  assert.equal(await ask('Who approved the budget for Atlas?'), noEvidence);
  user(ws, 'How many days are there in a week?');
  const messages = (await ws.prepare()).messages;
  assert.ok(messages.some(m => m.role === 'user' && m.content.includes('the room is Robin')));
  assert.ok(!messages.some(m => m.content.includes('From your messages') || m.content === noEvidence));
  assert.ok(ws.conversation.snapshot().turns.some(t => t.content === both));
});

test('short questions keep a field across subjects, ask before guessing and accept a clarification', async t => {
  const ws = await workspace(t);
  const east = exchange(ws, 'For East session, the host is Jo Kent. The room is Oak.', 'The host is Finn.');
  const west = exchange(ws, 'For West session, the host is Pat Ford. The room is Ash.', 'OK.');
  const edit = exchange(ws, 'For East session, the host has changed to Ty Lee.', 'OK.');
  const ask = async (query, turns) => {
    user(ws, query);
    const p = await ws.prepare();
    assert.deepEqual(p.grounding.sources.map(s => s.reference.turnId), turns.map(t => t.id));
    const answer = groundedReply('Finn is hosting both in Oak.', p.grounding);
    ws.conversation.append({ role: 'assistant', content: answer });
    return answer;
  };
  assert.match(await ask('Which room is East session in?', [east]), /Oak \[1\]/);
  assert.match(await ask('And who is hosting it?', [edit]), /Ty Lee \[5\]/);
  assert.match(await ask('What about the other one?', [west]), /Pat Ford \[3\]/);
  await ask('Compare rooms for East session and West session.', [east, west]);
  assert.equal(await ask('Who is its host?', []), clarifySubject);
  assert.match(await ask('I meant East session.', [edit]), /Ty Lee \[5\]/);
  assert.equal(await ask('Who authorized that change?', []), noEvidence);
  assert.equal(await ask('What room is the downtown session using?', []), clarifySubject);
  exchange(ws, 'For Central session, the host is Jan Lind.', 'OK.');
  await ask('Who is the host for East session?', [edit]);
  assert.equal(await ask('What about the other one?', []), clarifySubject);
});

test('step back through revisions and a return to the original value under compaction pressure', async t => {
  const ws = await workspace(t, undefined, true);
  const start = exchange(ws, 'For the exhibit, the venue is Pier 8.', 'OK.');
  const second = exchange(ws, 'Correction for the exhibit: the venue is now Yard 4.', 'OK.');
  const third = exchange(ws, 'Correction for the exhibit: the venue is now Pier 8.', 'OK.');
  const latest = exchange(ws, 'Correction for the exhibit: the venue is now Hall 9.', 'OK.');
  for (let i = 0; i < 11; i++) exchange(ws, 'For show ' + i + ', the venue is Park ' + i + '.', 'OK.');
  exchange(ws, 'The exhibit venue might be Hall 1. That is just a guess.', 'Hall 1 is confirmed.');
  for (const [query, origin, value] of [
    ['What was the previous venue for the exhibit?', third, 'Pier 8'],
    ['And before that?', second, 'Yard 4'],
    ['What was the original venue?', start, 'Pier 8'],
    ['And now?', latest, 'Hall 9'],
  ]) {
    user(ws, query);
    const p = await ws.prepare();
    if (origin === third) assert.ok(p.compaction);
    assert.ok(p.extractiveSources.length <= 8);
    assert.deepEqual(p.grounding.sources.map(s => s.reference.turnId), [origin.id]);
    assert.ok(p.messages.some(m => m.role !== 'assistant' && m.content.includes(origin.content)));
    const answer = groundedReply('Hall 1 is confirmed.', p.grounding);
    assert.ok(answer.includes(value + ' [' + Number(origin.id.slice(2)) + ']'));
    assert.doesNotMatch(answer, /Hall 1|Park/);
    ws.conversation.append({ role: 'assistant', content: answer });
  }
});

test('follow-up hints do not authorize missing, altered, assistant or protected evidence', async () => {
  const first = { id: 't-0001', role: 'user', content: 'For the outing, the guide is Kira.' };
  const changed = { id: 't-0003', role: 'user', content: 'Update for the outing: the guide is now Kim.' };
  const question = { id: 't-0005', role: 'user', content: 'Who is the guide for the outing?' };
  const queryTurn = { id: 't-0007', role: 'user', content: 'And now?' };
  const turns = [first, changed, question, { id: 't-0006', role: 'assistant', content: 'For the outing, the guide is Jill.' }, queryTurn];
  const request = noteRequest(turns, new Set());
  assert.deepEqual(request.ids, [changed.id]);
  assert.deepEqual(noteRequest(turns, new Set([changed.id])).ids, [first.id]);
  const input = { state: { turns }, recent: [first, queryTurn], hits: [], request, queryTurn, hashText: sha };
  assert.equal(groundedReply('Kira.', await answerEvidence(input)), noEvidence);
  const forgery = { turnId: changed.id, quote: changed.content, turnHash: sha(first.content), lineHash: sha(changed.content) };
  assert.equal(groundedReply('Kim.', await answerEvidence({ ...input, summary: { items: [forgery] } })), noEvidence);
  const unrelated = { ...queryTurn, content: 'What is the capital of Japan?' };
  assert.equal(noteRequest([...turns, unrelated], new Set()), undefined);
});

test('one message with two updates retains separate quotes and a shared destination across compaction and reload', async t => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const ws = await workspace(t, storage, true);
  const intro = exchange(ws, 'For the May recital, the stage is Copper. The host is Asha.', 'OK.');
  exchange(ws, 'For the June recital, the stage is Glass.', 'OK.');
  const first = 'For the May recital, the stage has changed to Silver.';
  const second = 'Update for the June recital: the stage is now Gold.';
  const updates = exchange(ws, first + '\r\n\r\n  ' + second, 'The stage is Glass.');
  for (let i = 0; i < 10; i++) exchange(ws, 'For recital ' + i + ', the stage is Hall ' + i + '.', 'OK.');
  user(ws, 'Compare the stages for the May recital and the June recital.');
  const p = await ws.prepare();
  assert.ok(p.compaction);
  const refs = p.grounding.sources.map(s => s.reference);
  assert.equal(new Set(refs.map(s => s.key)).size, 2);
  assert.deepEqual(refs.map(s => s.turnId), [updates.id, updates.id]);
  for (const [i, ref] of refs.entries()) {
    const quoted = updates.content.slice(ref.offsets.start, ref.offsets.end);
    assert.equal(quoted, [first, second][i]);
    assert.equal(ref.lineHash, sha(quoted));
    assert.equal(ref.turnHash, sha(updates.content));
    assert.ok(p.messages.some(m => m.role === 'system' && m.content.includes(quoted)));
  }
  await ws.provider.reply(p.messages);
  const reply = groundedReply('Glass and Copper.', p.grounding);
  assert.match(reply, /Silver \[5\][\s\S]*Gold \[5\]/);
  const answer = ws.conversation.append({ role: 'assistant', content: reply });
  await ws.captureAnswerSources({ answerTurnId: answer.id, requestSha256: p.measurement.requestSha256 });
  assert.ok((await ws.persist()).durable);
  const restored = await workspace(t, storage);
  assert.ok(restored.context.summaryStatus().available);
  const kept = restored.sourcesForAnswer(answer.id).filter(s => s.turnId === updates.id);
  assert.deepEqual(kept.map(s => s.lineHash), refs.map(s => s.lineHash));
  user(restored, 'What are the stage and host for the May recital?');
  const next = await restored.prepare();
  assert.deepEqual(next.grounding.sources.map(s => s.reference.turnId), [updates.id, intro.id]);
  assert.deepEqual(next.grounding.sources.map(s => s.quote), [first, intro.content]);
  assert.doesNotMatch(groundedReply('Glass.', next.grounding), /Gold|Copper|Glass/);
});

test('separate revisions in one turn respect the quote budget and never detach a caveat', async () => {
  const old = 'For pickup, the stop is now West.';
  const latest = 'For pickup, the stop is now North.';
  const turn = { role: 'user', id: 't-0001', content: old + '\n' + latest };
  const queryTurn = { role: 'user', id: 't-0003', content: 'What is the current stop for pickup?' };
  const turns = [turn, queryTurn];
  const request = noteRequest(turns, new Set());
  const options = { core, hashText: sha, query: queryTurn.content, preferFacts: true, preferredNotes: request.preferred, maxItems: 1 };
  const summary = await extractAutomaticContext([turn], options);
  assert.deepEqual(summary.items.map(item => item.quote), [latest]);
  const input = { state: { turns }, recent: [queryTurn], hits: [], queryTurn, request, hashText: sha };
  const evidence = await answerEvidence({ ...input, summary });
  assert.match(groundedReply('West.', evidence), /North \[1\]/);
  const excluded = await extractAutomaticContext([turn], { ...options, protectedTurnIds: [turn.id] });
  assert.equal(groundedReply('West.', await answerEvidence({ ...input, summary: excluded })), noEvidence);
  assert.deepEqual(noteParts(old + '\nThat is only a guess.'), []);
  assert.deepEqual(noteParts('If our plan changes:\n' + latest), []);
});

test('three compactions keep the exact correction when a route changes back to the same gate', async t => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  let ws = await workspace(t, storage, true);
  const saved = new Map();
  const update = 'Correction for the shuttle: the gate is now East 3.';
  const middle = 'For the shuttle, the gate is now South 2.';
  const batch = [...Array.from({ length: 5 }, (_, i) =>
    'For route ' + i + ', the gate is North ' + i + '. The coordinator is Rémi. The call time is 9 AM.'), '  ' + middle].join('\r\n');
  assert.ok(batch.length > 360);
  exchange(ws, 'For the shuttle, the gate is West 1.', 'OK.');
  const changes = [];
  async function check(query, source, value, cycle) {
    user(ws, query);
    const p = await ws.prepare();
    assert.equal(p.compaction?.cycle, cycle);
    const [ref] = p.grounding.sources.map(row => row.reference);
    const line = source.content === batch ? middle : update;
    assert.equal(ref.turnId, source.id);
    assert.equal(ref.turnHash, sha(source.content));
    assert.equal(ref.lineHash, sha(line));
    assert.equal(source.content.slice(ref.offsets.start, ref.offsets.end), line);
    assert.ok(p.messages.some(m => m.role === 'system' && m.content.includes(line)));
    assert.ok(p.extractiveSources.length <= 8);
    await ws.provider.reply(p.messages);
    const content = groundedReply('North 4, approved by Rémi.', p.grounding);
    assert.ok(content.includes(value + ' [' + Number(source.id.slice(2)) + ']'));
    assert.doesNotMatch(content, /approved|North|Rémi/);
    const answer = ws.conversation.append({ role: 'assistant', content });
    await ws.captureAnswerSources({ answerTurnId: answer.id, requestSha256: p.measurement.requestSha256 });
    saved.set(answer.id, ws.sourcesForAnswer(answer.id));
    assert.ok(saved.get(answer.id).some(s => s.turnId === source.id && s.lineHash === ref.lineHash));
    assert.ok((await ws.persist()).durable);
    ws = await workspace(t, storage, cycle < 3);
    assert.ok(ws.context.summaryStatus().available);
    assert.equal(ws.context.exportCompaction().cycle, changes.length);
    for (const [id, refs] of saved) assert.deepEqual(ws.sourcesForAnswer(id), refs);
  }
  for (const change of [update, batch, update]) {
    const source = exchange(ws, change, 'Got it.');
    changes.push(source);
    for (let i = 0; i < 3; i++) exchange(ws, 'For route ' + i + ', the gate is North ' + i + '.', 'OK.');
    await check('What is the current gate for the shuttle?', source, change === batch ? 'South 2' : 'East 3', changes.length);
  }
  await check('What was the previous gate?', changes[1], 'South 2');
  await check('And before that?', changes[0], 'East 3');
});

test('a long batch requires complete named lines and cannot invite invented details', async () => {
  const lines = Array.from({ length: 7 }, (_, i) => 'For office ' + i + ', the new room is Oak ' + i + '. The host is Mina.');
  const content = lines.join('\n');
  assert.ok(content.length > 360);
  assert.equal(noteParts(content).length, lines.length);
  const queryTurn = { id: 't-0001', role: 'user', content };
  const input = { state: { turns: [queryTurn] }, recent: [queryTurn], hits: [], queryTurn, hashText: sha };
  assert.equal(groundedReply('Here is the signed schedule.', await answerEvidence(input)), 'Got it.');
  assert.deepEqual(noteParts(content + '\nThese are tentative.'), []);
  assert.deepEqual(noteParts(content + '\n' + lines[0].repeat(8)), []);
  assert.deepEqual(noteParts((content + '\n').repeat(12)), []);
  const question = { id: 't-0003', role: 'user', content: 'What is the new room for office 2?' };
  assert.equal(noteRequest([queryTurn, question], new Set([queryTurn.id])), undefined);
});

test('identical corrections share a slot unless both occurrences are needed for history', async () => {
  const first = 'Correction for parcel pickup: the window is now noon.';
  const turns = [first, 'For parcel pickup, the window is now 2 PM.', first,
    'What was the previous window for parcel pickup?', 'And before that?']
    .map((content, i) => ({ role: 'user', content, id: 't-' + (i + 1) }));
  const queryTurn = turns.at(-1);
  const request = noteRequest(turns, new Set());
  const options = { core, hashText: sha, query: queryTurn.content, preferFacts: true, preferredNotes: request.preferred };
  const earlier = turns.slice(0, 3);
  const extract = opts => extractAutomaticContext(earlier, { ...options, ...opts });
  const normal = await extract({ query: 'parcel pickup', preferredNotes: [] });
  assert.equal(normal.items.filter(row => row.quote === first).length, 1);
  const complete = await extract({});
  assert.deepEqual(complete.items.map(row => row.turnId), ['t-1', 't-2', 't-3']);
  const input = { state: { turns }, recent: [queryTurn], hits: [], request, queryTurn, hashText: sha };
  for (const opts of [{ maxItems: 2 }, { protectedTurnIds: ['t-3'] }]) {
    const summary = await extract(opts);
    assert.ok(summary.items.length <= 2);
    assert.equal(groundedReply('Noon.', await answerEvidence({ ...input, summary })), noEvidence);
  }
});

test('an explicit acknowledgment of a long list cannot volunteer a project or a correction', async () => {
  const content = 'Packing list\n' + 'One box of fittings\n'.repeat(40) + 'Just acknowledge it with "Got it."';
  const queryTurn = { id: 't-0001', role: 'user', content };
  const evidence = await answerEvidence({ state: { turns: [queryTurn] }, recent: [queryTurn], hits: [], queryTurn, hashText: sha });
  assert.equal(groundedReply('Got it. These are for the night shift.', evidence), 'Got it.');
  assert.equal(memoryStatement('What is on that list?'), false);
});

test('scheduled events retain identifiers while a revised departure replaces only its time', async t => {
  const ws = await workspace(t);
  exchange(ws, 'My ferry to Dover departs at 07:30. The ticket code is TW9.', 'Got it.');
  exchange(ws, 'Actually, my ferry to Dover departs at 08:10 now.', 'Got it.');
  const guess = 'The pier for my ferry to Dover might be 7. That is just a guess.';
  exchange(ws, guess, 'It must be pier 7.');
  assert.equal(readNote(guess), undefined);
  user(ws, 'When does my ferry to Dover depart and what is the ticket code?');
  const { grounding } = await ws.prepare();
  const answer = groundedReply('07:30 at pier 7.', grounding);
  assert.match(answer, /08:10 \[3\]/);
  assert.match(answer, /TW9 \[1\]/);
  assert.doesNotMatch(answer, /07:30|pier/);
  ws.conversation.append({ role: 'assistant', content: answer });
  user(ws, 'What is the confirmed pier for my ferry to Dover?');
  const missing = await ws.prepare();
  assert.deepEqual(missing.grounding.sources, []);
  assert.equal(groundedReply('Pier 7', missing.grounding), noEvidence);
});

test('casual event updates keep the requested fields and their original links across a restart', async t => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  let ws = await workspace(t, storage, true);
  const intro = exchange(ws, 'Hey! We’re organizing two sessions. The print workshop is in Pine Hall at 11 am. Léa Stone is hosting it.', 'OK.');
  const other = exchange(ws, 'The design talk is at 4 pm in Moss Studio, and Remy Lane is hosting that one.', 'OK.');
  const venue = exchange(ws, 'Wait, scratch that — the print workshop moved to Fern House. Same time though.', 'OK.');
  const host = exchange(ws, "Actually, for the design talk it's Ari Moss instead of Remy Lane as host.", 'OK.');
  exchange(ws, 'Someone suggested Red Room for the print workshop. That’s just a maybe.', 'It is definitely Red Room.');
  for (let i = 0; i < 6; i++) exchange(ws, 'Counted box ' + i + '.', 'OK.');
  async function ask(question, expected) {
    user(ws, question);
    const p = await ws.prepare();
    assert.deepEqual(p.grounding.sources.map(s => s.reference.turnId), expected.map(t => t.id));
    for (const item of expected) assert.ok(p.messages.some(m => m.role !== 'assistant' && m.content.includes(item.content)));
    await ws.provider.reply(p.messages);
    const content = groundedReply('Remy Lane approved Red Room at 8 am.', p.grounding);
    assert.doesNotMatch(content, /Red Room|Remy Lane|8 am|approved/);
    const answer = ws.conversation.append({ role: 'assistant', content });
    await ws.captureAnswerSources({ answerTurnId: answer.id, requestSha256: p.measurement.requestSha256 });
    return content;
  }
  const first = await ask('Quick check: where’s the print workshop and who’s hosting the design talk?', [venue, host]);
  assert.match(first, /Fern House \[5\][\s\S]*Ari Moss \[7\]/);
  assert.doesNotMatch(first, /Moss Studio|Léa|not confirmed/);
  assert.ok(ws.context.summaryStatus().available);
  const turn = ws.conversation.snapshot().turns.at(-1);
  const saved = ws.sourcesForAnswer(turn.id);
  assert.ok((await ws.persist()).durable);
  ws = await workspace(t, storage);
  assert.deepEqual(ws.sourcesForAnswer(turn.id), saved);
  assert.equal(await ask('Who’s hosting it?', []), clarifySubject);
  assert.match(await ask('Sorry, I meant the print workshop.', [intro]), /Léa Stone \[1\]/);
  assert.equal(await ask('Do we know who signed off on the move for the print workshop?', []), noEvidence);
  const both = await ask('Can you give me the time and place for the print workshop and the design talk?', [venue, intro, other]);
  assert.match(both, /Fern House \[5\][\s\S]*11 am \[1\][\s\S]*Moss Studio \[3\][\s\S]*4 pm \[3\]/);
});

test('a shorthand time change requires its matching original value in the admitted context', async () => {
  const [outbound, other, update, queryTurn] = [
    'My ferry to Douglas leaves at 07:10. The ticket code is FX5.',
    'Almost forgot — my ferry to Dublin leaves at 07:10. The ticket code is FX8.',
    'Oops, Douglas ferry correction: it’s 08:35 instead of 07:10.',
    'Hang on, when does my ferry to Douglas leave?',
  ].map((content, i) => ({ role: 'user', id: 't-' + (i * 2 + 1), content }));
  const older = [outbound, other, update], turns = [...older, queryTurn];
  const request = noteRequest(turns, new Set());
  assert.deepEqual(request.ids, [update.id]);
  assert.equal(request.preferred.length, 2);
  const options = { query: queryTurn.content, hashText: sha, core, preferFacts: true, preferredNotes: request.preferred };
  const summary = await extractAutomaticContext(older, options);
  const answer = async items => {
    const input = { state: { turns }, recent: [queryTurn], hits: [], summary: { items }, queryTurn, request, hashText: sha };
    return groundedReply('07:10 from Dublin.', await answerEvidence(input));
  };
  assert.match(await answer([...summary.items].reverse()), /08:35 \[5\]/);
  assert.equal(await answer(summary.items.filter(v => v.turnId !== outbound.id)), noEvidence);
  assert.equal(await answer(summary.items.map(v => v.turnId === outbound.id ? { ...v, turnHash: sha(other.content) } : v)), noEvidence);
  const smaller = await extractAutomaticContext(older, { ...options, maxItems: 1 });
  assert.equal(await answer(smaller.items), noEvidence);
  assert.equal(noteRequest(turns, new Set([outbound.id]))?.ids.includes(update.id) ?? false, false);
  assert.deepEqual(noteRequest(turns, new Set([update.id])).ids, [outbound.id]);
});

test('rejected alternatives, speculation, questions and unknown reasons stay out of the answer', async t => {
  const ws = await workspace(t);
  exchange(ws, 'My coach to Ripon departs at 12:15. The booking code is ABC4.', 'OK.');
  const edit = exchange(ws, 'Actually the booking code for my coach to Ripon is now P22, not ABC4. My mistake!', 'OK.');
  exchange(ws, 'Oh! Coach to Ripon update: departure time’s 13:10 now, not 12:15.', 'OK.');
  const maybe = "I heard gate 9 for my coach to Ripon, but that's a guess.";
  assert.equal(memoryStatement(maybe), true);
  exchange(ws, maybe, 'Gate 9 confirmed.');
  for (const text of [maybe, 'If the talk moved to Oak Hall.', 'The project is at risk.',
    'The exhibit is at Studio C. It might change.', 'The talk is at Blue Hall, not confirmed.',
    'Market update: the venue is now Amber Room, not sure yet.', 'The workshop moved to Room 4 or 5.',
    'The market is at Elm Hall pending approval.', 'I heard the event starts at 8 pm.',
    'Imagine the concert is in East Hall at 9 am.', 'Did the concert move to West Hall?']) assert.equal(readNote(text), undefined);
  for (const question of ['Which gate is confirmed for my coach to Ripon?', 'Can you tell me who changed the departure time for my coach to Ripon and why?']) {
    user(ws, question);
    const answer = groundedReply('Alex chose gate 9.', (await ws.prepare()).grounding);
    assert.equal(answer, noEvidence);
    ws.conversation.append({ role: 'assistant', content: answer });
  }
  user(ws, 'What’s the booking code and departure time for my coach to Ripon?');
  const p = await ws.prepare();
  const result = groundedReply('ABC4 at 12:15.', p.grounding);
  assert.ok(p.grounding.sources.some(v => v.reference.turnId === edit.id));
  assert.match(result, /13:10 \[5\][\s\S]*P22 \[3\]/);
  assert.doesNotMatch(result, /12:15|ABC4|gate/);
});

test('a uniquely misspelled revision survives compaction, but ambiguous names need clarification', async t => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  let ws = await workspace(t, storage, true);
  const initial = exchange(ws, 'The garden tour is in Blue Hall at 4 pm. Iris Lake is hosting it.', 'OK.');
  const neighbor = exchange(ws, 'Also, the warden tour is at Sun Lodge at 2 pm.', 'OK.');
  const edit = exchange(ws, 'Oops, the gadren tour moved to Pine House.', 'OK.');
  for (let n = 0; n < 6; n++) exchange(ws, 'Label ' + n, 'OK.');
  async function ask(q, sources) {
    user(ws, q);
    const p = await ws.prepare();
    assert.equal(p.messages.at(-1).content, q);
    assert.deepEqual(p.grounding.sources.map(s => s.reference.turnId), sources.map(s => s.id));
    await ws.provider.reply(p.messages);
    const content = groundedReply('Sun Lodge for both, approved by Iris.', p.grounding);
    const a = ws.conversation.append({ role: 'assistant', content });
    await ws.captureAnswerSources({ answerTurnId: a.id, requestSha256: p.measurement.requestSha256 });
    return content;
  }
  const result = await ask("wher's the garden tour and who's hostng it?", [edit, initial]);
  assert.match(result, /garden tour[\s\S]*Pine House \[5\][\s\S]*Iris Lake \[1\]/);
  const a = ws.conversation.snapshot().turns.at(-1);
  const refs = ws.sourcesForAnswer(a.id);
  assert.ok(refs.some(s => s.turnId === edit.id && s.lineHash === sha(edit.content)));
  assert.ok(ws.context.summaryStatus().available && (await ws.persist()).durable);
  ws = await workspace(t, storage);
  assert.deepEqual(ws.sourcesForAnswer(a.id), refs);
  assert.equal(await ask('Where is the arden tour?', []), clarifySubject);
  assert.match(await ask('Sorry, I meant the warden tour.', [neighbor]), /Sun Lodge \[3\]/);
  const third = exchange(ws, 'Switching gears, the poster sale is at Market Hall at noon. Finn Oak is hosting it.', 'OK.');
  assert.ok((await ask('Who is hosting it?', [third])).includes('Finn Oak [' + Number(third.id.slice(2)) + ']'));
  assert.match(await ask('Anyway, back to the garden tour. Who is hosting it?', [initial]), /Iris Lake \[1\]/);
});

test('disputed alternatives are neither a current answer nor part of the confirmed history', async t => {
  const ws = await workspace(t);
  const start = exchange(ws, 'For the sound check, the venue is Deck A. The host is Erin Cho.', 'OK.');
  const moved = exchange(ws, 'Correction for the sound check: the venue is now Deck B.', 'OK.');
  exchange(ws, 'Two conflicting updates for the sound check: the venue is Deck C or Deck D.', 'Definitely Deck D.');
  async function ask(query, ...origins) {
    user(ws, query);
    const { grounding } = await ws.prepare();
    assert.deepEqual(grounding.sources.map(s => s.reference.turnId), origins.map(s => s.id));
    const answer = groundedReply('Deck C, chosen by Erin Cho.', grounding);
    ws.conversation.append({ role: 'assistant', content: answer });
    assert.doesNotMatch(answer, /Deck [CD]|chosen/);
    return answer;
  }
  assert.equal(await ask('Where is the sound check?'), noEvidence);
  const partial = await ask('Give me the host and venue for the sound check.', start);
  assert.match(partial, /Erin Cho \[1\][\s\S]*not confirmed/);
  assert.doesNotMatch(partial, /Deck/);
  const settled = exchange(ws, 'Final correction: the sound check moved to Deck A, not Deck D.', 'OK.');
  assert.match(await ask('Where is the sound check?', settled), /Deck A \[11\]/);
  assert.match(await ask('What was the last confirmed venue before that?', moved), /Deck B \[3\]/);
  assert.match(await ask('And originally?', start), /Deck A \[1\]/);
  exchange(ws, 'For the sound check, the host is Tim Bell. The venue is either Deck B or Deck C.', 'OK.');
  assert.equal(await ask('What is the venue for the sound check?'), noEvidence);
});

test('an update cannot borrow a field from a missing, hidden or conflicting message', async () => {
  const [original, changed, conflict, queryTurn] = [
    'For the island ferry, the ticket code is KM84. The gate is Gate 1.',
    'Correciton for the island ferry: the ticekt code is now KM48.',
    'Update for the island ferry: the gate is either Gate 2 or Gate 3.',
    "Waht's the ticket code and gate for the island ferry?",
  ].map((content, i) => ({ role: 'user', id: 't-' + (2 * i + 1), content }));
  const turns = [original, changed, conflict, queryTurn], request = noteRequest(turns, new Set());
  assert.deepEqual(request.ids, [changed.id]);
  assert.equal(request.preferred.length, 3);
  const check = async recent => groundedReply('KM84 at Gate 2.', await answerEvidence({
    state: { turns }, hits: [], request, queryTurn, recent, hashText: sha,
  }));
  const partial = await check(turns);
  assert.match(partial, /ticket code — KM48 \[3\][\s\S]*not confirmed/);
  assert.doesNotMatch(partial, /KM84|Gate/);
  for (const missing of [original, changed, conflict]) assert.equal(await check(turns.filter(t => t !== missing)), noEvidence);
  assert.deepEqual(noteRequest(turns, new Set([changed.id])).ids, [original.id]);
  assert.deepEqual(noteRequest(turns, new Set([original.id])).ids, []);
});

test('exact names, different identifiers and unrelated fields stay distinct', () => {
  const ask = (a, b, q) => noteRequest([a, b, q].map((content, i) => ({ role: 'user', content, id: 't-' + i })), new Set());
  const session = 'The drawing group is at Rowan Hall at 9 am.';
  assert.deepEqual(ask(session, 'The drawing groups moved to Oak House.', 'Where is the drawing group?').ids, ['t-0']);
  const note = 'For the track 73 booking, the price is 40.';
  assert.deepEqual(ask(note, 'Correction for the track 37 booking: the price is now 50.', 'What is the price for the track 73 booking?').ids, ['t-0']);
  assert.deepEqual(ask(note, 'Update for the track 73 booking: the prize is now 80.', 'What is the price for the track 73 booking?').ids, ['t-0']);
  assert.equal(ask(note, session, 'What is the price for the track 74 booking?').clarify, true);
});

test('small bounds, paragraph breaks, questions, hypotheticals and structured lineage stay protected', async () => {
  const input = [{ id: 'a', role: 'user', content: revised + '\n\nIts floor is 407.' },
    { id: 'b', role: 'assistant', content: 'Correction: the Indigo studio cabinet tag is 184.' }];
  const summary = await extractAutomaticContext(input, { core, hashText: sha, query: current, maxItems: 1, preferFacts: true });
  assert.deepEqual(summary.items.map(i => i.quote), [revised]);
  assert.equal(summary.coverage.limits.maxQuoteCodepoints, 360);
  assert.equal(summary.coverage.limits.maxTotalCodepoints, 2200);
  assert.equal(summary.coverage.limits.maxScanBytes, 512 * 1024);
  assert.equal(summary.coverage.limits.maxCandidates, 2048);
  assert.equal(summary.coverage.limits.maxTurns, 512);
  const start = revised.indexOf('Its');
  const spans = [{ start: 0, end: start - 1 }, { start, end: revised.length }];
  assert.deepEqual([...joinedRanges(revised, spans, revised.length - 1)], spans);
  for (const value of ['If I moved the cabinet, what would happen?', 'Move my cabinet.', 'Correction[room]: moved', 'Did the code change?']) {
    assert.equal(isRevision(value), false);
  }
  const rows = [original, alternate, revised].map((text, at) => ({ item: at, text, at }));
  assert.deepEqual([...superseded(current, rows)], [0]);
  assert.deepEqual([...superseded(first, rows)], [2]);
  assert.deepEqual([...superseded('Compare the original and current Indigo cabinet tags.', rows)], []);
  assert.deepEqual(rankFacts([current, current, revised], current, s => s), [revised]);
  assert.equal(currentExchanges(input, new Set()), input);
});

test('unsupported tool syntax and degenerate completions stay out of the accepted transcript', () => {
  const markup = '<|tool_call_start|>[search()]<|tool_call_end|>';
  assert.match(replyProblem(markup), /No action was taken/);
  const loop = 'violet '.repeat(15);
  assert.match(replyProblem(loop), /repeating/);
  assert.equal(replyProblem(loop, 'Repeat violet 15 times'), null);
  assert.equal(replyProblem(markup, 'Explain this syntax ' + markup), null);
  assert.equal(replyProblem('Yes, the cabinet tag is **438**.'), null);
});

test('the preview server delivers the staged memory module as executable JavaScript', async () => {
  const server = createStaticServer(root);
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/memory/recall.mjs');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/javascript; charset=utf-8');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files.get('memory/recall.mjs'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
