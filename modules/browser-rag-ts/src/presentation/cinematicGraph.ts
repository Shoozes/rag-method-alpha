import type { PositionedGraph, PositionedGraphNode } from "../application/layoutGraph.js";
import { graphFamilyKey } from "../application/graphPalette.js";
import { AtlasLight, type ProjectedPoint } from "./atlasLight.js";
import { type AtlasLink, AtlasLinks } from "./atlasLinks.js";
import { AtlasParticles } from "./atlasParticles.js";
import type { FlightFrame } from "./atlasFlight.js";

const SVG = "http://www.w3.org/2000/svg";
type Points = ReadonlyMap<string, ProjectedPoint>;
type Label = { element: HTMLSpanElement; width: number; height: number };

export interface CinematicGraphOptions {
  surface: HTMLElement;
  svg: SVGSVGElement;
  canvas: HTMLCanvasElement;
  motionEnabled: () => boolean;
  particlesEnabled: () => boolean;
  links: () => AtlasLinks | null;
  flight: () => FlightFrame | null;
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
  private flatLinks: AtlasLinks | null = null;
  private generation = 0;
  private readonly light = new AtlasLight();
  private readonly particles = new AtlasParticles();
  private highlighted: AtlasLink[] = [];
  private paused = false;
  private inView = true;
  private readonly visibility = new IntersectionObserver(([entry]) => {
    this.inView = entry?.isIntersecting === true;
    if (!this.inView) this.particles.clear();
    else this.schedule();
  });
  private readonly layer = document.createElementNS(SVG, "svg");
  private readonly labels = document.createElement("div");
  private readonly metrics = document.createElement("div");
  private readonly labelPool = new Map<string, Label>();
  private caption = "";
  private readonly refresh = () => {
    if (!this.options.flight()) { this.schedule(); return; }
    // A tracking shot needs the same projection for the nodes and the leading light.
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
  };
  private readonly resizeObserver = new ResizeObserver(() => {
    this.flatLinks = null;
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
    options.surface.append(this.light.canvas, this.layer, this.particles.canvas, this.labels, this.metrics);
    this.resizeObserver.observe(options.surface);
    this.visibility.observe(options.surface);
    options.canvas.addEventListener("rag-camera-frame", this.refresh);
  }

  setGraph(graph: PositionedGraph): void {
    this.particles.clear();
    this.highlighted = [];
    this.flatLinks = null;
    this.graph = graph;
    this.paused = false;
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
    if (selected && this.selected !== selected) this.paused = false;
    this.selected = selected;
    this.hits = new Set(hits);
    this.schedule();
  }

  stop(): void {
    this.generation++;
    this.paused = true;
    this.particles.clear();
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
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
    const flight = this.options.flight();
    const hover = !flight && !building && !canvas.dataset.dragging && surface.dataset.renderer === "tsl" && canvas.dataset.hoverNode;
    const returning = flight?.phase === "return";
    const focus = returning ? null : hover || this.selected;
    const mode = surface.dataset.renderer === "svg" ? "2D view · " : "";
    const caption = building ? `Populating atlas · ${canvas.dataset.revealed} of ${this.graph.nodes.length} nodes` : mode + this.caption;
    if (this.metrics.textContent !== caption) this.metrics.textContent = caption;
    const flat = surface.dataset.renderer === "svg";
    if (flat && !this.flatLinks && points.size === this.graph.nodes.length) {
      const plane = new Map([...points].map(([id, p]) => [id, { x: p.x, y: p.y, z: 0 }]));
      this.flatLinks = new AtlasLinks(this.graph, plane, true);
    }
    const links = flat ? this.flatLinks : this.options.links();
    if (!links || links.graph !== this.graph) return;
    if (flat) this.light.clear();
    else this.light.draw(this.graph, points, width, height, focus, this.hits, links);
    const routeFrame = returning ? null : flight;
    this.drawLabels(this.graph, points, bounds, focus, building, routeFrame);
    this.layer.setAttribute("viewBox", `0 0 ${width} ${height}`);
    if (building || hover) this.paused = false;
    const animate = !this.paused && this.options.motionEnabled() && this.options.particlesEnabled();
    const tracing = surface.dataset.traceActive === "true";
    const token = JSON.stringify([focus, [...this.hits], animate, building, tracing, mode, flight?.index, flight?.phase]);
    const changed = token !== this.flowToken;
    if (changed) {
      this.flowToken = token;
      this.drawConnections(this.graph, focus, routeFrame);
    }
    this.positionConnections(points, links, routeFrame);
    if (animate && this.inView && !(flat && surface.dataset.buildActive)) {
      this.particles.sync(links, points, width, height, building, this.highlighted, changed, tracing, flight);
    } else this.particles.clear();
  }

  private drawLabels(graph: PositionedGraph, points: Points, bounds: DOMRect, focus: string | null, building: boolean, flight: FlightFrame | null): void {
    const occupied = [...this.options.surface.querySelectorAll<HTMLElement>(".graph-legend,.atlas-metrics,.camera-tools,.camera-actions,.flight-caption")]
      .filter(element => element.offsetWidth > 0).map(element => element.getBoundingClientRect());
    // Reserve a corridor along the active curve. Labels should never mask the lead light.
    const path = flight?.guide?.path;
    if (path?.visible) {
      for (let i = 0; i < path.xy.length; i += 2) {
        occupied.push(new DOMRect(bounds.x + path.xy[i]! - 10, bounds.y + path.xy[i + 1]! - 10, 20, 20));
      }
    }
    const priority = (n: PositionedGraphNode) => n.id === focus ? 4 : this.hits.has(n.id) ? 3 : n.kind === "folder" ? 2 : 1;
    const route = flight && new Set(flight.route.flatMap(p => [p.edge.source, p.edge.target]));
    const candidates = graph.nodes.filter(n => n.id === focus || (route ? route.has(n.id)
      : this.hits.has(n.id) || n.kind === "folder" || this.anchors.has(n.id)))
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
      const gap = flight ? 22 : 10;
      const slots = [point.y - height - gap];
      if (flight) slots.push(point.y + gap);
      const box = slots.map(y => new DOMRect(x + bounds.x,
        bounds.y + Math.max(6, Math.min(bounds.height - height - 6, y)), width, height))
        .find(b => !occupied.some(r => b.left < r.right + 6 && b.right > r.left - 6 && b.top < r.bottom + 4 && b.bottom > r.top - 4));
      if (!box) continue;
      const y = box.y - bounds.y;
      visible.add(node.id);
      occupied.push(box);
      element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      element.dataset.selected = String(node.id === focus);
      element.dataset.hit = String(this.hits.has(node.id));
    }
    for (const [id, label] of this.labelPool) label.element.style.visibility = visible.has(id) ? "visible" : "hidden";
  }

