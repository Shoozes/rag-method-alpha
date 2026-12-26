import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { createForceGraph3D, createThreePlatform, NodeFlags } from "@ours/forcegraph-tsl";
import { planFlight, type FlightFrame } from "../presentation/atlasFlight.js";
import { AtlasLinks } from "../presentation/atlasLinks.js";
import { createNodeSpawnMotion } from "../presentation/nodeSpawnMotion.js";
import { atlasSpace, BUILD_MS, navigate, openingPose, revealOrder } from "../presentation/atlasSpace.js";
import { bindAtlasCamera, type CameraMove } from "../presentation/atlasControls.js";
import { planPerspectiveCameraFrame } from "@ours/forcegraph-tsl/camera";
import type { CameraPose, ForceGraph, RendererBackend } from "@ours/forcegraph-tsl";
import type { PositionedGraph, PositionedGraphNode } from "./layoutGraph.js";
import { graphColorNumber, graphFamilyColorNumber } from "./graphPalette.js";

export type RagRendererMode = "tsl" | "svg";
export type RagRendererBackend = "auto" | "webgl2";

interface RenderNodeData {
  readonly kind: PositionedGraphNode["kind"];
  readonly record_id: string | null;
  readonly source_id: string | null;
  readonly path: string;
}

export interface RagGraphRenderer {
  readonly mode: RagRendererMode;
  readonly links: AtlasLinks | null;
  readonly flight: FlightFrame | null;
  flyTrace(nodes: readonly string[], onStep: (frame: FlightFrame) => void): Promise<void> | null;
  readonly backend: "webgpu" | "webgl2" | "none";
  render(graph: PositionedGraph): void;
  refreshViewport(): void;
  setMotionEnabled(enabled:boolean):void;
  replaySpawn(): void;
  toggleOrbit(): void;
  centerSelection(): void;
  zoom(factor: number): void;
  stopMotion(restore?: boolean): void;
  fit(): void;
  setInteractionState(selectedNodeId: string | null, hitNodeIds: readonly string[]): void;
  diagnostics(): RagGraphRendererDiagnostics;
  clear(): void;
  dispose(): void;
}

export interface RagGraphRendererDiagnostics {
  readonly runtime: RagGraphRuntimeDiagnostics;
  readonly selected_node_id: string | null;
  readonly hit_node_ids: readonly string[];
  readonly hit_targets: readonly RagGraphHitTarget[];
  readonly node_targets: readonly RagGraphNodeTarget[];
  readonly viewport: RagGraphViewportDiagnostics;
}

export interface RagGraphRuntimeDiagnostics {
  readonly requested_backend: RagRendererBackend;
  readonly selected_backend: "webgpu" | "webgl2" | "none";
  readonly device_pixel_ratio: number;
  readonly graph_revision: number;
  readonly topology_revision: number;
  readonly camera_revision: number;
  readonly picking_revision: number;
  readonly picking_mode: "raycast" | "spatial" | "gpu-id" | "none";
}

export interface RagGraphHitTarget {
  readonly node_id: string;
  readonly x: number;
  readonly y: number;
}

export interface RagGraphNodeTarget extends RagGraphHitTarget {
  readonly visible: boolean;
  readonly arrival?: number;
}

export interface RagGraphViewportDiagnostics {
  readonly width: number;
  readonly height: number;
  readonly automatic_frame_count: number;
  readonly update_count: number;
  readonly frame_pending: boolean;
  readonly user_adjusted: boolean;
  readonly lifecycle: "waiting" | "ready" | "disposed";
}

export interface CreateRagGraphRendererOptions {
  readonly canvas: HTMLCanvasElement;
  readonly backend?: RagRendererBackend;
  readonly onNodeActivate: (nodeId: string) => void;
  readonly onTerminalFailure: (message: string) => void;
}

function nodeRadius(node: { readonly data?: RenderNodeData }): number {
  return node.data?.kind === "source" ? 3.8 : node.data?.kind === "folder" ? 6.5 : 1.9;
}

