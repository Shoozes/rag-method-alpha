import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentSearch } from "../../src/application/documentSearch.js";
import { indexDocument } from "../../src/core/indexing/indexDocument.js";
import { RagEngine } from "../../src/core/retrieval/engine.js";

async function note(path: string, content: string, scope: string, authority = "workspace_record") {
  return (await indexDocument(content, { format: "markdown", path, pocket: "test", scopes: [scope], authority })).records;
}

const schedule = async () => undefined;

test("wiki links resolve against eligible documents even when the other scope sorts first", async () => {
  const editions = await Promise.all(["east", "west"].map(async (scope) => [
    ...await note(scope + "/guide.md", "Drivetrain procedure. Read [[Gearbox]].", scope),
    ...await note(scope + "/Gearbox.md", scope === "east" ? "112 turns." : "239 turns.", scope),
  ]));
  const records = editions.flat();
  const mixed = createDocumentSearch(records);
  const original = structuredClone(mixed.records);
  const query = "Drivetrain procedure";
  for (const edition of editions) {
    const only = createDocumentSearch(edition);
    const scope = edition[0]!.scope;
    for (const mode of ["keyword_only", "exact_only", "scoped_hybrid"] as const) {
      const options = { mode, include_scopes: [scope] };
      const actual = await mixed.searchAsync(query, options, schedule);
      const expected = await only.searchAsync(query, options, schedule);
      assert.deepEqual(expected.results.map(({ record }) => record.path), [scope + "/guide.md", scope + "/Gearbox.md"]);
      assert.deepEqual(actual, expected);
      assert.equal(actual.results[1]!.cross_reference_from_id, edition[0]!.id);
    }
  }
  assert.deepEqual(mixed.records, original, "scoped lookups must not rewrite the graph");
});

test("denied reference IDs stay out of results without removing visible links or source text", async () => {
  const [source] = await note("guide.md", "Drivetrain procedure. See [legacy](old.md).", "live");
  const [valid] = await note("parts.md", "Bronze.", "live");
  const [old] = await note("old.md", "Silver.", "live", "unclassified");
  const [hidden] = await note("other.md", "Nickel.", "private");
  const guide = { ...source!, references: [valid!.id, hidden!.id] };
  const mixed = createDocumentSearch([guide, old!, hidden!, valid!]);
  const isolated = createDocumentSearch([guide, valid!]);
  for (const expand of [false, true]) {
    const options = { mode: "keyword_only", expand, exclude_scopes: ["private"], authority_policy: "recorded_only" } as const;
    const actual = await mixed.searchAsync("drivetrain", options, schedule);
    assert.deepEqual(actual.results[0]!.record.references, [valid!.id]);
    assert.equal(actual.results[0]!.record.text, guide.text);
    assert.equal(actual.results.length, expand ? 2 : 1);
    assert.deepEqual(actual, await isolated.searchAsync("drivetrain", options, schedule));
  }
  const unrestricted = await mixed.searchAsync("drivetrain", { mode: "keyword_only" }, schedule);
  assert.equal(unrestricted.results.length, 4);
});

test("cancellation and overlapping scope changes cannot replace another search's evidence", async () => {
  const related = await note("green/Meter.md", "Pulses per cycle.", "green");
  const other = await note("blue/Meter.md", "Pulses per second.", "blue");
  const guide = await note("notes.md", "Calibrate the dial with [[Meter]].", "shared");
  const search = createDocumentSearch([...guide, ...related, ...other]);
  const query = "calibrate dial";
  const options = (scope: string) => ({ mode: "keyword_only", include_scopes: ["shared", scope] } as const);
  const cancelled = new Error("cancelled");
  await assert.rejects(search.searchAsync(query, options("green"), async (phase) => {
    if (phase === "rank.batch") throw cancelled;
  }), cancelled);
  const [green, blue] = await Promise.all([
    search.searchAsync(query, options("green"), schedule),
    search.searchAsync(query, options("blue"), schedule),
  ]);
  assert.deepEqual(green.results.map((r) => r.record.path), ["notes.md", "green/Meter.md"]);
  assert.deepEqual(blue.results.map((r) => r.record.path), ["notes.md", "blue/Meter.md"]);
  assert.deepEqual(await search.searchAsync(query, options("green"), schedule), green);
});

test("scoped member priorities survive a crowded pool and ambiguous names outside the requested scope", async () => {
  const left = await note("east/ColourMap.md", "### .sample()\nRead the east swatch.", "east");
  const right = await note("west/ColourMap.md", "### .sample()\nRead the west swatch.", "west");
  const hidden = await note("other/ColourMap.md", "### .sample()\nUnreviewed swatch.", "east", "unclassified");
  const query = "ColourMap.sample";
  const noise = await Promise.all(Array.from({ length: 60 }, (_, i) => note(`notes/${i}.md`, query, "east")));
  const search = createDocumentSearch([...left, ...right, ...hidden, ...noise.flat()]);
  const options = { mode: "keyword_only", top_k: 1, expand: false, authority_policy: "recorded_only" } as const;
  const east = { ...options, include_scopes: [" east "] };
  const raw = new RagEngine(search.records).search(query, east);
  assert.equal(raw.candidate_ids.length, 48);
  assert.ok(!raw.candidate_ids.includes(left[0]!.id));
  const first = await search.searchAsync(query, east, schedule);
  assert.equal(first.candidate_ids.length, 48);
  assert.equal(first.results[0]!.record.id, left[0]!.id);
  assert.ok(!first.eligible_ids.includes(hidden[0]!.id));
  const onlyWest = await search.searchAsync(query, { ...options, exclude_scopes: ["east"] }, schedule);
  assert.deepEqual(onlyWest.candidate_ids, [right[0]!.id]);
  assert.deepEqual(await search.searchAsync(query, east, schedule), first);
  assert.deepEqual((await search.searchAsync(query, { ...east, exclude_scopes: ["east"] }, schedule)).eligible_ids, []);
});

test("scoped citation completion keeps both sections, honors expansion and never returns a denied target", async () => {
  const guide = await note("guide.md", "Current kiln schedule: [heat](manual.md#heat) and [time](manual.md#time). See [old](prior.md).", "live");
  const manual = await note("manual.md", "# Heat\nTemperature is low.\n## Time\nDuration is short.", "live");
  const prior = await note("prior.md", "Current kiln schedule heat time. Retired.", "old");
  const others = await Promise.all(Array.from({ length: 8 }, (_, i) => note(`log/${i}.md`, "Kiln notes", "live")));
  const search = createDocumentSearch([...guide, ...manual, ...prior, ...others.flat()]);
  const options = { mode: "keyword_only", exclude_scopes: ["old"], top_k: 4, max_context_tokens: 200 } as const;
  const query = "current kiln schedule heat time";
  for (const expand of [true, false]) {
    const result = await search.searchAsync(query, { ...options, expand }, schedule);
    assert.ok(result.context_tokens <= 200);
    assert.equal(result.results.length, 4);
    assert.ok(!result.candidate_ids.includes(prior[0]!.id));
    assert.ok(result.results.every(({ record }) => record.scope === "live"));
    const sections = result.results.filter(({ record }) => record.path === "manual.md");
    if (expand) assert.deepEqual(sections.map(({ record }) => record.text).sort(), manual.map((r) => r.text).sort());
    else assert.ok(sections.length <= 1);
  }
  const exact = { ...options, mode: "exact_only" } as const;
  assert.deepEqual(await search.searchAsync(query, exact, schedule), new RagEngine(search.records).search(query, exact));
});
