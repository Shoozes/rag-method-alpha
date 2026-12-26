import type { PositionedGraph, PositionedGraphNode } from "../application/layoutGraph.js";
import { graphFamilyKey } from "../application/graphPalette.js";
import { AtlasLight, type ProjectedPoint } from "./atlasLight.js";
import { evidenceCurve } from "./evidenceCurve.js";

const SVG = "http://www.w3.org/2000/svg";
type Points = ReadonlyMap<string, ProjectedPoint>;
type Label = { element: HTMLSpanElement; width: number; height: number };

export interface CinematicGraphOptions {
  surface: HTMLElement;
  svg: SVGSVGElement;
  canvas: HTMLCanvasElement;
  motionEnabled: () => boolean;
  isDemo: () => boolean;
}

/** Replays the accepted graph without driving indexing, ranking or context. */
export class CinematicGraphPresentation {
  private graph: PositionedGraph | null = null;
  private selected: string | null = null;
  private hits = new Set<string>();
  private anchors = new Set<string>();
  private frame = 0;
  private flowToken = "";
  private animations: Animation[] = [];
  private beamAnimations: Animation[] = [];
  private generation = 0;
  private readonly light = new AtlasLight();
  private readonly layer = document.createElementNS(SVG, "svg");
  private readonly labels = document.createElement("div");
  private readonly metrics = document.createElement("div");
  private readonly labelPool = new Map<string, Label>();
  private caption = "";
  private readonly refresh = () => this.schedule();
  private readonly resizeObserver = new ResizeObserver(() => {
    this.labelPool.clear();
    this.labels.replaceChildren();
    this.schedule();
  });

  constructor(private readonly options: CinematicGraphOptions) {
    this.layer.classList.add("cinematic-layer");
    this.layer.setAttribute("aria-hidden", "true");
    this.labels.className = "atlas-labels";
    this.labels.setAttribute("aria-hidden", "true");
    this.metrics.className = "atlas-metrics";
    options.surface.append(this.light.canvas, this.layer, this.labels, this.metrics);
    this.resizeObserver.observe(options.surface);
    options.canvas.addEventListener("rag-camera-frame", this.refresh);
  }

  setGraph(graph: PositionedGraph): void {
    this.graph = graph;
    this.options.surface.dataset.view = graph.view;
    this.flowToken = "";
    this.labelPool.clear();
    this.labels.replaceChildren();
    const sources = graph.nodes.filter(node => node.kind === "source");
    const families = new Map<string, string>();
    for (const node of sources) {
      const key = graphFamilyKey(node.path);
      if (!families.has(key)) families.set(key, node.id);
    }
    this.anchors = new Set(families.values());
    this.caption = `${this.options.isDemo() ? "Demo vault · " : ""}${sources.length} notes · ${graph.links.length} connections${graph.clipped ? " · bounded view" : ""}`;
    this.schedule();
  }

  setSelection(selected: string | null, hits: readonly string[]): void {
    this.selected = selected;
    this.hits = new Set(hits);
    this.schedule();
  }

  stop(): void {
    this.generation++;
    for (const animation of [...this.animations, ...this.beamAnimations]) animation.cancel();
    this.animations = [];
    this.beamAnimations = [];
    delete this.options.surface.dataset.buildActive;
    this.schedule();
  }

  /** SVG fallback. The 3D adapter runs its own camera and visibility timeline. */
  replayBuild(): void {
    this.stop();
    if (!this.options.motionEnabled() || !this.graph) return;
    const generation = this.generation;
    this.options.surface.dataset.buildActive = "true";
    const circles = this.options.svg.querySelectorAll<SVGCircleElement>("circle[data-graph-node-id]");
    for (const [index, circle] of circles.entries()) {
      circle.style.transformBox = "fill-box";
      circle.style.transformOrigin = "center";
      const animation = circle.animate([
        { opacity: 0, transform: "scale(.08)" },
        { opacity: 1, transform: "scale(1.1)", offset: .72 },
        { opacity: 1, transform: "scale(1)" },
      ], { duration: 700, delay: index * 3.5, easing: "cubic-bezier(.18,.78,.24,1)", fill: "backwards" });
      this.animations.push(animation);
    }
    Promise.allSettled(this.animations.map(animation => animation.finished)).then(() => {
      if (generation === this.generation) {
        delete this.options.surface.dataset.buildActive;
        this.animations = [];
        this.schedule();
        this.options.canvas.dispatchEvent(new Event("rag-build-complete"));
      }
    });
  }

