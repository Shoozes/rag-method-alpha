import { createParticleStream } from "@ours/forcegraph-tsl/stage";
import type { FlightFrame } from "./atlasFlight.js";
import type { AtlasLink, AtlasLinks } from "./atlasLinks.js";
import type { ProjectedPoint } from "./atlasLight.js";

type Points = ReadonlyMap<string, ProjectedPoint>;

/** One bounded stream in the same performance clock as the camera and node arrivals. */
export class AtlasParticles {
  readonly canvas = document.createElement("canvas");
  private readonly ctx = this.canvas.getContext("2d");
  private readonly stream = createParticleStream({ limit: 160 });
  private readonly launched = new Set<number>();
  private links: AtlasLinks | null = null;
  private active: readonly AtlasLink[] = [];
  private repeat = false;
  private cursor = 0;
  private next = 0;
  private frame = 0;
  private opening = false;
  private scale = 1;

  constructor() {
    this.canvas.className = "atlas-particles";
    this.canvas.setAttribute("aria-hidden", "true");
  }

  private launch(path: AtlasLink, time: number, duration: number, size: number): void {
    const color = Number.parseInt(path.color.slice(1), 16);
    this.stream.emitParticle(path.index, time, duration, color, size);
  }

  sync(links: AtlasLinks, points: Points, width: number, height: number, opening: boolean,
       highlighted: readonly AtlasLink[], changed: boolean, tracing: boolean, flight: FlightFrame | null): void {
    if (!this.ctx) return;
    if (!opening && !highlighted.length && !flight) { this.clear(); return; }
    const ratio = Math.min(2, window.devicePixelRatio);
    this.scale = Math.min(1, Math.max(.66, width / 900));
    if (this.canvas.width !== Math.round(width * ratio)) this.canvas.width = Math.round(width * ratio);
    if (this.canvas.height !== Math.round(height * ratio)) this.canvas.height = Math.round(height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (flight) {
      // A flight owns the clock. Never launch a second independently timed spark here.
      if (this.links !== links || this.frame || this.opening) this.clear();
      this.links = links;
      this.ctx.clearRect(0, 0, width, height);
      const guide = flight.guide;
      if (guide?.path.visible) {
        this.spark(this.ctx, guide.path, guide.progress, 0xffb23f, 4.4 * this.scale, guide.reverse);
      }
      return;
    }
    const now = performance.now();
    if (links !== this.links || opening !== this.opening || changed) {
      this.clear();
      this.links = links;
      this.opening = opening;
      if (!opening) {
        // Repeated lights follow only the currently highlighted neighborhood.
        this.repeat = !tracing;
        for (const [i, path] of highlighted.slice(0, 8).entries()) {
          this.launch(path, now + i * (tracing ? 8 : 85), tracing ? 295 : 1150, tracing ? 3.4 : 3);
        }
        this.next = now + 1360;
      }
    }
    this.active = highlighted;
    if (opening) {
      for (const path of links.paths) {
        if (this.launched.has(path.index)) continue;
        const a = points.get(path.edge.source)?.arrival, b = points.get(path.edge.target)?.arrival;
        if (a === undefined || b === undefined) continue;
        this.launched.add(path.index);
        const start = Math.max(a, b);
        if (now - start < 560) this.launch(path, start, 560, 1.65);
      }
    }
    // Camera frames drive the build. At rest only this small transparent layer animates.
    if (opening || !this.frame) this.draw();
  }

  private readonly draw = (): void => {
    this.frame = 0;
    const ctx = this.ctx, links = this.links;
    if (!ctx || !links) return;
    if (document.hidden) { this.clear(); return; }
    const now = performance.now();
    if (this.repeat && now >= this.next) {
      const path = this.active[this.cursor++ % this.active.length]!;
      this.launch(path, now, 1590, 2.85);
      this.next = now + Math.max(380, 1840 / this.active.length);
    }
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const pending = this.stream.animate(now, (index, t, color, radius) => {
      const path = links.paths[index]!;
      if (!path.visible || path.length < 4 || (!this.opening && !this.active.includes(path))) return;
      const size = Math.min(1, .42 + path.length / 120);
      this.spark(ctx, path, t, color, radius * this.scale * size);
    });
    if (!this.opening && (pending || this.repeat)) this.frame = requestAnimationFrame(this.draw);
  };

  private spark(ctx: CanvasRenderingContext2D, path: AtlasLink, t: number, color: number, radius: number, reverse = false): void {
    const along = (u: number) => reverse ? 1 - u : u;
    const x = path.at(along(t), 0), y = path.at(along(t), 1);
    const ink = this.opening ? "#" + color.toString(16).padStart(6, "0") : "#ffb23f";
    const fade = Math.min(1, t * 9, (1 - t) * 6);
    const trail = Math.min(t, .28, (this.opening ? 38 : 92) / path.length);
    ctx.lineCap = "round";
    ctx.strokeStyle = ink;
    for (let i = 0; i < 8; i++) {
      const u = t - trail * i / 8, v = u - trail / 8;
      const weight = 1 - i / 8;
      ctx.globalAlpha = fade * weight;
      ctx.lineWidth = radius * weight * 1.25;
      ctx.beginPath();
      ctx.moveTo(path.at(along(u), 0), path.at(along(u), 1));
      ctx.lineTo(path.at(along(v), 0), path.at(along(v), 1));
      ctx.stroke();
    }
    const size = radius * 7;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, size);
    glow.addColorStop(0, "#ffffff");
    glow.addColorStop(.16, ink);
    glow.addColorStop(.45, ink + "5a");
    glow.addColorStop(1, ink + "00");
    ctx.globalAlpha = fade;
    ctx.fillStyle = glow;
    ctx.fillRect(x - size, y - size, size * 2, size * 2);
    if (!this.opening && radius > 1.7) {
      // A moving specular highlight stays distinct from the round document markers.
      ctx.strokeStyle = "#fff7cb";
      ctx.lineWidth = .85;
      ctx.beginPath();
      ctx.moveTo(x - radius * 4, y);
      ctx.lineTo(x + radius * 4, y);
      ctx.moveTo(x, y - radius * 2.3);
      ctx.lineTo(x, y + radius * 2.3);
      ctx.stroke();
    }
    ctx.fillStyle = "#fffff4";
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  clear(): void {
    if (!this.links) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = this.cursor = 0;
    this.stream.clear();
    this.launched.clear();
    this.links = null;
    this.active = [];
    this.repeat = false;
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
