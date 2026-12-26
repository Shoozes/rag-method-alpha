import assert from "node:assert/strict";
import test from "node:test";
import { completeCitations, indexDocumentNames, resolveDocumentReferences } from "../../src/application/documentReferences.js";
import { RagEngine } from "../../src/core/retrieval/engine.js";
import { conformanceRecord } from "../conformance/fixtures.js";
import { indexDocument } from "../../src/core/indexing/indexDocument.js";

function document(path: string, content: string) {
  return indexDocument(content, { format: "markdown", path, pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
}

test("a selected upstream reference supports a single matching leaf without losing standalone evidence", () => {
  const records = [
    conformanceRecord("root", "current orchard", { references: ["route"] }),
    conformanceRecord("route", "orchard irrigation", { references: ["leaf"] }),
    conformanceRecord("leaf", "irrigation interval"),
    conformanceRecord("unique", "wind alarm"),
    conformanceRecord("repeat", "orchard notes"),
  ];
  const results = new RagEngine(records).search("current orchard irrigation wind", { mode: "keyword_only", top_k: 5 }).results;
  const get = (id: string) => results.find((result) => result.record.id === id)!;
  const selected = [get("root"), get("route"), get("repeat"), get("unique")];
  const keep = completeCitations(results, selected);
  assert.deepEqual(keep, new Set(["root", "route", "leaf", "unique"]));
  assert.equal(completeCitations(results, selected.slice(1)), undefined);
  assert.equal(completeCitations(results, selected.filter((result) => result.record.id !== "repeat")), undefined);
  const cycle = results.map((result) => result.record.id === "leaf"
    ? { ...result, record: { ...result.record, references: ["route"] } } : result);
  assert.equal(completeCitations(cycle, selected), undefined);
});

test("member hints require a unique source and heading pair", async () => {
  const guide = await document("api/Canvas.md", "# Canvas\n### .resize( width, height )\nChange bounds.");
  const unrelated = await document("notes/canvas.md", "# Canvas\n### .paint()\nFill.");
  const duplicate = await document("old/Canvas.md", "# Canvas\n### .resize()\nLegacy.");
  const records = [...guide.records, ...unrelated.records];
  for (const query of ["Call Canvas.resize()", "Call resize on Canvas"]) {
    const match = indexDocumentNames(records)(query, 0);
    assert.deepEqual([...match.preferred], [guide.records.find((r) => r.text.includes("resize"))!.id]);
    assert.equal(indexDocumentNames([...records, ...duplicate.records])(query, 4).preferred.size, 0);
  }
  assert.equal(indexDocumentNames(records)("Canvas.resized()", 4).preferred.size, 0);
});

test("member hints identify the declaration when a section spans several chunks", async () => {
  const source = await document("api/Canvas.md", "### .resize()\n" + "Change the drawing bounds. ".repeat(400));
  assert.ok(source.records.length > 1);
  for (const records of [source.records, [...source.records].reverse()]) {
    const lookup = indexDocumentNames(records);
    assert.deepEqual([...lookup("Canvas.resize()", 4).preferred], [source.records[0]!.id]);
  }
  const overloads = await document("api/Canvas.md", "### .resize()\nResize.\n### .resize(size)\nResize to size.");
  assert.equal(indexDocumentNames(overloads.records)("Canvas.resize()", 4).preferred.size, 0);
});

test("whole-document links land on the title section and exact local paths are deduplicated", async () => {
  const owner = await document("notes/index.md", [
    "[Guide](guide.md) and `notes/guide.md`.",
    "Also read notes/résumé.md, notes/index.md and notes/résumé.md.",
    "Ignore https://example.org/notes/other.md ../../notes/other.md other.md and copies/notes/other.md.",
  ].join("\n"));
  const guide = await document("notes/guide.md", "Preamble\n# Guide\nStart here.\n## Appendix\nLater.");
  const resume = await document("notes/résumé.md", "Résumé");
  const other = await document("notes/other.md", "Unrelated");
  const records = resolveDocumentReferences([...owner.records, ...guide.records, ...resume.records, ...other.records].reverse());
  const linked = records.find((record) => record.source_id === owner.source_id)!;
  assert.deepEqual(linked.references, [guide.records[1]!.id, resume.records[0]!.id]);
});

test("qualified citations select the requested section despite duplicate filenames", async () => {
  const card = await document("specs/card.md", "# Board\nRead first.\n## Power\nSupply 9 volts.");
  const archived = await document("old/card.md", "Retired.");
  for (const link of ["../specs/card.md#power", "specs/card.md#power", "[[specs/card#Power|ratings]]", "[power](../specs/card.md#power)", '{"ref":"specs/card.md#power"}']) {
    const guide = await document("ops/start.md", "See " + link);
    const [owner] = resolveDocumentReferences([...guide.records, ...archived.records, ...card.records]);
    assert.deepEqual(owner?.references, [card.records[1]!.id], link);
  }
});

test("a wiki path cannot also match an unrelated filename or rescue a missing section", async () => {
  const card = await document("specs/card.md", "# Board\nRead first.\n## Power\nSupply 9 volts.");
  const decoy = await document("specs-card.md", "A different board.");
  for (const [link, expected] of [
    ["[[specs/card#Power|ratings]]", [card.records[1]!.id]],
    ["[[specs\\card#Power]]", [card.records[1]!.id]],
    ["[[specs/card#missing]]", []],
    ["[[specs-card|notes/board]]", [decoy.records[0]!.id]],
  ] as const) {
    const guide = await document("ops/start.md", "See " + link);
    const [owner] = resolveDocumentReferences([...guide.records, ...decoy.records, ...card.records]);
    assert.deepEqual(owner!.references, expected, link);
  }
});

test("ticket hints require a whole identifier in a heading", async () => {
  const guide = await document("triage.md", "# Triage\n### Q154 status\nReview.\n### Q1549 status\nRelated to Q154.");
  const lookup = indexDocumentNames(guide.records);
  const exact = guide.records.find((record) => record.metadata.heading === "Q154 status")!;
  assert.deepEqual([...lookup("status of q154?", 0).preferred], [exact.id]);
  assert.equal(lookup("status of Q15?", 0).preferred.size, 0);
});

test("ticket matches leave room for other evidence and respect explicit example queries", async () => {
  const guide = await document("triage.md", "# OPS-243 status\nReview.");
  const sample = await document("examples/demo.md", "# OPS-243 template\nTemplate.");
  const lookup = indexDocumentNames([...guide.records, ...sample.records]);
  assert.deepEqual([...lookup("current OPS-243 status", 4).preferred], [guide.records[0]!.id]);
  assert.equal(lookup("current OPS-243 examples", 4).preferred.size, 2);
  assert.equal(lookup("OPS-243", 4, 2).preferred.size, 0);
  assert.equal(lookup("OPS-243", 4, 3).preferred.size, 2);
});

test("body ticket hints distinguish declarations from mentions and respect history", async () => {
  const active = await document("ops/dispatch.md", "# Dispatch\nStatus: active\n**Ticket ID:** `OPS-263`.\n## Examples\nRun sample checks.");
  const historical = await document("archive/dispatch.md", "# Dispatch\nTicket: OPS-263. Old procedure.");
  const mention = await document("notes/incident.md", "Talk about OPS-263 later.");
  const neighboring = await document("notes/other.md", "Ticket: OPS-2630.");
  const described = await document("ops/handbook.md", "# Current OPS-263\nTicket: OPS-263.\nUse the standing guide.");
  const records = [...active.records, ...historical.records, ...mention.records, ...neighboring.records, ...described.records];
  const lookup = indexDocumentNames(records);
  for (const [query, expected] of [
    ["current OPS-263", [active.records[0]!.id]],
    ["archived OPS-263", [historical.records[0]!.id]],
    ["compare current and archived OPS-263", [active.records[0]!.id, historical.records[0]!.id]],
    ["current OPS-26", []],
  ] as const) {
    assert.deepEqual(lookup(query, 4, 8).citationAnchors, new Set(expected));
  }
});

test("archive as a project noun respects current labels and explicit comparisons", async () => {
  const guide = await document("manual.md", "# Current photo archive\nUse tagged albums.");
  const old = await document("archive/manual.md", "# Current photo archive\nUse folders.");
  const lookup = indexDocumentNames([...guide.records, ...old.records]);
  const scores = lookup("current photo archive", 4).sources;
  assert.ok(scores.get(guide.source_id)! > 0 && scores.get(old.source_id)! < 0);
  assert.equal(lookup("compare current versus archive", 4).sources.size, 0);
});

test("current queries demote archived lookalikes without suppressing historical comparisons", async () => {
  const current = await document("production/schedule.md", "# Dispatch\nUse weekdays.");
  const retired = await document("archive/schedule.md", "# Dispatch\nUse weekends.");
  const prioritize = indexDocumentNames([...current.records, ...retired.records]);
  const active = prioritize("current dispatch schedule", 4).sources;
  assert.ok(active.get(current.source_id)! > active.get(retired.source_id)!);
  assert.equal(prioritize("compare current and archived schedules", 4).sources.size, 0);
  assert.equal(prioritize("dispatch schedule", 4).sources.size, 0);
});

test("current queries prefer the cited section from the strongest matching guide in either import order", async () => {
  const guide = await document("guide.md", "Current orchard watering schedule: [timing](manual.md#dawn)");
  const other = await document("other.md", "Schedule: [notes](manual.md#notes)");
  const manual = await document("manual.md", "# Notes\nWatering schedule.\n## Dawn\nOpen valves at sunrise.");
  const records = [...guide.records, ...other.records, ...manual.records];
  for (const order of [records, [...records].reverse()]) {
    const prioritize = indexDocumentNames(resolveDocumentReferences(order));
    const query = "current orchard watering schedule";
    assert.deepEqual([...prioritize(query, 1).sections.keys()], [manual.records[1]!.id]);
    assert.equal(prioritize(query, 0).sections.size, 0);
    assert.equal(prioritize("historical orchard schedule", 1).sections.size, 0);
  }
});

test("navigation through a cycle spends priority only on distinct cited records", async () => {
  const guide = await document("guide.md", "Current orchard dispatch [route](route.md)");
  const route = await document("route.md", "[back](guide.md) [table](table.md#rows)");
  const table = await document("table.md", "# Details\nStart here.\n## Rows\nUse rows 1 and 2.");
  const priorities = indexDocumentNames(resolveDocumentReferences([...guide.records, ...route.records, ...table.records]));
  const query = "current orchard dispatch";
  assert.deepEqual([...priorities(query, 1).sections.keys()], [route.records[0]!.id]);
  assert.deepEqual([...priorities(query, 4).sections.keys()], [route.records[0]!.id, table.records[1]!.id]);
});

test("compound names prioritize only a bounded set of direct sources and reject ambiguous stems", async () => {
  const owner = await document("api/SignalBox.md", "# SignalBox\nDetails\n## Related\n[Clock](clock.md) and [Gate](gate.md)");
  const clock = await document("api/clock.md", "[Bell](bell.md)");
  const gate = await document("api/gate.md", "Stop");
  const bell = await document("api/bell.md", "Ring");
  const records = [...owner.records, ...clock.records, ...gate.records, ...bell.records];
  const priorities = indexDocumentNames(resolveDocumentReferences(records));
  assert.deepEqual([...priorities("SignalBox", 0).sources.keys()], [owner.source_id]);
  assert.deepEqual([...priorities("the signal box", 1).sources.keys()], [owner.source_id, clock.source_id]);
  assert.deepEqual([...priorities("signalbox", 4).sources.keys()], [owner.source_id, clock.source_id, gate.source_id]);
  for (const query of ["gate", "signal boxes", "nonsignalbox", "box signal"]) assert.equal(priorities(query, 4).sources.size, 0);
  const duplicate = await document("archive/signalbox.md", "Older version");
  const ambiguous = indexDocumentNames(resolveDocumentReferences([...records, ...duplicate.records]));
  assert.equal(ambiguous("SignalBox", 4).sources.size, 0);
  assert.equal(ambiguous("signal box", 4).sources.size, 0);
  const acronym = await document("api/HTTPClient.md", "Transport");
  assert.equal(indexDocumentNames(acronym.records)("http client", 0).sources.get(acronym.source_id), 100);
});

test("standard relative Markdown links resolve to the requested source section", async () => {
  const owner = await indexDocument("# TextureLoader\nUses [Loader.load](Loader.md#load).", { format: "markdown", path: "api/TextureLoader.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const target = await indexDocument("# Loader\n## .load( resource : string )\nLoads a resource.\n## parse\nParses it.", { format: "markdown", path: "api/Loader.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences([...owner.records, ...target.records]);
  const linked = records.find((record) => record.source_id === owner.source_id);
  const load = records.find((record) => record.source_id === target.source_id && record.metadata.heading === ".load( resource : string )");
  if (!linked || !load) throw new Error("expected linked records were not indexed");
  assert.deepEqual(linked.references, [load.id]);
});

test("external Markdown links remain prose and do not create graph edges", async () => {
  const source = await indexDocument("# Links\nRead [upstream](https://threejs.org).", { format: "markdown", path: "manual/links.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  assert.deepEqual(resolveDocumentReferences(source.records)[0]?.references, []);
});

test("fragment-only Markdown links resolve within the owning document", async () => {
  const source = await indexDocument("# Guide\nSee [cleanup](#cleanup).\n## cleanup\nDispose every owned resource.", { format: "markdown", path: "manual/guide.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences(source.records);
  const guide = records.find((record) => record.metadata.heading === "Guide");
  const cleanup = records.find((record) => record.metadata.heading === "cleanup");
  if (!guide || !cleanup) throw new Error("expected same-document sections were not indexed");
  assert.deepEqual(guide.references, [cleanup.id]);
});

test("unresolved section links leave no reference to the document entry", async () => {
  const source = await document("guide.md", "[missing](api/widget.md#retired) [[api/widget#retired]] api/widget.md#retired");
  const target = await document("api/widget.md", "# Widget\nOverview.\n## Setup\nStart here.");
  const resolved = resolveDocumentReferences([...source.records, ...target.records]);
  assert.deepEqual(resolved[0]!.references, []);
});

test("malformed link escapes do not reject a vault or hide valid references", async () => {
  const source = await indexDocument("# Guide\nSee [bad path](bad%ZZ.md), [bad fragment](#bad%ZZ), and [progress](#100%25-ready).\n## 100% ready\nProgress is complete.", { format: "markdown", path: "guide.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences(source.records);
  const guide = records.find((record) => record.metadata.heading === "Guide");
  const progress = records.find((record) => record.metadata.heading === "100% ready");
  if (!guide || !progress) throw new Error("expected percent-bearing heading was not indexed");
  assert.deepEqual(guide.references, [progress.id]);
});