  private drawConnections(graph: PositionedGraph, focus: string | null, flight: FlightFrame | null): void {
    this.layer.replaceChildren();
    const links = flight ? flight.route.map(p => p.edge) : graph.links.filter(link => focus
      ? link.source === focus || link.target === focus
      : this.hits.has(link.source) || this.hits.has(link.target));
    // A long cross-document citation would otherwise be buried under short containment links.
    links.sort((a, b) => Number(b.kind === "reference") - Number(a.kind === "reference"));
    this.layer.dataset.focus = focus ?? "";
    for (const link of links.slice(0, 24)) {
      const line = document.createElementNS(SVG, "path");
      line.dataset.linkId = link.id;
      line.dataset.sourceNodeId = link.source;
      line.dataset.targetNodeId = link.target;
      line.classList.add("evidence-connection");
      this.layer.append(line);
    }
    for (const id of focus ? [focus] : this.hits) {
      const halo = document.createElementNS(SVG, "circle");
      halo.setAttribute("r", focus ? "13" : "9");
      halo.classList.add("arrival-halo");
      halo.dataset.nodeId = id;
      this.layer.append(halo);
    }
  }

  updateEffects(): void {
    this.flowToken = "";
    this.paused = false;
    if (!this.options.particlesEnabled()) this.particles.clear();
    this.schedule();
  }

  private positionConnections(points: Points, links: AtlasLinks, flight: FlightFrame | null): void {
    this.highlighted = [];
    for (const line of this.layer.querySelectorAll<SVGPathElement>("path[data-source-node-id]")) {
      const from = points.get(line.dataset.sourceNodeId!), to = points.get(line.dataset.targetNodeId!);
      const arc = links.byId.get(line.dataset.linkId!);
      if (arc?.visible && (flight || (from?.visible && to?.visible))) {
        line.classList.toggle("tracked-link", flight?.guide?.path === arc);
        this.highlighted.push(arc);
        line.setAttribute("d", arc.path());
        line.style.visibility = "visible";
      } else line.style.visibility = "hidden";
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
    this.graph = this.flatLinks = null;
    delete this.options.surface.dataset.view;
    this.selected = null;
    this.hits.clear();
    this.light.clear();
    this.highlighted = [];
    this.layer.replaceChildren();
    this.labelPool.clear();
    this.labels.replaceChildren();
    this.metrics.textContent = "";
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.visibility.disconnect();
    this.clear();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.options.canvas.removeEventListener("rag-camera-frame", this.refresh);
    this.light.canvas.remove();
    this.particles.canvas.remove();
    this.layer.remove();
    this.labels.remove();
    this.metrics.remove();
  }
}
