import { isRevision, sameSubject } from './recall.mjs';

export const segmentSize = 10;
const sourceId = id => 'turn:' + id;
const authored = node => node.kind === 'message' && node.role === 'user';
const isStatement = text => !text.includes('?') && !/^(?:tell me|remind me|where|what|who|when|how)\b/iu.test(text.trim());

/** Choose existing display nodes, never add a source to retrieval. */
export function mapPreferences({ messages, pins, preferred, summary, answerSources, sent, segment }) {
  const ids = new Set(preferred);
  const add = id => { if (id) ids.add(id); };
  if (segment >= 0) {
    const start = segment * segmentSize;
    return messages.slice(start, start + segmentSize).map(node => node.id);
  }
  const latest = messages.at(-1);
  add(latest?.id);
  add(messages.at(-2)?.id);
  sent.forEach(add);
  if (latest?.role === 'assistant') for (const ref of answerSources(latest.turnId)) add(sourceId(ref.turnId));
  for (const pin of pins.slice(0, 2)) {
    add(pin.id);
    if (pin.turnId) add(sourceId(pin.turnId));
  }
  for (const id of summary?.sourceTurnIds ?? []) add(sourceId(id));
  const updates = messages.filter(node => node.role === 'user' && isRevision(node.excerpt));
  const update = updates.findLast(node => ids.has(node.id)) ?? updates.at(-1);
  if (update) {
    add(update.id);
    const earlier = messages.findLast(node => node.role === 'user' && node.id < update.id && isStatement(node.excerpt)
      && sameSubject(node.excerpt, update.excerpt));
    add(earlier?.id);
  }
  // Keep both sides of an exchange near a search hit when there is room.
  for (const id of [...ids]) {
    const i = messages.findIndex(node => node.id === id);
    if (i >= 0) add(messages[i + (messages[i].role === 'user' ? 1 : -1)]?.id);
    const pin = pins.find(item => item.id === id);
    if (pin?.turnId) add(sourceId(pin.turnId));
  }
  return [...ids].slice(0, 12);
}

export const relation = {
  context: 'Sent with reply', pin: 'Saved from', 'retained-excerpt': 'Summary source',
  revision: 'Related update', reply: 'Reply to', 'conversation-order': 'Next in chat',
  gap: 'Later in chat', topic: 'Shared word', source: 'Saved from',
};

const meaningful = text => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
  .filter(word => !/^(this|that|what|there|from|with|which|than|most|were|when|about|could|would|into|your|please|first|more|other|also|have|their|only|they|where|just|give|name|does|will|here|many|some|current|tell|called|remember)$/.test(word)));

/** Every endpoint must be in the authorized view. Sending a passage with a
 * request is observable. Whether a model relied on it is not. */
export function connectMemory(map, { answerSources, submitted, sent, owner }) {
  const byId = new Map(map.nodes.map(node => [node.id, node]));
  const links = new Map();
  const key = (a, b) => JSON.stringify([a, b].sort());
  function link(source, target, kind, word) {
    if (source === target || !byId.has(source) || !byId.has(target)) return;
    const id = key(source, target);
    if (!links.has(id)) links.set(id, { id, source, target, kind, ...(word ? { word } : {}) });
  }
  for (const node of map.nodes) {
    if (node.kind === 'message' && node.role === 'assistant') {
      for (const ref of answerSources(node.turnId)) link(sourceId(ref.turnId), node.id, 'context');
      if (node.turnId === submitted?.replyTurnId && submitted?.scope?.actorId === owner.actorId
          && submitted.scope.conversationId === owner.conversationId) {
        // A pin's origin is a provenance link. It was not independently
        // dispatched unless the submitted record has its own admission row.
        for (const row of submitted.admitted ?? []) {
          const source = byId.get(row.nodeId);
          if (!source || row.admitted === false || !sent.includes(row.nodeId)) continue;
          if (source.version != null && source.version !== row.version) continue;
          link(row.nodeId, node.id, 'context');
        }
      }
    }
    const origin = node.provenance?.origin;
    if (node.kind === 'persona' && origin?.actorId === owner.actorId && origin.conversationId === owner.conversationId
        && origin.turnId === node.turnId && authored(byId.get(sourceId(node.turnId)) ?? {})) {
      link(sourceId(node.turnId), node.id, 'pin');
    }
  }
  for (const { source, target, kind } of map.links) {
    const reply = kind === 'conversation-order' && byId.get(source)?.role === 'user' && byId.get(target)?.role === 'assistant';
    link(source, target, reply ? 'reply' : kind);
  }
  const users = map.nodes.filter(authored).sort((a, b) => a.id.localeCompare(b.id));
  for (const update of users.filter(node => isRevision(node.text))) {
    const original = users.findLast(node => node.id < update.id && isStatement(node.text) && sameSubject(node.text, update.text));
    if (original) link(original.id, update.id, 'revision');
  }
  // Undirected lexical hints for the starter library. One per source, named
  // explicitly in the inspector and never treated as a citation.
  const topics = map.nodes.filter(node => node.kind === 'global' || authored(node))
    .map(node => ({ ...node, terms: meaningful(node.text.slice(0, 720)) }));
  for (const item of topics.filter(node => node.kind === 'global')) {
    const options = topics.filter(other => other.id !== item.id && !links.has(key(item.id, other.id)))
      .map(other => ({ other, shared: [...item.terms].filter(word => other.terms.has(word)) }))
      .filter(pair => pair.shared.length).sort((a, b) => b.shared.length - a.shared.length);
    if (options.length) link(item.id, options[0].other.id, 'topic', options[0].shared[0]);
  }
  // Keep the timeline navigable across excerpts. A dotted gap does not
  // assert that the two messages were adjacent, or that one caused the other.
  const timeline = map.nodes.filter(n => n.kind === 'message').sort((a, b) => a.id.localeCompare(b.id));
  for (let i = 1; i < timeline.length; i++) link(timeline[i - 1].id, timeline[i].id, 'gap');
  return { ...map, links: [...links.values()] };
}

