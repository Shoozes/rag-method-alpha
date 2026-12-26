import test from "node:test";
import assert from "node:assert/strict";
import { atlasSpace, BUILD_MS, navigate, openingPose, revealOrder } from "../../src/presentation/atlasSpace.js";
import type { PositionedGraph, PositionedGraphNode } from "../../src/application/layoutGraph.js";

const node = (id: string, kind: PositionedGraphNode["kind"], x: number, y: number, path: string, source: string | null = null) =>
  ({ id, kind, label: id, path, source_id: source, record_id: kind === "chunk" ? id : null, x, y });
const graph: PositionedGraph = {
  view: "folders", total_nodes: 7, total_links: 5, clipped: false, omitted_nodes: 0, omitted_links: 0,
  layout_steps: 0, layout_ms: 0, request_generation: 1,
  nodes: [
    node("root", "folder", 0, 0, ""), node("folder", "folder", 20, 30, "articles"),
    ...["a", "b", "c", "d"].map((id, i) => node(id, "source", -60 + i * 30, 80, "articles/" + id, id)),
    node("excerpt", "chunk", -20, -60, "articles/a", "a"),
  ],
  links: ["a", "b", "c", "d", "folder"].map(id => ({
    id: "link-" + id, kind: "contains", source: id === "folder" ? "root" : "folder", target: id,
  })),
};

test("the 3D presentation preserves the projected graph and puts documents at distinct depths", () => {
  const before = JSON.stringify(graph);
  const points = atlasSpace(graph, 2);
  assert.equal(points.size, graph.nodes.length);
  assert.ok(new Set([...points.values()].map(p => p.z)).size > 3);
  assert.equal(points.get("folder")!.x, ["a", "b", "c", "d"].reduce((sum, id) => sum + points.get(id)!.x, 0) / 4);
  assert.deepEqual(points, atlasSpace({ ...graph, nodes: [...graph.nodes].reverse() }, 2));
  assert.equal(JSON.stringify(graph), before);
});

test("the opening reveals every ID once, with parents before notes and notes before their excerpts", () => {
  const order = revealOrder(graph);
  assert.deepEqual(order, revealOrder({ ...graph, nodes: [...graph.nodes].reverse() }));
  const delays = new Map(order.map(item => [item.id, item.delay]));
  assert.equal(delays.size, graph.nodes.length);
  assert.equal(delays.get("root"), 0);
  for (const link of graph.links) assert.ok(delays.get(link.source)! < delays.get(link.target)!);
  assert.ok(delays.get("a")! < delays.get("excerpt")!);
  assert.ok(order.at(-1)!.delay + 640 < BUILD_MS);
});

test("camera moves preserve the orbit target, clamp pitch and settle exactly on the fitted overview", () => {
  const home = { position: { x: 5, y: 0, z: 110 }, target: { x: 5, y: 0, z: 10 } };
  const side = navigate(home, Math.PI / 2, 0, .5);
  assert.deepEqual(side.target, home.target);
  assert.equal(side.position.x, 55);
  assert.ok(Math.abs(side.position.z - 10) < 1e-10);
  const moved = navigate(home, 0, 0, 1, -10, 2);
  assert.deepEqual(moved.target, { x: -5, y: 2, z: 10 });
  assert.deepEqual(moved.position, { x: -5, y: 2, z: 110 });
  assert.ok(navigate(home, 0, 20).position.z > 10);
  assert.ok(openingPose(home, 0).position.x < 0);
  assert.deepEqual(openingPose(home, 1), home);
  assert.deepEqual(openingPose(home, 1.5), home);
});
