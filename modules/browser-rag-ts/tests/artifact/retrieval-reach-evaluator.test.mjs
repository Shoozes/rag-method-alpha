import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { evaluateRetrievalReach, validateRetrievalReachFixtures } from "../../scripts/retrieval-reach-evaluator.mjs";

const queries = JSON.parse(await readFile(new URL("../fixtures/retrieval-reach-queries.json", import.meta.url), "utf8"));
const expected = JSON.parse(await readFile(new URL("../fixtures/retrieval-reach-expected.json", import.meta.url), "utf8"));
const packBytes = await readFile(new URL("../../demo/public/corpora/threejs-docs.pack.json", import.meta.url));
const pack = JSON.parse(packBytes.toString("utf8"));
const documents = new Map(pack.documents.map((document) => [document.path, document]));
const hash = (value) => createHash("sha256").update(value).digest("hex");

// Receipts use independently selected source sections, never expected fixture text.
function section(path, heading) {
  const lines = documents.get(path).content.split("\n");
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, "independent test section exists: " + heading);
  let end = start + 1;
  while (end < lines.length && !/^#{1,6} /u.test(lines[end])) end += 1;
  return lines.slice(start, end).join("\n").trimEnd();
}

function record(id, path, text) {
  return { id, path, text, source_id: "unit-source:" + path };
}

const texturePath = "api/TextureLoader.md";
const loaderPath = "api/Loader.md";
const geometryPath = "api/BufferGeometry.md";
const objectPath = "api/Object3D.md";
const objectLookAt = section(objectPath, "### .lookAt( x : number | Vector3, y : number, z : number )");
const caveat = "This method does not support objects having non-uniformly-scaled parent(s).";
const records = [
  record("texture-load", texturePath, section(texturePath, "### .load( url : string, onLoad : function, onProgress : onProgressCallback, onError : onErrorCallback ) : Texture")),
  record("texture-constructor", texturePath, section(texturePath, "### new TextureLoader( manager : LoadingManager )")),
  record("loader-manager", loaderPath, section(loaderPath, "### .manager : LoadingManager")),
  record("geometry-lookat", geometryPath, section(geometryPath, "### .lookAt( vector : Vector3 ) : BufferGeometry")),
  record("object-lookat", objectPath, objectLookAt),
  record("object-before-caveat", objectPath, objectLookAt.slice(0, objectLookAt.indexOf(caveat)).trimEnd()),
  record("object-caveat-only", objectPath, caveat),
  record("object-attach", objectPath, section(objectPath, "### .attach( object : Object3D ) : Object3D")),
];

function select(input, id, ids) {
  const entry = input.cases.find((value) => value.id === id);
  const byId = new Map(input.records.map((value) => [value.id, value]));
  const chunks = ids.map((recordId) => {
    const value = byId.get(recordId);
    return { id: value.id, source_id: value.source_id, path: value.path, heading: "Independent unit-test section", text: value.text };
  });
  const tokens = chunks.reduce((total, chunk) => total + Math.ceil(chunk.text.length / 4), 0);
  entry.context.chunks = chunks;
  entry.context.estimated_tokens = tokens;
  entry.observation.context_selected_ids = [...ids];
  entry.observation.ordered_ids = [...ids];
  entry.observation.scores = ids.map((recordId) => ({ id: recordId, score_micro: 1 }));
  entry.observation.context_tokens = tokens;
}

function completeInput() {
  const input = structuredClone({
    queries, expected, records,
    corpus: { ...queries.corpus, documents: pack.documents },
    cases: queries.cases.map((fixture) => ({
      id: fixture.id, query_id: "unit-query-" + fixture.id,
      context: { query: fixture.query, query_id: "unit-query-" + fixture.id, chunks: [], estimated_tokens: 0 },
      observation: { eligible_ids: records.map((value) => value.id), candidate_ids: records.map((value) => value.id), context_selected_ids: [] },
    })),
  });
  select(input, "D1", ["texture-load"]);
  select(input, "I1", ["texture-constructor", "loader-manager"]);
  select(input, "I2", ["geometry-lookat", "object-lookat"]);
  return input;
}

function result(input, id) {
  return evaluateRetrievalReach(input).results.find((entry) => entry.id === id);
}