// Short labels are excerpts. The original message is always in the detail.
export function caption(node) {
  if (!['message', 'persona', 'global'].includes(node.kind)) return node.label;
  const text = node.text.slice(0, 720).replace(/[*_\x60]/gu, '').replace(/\s+/gu, ' ').trim();
  const cleaned = text.replace(/^(?:correction|update|actually|please remember|for reference|remind me|tell me|the answer is|yes|okay|sure)[,:.! ]+\s*/iu, '')
    .replace(/^(?:what(?:'s| is| was)|where (?:is|did)|how (?:many|much)|my|the)\s+(?:(?:the|my|a|an|i)\s+)?/iu, '');
  const salient = cleaned.match(/(?:\b[\p{L}-]+\s+){0,2}[\p{L}\d-]*\d{2,}[\p{L}\d-]*\b/u);
  return salient?.[0].replace(/^(?:in|is|at|of|to|was)\s+/iu, '') || cleaned.split(/[.?!](?:\s|$)/u)[0] || node.label;
}

export function neighbors(map, id) {
  return map.links.flatMap(edge => {
    if (edge.source !== id && edge.target !== id) return [];
    const outgoing = edge.source === id;
    const peer = map.nodes.find(node => node.id === (outgoing ? edge.target : edge.source));
    if (!peer) return [];
    const caption = edge.kind === 'topic' ? 'Shared “' + edge.word + '”'
      : outgoing ? ({ reply: 'Reply', pin: 'Saved as', 'retained-excerpt': 'In summary', source: 'Saved as' })[edge.kind]
      : ({ gap: 'Earlier in chat', 'conversation-order': 'Previous in chat', revision: 'Earlier match', context: 'Sent source' })[edge.kind];
    return [{ peer, edge, label: caption ?? relation[edge.kind] ?? 'Source' }];
  });
}

// Each step follows an edge on screen. Stop at the end of this path rather
// than jumping across disconnected components or circling through a cycle.
export function traceRoute(map, start) {
  const weights = ['revision', 'pin', 'context', 'retained-excerpt', 'reply', 'source', 'topic', 'conversation-order', 'gap'];
  const weight = edge => weights.includes(edge.kind) ? weights.indexOf(edge.kind) : weights.length;
  const first = map.links.slice().sort((a, b) => weight(a) - weight(b))[0];
  if (!first) return [];
  const steps = [{ node: map.nodes.find(n => n.id === (start ?? first.source)) }];
  if (!steps[0].node) return [];
  while (steps.length < 8) {
    const id = steps.at(-1).node.id;
    const next = neighbors(map, id).filter(({ peer }) => !steps.some(s => s.node.id === peer.id))
      .sort((a, b) => weight(a.edge) - weight(b.edge))[0];
    if (!next) break;
    steps.push({ node: next.peer, edge: next.edge, label: next.label });
  }
  return steps;
}
