import test from "node:test";
import assert from "node:assert/strict";
import { Matrix4, PerspectiveCamera, Vector3 } from "three";
import { sampleLink } from "@ours/forcegraph-tsl/stage";
import { AtlasLink, AtlasLinks } from "../../src/presentation/atlasLinks.js";
import type { PositionedGraph } from "../../src/application/layoutGraph.js";

const edge = { id: "a-b", source: "a", target: "b", kind: "reference" } as const;
const a = { x: -30, y: 14, z: -25 }, b = { x: 38, y: -20, z: 13 };
const camera = new PerspectiveCamera(50, 2, .1, 100_000);
function view(x: number) {
  camera.position.set(x, 12, 110);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < .001, a + " != " + b);

test("the same 3D samples drive projected curves and particles after an orbit", () => {
  const path = new AtlasLink(edge, 0, "#ffffff", a, b, false);
  const lift = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * .21;
  for (const x of [-60, 0, 60]) {
    path.project(view(x), 1200, 600, new Set());
    assert.ok(path.visible && path.length > 10);
    const stroke = path.path().slice(1).split("L").map(pair => pair.split(" ").map(Number));
    for (const t of [0, .25, .5, .75, 1]) {
      const p = new Vector3().copy(sampleLink(a, b, t, -.22, lift)).project(camera);
      near(path.at(t, 0), (p.x + 1) * 600);
      near(path.at(t, 1), (1 - p.y) * 300);
      near(path.at(t, 0), stroke[t * (stroke.length - 1)]![0]!);
      near(path.at(t, 1), stroke[t * (stroke.length - 1)]![1]!);
    }
  }
});

test("links wait for both endpoints and never bridge across the camera", () => {
  const path = new AtlasLink(edge, 0, "#ffffff", a, b, false);
  const matrix = view(0);
  for (const hidden of ["a", "b"]) {
    path.project(matrix, 1200, 600, new Set([hidden]));
    assert.equal(path.visible, false);
  }
  path.project(matrix, 1200, 600, new Set());
  assert.ok(path.visible);
  const crossing = new AtlasLink(edge, 1, "#ffffff", a, { ...b, z: 170 }, false);
  crossing.project(matrix, 1200, 600, new Set());
  assert.equal(crossing.visible, false);
});

test("one path per real edge preserves IDs, self references and direction without mutating the graph", () => {
  const graph: PositionedGraph = {
    view: "evidence", total_nodes: 2, total_links: 3, clipped: false, omitted_nodes: 0, omitted_links: 0,
    layout_steps: 0, layout_ms: 0, request_generation: 1,
    nodes: ["a", "b"].map(id => ({ id, label: id, path: id, kind: "chunk", source_id: id, record_id: id, x: 0, y: 0 })),
    links: [edge, { ...edge, id: "b-a", source: "b", target: "a" }, { ...edge, id: "a-a", target: "a" }],
  };
  const before = JSON.stringify(graph);
  const links = new AtlasLinks(graph, new Map([["a", a], ["b", b]]));
  assert.deepEqual([...links.byId.keys()], graph.links.map(link => link.id));
  for (const path of links.paths) {
    path.project(view(30), 1200, 600, new Set());
    assert.ok(path.visible && path.length > 5);
    assert.equal(graph.links[path.index], path.edge);
  }
  const [out, back, loop] = links.paths;
  near(out!.at(0, 0), back!.at(1, 0));
  near(loop!.at(0, 0), loop!.at(1, 0));
  assert.ok(Math.abs(out!.at(.5, 1) - back!.at(.5, 1)) > 1);
  assert.ok(Math.abs(loop!.at(0, 1) - loop!.at(.5, 1)) > 1);
  assert.equal(JSON.stringify(graph), before);
});