test("fixtures freeze the three queries, pilot revision, full pack bytes, and source bytes", async () => {
  assert.deepEqual(queries.cases, [
    { id: "D1", query: "TextureLoader onProgress" },
    { id: "I1", query: "TextureLoader manager" },
    { id: "I2", query: "BufferGeometry lookAt" },
  ]);
  assert.equal(queries.corpus.identity_sha256, "845ef40e642ed05c1fee4c7037e8c277490a79770110aeb966671f2f1f939fe7");
  assert.equal(queries.corpus.source_revision, "ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2");
  assert.equal(queries.corpus.pack_sha256, hash(packBytes));
  assert.equal(queries.corpus.document_count, 921);
  assert.equal(pack.documents.length, 921);
  assert.equal(pack.manifest.identity_sha256, queries.corpus.identity_sha256);
  assert.deepEqual(expected.corpus, queries.corpus);
  assert.deepEqual(expected.cases.map((entry) => entry.required_passages.length), [1, 2, 2]);
  for (const source of expected.sources) {
    const raw = await readFile(new URL("../../../../corpora/threejs-docs/vault/" + source.path, import.meta.url));
    assert.equal(hash(raw), source.content_sha256, source.path);
    assert.equal(raw.toString("utf8"), documents.get(source.path).content, source.path);
  }
});

test("complete independently assembled selected contexts satisfy all three cases", () => {
  const input = completeInput();
  const before = structuredClone(input);
  const evaluation = evaluateRetrievalReach(input);
  assert.deepEqual(evaluation.summary, { cases: 3, passed: 3, failed: 0 });
  assert.equal(evaluation.source_checks.length, 4);
  for (const entry of evaluation.results) {
    assert.equal(entry.evidence_complete, true);
    assert.deepEqual(entry.receipt_errors, []);
    assert.deepEqual(entry.missing_passage_ids, []);
    assert.ok(entry.passages.every((passage) => passage.matched && passage.context_chunk_ids.length > 0));
  }
  assert.deepEqual(input, before, "evaluation does not mutate its inputs");
});

test("removing only the Object3D.lookAt caveat leaves a valid receipt but fails I2", () => {
  const input = completeInput();
  select(input, "I2", ["geometry-lookat", "object-before-caveat"]);
  const actual = result(input, "I2");
  assert.deepEqual(actual.receipt_errors, []);
  assert.equal(actual.passed, false);
  assert.equal(actual.passages[0].matched, true);
  assert.equal(actual.passages[1].matched, false);
  assert.equal(actual.passages[1].status, "candidate_not_selected");
  assert.deepEqual(actual.missing_passage_ids, ["object3d-lookat-parent-scale-limitation"]);
});

test("identical words attributed to the wrong source cannot satisfy the caveat", () => {
  const input = completeInput();
  const misplaced = input.records.find((entry) => entry.id === "object-lookat");
  misplaced.path = geometryPath;
  misplaced.source_id = "unit-source:" + geometryPath;
  select(input, "I2", ["geometry-lookat", "object-lookat"]);
  assert.ok(input.cases[2].context.chunks[1].text.includes(caveat));
  const actual = result(input, "I2");
  assert.equal(actual.passed, false);
  assert.equal(actual.passages[1].matched, false);
  assert.ok(actual.receipt_errors.some((error) => error.includes("not verbatim content from its source")));
});

test("a partial relevant file and separately supplied full source earn no passage credit", () => {
  const input = completeInput();
  select(input, "D1", ["texture-constructor"]);
  input.cases[0].get_source = { path: texturePath, content: documents.get(texturePath).content };
  const actual = result(input, "D1");
  assert.deepEqual(actual.receipt_errors, []);
  assert.equal(actual.passed, false);
  assert.equal(actual.passages[0].status, "candidate_not_selected");
  assert.deepEqual(actual.missing_passage_ids, ["textureloader-onprogress-unsupported"]);
});

test("the TextureLoader constructor alone does not establish the inherited manager default", () => {
  const input = completeInput();
  select(input, "I1", ["texture-constructor"]);
  const actual = result(input, "I1");
  assert.deepEqual(actual.receipt_errors, []);
  assert.equal(actual.passed, false);
  assert.equal(actual.passages[0].matched, true);
  assert.deepEqual(actual.missing_passage_ids, ["loader-manager-default"]);
});

