import { sampleLink } from "@ours/forcegraph-tsl/stage";
import type { PositionedGraph } from "../application/layoutGraph.js";
import type { RagGraphLink } from "../application/graphProjection.js";
import { evidenceBend } from "./evidenceCurve.js";
import { graphFamilyColor } from "../application/graphPalette.js";

type Point = { x: number; y: number; z: number };
const SEGMENTS = 24;

/** One world-space path for the background stroke, its highlight and every moving light. */
export class AtlasLink {
  private readonly world = new Float32Array((SEGMENTS + 1) * 3);
  readonly xy = new Float32Array((SEGMENTS + 1) * 2);
  visible = false;
  length = 0;

  constructor(readonly edge: RagGraphLink, readonly index: number, readonly color: string,
              a: Point, b: Point, hub: boolean, flat = false) {
    const distance = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    // Neighbors sweep in the same direction. References cross the leaf plane.
    const reference = edge.kind === "reference";
    const bend = flat ? evidenceBend(edge.id) : reference ? -.22 : hub ? .11 : .176;
    const lift = distance * (reference ? .21 : hub ? -.04 : .09);
    const loop = !flat && edge.source === edge.target ? 14 : 0;
    const point = { x: 0, y: 0, z: 0 };
    for (let i = 0; i <= SEGMENTS; i++) {
      sampleLink(a, b, i / SEGMENTS, bend, lift, loop, point);
      if (flat) {
        this.xy[i * 2] = point.x;
        this.xy[i * 2 + 1] = point.y;
        continue;
      }
      this.world[i * 3] = point.x;
      this.world[i * 3 + 1] = point.y;
      this.world[i * 3 + 2] = point.z;
    }
    if (flat) { this.visible = true; this.length = distance; }
  }

  project(matrix: readonly number[], width: number, height: number, hidden: ReadonlySet<string>): void {
    this.visible = false;
    if (hidden.has(this.edge.source) || hidden.has(this.edge.target)) return;
    // The managed camera uses a right-handed perspective projection. Clip before dividing.
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    const p = this.world;
    for (let i = 0, j = 0; i < p.length; i += 3, j += 2) {
      const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
      const w = matrix[3]! * x + matrix[7]! * y + matrix[11]! * z + matrix[15]!;
      if (!(w >= .1 && w <= 100_000)) return;
      const u = width * .5 * (1 + (matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!) / w);
      const v = height * .5 * (1 - (matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!) / w);
      this.xy[j] = u;
      this.xy[j + 1] = v;
      left = Math.min(left, u); right = Math.max(right, u);
      top = Math.min(top, v); bottom = Math.max(bottom, v);
    }
    this.visible = right >= 0 && bottom >= 0 && left <= width && top <= height;
    this.length = Math.hypot(right - left, bottom - top);
  }

  /** Sample the same polyline in world space for the tracking camera. */
  worldAt(t: number): Point {
    const u = Math.min(1, Math.max(0, t)) * SEGMENTS;
    const whole = Math.min(SEGMENTS - 1, Math.floor(u));
    const i = 3 * whole;
    const component = (j: number) => this.world[j]! + (this.world[j + 3]! - this.world[j]!) * (u - whole);
    return { x: component(i), y: component(i + 1), z: component(i + 2) };
  }

  path(): string {
    const p = this.xy;
    let d = "M" + p[0] + " " + p[1];
    for (let i = 2; i < p.length; i += 2) d += "L" + p[i] + " " + p[i + 1];
    return d;
  }

  at(t: number, axis: 0 | 1): number {
    const u = Math.min(1, Math.max(0, t)) * SEGMENTS;
    const whole = Math.min(SEGMENTS - 1, Math.floor(u));
    const i = 2 * whole + axis;
    return this.xy[i]! + (this.xy[i + 2]! - this.xy[i]!) * (u - whole);
  }
}

export class AtlasLinks {
  readonly paths: AtlasLink[];
  readonly byId = new Map<string, AtlasLink>();

  constructor(readonly graph: PositionedGraph, readonly points: ReadonlyMap<string, Point>, flat = false) {
    const targets = new Map(graph.nodes.map(n => [n.id, n]));
    this.paths = graph.links.map((edge, index) => {
      const target = targets.get(edge.target)!;
      const hub = target.kind === "folder";
      const ink = edge.kind === "reference" ? "#ffb85d" : hub ? "#ffc767" : graphFamilyColor(target.path);
      const path = new AtlasLink(edge, index, ink, points.get(edge.source)!, points.get(edge.target)!, hub, flat);
      this.byId.set(edge.id, path);
      return path;
    });
  }
}