function nodeColor(node: { readonly data?: RenderNodeData }): number {
  if (node.data?.kind === "folder") return 0xffcf73;
  return node.data ? graphFamilyColorNumber(node.data.path) : graphColorNumber("chunk");
}

function frameVisibleGraph(
  graph: ForceGraph<RenderNodeData, { readonly kind: string }>,
  canvas: HTMLCanvasElement,
): CameraPose | null {
  const bounds = graph.getGraphBounds();
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!bounds || width <= 0 || height <= 0) return null;
  const nodeMargin = 18;
  const frame = planPerspectiveCameraFrame({
    min: { x: bounds.min.x - nodeMargin, y: bounds.min.y - nodeMargin, z: bounds.min.z - nodeMargin },
    max: { x: bounds.max.x + nodeMargin, y: bounds.max.y + nodeMargin, z: bounds.max.z + nodeMargin },
  }, {
    aspect: width / height,
    verticalFovDegrees: 50,
    padding: 1.1,
    minimumDistance: 24,
  });
  return frame;
}

export async function createTslRagGraphRenderer(options: CreateRagGraphRendererOptions): Promise<RagGraphRenderer> {
  let graph: ForceGraph<RenderNodeData, { readonly kind: string }> | null = await createForceGraph3D<RenderNodeData, { readonly kind: string }>({
    platform: createThreePlatform({ THREE, TSL }),
    host: { mode: "managed", canvas: options.canvas },
    renderer: {
      backend: (options.backend ?? "auto") as RendererBackend,
      frameLoop: "demand",
      linkWidthUnit: "pixel",
      pixelRatio: { minimum: 1, maximum: 2 },
      nodeSurface: {
        profile: "metallic",
        metalness: 0.6,
        roughness: 0.2,
        emissive: 0.45,
        selectionEffect: { enabled: true, bubbleScale: 2.1, intensity: 0.9, color: graphColorNumber("selected"), breathAmount: 0 },
      },
      cameraPose: { position: { x: 0, y: 0, z: 120 }, target: { x: 0, y: 0, z: 0 } },
    },
    layout: { backend: "local", autoStart: false, dimensions: 3, seed: 20260919 },
    nodes: { radius: nodeRadius, color: nodeColor },
    // The projected stage replaces the default straight strokes. Keep the graph topology intact.
    links: { opacity: 0 },
    // The Atlas owns camera input and transitions. The graph still owns picking.
    interaction: { hover: true, dragNodes: false, selection: "none", navigation: false },
    stateTheme: {
      selected: { color: graphColorNumber("selected"), colorMix: 0.98, scale: 1.42 },
      focused: { color: graphColorNumber("hit"), colorMix: 0.82, scale: 1.2 },
    },
  });

  const startup = graph.getStartupReport();

  const offLoss = graph.on("device-lost", (event) => {
    options.onTerminalFailure(event.api + " device lost: " + event.message);
  });
  const offError = graph.on("error", (event) => options.onTerminalFailure(event.error.message));
  let links: AtlasLinks | null = null;
  let selectedNodeId: string | null = null;
  let hitNodeIds = new Set<string>();
  let visibleNodeIds: readonly string[] = [];
  let hasGraphData = false;
  let framePending = false;
  let userAdjusted = false;
  let automaticFrameCount = 0;
  let viewportUpdateCount = 0;
  let lastViewport: Readonly<{ width: number; height: number }> | null = null;
  let scheduledViewportFrame = 0;
  let viewportLifecycle: RagGraphViewportDiagnostics["lifecycle"] = "waiting";
  let graphRevision = 0;
  let motionEnabled = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  let unitsPerPixel = 0;
  let compact = false;
  let cameraFrame = 0;
  let flight: FlightFrame | null = null;
  let finishFlight: ((restore: boolean) => void) | null = null;
  let motionStyleFrame = 0;
  const dirtyMotionIds = new Set<string>();
  let overview: CameraPose | null = null;
  let fitDistance = 1;
  let sequence: ReturnType<typeof revealOrder> = [];
  let building = false;
  const pending = new Set<string>();
  const arrivals = new Map<string, number>();
  const nodeMotion = createNodeSpawnMotion({
    reducedMotion:()=>!motionEnabled,
    refreshNodeStyles:(ids)=>{ for(const id of ids)dirtyMotionIds.add(id);if(!motionStyleFrame)motionStyleFrame=requestAnimationFrame(()=>{motionStyleFrame=0;if(graph){graph.refreshNodeStyles(dirtyMotionIds);graph.render();options.canvas.dataset.spawnActive=String(nodeMotion.activeCount);}dirtyMotionIds.clear();}); },
    onError:(error)=>options.onTerminalFailure(error instanceof Error?error.message:String(error)),
  });
  const styledRadius = (node: { readonly id: string | number; readonly data?: RenderNodeData }): number => {
    const pixels = node.data?.kind === "folder" ? (compact ? 4 : 5) : node.data?.kind === "source" ? (compact ? 1.7 : 2.5) : (compact ? 1 : 1.45);
    return Math.max(nodeRadius(node), unitsPerPixel * pixels) * nodeMotion.scale(String(node.id));
  };

  const viewport = (): Readonly<{ width: number; height: number }> | null => {
    const width = options.canvas.clientWidth;
    const height = options.canvas.clientHeight;
    return width > 0 && height > 0 ? { width, height } : null;
  };

  const projectedTargets = (nodeIds: Iterable<string>, updateLinks = false): readonly RagGraphNodeTarget[] => {
    const measured = viewport();
    if (!graph || !measured) return [];
    const pose = graph.getCameraPose();
    if (!pose) return [];
    const camera = new THREE.PerspectiveCamera(50, measured.width / measured.height, 0.1, 100_000);
    camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    if (updateLinks && links) {
      const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
      for (const path of links.paths) path.project(matrix, measured.width, measured.height, pending);
    }
    return [...nodeIds].flatMap((nodeId) => {
      const position = graph?.getNodePosition(nodeId);
      if (!position) return [];
      const projected = new THREE.Vector3(position.x, position.y, position.z).project(camera);
      const visible = !pending.has(nodeId) && projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1;
      return [{
        node_id: nodeId,
        ...(building && arrivals.has(nodeId) ? { arrival: arrivals.get(nodeId)! } : {}),
        x: ((projected.x + 1) / 2) * measured.width,
        y: ((1 - projected.y) / 2) * measured.height,
        visible,
      }];
    });
  };

  const hitTargets = (): readonly RagGraphHitTarget[] => {
    return projectedTargets(hitNodeIds).filter((target) => target.visible).map(({ node_id, x, y }) => ({ node_id, x, y }));
  };

  const viewportDiagnostics = (): RagGraphViewportDiagnostics => {
    const measured = viewport();
    return Object.freeze({
      width: measured?.width ?? 0,
      height: measured?.height ?? 0,
      automatic_frame_count: automaticFrameCount,
      update_count: viewportUpdateCount,
      frame_pending: framePending,
      user_adjusted: userAdjusted,
      lifecycle: viewportLifecycle,
    });
  };

  const runtimeDiagnostics = (): RagGraphRuntimeDiagnostics => {
    const diagnostics = graph?.getDiagnostics();
    return Object.freeze({
      requested_backend: options.backend ?? "auto",
      selected_backend: diagnostics?.backend ?? "none",
      device_pixel_ratio: window.devicePixelRatio,
      graph_revision: graphRevision,
      topology_revision: diagnostics?.topologySyncRevision ?? 0,
      camera_revision: diagnostics?.cameraRevision ?? 0,
      picking_revision: diagnostics?.pickingRevision ?? 0,
      picking_mode: diagnostics?.pickingMode ?? "none",
    });
  };

  const publishDiagnostics = (): void => {
    const nodeTargets = projectedTargets(visibleNodeIds, true);
    options.canvas.dataset.selectedNodeId = selectedNodeId ?? "";
    options.canvas.dataset.hitNodeIds = JSON.stringify([...hitNodeIds]);
    options.canvas.dataset.hitTargets = JSON.stringify(nodeTargets.filter(p => p.visible && hitNodeIds.has(p.node_id))
      .map(({ node_id, x, y }) => ({ node_id, x, y })));
    options.canvas.dataset.nodeTargets = JSON.stringify(nodeTargets);
    options.canvas.dataset.viewport = JSON.stringify(viewportDiagnostics());
    options.canvas.dispatchEvent(new Event("rag-camera-frame"));
    options.canvas.dataset.rendererDiagnostics = JSON.stringify(runtimeDiagnostics());
  };

  const updateViewport = (): void => {
    if (scheduledViewportFrame) cancelAnimationFrame(scheduledViewportFrame);
    scheduledViewportFrame = 0;
    if (!graph) return;
    const measured = viewport();
    if (!measured) {
      viewportLifecycle = "waiting";
      publishDiagnostics();
      return;
    }
    const sizeChanged = !lastViewport || measured.width !== lastViewport.width || measured.height !== lastViewport.height;
    const needsFrame = hasGraphData && (framePending || (sizeChanged && !userAdjusted));
    if (needsFrame) {
      overview = frameVisibleGraph(graph, options.canvas);
      if (overview) {
        if (!flight) graph.setCameraPose(overview);
        automaticFrameCount += 1;
        fitDistance = Math.abs(overview.position.z - overview.target.z);
      }
      framePending = false;
    }
    lastViewport = measured;
    if (overview && (sizeChanged || needsFrame)) {
      compact = measured.width < 620;
      unitsPerPixel = 2 * fitDistance * Math.tan(25 * Math.PI / 180) / measured.height;
      // Keep overview nodes legible on narrow viewports. Manual zoom still changes their size.
      graph.setNodeStyle({ radius: styledRadius, color: nodeColor });
    }
    viewportUpdateCount += 1;
    viewportLifecycle = "ready";
    graph.render();
    publishDiagnostics();
  };

  const scheduleViewportUpdate = (): void => {
    if (!graph || scheduledViewportFrame) return;
    scheduledViewportFrame = requestAnimationFrame(updateViewport);
  };

  const stopCamera = (restore = true): void => {
    if (cameraFrame) cancelAnimationFrame(cameraFrame);
    cameraFrame = 0;
    flight = null;
    const finish = finishFlight;
    finishFlight = null;
    finish?.(restore);
    delete options.canvas.dataset.orbiting;
    options.canvas.dataset.hoverNode = "";
  };

  const endBuild = (restore: boolean): void => {
    if (!building || !graph) return;
    building = false;
    graph.setNodeFlagsMany(visibleNodeIds, 0, NodeFlags.Hidden);
    pending.clear();
    arrivals.clear();
    if (restore && overview) graph.setCameraPose(overview);
    delete options.canvas.dataset.buildActive;
    options.canvas.dataset.revealed = String(visibleNodeIds.length);
  };

  const stopMotion = (restore = true): void => {
    stopCamera(restore);
    endBuild(restore);
    if (nodeMotion.activeCount) nodeMotion.cancelAll(true);
    options.canvas.dataset.spawnActive = "0";
    if (graph && hasGraphData) {
      graph.render();
      publishDiagnostics();
    }
  };

  function moveCamera({ yaw = 0, pitch = 0, panX = 0, panY = 0, zoom = 1 }: CameraMove): void {
    const pose = graph?.getCameraPose();
    const size = viewport();
    if (!graph || !pose || !size || !hasGraphData) return;
    options.canvas.dispatchEvent(new Event("rag-camera-input"));
    if (cameraFrame || building || nodeMotion.activeCount) stopMotion(false);
    options.canvas.dataset.hoverNode = "";
    userAdjusted = true;
    const distance = Math.hypot(pose.position.x - pose.target.x, pose.position.y - pose.target.y, pose.position.z - pose.target.z);
    const unit = 2 * distance * Math.tan(25 * Math.PI / 180) / size.height;
    const scale = Math.min(fitDistance * 4, Math.max(fitDistance * .035, distance * zoom)) / distance;
    graph.setCameraPose(navigate(pose, yaw, pitch, scale, panX * unit, panY * unit));
    graph.render();
    publishDiagnostics();
  }

  const fit = (): void => {
    if (!graph || !hasGraphData) return;
    stopMotion();
    userAdjusted = false;
    framePending = true;
    updateViewport();
  };

  const controls = bindAtlasCamera(options.canvas, moveCamera, () => {
    options.canvas.dispatchEvent(new Event("rag-camera-input"));
    fit();
  });
  const offHover = graph.on("node-hover", ({ nodeId }) => {
    if (flight) return;
    options.canvas.dataset.hoverNode = nodeId === undefined || options.canvas.dataset.dragging ? "" : String(nodeId);
    options.canvas.dispatchEvent(new Event("rag-camera-frame"));
  });
  const offClick = graph.on("node-click", event => {
    if (!controls.dragged() && !pending.has(String(event.nodeId))) options.onNodeActivate(String(event.nodeId));
  });

  function replaySpawn(): void {
    if (!motionEnabled || !graph || !visibleNodeIds.length || !viewport()) return;
    fit();
    if (!overview) return;
    building = true;
    options.canvas.dataset.buildActive = "true";
    for (const entry of sequence) pending.add(entry.id);
    graph.setNodeFlagsMany(pending, NodeFlags.Hidden);
    options.canvas.dataset.revealed = "0";
    let next = 0;
    let started: number | undefined;
    const tick = (time: number) => {
      cameraFrame = 0;
      if (!graph || !overview || !building) return;
      started ??= time;
      const elapsed = time - started;
      const batch: string[] = [];
      while (next < sequence.length && sequence[next]!.delay <= elapsed) {
        const id = sequence[next++]!.id;
        pending.delete(id);
        arrivals.set(id, time);
        batch.push(id);
      }
      if (batch.length) {
        graph.setNodeFlagsMany(batch, 0, NodeFlags.Hidden);
        for (const id of batch) nodeMotion.animate(id, { from: .04, durationMs: 640, overshoot: 1.6 });
        options.canvas.dataset.revealed = String(next);
      }
      graph.setCameraPose(openingPose(overview, elapsed / BUILD_MS));
      if (elapsed < BUILD_MS) cameraFrame = requestAnimationFrame(tick);
      else endBuild(true);
      graph.render();
      publishDiagnostics();
      if (elapsed >= BUILD_MS) options.canvas.dispatchEvent(new Event("rag-build-complete"));
    };
    tick(performance.now());
  }

  function flyTrace(nodes: readonly string[], onStep: (frame: FlightFrame) => void): Promise<void> | null {
    const start = graph?.getCameraPose();
    if (!motionEnabled || !graph || !links || !start || !overview || !viewport()) return null;
    const plan = planFlight(links, nodes, fitDistance);
    if (!plan) return null;
    stopMotion();
    const home = () => !userAdjusted && overview ? overview : start;
    const began = performance.now();
    return new Promise<void>((resolve) => {
      const finish = (restore: boolean) => {
        if (restore) graph?.setCameraPose(home());
        else userAdjusted = true;
        resolve();
      };
      finishFlight = finish;
      const advance = (time: number) => {
        if (!graph || finishFlight !== finish) return;
        cameraFrame = 0;
        const elapsed = Math.max(0, time - began);
        if (elapsed >= plan.duration) {
          stopMotion();
          return;
        }
        const prior = flight;
        flight = plan.sample(elapsed, home(), fitDistance);
        graph.setCameraPose(flight.pose);
        const moved = flight.index !== prior?.index;
        if (moved) onStep(flight);
        if (!graph || !flight || finishFlight !== finish) return;
        if (flight.phase === "visit" && (moved || prior?.phase !== "visit")) {
          nodeMotion.pulse(nodes[flight.index]!, { peak: 1.7, durationMs: 560 });
        }
        graph.render();
        publishDiagnostics();
        if (finishFlight === finish) cameraFrame = requestAnimationFrame(tick);
      };
      const tick = (time: number) => {
        try { advance(time); }
        catch (error) {
          stopCamera(false);
          options.onTerminalFailure(error instanceof Error ? error.message : String(error));
        }
      };
      tick(began);
    });
  }

  function centerSelection(): void {
    if (!graph || !selectedNodeId) return;
    const point = graph.getNodePosition(selectedNodeId);
    const pose = graph.getCameraPose();
    if (!point || !pose) return;
    stopMotion(false);
    userAdjusted = true;
    const { position, target } = pose;
    const distance = Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z);
    const scale = Math.min(1, fitDistance * .42 / distance);
    const start = performance.now();
    const tick = (time: number) => {
      cameraFrame = 0;
      if (!graph) return;
      const t = motionEnabled ? Math.min(1, Math.max(0, (time - start) / 600)) : 1;
      const progress = t * t * (3 - 2 * t);
      const shift = {
        x: (point.x - target.x) * progress,
        y: (point.y - target.y) * progress,
        z: (point.z - target.z) * progress,
      };
      const zoomed = navigate(pose, 0, 0, 1 + (scale - 1) * progress);
      graph.setCameraPose({
        target: { x: target.x + shift.x, y: target.y + shift.y, z: target.z + shift.z },
        position: { x: zoomed.position.x + shift.x, y: zoomed.position.y + shift.y, z: zoomed.position.z + shift.z },
      });
      graph.render();
      publishDiagnostics();
      if (t < 1) cameraFrame = requestAnimationFrame(tick);
    };
    tick(start);
  }

  function toggleOrbit(): void {
    options.canvas.dispatchEvent(new Event("rag-camera-input"));
    const wasOrbiting = options.canvas.dataset.orbiting === "true";
    stopMotion(false);
    if (wasOrbiting || !graph || !hasGraphData || !motionEnabled) return;
    userAdjusted = true;
    options.canvas.dataset.orbiting = "true";
    let last = performance.now();
    const tick = (time: number) => {
      const pose = graph?.getCameraPose();
      if (!pose || !graph) return;
      graph.setCameraPose(navigate(pose, Math.min(70, time - last) * .00019, 0));
      last = time;
      graph.render();
      publishDiagnostics();
      cameraFrame = requestAnimationFrame(tick);
    };
    cameraFrame = requestAnimationFrame(tick);
  }

  const resizeObserver = new ResizeObserver(scheduleViewportUpdate);
  resizeObserver.observe(options.canvas);

  const applyInteractionState = (): void => {
    if (!graph) return;
    const view = graph.getGraphView();
    graph.setNodeFlagsMany(hitNodeIds, 0, NodeFlags.Focused);
    hitNodeIds = new Set([...hitNodeIds].filter((nodeId) => view.hasNode(nodeId)));
    graph.setNodeFlagsMany(hitNodeIds, NodeFlags.Focused);
    if (selectedNodeId && view.hasNode(selectedNodeId)) graph.setSelection([selectedNodeId]);
    else graph.clearSelection();
    options.canvas.dataset.linkFlow = "false";
  };

  return {
    mode: "tsl",
    backend: startup.renderer.selected,
    get links() { return links; },
    get flight() { return flight; },
    flyTrace,
    render(positioned: PositionedGraph): void {
      if (!graph) return;
      graphRevision += 1;
      stopCamera();
      endBuild(false);
      nodeMotion.cancelAll(false);
      dirtyMotionIds.clear();
      options.canvas.dataset.hoverNode = "";
      options.canvas.dataset.spawnActive = "0";
      sequence = revealOrder(positioned);
      const measured = viewport();
      const viewportAspect = measured ? measured.width / measured.height : 1;
      const points = atlasSpace(positioned, viewportAspect);
      links = new AtlasLinks(positioned, points);
      graph.setData({
        nodes: positioned.nodes.map((node) => ({
          id: node.id,
          data: { kind: node.kind, record_id: node.record_id, source_id: node.source_id, path: node.path },
          initialPosition: points.get(node.id)!,
          fixed: points.get(node.id)!,
        })),
        links: positioned.links.map((link) => ({ id: link.id, source: link.source, target: link.target, data: { kind: link.kind } })),
      });
      visibleNodeIds = positioned.nodes.map((node) => node.id);
      options.canvas.dataset.motionEnabled=String(motionEnabled);
      hasGraphData = true;
      framePending = !userAdjusted;
      applyInteractionState();
      options.canvas.dataset.revealed = String(visibleNodeIds.length);
      if (measured) updateViewport();
      else {
        viewportLifecycle = "waiting";
        publishDiagnostics();
      }
    },
    setMotionEnabled(enabled: boolean): void {
      if (motionEnabled && !enabled) stopMotion();
      motionEnabled = enabled;
      options.canvas.dataset.motionEnabled = String(enabled);
    },
    replaySpawn,
    toggleOrbit,
    centerSelection,
    zoom: factor => moveCamera({ zoom: factor }),
    stopMotion,
    refreshViewport: scheduleViewportUpdate,
    fit,
    setInteractionState(nextSelectedNodeId: string | null, nextHitNodeIds: readonly string[]): void {
      if (graph) graph.setNodeFlagsMany(hitNodeIds, 0, NodeFlags.Focused);
      const previousSelection = selectedNodeId;
      selectedNodeId = nextSelectedNodeId;
      hitNodeIds = new Set(nextHitNodeIds);
      applyInteractionState();
      if (motionEnabled && !flight && selectedNodeId && selectedNodeId !== previousSelection) {
        nodeMotion.pulse(selectedNodeId, { peak: 1.7, durationMs: 700 });
      }
      // Selection can open the inspector before ResizeObserver runs. Reframe
      // against the new width before exposing any click or overlay positions.
      updateViewport();
    },
    diagnostics(): RagGraphRendererDiagnostics {
      return Object.freeze({
        runtime: runtimeDiagnostics(),
        selected_node_id: selectedNodeId,
        hit_node_ids: Object.freeze([...hitNodeIds]),
        hit_targets: Object.freeze(hitTargets()),
        node_targets: Object.freeze([...projectedTargets(visibleNodeIds)]),
        viewport: viewportDiagnostics(),
      });
    },
    clear(): void {
      stopCamera();
      endBuild(false);
      overview = null;
      links = null;
      sequence = [];
      nodeMotion.cancelAll(false);
      dirtyMotionIds.clear();
      graphRevision += 1;
      selectedNodeId = null;
      hitNodeIds.clear();
      visibleNodeIds = [];
      hasGraphData = false;
      framePending = false;
      userAdjusted = false;
      if (graph) {
        graph.clear();
        graph.render();
      }
      publishDiagnostics();
    },
    dispose(): void {
      if (!graph) return;
      stopCamera();
      endBuild(false);
      nodeMotion.dispose();
      if (motionStyleFrame) cancelAnimationFrame(motionStyleFrame);
      motionStyleFrame = 0;
      dirtyMotionIds.clear();
      resizeObserver.disconnect();
      if (scheduledViewportFrame) cancelAnimationFrame(scheduledViewportFrame);
      scheduledViewportFrame = 0;
      controls.dispose();
      offHover();
      offClick();
      offLoss();
      offError();
      graph.dispose();
      graph = null;
      links = null;
      selectedNodeId = null;
      hitNodeIds.clear();
      visibleNodeIds = [];
      hasGraphData = false;
      framePending = false;
      viewportLifecycle = "disposed";
      publishDiagnostics();
    },
  };
}
