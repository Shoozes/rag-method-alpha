import test from "node:test";
import assert from "node:assert/strict";
import { AtlasLinks } from "../../src/presentation/atlasLinks.js";
import { planFlight, type FlightFrame } from "../../src/presentation/atlasFlight.js";
import type { PositionedGraph } from "../../src/application/layoutGraph.js";

const home = { target: { x: 8, y: 2, z: -5 }, position: { x: -88, y: 38, z: 310 } };
const fit = 460;

function atlas(edges: string[], view: PositionedGraph["view"] = "folders") {
  const ids = ["hub", "left", "right", "other", "leaf", "solo"];
  const nodes = ids.map((id, i) => ({
    id, path: id, kind: id === "hub" || id === "other" ? "folder" as const : "source" as const,
    label: id, x: i * 50, y: (i % 3) * 90, record_id: null, source_id: id,
  }));
  const links = edges.map(id => {
    const [source, target, reference] = id.split(" ");
    return { source: source!, target: target!, id, kind: reference ? "reference" as const : "contains" as const };
  });
  const graph: PositionedGraph = {
    view, nodes, links, total_nodes: nodes.length, total_links: links.length,
    clipped: false, omitted_nodes: 0, omitted_links: 0, layout_ms: 0, layout_steps: 0, request_generation: 3,
  };
  return new AtlasLinks(graph, new Map(nodes.map((n, i) => [n.id, { x: n.x, y: n.y, z: i * 12 }])));
}

function frames(links: AtlasLinks, ids: string[]): FlightFrame[] {
  const plan = planFlight(links, ids, fit)!;
  const result: FlightFrame[] = [];
  for (let t = 0; t <= plan.duration; t += 10) result.push(plan.sample(t, home, fit));
  result.push(plan.sample(plan.duration, home, fit));
  return result;
}

test("rank order follows real shared-folder curves in both directions and restores the starting camera", () => {
  const links = atlas(["hub left", "hub right", "hub hub"]);
  const before = JSON.stringify(links.graph);
  const tour = frames(links, ["left", "right"]);
  const order = new Set(tour.flatMap(f => f.guide ? [f.index + ":" + f.guide.path.edge.id + ":" + f.guide.reverse] : []));
  assert.deepEqual([...order], ["0:hub left:false", "1:hub left:true", "1:hub right:false"]);
  for (const [index, id] of ["left", "right"].entries()) {
    assert.deepEqual(tour.find(f => f.phase === "visit" && f.index === index)?.pose.target, links.points.get(id));
  }
  assert.deepEqual(tour[0]!.pose, home);
  assert.deepEqual(tour.at(-1)!.pose, home);
  assert.equal(before, JSON.stringify(links.graph));
});

test("the camera follows the particle on its curved world path without jumping between legs", () => {
  const links = atlas(["hub left", "hub right", "right left ref", "left other ref", "other right ref"], "evidence");
  const tour = frames(links, ["left", "right"]);
  let tracked = 0;
  for (const [i, f] of tour.entries()) {
    const p = f.pose.target;
    const prev = tour[Math.max(0, i - 1)]!.pose.target;
    assert.ok(Math.hypot(prev.x - p.x, prev.y - p.y, prev.z - p.z) < 12);
    if (f.index !== 1 || !f.guide) continue;
    const { path, reverse, progress } = f.guide;
    assert.equal(path.edge.id, "right left ref");
    assert.ok(reverse);
    const lead = path.worldAt(1 - progress);
    assert.ok(Math.hypot(p.x - lead.x, p.y - lead.y, p.z - lead.z) < fit * .075);
    tracked++;
  }
  assert.ok(tracked > 40);
});

test("foreground clearance pulls back while leaving the destination and return pose intact", () => {
  const links = atlas(["hub left"]);
  const points = new Map(links.points);
  const destination = points.get("left")!;
  points.set("solo", { ...destination, z: destination.z + fit * .35 });
  const withObstacle = new AtlasLinks(links.graph, points);
  const visit = (l: AtlasLinks) => frames(l, ["left"]).find(f => f.phase === "visit")!.pose;
  const clear = visit(links), guarded = visit(withObstacle);
  assert.deepEqual(guarded.target, clear.target);
  assert.ok(guarded.position.z > clear.position.z + 12);
  assert.deepEqual(frames(withObstacle, ["left"]).at(-1)!.pose, home);
});

test("a disconnected component has no invented beam, even with duplicate or isolated results", () => {
  const links = atlas(["hub left", "other leaf"]);
  const tour = frames(links, ["left", "left", "leaf", "solo"]);
  const arrivals = tour.filter(f => f.phase === "visit");
  assert.deepEqual([...new Set(arrivals.map(f => f.index))], [0, 1, 2, 3]);
  const transfer = tour.filter(f => f.index === 2 && f.phase === "approach");
  assert.ok(transfer.length && transfer.every(f => !f.guide));
  assert.ok(tour.every(f => f.index !== 2 || !f.guide || f.guide.path.edge.id === "other leaf"));
  assert.ok(tour.every(f => (f.index !== 1 && f.index !== 3) || f.route.length === 0));
  assert.equal(planFlight(links, [], fit), null);
  assert.equal(planFlight(links, ["left", "missing"], fit), null);
});
