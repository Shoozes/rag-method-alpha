// World positions come from the memory graph. Spread chronological neighbors
// over a folded ribbon and keep the force layout's depth for orbiting.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export function spreadNodes(nodes, aspect, viewportHeight = 600) {
  const n = nodes.length;
  if (n < 2) return nodes;
  const order = nodes.slice().sort((a, b) => {
    const key = node => node.kind === 'chunk' && node.id.startsWith('turn:') ? node.id : node.turnId ? 'turn:' + node.turnId + ':' + node.id : 'z:' + node.id;
    return key(a).localeCompare(key(b));
  });
  const compact = viewportHeight < 425;
  const columns = clamp(Math.round(Math.sqrt(n * aspect * .93)), n > 2 ? 2 : 1, Math.min(n, 6));
  const rows = Math.ceil(n / columns);
  const height = 204, width = height * clamp(aspect, .5, 3.8);
  return order.map((node, i) => {
    const row = Math.floor(i / columns), count = Math.min(columns, n - row * columns);
    const slot = (row % 2 ? count - 1 - i % columns : i % columns);
    const phase = (slot + (row % 2) * .46) * 1.86 + row * .82;
    const x = width * ((slot - (count - 1) / 2) / Math.max(1, columns - .55)
      + .065 * Math.sin(row * 2.8 + .4) + Math.cos(phase + .36) * .032);
    const y = height * (((rows - 1) / 2 - row) / Math.max(1, rows - .12)
      + Math.sin(phase) * ((compact ? .10 : .275) / Math.max(rows, 2)));
    const z = (Math.cos(phase * 1.7) * 22 + clamp(node.z, -40, 40) * .32) * (compact ? .40 : 1);
    return { ...node, x, y, z };
  });
}

const rect = (x, y, w, h) => ({ x: x - w / 2, y: y - h / 2, w, h });
const intersects = (a, b, gap = 0) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x
  && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

/** Project all hit regions before assigning labels. At extreme zoom or orbit
 * the foreground target wins. Hidden targets remain reachable with Fit. */
export function placeLabels(targets, width, height, priority = [], blocked = []) {
  const placed = new Map(), occupied = [...blocked];
  const weight = t => priority.includes(t.node_id) ? priority.indexOf(t.node_id) : priority.length;
  const sorted = targets.filter(t => t.visible).sort((a, b) => weight(a) - weight(b) || a.depth - b.depth);
  for (const t of sorted) {
    const size = clamp(t.radius_px * 2 + 6, 44, 76), hit = rect(t.x, t.y, size, size);
    if (hit.x < 0 || hit.y < 0 || hit.x + size > width || hit.y + size > height || occupied.some(b => intersects(b, hit))) continue;
    placed.set(t.node_id, { size, hit });
    occupied.push(hit);
  }
  for (const t of sorted) {
    const entry = placed.get(t.node_id);
    if (!entry) continue;
    const gap = entry.size / 2 + 16;
    for (const w of [width > 1000 ? 178 : width > 600 ? 140 : width > 330 ? 116 : 86, 82, 62]) {
      const x = clamp(t.x, w / 2 + 5, width - w / 2 - 5);
      const choices = [[x, t.y + gap], [x, t.y - gap], [t.x + gap + w / 2 - 6, t.y], [t.x - gap - w / 2 + 6, t.y]];
      const label = choices.map(([cx, cy]) => rect(cx, cy, w, 24)).find(b =>
        b.x >= 3 && b.x + b.w <= width - 3 && b.y >= 3 && b.y + b.h <= height - 3
        && !occupied.some(a => intersects(a, b)));
      if (!label) continue;
      entry.label = label;
      occupied.push(label);
      break;
    }
  }
  return placed;
}

// Pick a stable side for each curve on first projection. A wire through an
// unrelated node looks like an extra link. Score the clearance in pixels.
export function linkBend(a, b, points, preferred) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.max(1, Math.hypot(dx, dy));
  const obstacles = [];
  for (const point of points) {
    if (point === a || point === b) continue;
    const x = point.x - a.x, y = point.y - a.y;
    const t = (x * dx + y * dy) / (length * length);
    if (t <= 0 || t >= 1) continue;
    obstacles.push({ fraction: 2 * t * (1 - t), distance: (y * dx - x * dy) / length,
      clearance: Math.max(20, point.radius_px + 6) });
  }
  let best = preferred, score = Infinity;
  for (const factor of [preferred, -preferred, .1, -.1, .42, -.42, .6, -.6]) {
    let cost = 0;
    const bend = clamp(length * factor, -138, 138);
    for (const o of obstacles) cost += Math.max(0, o.clearance - Math.abs(o.distance - bend * o.fraction));
    if (cost < score) { best = factor; score = cost; }
    if (!cost) break;
  }
  return best;
}