  private schedule(): void {
    if (!this.frame) this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private points(bounds: DOMRect): Points {
    if (this.options.surface.dataset.renderer === "tsl") {
      const targets = JSON.parse(this.options.canvas.dataset.nodeTargets ?? "[]") as (ProjectedPoint & { node_id: string })[];
      return new Map(targets.map(point => [point.node_id, point]));
    }
    const circles = this.options.svg.querySelectorAll<SVGCircleElement>("circle[data-graph-node-id]");
    return new Map([...circles].map(circle => {
      const box = circle.getBoundingClientRect();
      const x = box.x + box.width / 2 - bounds.x, y = box.y + box.height / 2 - bounds.y;
      return [circle.dataset.graphNodeId!, { x, y, visible: x >= 0 && y >= 0 && x <= bounds.width && y <= bounds.height }];
    }));
  }

  private draw(): void {
    if (!this.graph) return;
    const { surface, canvas } = this.options;
    // A graph may arrive while the optional 3D module is still loading.
    if (surface.dataset.renderer === "none") return;
    const bounds = surface.getBoundingClientRect();
    const { width, height } = bounds;
    if (!width || !height) return;
    const points = this.points(bounds);
    const building = canvas.dataset.buildActive === "true";
    const hover = !building && !canvas.dataset.dragging && surface.dataset.renderer === "tsl" && canvas.dataset.hoverNode;
    const focus = hover || this.selected;
    const mode = surface.dataset.renderer === "svg" ? "2D view · " : "";
    const caption = building ? `Populating atlas · ${canvas.dataset.revealed} of ${this.graph.nodes.length} nodes` : mode + this.caption;
    if (this.metrics.textContent !== caption) this.metrics.textContent = caption;
    if (surface.dataset.renderer === "tsl") {
      this.light.draw(this.graph, points, width, height, focus, this.hits, building);
    } else this.light.clear();
    this.drawLabels(this.graph, points, bounds, focus, building);
    this.layer.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const animate = !building && this.options.motionEnabled();
    const token = JSON.stringify([focus, [...this.hits], animate]);
    if (token !== this.flowToken) {
      this.flowToken = token;
      this.drawConnections(this.graph, points, focus, animate);
    }
    this.positionConnections(points);
  }

  private drawLabels(graph: PositionedGraph, points: Points, bounds: DOMRect, focus: string | null, building: boolean): void {
    const occupied = [...this.options.surface.querySelectorAll<HTMLElement>(".graph-legend,.atlas-metrics,.camera-tools,.camera-actions")]
      .filter(element => element.offsetWidth > 0).map(element => element.getBoundingClientRect());
    const priority = (n: PositionedGraphNode) => n.id === focus ? 4 : this.hits.has(n.id) ? 3 : n.kind === "folder" ? 2 : 1;
    const candidates = graph.nodes.filter(n => n.id === focus || this.hits.has(n.id) || n.kind === "folder" || this.anchors.has(n.id))
      .sort((a, b) => priority(b) - priority(a));
    const limit = building ? 5 : bounds.width < 620 ? 8 : 16;
    const visible = new Set<string>();
    for (const node of candidates) {
      if (visible.size >= limit) break;
      const point = points.get(node.id);
      if (!point?.visible) continue;
      const owner = node.kind === "chunk" ? node.path.split("/").at(-1)?.replace(/\.(?:md|markdown|txt)$/i, "") : "";
      const name = priority(node) === 1 ? graphFamilyKey(node.path)
        : owner && node.label !== owner ? `${owner} · ${node.label}` : node.label;
      let label = this.labelPool.get(node.id);
      if (!label || label.element.textContent !== name) {
        const element = label?.element ?? document.createElement("span");
        element.className = "atlas-label";
        element.dataset.kind = node.kind;
        element.textContent = name;
        if (!label) this.labels.append(element);
        label = { element, width: element.offsetWidth, height: element.offsetHeight };
        this.labelPool.set(node.id, label);
      }
      const { element, width, height } = label;
      const x = Math.max(6, Math.min(bounds.width - width - 6, point.x - width / 2));
      const y = Math.max(6, Math.min(bounds.height - height - 6, point.y - height - 10));
      const box = new DOMRect(x + bounds.x, y + bounds.y, width, height);
      if (occupied.some(r => box.left < r.right + 6 && box.right > r.left - 6 && box.top < r.bottom + 4 && box.bottom > r.top - 4)) continue;
      visible.add(node.id);
      occupied.push(box);
      element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      element.dataset.selected = String(node.id === focus);
      element.dataset.hit = String(this.hits.has(node.id));
    }
    for (const [id, label] of this.labelPool) label.element.style.visibility = visible.has(id) ? "visible" : "hidden";
  }

  private drawConnections(graph: PositionedGraph, points: Points, focus: string | null, animate: boolean): void {
    for (const animation of this.beamAnimations) animation.cancel();
    this.beamAnimations = [];
    this.layer.replaceChildren();
    const links = graph.links.filter(link => focus
      ? link.source === focus || link.target === focus
      : this.hits.has(link.source) || this.hits.has(link.target));
    this.layer.dataset.focus = focus ?? "";
    for (const [index, link] of links.slice(0, 24).entries()) {
      const create = (className: string) => {
        const line = document.createElementNS(SVG, "path");
        line.dataset.linkId = link.id;
        line.dataset.sourceNodeId = link.source;
        line.dataset.targetNodeId = link.target;
        line.setAttribute("pathLength", "100");
        line.classList.add(className);
        this.layer.append(line);
        return line;
      };
      create("evidence-connection");
      if (animate && points.get(link.source)?.visible && points.get(link.target)?.visible) {
        const beam = create("light-travel");
        const animation = beam.animate([
          { strokeDashoffset: "100", opacity: 0 },
          { opacity: .95, offset: .18 },
          { strokeDashoffset: "-100", opacity: 0 },
        ], { duration: 1300, delay: index * 35, easing: "ease-in-out", fill: "backwards" });
        this.beamAnimations.push(animation);
        animation.finished.finally(() => {
          beam.remove();
          this.beamAnimations = this.beamAnimations.filter(value => value !== animation);
        }).catch(() => {});
      }
    }
    for (const id of focus ? [focus] : this.hits) {
      const halo = document.createElementNS(SVG, "circle");
      halo.setAttribute("r", focus ? "13" : "9");
      halo.classList.add("arrival-halo");
      halo.dataset.nodeId = id;
      this.layer.append(halo);
    }
  }

  private positionConnections(points: Points): void {
    for (const line of this.layer.querySelectorAll<SVGPathElement>("path[data-source-node-id]")) {
      const from = points.get(line.dataset.sourceNodeId!), to = points.get(line.dataset.targetNodeId!);
      const path = from?.visible && to?.visible ? evidenceCurve(from, to, line.dataset.linkId ?? "") : null;
      if (path) line.setAttribute("d", path);
      line.style.visibility = path ? "visible" : "hidden";
    }
    for (const halo of this.layer.querySelectorAll<SVGCircleElement>("[data-node-id]")) {
      const point = points.get(halo.dataset.nodeId!);
      if (point) {
        halo.setAttribute("cx", String(point.x));
        halo.setAttribute("cy", String(point.y));
      }
      halo.style.visibility = point?.visible ? "visible" : "hidden";
    }
  }

  clear(): void {
    this.stop();
    this.graph = null;
    delete this.options.surface.dataset.view;
    this.selected = null;
    this.hits.clear();
    this.light.clear();
    this.layer.replaceChildren();
    this.labelPool.clear();
    this.labels.replaceChildren();
    this.metrics.textContent = "";
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.clear();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.options.canvas.removeEventListener("rag-camera-frame", this.refresh);
    this.light.canvas.remove();
    this.layer.remove();
    this.labels.remove();
    this.metrics.remove();
  }
}
