import test from 'node:test';
import assert from 'node:assert/strict';
import { connectMemory, mapPreferences, neighbors, traceRoute } from '../memory/connections.mjs';
import { framePoint, linkBend, placeLabels, spreadNodes } from '../memory/constellation.mjs';

const owner = { actorId: 'reader', conversationId: 'thread' };
const turn = (i, text) => {
  const turnId = 't-' + String(i).padStart(4, '0');
  return { id: 'turn:' + turnId, turnId, kind: 'message', role: i % 2 ? 'user' : 'assistant', text, excerpt: text };
};
const from = turn(1, 'The south gate opens at eight.');
const change = turn(5, 'Correction: the south gate opens at nine.');
const reply = turn(6, 'Understood.');
const pin = { id: 'persona:p-0001', version: 1, kind: 'persona', turnId: change.turnId, text: change.text,
  provenance: { origin: { ...owner, turnId: change.turnId } } };
const submitted = { replyTurnId: reply.turnId, scope: owner,
  admitted: [{ nodeId: pin.id, version: pin.version, admitted: true }] };
const answerSources = id => id === reply.turnId ? [{ turnId: from.turnId }] : [];
const options = { owner, submitted, sent: [pin.id, change.id], answerSources };
const map = { nodes: [from, change, reply, pin],
  links: [{ source: change.id, target: reply.id, kind: 'conversation-order' }] };

test('trace follows real visible endpoints, distinguishes updates from sent context, and terminates on cycles', () => {
  const view = connectMemory(map, options);
  assert.deepEqual(view.links.map(l => l.kind).sort(), ['context', 'context', 'pin', 'reply', 'revision']);
  assert.equal(neighbors(view, change.id).find(n => n.peer === from).label, 'Earlier match');
  assert.equal(neighbors(view, reply.id).find(n => n.peer === pin).label, 'Sent source');
  const route = traceRoute(view);
  assert.deepEqual(route.map(s => s.node), [from, change, pin, reply]);
  assert.equal(traceRoute(view, 'missing').length, 0);
  assert.deepEqual(traceRoute({ nodes: [pin], links: [] }), []);
});

test('an update links to its own subject even when a similar statement is more recent', () => {
  const other = turn(3, 'The north gate opens at seven.');
  const messages = [from, other, change];
  const preferred = mapPreferences({ messages, pins: [], preferred: [], sent: [], answerSources, segment: -1 });
  assert.ok(preferred.includes(from.id));
  const view = connectMemory({ nodes: messages, links: [] }, options);
  const revisions = view.links.filter(link => link.kind === 'revision');
  assert.deepEqual(revisions.map(link => [link.source, link.target]), [[from.id, change.id]]);
  const partial = connectMemory({ nodes: [other, change], links: [] }, options);
  assert.ok(!partial.links.some(link => link.kind === 'revision'));
});

test('map never reconnects excluded or foreign sources through a colliding turn ID', () => {
  const foreign = { ...owner, conversationId: 'another' };
  const foreignPin = { ...pin, provenance: { origin: { ...foreign, turnId: change.turnId } } };
  const view = connectMemory({ nodes: [change, reply, foreignPin], links: map.links },
    { ...options, submitted: { ...submitted, scope: foreign } });
  assert.deepEqual(view.links.map(l => l.kind), ['reply']);
  assert.deepEqual(neighbors(view, pin.id), []);
  const revised = connectMemory({ nodes: [{ ...pin, version: 2 }, reply], links: [] }, options);
  assert.deepEqual(revised.links, []);
  const omitted = connectMemory({ nodes: [reply], links: map.links }, options);
  assert.deepEqual(omitted.links, []);
});

test('an overview can include distant originals, searches take precedence and timeline windows cover the transcript', () => {
  const messages = [from, turn(2, 'OK'), turn(3, 'Is the south gate open?'), turn(4, 'Yes'), change, reply,
    ...Array.from({ length: 38 }, (_, i) => turn(i + 7, 'Other conversation'))];
  const args = { messages, pins: [pin], preferred: [messages[15].id], answerSources, sent: [], segment: -1 };
  const ids = mapPreferences(args);
  assert.equal(ids[0], messages[15].id);
  assert.ok(ids.includes(change.id) && ids.includes(from.id) && ids.includes(pin.id) && ids.length <= 12);
  assert.deepEqual([0, 1, 2, 3, 4].flatMap(segment => mapPreferences({ ...args, segment })), messages.map(m => m.id));
});

test('starter links identify the actual shared word and never claim a model citation', () => {
  const nodes = ['Clouds on Venus', 'Venus has a rocky surface', 'Ocean currents'].map((text, i) =>
    ({ id: 'global:' + i, kind: 'global', text }));
  const view = connectMemory({ nodes, links: [] }, options);
  assert.deepEqual(view.links.map(l => [l.kind, l.word]), [['topic', 'venus']]);
  assert.equal(neighbors(view, 'global:2').length, 0);
});

test('occlusion priority, label bounds and minimum hit regions hold on a narrow display', () => {
  const points = [0, 1, 2, 3].map((i) => ({ node_id: String(i), x: 45 + i * 82, y: 72 + 21 * i,
    radius_px: 8, depth: 32, visible: true }));
  const placed = placeLabels([...points, { ...points[1], node_id: 'selected', depth: 42 }], 336, 320, ['selected']);
  assert.ok(placed.has('selected') && !placed.has('1'));
  const boxes = [...placed.values()].flatMap(({ label, hit }) => {
    assert.ok(hit.w >= 44 && hit.h >= 44);
    assert.ok(label && label.y >= 0 && label.x >= 0 && label.x + label.w <= 336 && label.y + label.h <= 320);
    return [hit, label];
  });
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(0, i)) {
    assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h);
  }
});

test('the fitted layout is deterministic and camera focus keeps the point clear of both inspector placements', () => {
  const nodes = map.nodes.map((node, z) => ({ ...node, z }));
  for (const aspect of [.5, 1, 2.4]) {
    const layout = spreadNodes(nodes, aspect);
    assert.deepEqual(layout, spreadNodes(nodes.slice().reverse(), aspect));
    assert.equal(new Set(layout.map(node => node.z)).size, nodes.length);
  }
  const point = { x: 14, y: 11, z: 8 };
  const pose = { target: { x: 0, y: 0, z: 0 }, position: { x: 0, y: 0, z: 400 } };
  const side = framePoint(pose, point, 400, 800, 480, { right: 280, bottom: 0 });
  const below = framePoint(pose, point, 400, 320, 460, { right: 0, bottom: 210 });
  assert.ok(side.target.x > point.x && below.target.y < point.y);
  assert.equal(side.position.z - point.z, 328);
  assert.equal(below.position.z - point.z, 328);
});

test('a curved wire clears an unrelated node when the opposite side is open', () => {
  const a = { x: 10, y: 20 }, b = { x: 310, y: 20 };
  const other = { x: 160, y: 50, radius_px: 14 };
  assert.equal(linkBend(a, b, [a, other, b], .2), -.2);
  assert.equal(linkBend(a, b, [a, b], .2), .2);
});
