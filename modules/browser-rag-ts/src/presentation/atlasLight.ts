import type { PositionedGraph } from "../application/layoutGraph.js";
import { graphFamilyColor } from "../application/graphPalette.js";

export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  readonly arrival?: number;
}

/** Additive bloom on the current camera projection. Only real nodes and links emit light. */
export class AtlasLight {
  readonly canvas = document.createElement("canvas");
  private readonly ctx = this.canvas.getContext("2d");
  private readonly sprites = new Map<string, HTMLCanvasElement>();
  private readonly colors = new Map<string, string>();
  private graph: PositionedGraph | null = null;

  constructor() {
    this.canvas.className = "atlas-light";
    this.canvas.setAttribute("aria-hidden", "true");
  }

  private prepare(graph: PositionedGraph): void {
    if (this.graph === graph) return;
    this.graph = graph;
    this.colors.clear();
    for (const node of graph.nodes) {
      this.colors.set(node.id, node.kind === "folder" ? "#ffbb56" : graphFamilyColor(node.path));
    }
  }

  private glow(x: number, y: number, color: string, radius: number, alpha: number): void {
    if (!this.ctx) return;
    let sprite = this.sprites.get(color);
    if (!sprite) {
      sprite = document.createElement("canvas");
      sprite.width = sprite.height = 128;
      const ctx = sprite.getContext("2d");
      if (!ctx) return;
      const bloom = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      bloom.addColorStop(0, color);
      bloom.addColorStop(.12, color + "b0");
      bloom.addColorStop(.3, color + "50");
      bloom.addColorStop(.6, color + "12");
      bloom.addColorStop(1, color + "00");
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, 128, 128);
      this.sprites.set(color, sprite);
    }
    this.ctx.globalAlpha = Math.min(1, alpha);
    this.ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  draw(graph: PositionedGraph, points: ReadonlyMap<string, ProjectedPoint>, width: number, height: number,
       focus: string | null, hits: ReadonlySet<string>, building: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !width || !height) return;
    this.prepare(graph);
    const scale = Math.min(2, window.devicePixelRatio);
    if (this.canvas.width !== Math.round(width * scale)) this.canvas.width = Math.round(width * scale);
    if (this.canvas.height !== Math.round(height * scale)) this.canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    // Scale bloom with the viewport and composite once, so dense clusters retain detail.
    const size = Math.min(1, width / 1000, height / 500);
    const now = performance.now();
    for (const node of graph.nodes) {
      const p = points.get(node.id);
      if (!p?.visible) continue;
      const color = this.colors.get(node.id)!;
      const active = focus === node.id || hits.has(node.id);
      const hub = node.kind === "folder";
      const flash = p.arrival === undefined ? 0 : Math.max(0, 1 - (now - p.arrival) / 760) ** 2;
      const radius = Math.max(5, size * (active ? 26 : hub ? 36 : node.kind === "source" ? 16 : 9));
      this.glow(p.x, p.y, color, radius * (1 + .6 * flash), (active ? .88 : hub ? .82 : .62) + flash * .42);
      if (hub || active || flash) {
        this.glow(p.x, p.y, active ? "#ffba54" : color, radius * 3, (hub ? .14 : active ? .24 : 0) + flash * .11);
      }
    }
    if (!building) return;
    // A short pulse connects each newly admitted pair, then the layer goes idle.
    for (const link of graph.links) {
      const a = points.get(link.source), b = points.get(link.target);
      if (!a?.visible || !b?.visible || a.arrival === undefined || b.arrival === undefined) continue;
      const t = (now - Math.max(a.arrival, b.arrival)) / 540;
      if (t < 0 || t > 1) continue;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const color = this.colors.get(link.target)!;
      const intensity = Math.sin(Math.PI * t);
      this.glow(x, y, color, 13 * size, .65 * intensity);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = "#fff6da";
      ctx.globalAlpha = .9 * intensity;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - (b.x - a.x) * .045, y - (b.y - a.y) * .045);
      ctx.stroke();
    }
  }

  clear(): void {
    this.graph = null;
    this.colors.clear();
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
