import type { CameraPose } from "@ours/forcegraph-tsl";
import type { PositionedGraph } from "../application/layoutGraph.js";
import { graphFamilyKey } from "../application/graphPalette.js";

type Point = CameraPose["position"];
export const BUILD_MS = 4600;

function seed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Keep each document and its chunks in the same depth band. The Worker owns the graph. */
export function atlasSpace(graph: PositionedGraph, aspect: number) {
  const xs = graph.nodes.map(n => n.x);
  const ys = graph.nodes.map(n => n.y);
  const span = Math.max(48, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const stretch = Math.min(2.1, Math.max(.65, aspect * .78));
  const points = new Map<string, Point>();
  for (const node of graph.nodes) {
    const family = seed(graphFamilyKey(node.path));
    const depth = .32 * (family - .5) + .23 * (seed(node.source_id ?? node.id) - .5);
    const offset = node.kind === "chunk" ? (seed(node.id) - .5) * Math.min(96, span * .13) : 0;
    points.set(node.id, { x: node.x * stretch, y: node.y, z: depth * span + offset });
  }
  // Place the parent of a wide fan near its children, on a separate plane.
  const children = new Map<string, Point[]>();
  if (graph.view === "folders") {
    for (const link of graph.links) {
      const child = points.get(link.target);
      if (!child) continue;
      const group = children.get(link.source) ?? [];
      group.push(child);
      children.set(link.source, group);
    }
    for (const [id, group] of children) {
      if (group.length < 4) continue;
      const sum = group.reduce((s, p) => ({ x: s.x + p.x, y: s.y + p.y, z: s.z + p.z }), {x:0,y:0,z:0});
      points.set(id, { x: sum.x / group.length, y: sum.y / group.length, z: sum.z / group.length + span * .14 });
    }
  }
  return points;
}

/** Hubs ignite first. Documents sweep around the center, followed by their excerpts. */
export function revealOrder(graph: PositionedGraph) {
  const sources = new Map(graph.nodes.filter(n => n.kind === "source" && n.source_id).map(n => [n.source_id, n]));
  const entries = graph.nodes.map(node => {
    const source = sources.get(node.source_id) ?? node;
    const turn = (Math.atan2(source.y, source.x) + Math.PI) / (2 * Math.PI);
    const depth = Math.min(8, node.path.split("/").length);
    const delay = node.kind === "folder" ? (node.path ? 100 + 40 * depth + 36 * seed(node.path) : 0)
      : 480 + 2310 * turn + 520 * seed(node.source_id ?? node.id) + (node.kind === "chunk" ? 250 + 160 * seed(node.id) : 0);
    return { id: node.id, delay };
  });
  return entries.sort((a, b) => a.delay - b.delay || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function navigate(pose: CameraPose, yaw: number, pitch: number, scale = 1, panX = 0, panY = 0): CameraPose {
  const { position: p, target: t } = pose;
  const dx = p.x - t.x, dy = p.y - t.y, dz = p.z - t.z;
  const azimuth = Math.atan2(dx, dz) + yaw;
  const tilt = Math.max(-1.48, Math.min(1.48, Math.atan2(dy, Math.hypot(dx, dz)) + pitch));
  const distance = Math.hypot(dx, dy, dz) * scale;
  const sin = Math.sin(azimuth), cos = Math.cos(azimuth), rise = Math.sin(tilt), flat = Math.cos(tilt);
  const target = {
    x: t.x + panX * cos - panY * rise * sin,
    y: t.y + panY * flat,
    z: t.z - panX * sin - panY * rise * cos,
  };
  return {
    target,
    position: { x: target.x + distance * flat * sin, y: target.y + distance * rise, z: target.z + distance * flat * cos },
  };
}

export function openingPose(overview: CameraPose, progress: number): CameraPose {
  if (progress >= 1) return overview;
  const t = Math.max(0, progress);
  const remaining = (1 - t) ** 2 * (1 + 2 * t);
  return navigate(overview, -1.32 * remaining, .38 * Math.sin(Math.PI * remaining) - .24 * remaining,
    1 - .53 * remaining);
}