test("Object3D.attach limitations and an unanchored caveat cannot substitute for lookAt evidence", () => {
  for (const replacement of ["object-attach", "object-caveat-only"]) {
    const input = completeInput();
    select(input, "I2", ["geometry-lookat", replacement]);
    const actual = result(input, "I2");
    assert.deepEqual(actual.receipt_errors, []);
    assert.equal(actual.passed, false, replacement);
    assert.equal(actual.passages[1].matched, false, replacement);
  }
});

test("a forged passage hash is rejected before scoring", () => {
  const input = completeInput();
  input.expected.cases[0].required_passages[0].text_sha256 = "0".repeat(64);
  assert.throws(() => evaluateRetrievalReach(input), /passage hash mismatch/u);
});

test("a forged or stale frozen source hash is rejected before scoring", () => {
  const input = completeInput();
  input.expected.sources[0].content_sha256 = "0".repeat(64);
  assert.throws(() => evaluateRetrievalReach(input), /source content hash mismatch/u);
});

test("changed source bytes fail even when all required passage text is unchanged", () => {
  const input = completeInput();
  input.corpus.documents.find((document) => document.path === texturePath).content += "\nChanged outside the expected passage.\n";
  assert.throws(() => evaluateRetrievalReach(input), /source content hash mismatch/u);
});

test("rehashing a forged passage does not bypass its exact source-line binding", () => {
  const input = completeInput();
  const passage = input.expected.cases[0].required_passages[0];
  passage.text = "**onProgress**\n\nSupported in this loader.";
  passage.text_sha256 = hash(passage.text);
  assert.throws(() => evaluateRetrievalReach(input), /passage does not match frozen source lines/u);
});

test("frozen pack, manifest identity, revision, and document count must agree", () => {
  for (const field of ["identity_sha256", "pack_sha256", "source_revision", "document_count"]) {
    const input = completeInput();
    input.corpus[field] = field === "document_count" ? 920 : "0".repeat(field === "source_revision" ? 40 : 64);
    assert.throws(() => validateRetrievalReachFixtures(input), /frozen corpus .* mismatch/u, field);
  }
  const input = completeInput();
  input.corpus.documents.pop();
  assert.throws(() => evaluateRetrievalReach(input), /corpus document count mismatch/u);
});

test("selected context IDs must match the ordered runtime selection", () => {
  const input = completeInput();
  input.cases[1].context.chunks.reverse();
  const actual = result(input, "I1");
  assert.equal(actual.passed, false);
  assert.ok(actual.receipt_errors.includes("ordered context chunk IDs do not match selected IDs"));
});

test("candidate membership and core-record provenance are required for selected evidence", () => {
  const noncandidate = completeInput();
  noncandidate.cases[0].observation.candidate_ids = ["texture-constructor"];
  assert.equal(result(noncandidate, "D1").passed, false);
  assert.equal(result(noncandidate, "D1").passages[0].matched, false);
  const forged = completeInput();
  forged.cases[0].context.chunks[0].source_id = "another-source";
  const actual = result(forged, "D1");
  assert.equal(actual.passed, false);
  assert.equal(actual.passages[0].matched, false);
  assert.ok(actual.receipt_errors.some((error) => error.includes("does not match its core record")));
});

test("diagnostic records and optional observation fields cannot make unselected evidence pass", () => {
  const input = completeInput();
  select(input, "I2", []);
  const actual = result(input, "I2");
  assert.deepEqual(actual.receipt_errors, []);
  assert.equal(actual.passed, false);
  assert.equal(actual.passages.every((passage) => passage.indexed_record_ids.length > 0), true);
  assert.equal(actual.passages.every((passage) => passage.context_chunk_ids.length === 0), true);
});

test("minimal core diagnostics and the documented receipt fields are sufficient", () => {
  const input = completeInput();
  input.records = input.records.map(({ id, path, text }) => ({ id, path, text }));
  for (const entry of input.cases) {
    delete entry.query_id;
    delete entry.observation.ordered_ids;
    delete entry.observation.scores;
    delete entry.observation.context_tokens;
  }
  assert.deepEqual(evaluateRetrievalReach(input).summary, { cases: 3, passed: 3, failed: 0 });
});

test("runtime cases are query-bound and missing cases are not silently discarded", () => {
  const input = completeInput();
  input.cases[0].context.query = "TextureLoader manager";
  assert.equal(result(input, "D1").passed, false);
  input.cases.pop();
  assert.throws(() => evaluateRetrievalReach(input), /runtime case set does not match the frozen queries/u);
});
