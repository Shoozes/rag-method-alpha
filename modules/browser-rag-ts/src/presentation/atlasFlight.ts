import type { CameraPose } from "@ours/forcegraph-tsl";
import type { AtlasLink, AtlasLinks } from "./atlasLinks.js";
import { navigate } from "./atlasSpace.js";

type Point = CameraPose["target"];
type Hop = { path: AtlasLink; reverse: boolean };
type Phase = "approach" | "follow" | "visit" | "return";

export interface FlightFrame {
  readonly pose: CameraPose;
  readonly index: number;
  readonly phase: Phase;
  readonly label: string;
  readonly via: string;
  readonly route: readonly AtlasLink[];
  readonly guide: (Hop & { progress: number }) | null;
}

const from = (h: Hop) => h.reverse ? h.path.edge.target : h.path.edge.source;
const to = (h: Hop) => h.reverse ? h.path.edge.source : h.path.edge.target;
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const blend = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t,
});

// The camera may travel back up a containment edge or citation. Never rewrite its direction.
function routes(links: AtlasLinks) {
  const neighbors = new Map<string, Hop[]>(), parent = new Map<string, Hop>();
  for (const path of links.paths) {
    const { source, target, kind } = path.edge;
    if (source === target) continue;
    const forward = { path, reverse: false };
    if (kind === "contains") parent.set(target, forward);
    for (const hop of [forward, { path, reverse: true }]) {
      const list = neighbors.get(from(hop)) ?? [];
      list.push(hop);
      neighbors.set(from(hop), list);
    }
  }
  function between(start: string, goal: string): Hop[] | null {
    if (start === goal) return [];
    const visited = new Map<string, Hop>();
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      for (const hop of neighbors.get(queue[i]!) ?? []) {
        const next = to(hop);
        if (next === start || visited.has(next)) continue;
        visited.set(next, hop);
        if (next === goal) {
          const path: Hop[] = [];
          for (let id = goal; id !== start;) {
            const step = visited.get(id)!;
            path.push(step);
            id = from(step);
          }
          return path.reverse();
        }
        queue.push(next);
      }
    }
    return null;
  }
  return { parent, between };
}

/** A single clock drives the camera, lead particle, route highlights and ranked stops. */
export function planFlight(links: AtlasLinks, targets: readonly string[], fitDistance: number) {
  if (!targets.length || targets.some(id => !links.points.has(id))) return null;
  const { parent, between } = routes(links);
  const nodes = new Map(links.graph.nodes.map(n => [n.id, n]));
  const point = (id: string) => links.points.get(id)!;
  const geometry = [...links.points.values()];
  const steps: {
    start: number; end: number; phase: Phase; index: number; a: Point | null; b: Point | null;
    hop: Hop | undefined; route: AtlasLink[]; label: string; via: string;
  }[] = [];
  let duration = 0;
  for (const [index, id] of targets.entries()) {
    const previous = targets[index - 1];
    const node = nodes.get(id)!;
    const owner = node.kind === "chunk" ? node.path.split("/").at(-1) : "";
    const label = owner && owner !== node.label ? owner + " · " + node.label : node.label;
    const journey = previous ? between(previous, id) : null;
    // Enter a separate component from its own parent. The intervening dolly has no beam.
    const entry = parent.get(id);
    const hops = journey ?? (entry ? [entry] : []);
    const route = hops.map(h => h.path);
    const references = route.filter(p => p.edge.kind === "reference").length;
    const via = !journey && previous ? "Separate group" : !hops.length ? (previous ? "Same note" : "Search result")
      : references ? references + (references === 1 ? " document reference" : " document references")
      : links.graph.view === "evidence" ? (previous ? "Same document" : "Document excerpt")
      : "Via folder · " + nodes.get(from(hops[hops.length - 1]!))!.label;
    function add(phase: Phase, ms: number, a: Point | null, b: Point | null, hop?: Hop) {
      steps.push({ start: duration, end: duration + ms, phase, index, a, b, hop, route, label, via });
      duration += ms;
    }
    if (!journey) {
      add("approach", previous ? 830 : 760, previous ? point(previous) : null, point(hops[0] ? from(hops[0]) : id));
    }
    for (const hop of hops) {
      const a = point(from(hop)), b = point(to(hop));
      const travel = Math.min(850, 430 + 1100 * distance(a, b) / fitDistance);
      add("follow", travel, a, b, hop);
    }
    add("visit", hops.length ? 415 : 660, point(id), point(id));
    if (index === targets.length - 1) add("return", 1120, point(id), null);
  }

  function sample(elapsed: number, home: CameraPose, fit: number): FlightFrame {
    const step = steps.find(s => s.end > elapsed) ?? steps[steps.length - 1]!;
    const { phase, index, hop, route, label, via } = step;
    const t = Math.max(0, Math.min(1, (elapsed - step.start) / (step.end - step.start)));
    const progress = t * t * (3 - 2 * t);
    const a = step.a ?? home.target, b = step.b ?? home.target;
    const arc = Math.sin(Math.PI * progress);
    const guide = hop ? { ...hop, progress } : null;
    // Trail the spark slightly, easing back onto the node at both ends of each arc.
    const span = distance(a, b) / fit;
    const cameraT = progress - arc * Math.min(.26, .05 / Math.max(.01, span));
    const target = hop ? hop.path.worldAt(hop.reverse ? 1 - cameraT : cameraT) : blend(a, b, progress);
    const weight = !step.a ? progress : !step.b ? 1 - progress : 1;
    const range = distance(home.position, home.target);
    const pullback = phase === "approach" && step.a ? Math.min(.34, .8 * span)
      : phase === "follow" ? Math.min(.085, .27 * span) : 0;
    const focus = fit * (links.graph.view === "folders" ? .38 : .2);
    const desired = focus + fit * pullback * arc;
    const turn = (elapsed / duration - .5) * .86;
    const tilt = -.11 + .27 * Math.sin(Math.PI * elapsed / duration);
    const view = navigate(home, turn * weight, tilt * weight);
    const dx = (view.position.x - home.target.x) / range;
    const dy = (view.position.y - home.target.y) / range;
    const dz = (view.position.z - home.target.z) / range;
    // Allow a closer shot off-axis, but keep foreground nodes out of the lens.
    let minimum = 0;
    for (const node of geometry) {
      const x = node.x - target.x, y = node.y - target.y, z = node.z - target.z;
      const depth = x * dx + y * dy + z * dz;
      const side = Math.sqrt(Math.max(0, x * x + y * y + z * z - depth * depth));
      minimum = Math.max(minimum, depth + fit * .2 - side * .8);
    }
    // Ease through the clearance threshold, including when returning to a manual zoom.
    const margin = fit * .04;
    const delta = minimum - desired;
    const lift = delta > margin ? delta : Math.max(0, delta + margin) ** 2 / (4 * margin);
    const radius = range + weight * (desired + lift - range);
    const position = { x: target.x + dx * radius, y: target.y + dy * radius, z: target.z + dz * radius };
    const pose = weight === 0 ? home : { target, position };
    return { pose, index, phase, label, via, route, guide };
  }
  return { duration, sample };
}