const ns = 'http://www.w3.org/2000/svg';
export function createPaths(container) {
  const doc = container.ownerDocument;
  const svg = name => doc.createElementNS(ns, name);
  const layer = svg('svg'), paths = new Map();
  layer.classList.add('memory-paths'); layer.setAttribute('aria-hidden', 'true');
  container.append(layer);
  function clear() { paths.clear(); layer.replaceChildren(); }
  function draw(links, targets, selected, active) {
    const wanted = new Set(links.map(link => link.id));
    for (const [id, path] of paths) if (!wanted.has(id)) { path.group.remove(); paths.delete(id); }
    const points = new Map(targets.filter(t => t.depth > 0).map(t => [t.node_id, t]));
    for (const [index, edge] of links.entries()) {
      let path = paths.get(edge.id);
      if (!path) {
        const group = svg('g'), lines = ['glow', 'wire', 'trail', 'spark'].map(className => {
          const line = svg('path'); line.classList.add(className);
          line.setAttribute('pathLength', '100'); group.append(line); return line;
        });
        group.dataset.memoryLink = edge.kind;
        group.dataset.from = edge.source; group.dataset.to = edge.target;
        group.style.setProperty('--delay', -(index * 1.17) + 's');
        layer.append(group); path = { group, lines }; paths.set(edge.id, path);
      }
      const a = points.get(edge.source), b = points.get(edge.target), { group, lines } = path;
      const visible = a && b && [a.x, a.y, b.x, b.y].every(Number.isFinite);
      group.style.display = visible ? '' : 'none';
      if (!visible) continue;
      group.dataset.memoryLink = edge.kind;
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = Math.max(1, Math.hypot(dx, dy));
      path.bend ??= linkBend(a, b, points.values(), (edge.kind === 'context' ? .29 : .20) * (index % 2 ? 1 : -1));
      const lift = clamp(length * path.bend, -138, 138);
      const cx = (a.x + b.x) / 2 - lift * dy / length, cy = (a.y + b.y) / 2 + lift * dx / length;
      const trim = (p, other) => {
        const fraction = Math.min(.35, (p.radius_px + 2) / Math.max(1, 2 * Math.hypot(cx - p.x, cy - p.y)));
        const keep = 1 - fraction;
        return ['x', 'y'].map((k, i) => keep * keep * p[k] + 2 * keep * fraction * [cx, cy][i] + fraction * fraction * other[k]);
      };
      const d = 'M' + trim(a, b).join(',') + ' Q' + cx + ',' + cy + ' ' + trim(b, a).join(',');
      for (const line of lines) line.setAttribute('d', d);
      group.classList.toggle('is-lit', edge.source === selected || edge.target === selected);
      group.classList.toggle('is-current', edge.id === active);
    }
    layer.classList.toggle('has-focus', Boolean(selected));
  }
  return { clear, draw };
}

const axes = ['x', 'y', 'z'];
const vector = read => Object.fromEntries(axes.map(k => [k, read(k)]));
const magnitude = v => Math.hypot(v.x, v.y, v.z);

/** Preserve the visitor's orbit. Dolly toward the selected point and account
 * for a side/bottom detail panel in the renderer's 50-degree perspective. */
export function framePoint(pose, point, fitDistance, width, height, inset) {
  const direction = vector(k => pose.position[k] - pose.target[k]);
  const distance = magnitude(direction);
  const back = vector(k => direction[k] / distance), side = Math.hypot(back.x, back.z) || 1;
  const right = { x: back.z / side, y: 0, z: -back.x / side };
  const up = { x: back.y * right.z, y: side, z: -back.y * right.x };
  const radius = clamp(distance, fitDistance * .6, fitDistance * .82);
  const units = radius * Math.tan(25 * Math.PI / 180) / height;
  const target = vector(k => point[k] + units * (right[k] * Math.min(width * .65, inset.right) - up[k] * inset.bottom));
  return { target, position: vector(k => target[k] + back[k] * radius) };
}

export function flyTo(renderer, goal, motion, complete) {
  const start = renderer.getCameraPose();
  let frame = 0, at;
  function tick(now) {
    at ??= now;
    const t = motion ? Math.min(1, (now - at) / 820) : 1;
    const mix = t * t * (3 - 2 * t);
    const along = key => vector(k => start[key][k] + (goal[key][k] - start[key][k]) * mix);
    renderer.setCameraPose({ position: along('position'), target: along('target') });
    if (t < 1) frame = requestAnimationFrame(tick);
    else { frame = 0; complete?.(); }
  }
  frame = requestAnimationFrame(tick);
  return () => { cancelAnimationFrame(frame); frame = 0; };
}
