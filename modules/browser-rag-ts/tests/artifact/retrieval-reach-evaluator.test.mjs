import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { evaluateRetrievalReach, validateRetrievalReachFixtures } from "../../scripts/retrieval-reach-evaluator.mjs";
import { projectReadback, readRecordedCase } from "../../scripts/retrieval-readback.mjs";
import { createI2EvidencePacket, verifyI2EvidencePacket } from "../../scripts/retrieval-evidence.mjs";
import { explainSelection } from "../../scripts/retrieval-selection-trace.mjs";
import { createI1SelectedDelivery, createI1RecoveryPacket, verifyI1RecoveryPacket } from "../../scripts/retrieval-recovery.mjs";
import { buildCandidateMenu, enforceMenuCapacity, menuBinding, fetchMenuPassage, bindPassageSource, verifyMenuPacket } from "../../scripts/retrieval-candidate-menu.mjs";
import { INTENT_RULE, mechanicalIntent } from "../../scripts/retrieval-intent-readback.mjs";
import { PROPERTY_QUERY, PROPERTY_OPTIONS } from "../../scripts/retrieval-property-query.mjs";
import { requireAdmissionParity } from "../../scripts/retrieval-admission-trace.mjs";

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

const comparisonBytes = await readFile(new URL("../../../../docs/dev/retrieval-reach-pilot.json", import.meta.url));
const comparison = JSON.parse(comparisonBytes.toString("utf8"));
const readbackRef = "141745b397e56a8b6ce4dcc895aafa9140b64c21";
const pinnedRoot = "https://github.com/Shoozes/rag-method-alpha/blob/" + readbackRef + "/";
const evidencePointers = {
  D1: pinnedRoot + "corpora/threejs-docs/vault/api/TextureLoader.md#L41-L43",
  I1: pinnedRoot + "corpora/threejs-docs/vault/api/Loader.md#L23-L27",
  I2: pinnedRoot + "docs/dev/retrieval-reach-pilot.json#L4643-L4705",
};

function recordedInput(id, requestedScope = ["browser:local"]) {
  const captured = readRecordedCase(comparison, id);
  return { ...captured, requestedScope, requestedQuery: captured.row.query,
    checkedScope: captured.row.options.include_scopes, checked: true, evidencePointer: evidencePointers[id] };
}

// This is a synthetic completed empty observation, not an Alpha runtime capture.
function checkedEmptyControl() {
  return { requestedScope: ["browser:local"], checkedScope: ["browser:local"], checked: true,
    requestedQuery: "quasar banjo unsupported teleportation",
    observation: { eligible_ids: [], candidate_ids: [], context_selected_ids: [], errors: [], context_tokens: 0 },
    context: { query_id: "synthetic-control", query: "quasar banjo unsupported teleportation", estimated_tokens: 0, chunks: [] } };
}

test("lab readback binds the retained comparison and projects all three corrected k8 cases", () => {
  assert.equal(hash(comparisonBytes), "56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14");
  for (const [id, status] of [["D1", "eligible_only"], ["I1", "candidate_only"], ["I2", "selected"]]) {
    const view = projectReadback(recordedInput(id));
    assert.equal(view.status, status);
    assert.deepEqual(Object.keys(view), ["requested_scope", "status", "next_action", "evidence_pointer"]);
    assert.equal(view.evidence_pointer, evidencePointers[id]);
    assert.equal("confidence" in view, false);
  }
});

test("lab readback keeps the weakest required passage even with other selected chunks", () => {
  const input = recordedInput("I1");
  assert.equal(input.context.chunks.length, 8);
  assert.equal(input.context.estimated_tokens, 521);
  assert.equal(input.evaluation.passages[0].matched, true);
  assert.equal(projectReadback(input).status, "candidate_only");
});

test("synthetic checked-empty control is no_match; the same unchecked control is not_checked", () => {
  const input = checkedEmptyControl();
  assert.deepEqual(projectReadback(input), { requested_scope: ["browser:local"], status: "no_match",
    next_action: "clarify_or_stop", evidence_pointer: null });
  input.checked = false;
  assert.equal(projectReadback(input).status, "not_checked");
});

test("an unobserved scope returns not_checked and strips the recorded evidence pointer", () => {
  const view = projectReadback(recordedInput("I2", ["browser:not-loaded"]));
  assert.deepEqual(view, { requested_scope: ["browser:not-loaded"], status: "not_checked",
    next_action: "check_scope", evidence_pointer: null });
});

test("a same-scope completed check cannot reuse a different query or omit its receipt", () => {
  assert.throws(() => projectReadback({ ...recordedInput("I2"), requestedQuery: "unobserved question" }), /query/u);
  assert.throws(() => projectReadback({ ...recordedInput("I2"), context: undefined }), /receipt/u);
});

test("known eligible proof is not no_match even when a synthetic candidate pool is empty", () => {
  const input = recordedInput("D1");
  input.observation = { eligible_ids: input.evaluation.passages[0].eligible_record_ids,
    candidate_ids: [], context_selected_ids: [], errors: [], context_tokens: 0 };
  input.context = { ...input.context, chunks: [], estimated_tokens: 0 };
  assert.equal(projectReadback(input).status, "eligible_only");
});

test("readback rejects altered retained bytes and altered frozen options", () => {
  const changed = structuredClone(comparison);
  const entry = readRecordedCase(changed, "I2");
  entry.context.chunks[0].text += " altered";
  assert.throws(() => readRecordedCase(changed, "I2"), /hash mismatch/u);
  const wrongBudget = structuredClone(comparison);
  wrongBudget.runs.find((run) => run.id === "after-k8").experiment.max_context_tokens = 999;
  assert.throws(() => readRecordedCase(wrongBudget, "I2"), /experiment mismatch/u);
});

test("readback rejects a selected-ID/text mismatch and a dropped caveat", () => {
  const missing = structuredClone(recordedInput("I2"));
  missing.context.chunks.pop();
  assert.throws(() => projectReadback(missing), /selected\/context IDs/u);
  const dropped = structuredClone(recordedInput("I2"));
  const target = dropped.context.chunks.find((chunk) => chunk.path === "api/Object3D.md");
  target.text = target.text.replace(caveat, "");
  assert.throws(() => projectReadback(dropped), /selected passage text mismatch/u);
});

test("empty arrays cannot hide evaluator or observation errors", () => {
  const input = checkedEmptyControl();
  input.evaluation = { receipt_errors: ["invalid receipt"] };
  assert.throws(() => projectReadback(input), /evaluation receipt/u);
  delete input.evaluation;
  input.observation.errors.push("capture failed");
  assert.throws(() => projectReadback(input), /observation errors/u);
});

test("readback permits at most one immutable pointer and no unknown passage stage", () => {
  const input = recordedInput("I2");
  assert.throws(() => projectReadback({ ...input, evidencePointer: [evidencePointers.I2] }), /one pinned/u);
  assert.throws(() => projectReadback({ ...input, evidencePointer: evidencePointers.I2.replace(readbackRef, "main") }), /one pinned/u);
  const unknown = structuredClone(input);
  unknown.evaluation.passages[0].status = "selected_context_mismatch";
  assert.throws(() => projectReadback(unknown), /unsupported passage stage/u);
});

const i2Expected = expected.cases.find((entry) => entry.id === "I2");
const answerLinks = i2Expected.required_passages.map((passage) =>
  pinnedRoot + "corpora/threejs-docs/vault/" + passage.path + "#L" + passage.start_line + "-L" + passage.end_line);
const scriptedAnswer = {
  text: "BufferGeometry.lookAt rotates geometry and is typically a one-time operation. For typical real-time mesh rotation, the docs recommend Object3D.lookAt; that method does not support objects with non-uniformly scaled parents.",
  citations: answerLinks,
};

// Evaluator-only scripted reference answer; no answer model runs in this lane.
function scriptedSupport(context, answer, expectation = i2Expected, reference = scriptedAnswer) {
  if (expectation.required_passages.some((passage) =>
    !context.chunks.some((chunk) => chunk.path === passage.path && chunk.text.includes(passage.text)))) return "missing_required_evidence";
  if (answer.text !== reference.text) return "unsupported_answer";
  if (JSON.stringify(answer.citations) !== JSON.stringify(reference.citations)) return "wrong_source_link";
  return "supported";
}

test("retained packet projection preserves I2 scripted answer support but adds readback bytes", () => {
  const input = recordedInput("I2");
  const readback = projectReadback(input);
  const lines = comparisonBytes.toString("utf8").split("\n");
  const fullDump = lines.slice(4642, 4705).join("\n");
  const fetched = JSON.parse("{" + fullDump + "}")[input.row.context_ref];
  assert.deepEqual(fetched, input.context);
  assert.equal(scriptedSupport(fetched, scriptedAnswer), "supported");
  assert.equal(scriptedSupport(input.context, scriptedAnswer), "supported");
  const readbackBytes = Buffer.byteLength(JSON.stringify(readback) + "\n", "utf8");
  const dumpBytes = Buffer.byteLength(fullDump, "utf8");
  assert.equal(dumpBytes, 5450);
  assert.ok(readbackBytes > 0);
  assert.equal(input.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text, "utf8"), 0), 2530);
  console.log(JSON.stringify({ lab_readback_cost: { lane: "retained-context-serialization-and-scripted-support",
    full_dump: { delivered_payloads: 1, utf8_bytes: dumpBytes },
    readback_then_same_packet: { delivered_payloads: 2, readback_utf8_bytes: readbackBytes,
      followup_utf8_bytes: dumpBytes, total_utf8_bytes: readbackBytes + dumpBytes },
    answer_model: "not_run", measured_model_tokens: null } }));
});

test("scripted support rejects dropped proof, unsupported answer and a wrong exact source link", () => {
  const context = structuredClone(recordedInput("I2").context);
  context.chunks.find((chunk) => chunk.path === "api/Object3D.md").text =
    context.chunks.find((chunk) => chunk.path === "api/Object3D.md").text.replace(caveat, "");
  assert.equal(scriptedSupport(context, scriptedAnswer), "missing_required_evidence");
  const intact = recordedInput("I2").context;
  assert.equal(scriptedSupport(intact, { ...scriptedAnswer, text: "Parent scale is unrestricted." }), "unsupported_answer");
  assert.equal(scriptedSupport(intact, { ...scriptedAnswer, citations: [answerLinks[0]] }), "wrong_source_link");
});

test("readback CLI emits the compact view and refuses invalid requests", () => {
  const script = fileURLToPath(new URL("../../scripts/retrieval-readback.mjs", import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const selected = invoke("--case", "I2");
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout), projectReadback(recordedInput("I2")));
  assert.equal(Buffer.byteLength(selected.stdout, "utf8"), 256);
  const unobserved = invoke("--case", "I2", "--scope", "browser:not-loaded");
  assert.equal(unobserved.status, 0, unobserved.stderr);
  assert.equal(JSON.parse(unobserved.stdout).status, "not_checked");
  assert.equal(JSON.parse(unobserved.stdout).evidence_pointer, null);
  for (const args of [["--case"], ["--case", "unknown"], ["--expand"], ["--scope", "browser:local", "--scope", "browser:local"]]) {
    const invalid = invoke(...args);
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.stdout, "");
  }
});

const narrowSpans = [
  { path: "api/BufferGeometry.md", start_line: 253, end_line: 255 },
  { path: "api/Object3D.md", start_line: 414, end_line: 418 },
];

function narrowInput() {
  return { comparisonBytes, requestedQuery: "BufferGeometry lookAt", requestedScope: ["browser:local"],
    evidencePointer: evidencePointers.I2,
    sources: Object.fromEntries(narrowSpans.map(({ path }) => [path, documents.get(path).content])) };
}

function directRangeFrames() {
  return narrowSpans.map(({ path, start_line, end_line }) => JSON.stringify({
    source_url: pinnedRoot + "corpora/threejs-docs/vault/" + path + "#L" + start_line + "-L" + end_line,
    text: documents.get(path).content.split("\n").slice(start_line - 1, end_line).join("\n"),
  }) + "\n");
}

function retainedContextPointer(id) {
  const ref = readRecordedCase(comparison, id).row.context_ref;
  const lines = comparisonBytes.toString("utf8").split("\n");
  const start = lines.indexOf('    "' + ref + '": {');
  assert.ok(start >= 0);
  let end = start + 1;
  while (!/^    },?$/.test(lines[end])) end += 1;
  return pinnedRoot + "docs/dev/retrieval-reach-pilot.json#L" + (start + 1) + "-L" + (end + 1);
}

test("narrow I2 packet contains only two source-bound excerpts of selected chunks", () => {
  const input = narrowInput();
  const packet = createI2EvidencePacket(input);
  assert.equal(verifyI2EvidencePacket(packet, input), packet);
  assert.equal(packet.query, "BufferGeometry lookAt");
  assert.equal(packet.query_id, "reach-13");
  assert.deepEqual(packet.scope, ["browser:local"]);
  assert.equal(packet.context_sha256, recordedInput("I2").row.context_ref);
  assert.deepEqual(packet.excerpts.map((item) => Buffer.byteLength(item.text, "utf8")), [249, 188]);
  assert.deepEqual(packet.excerpts.map(({ path, start_line, end_line }) => ({ path, start_line, end_line })), narrowSpans);
  assert.deepEqual(packet.excerpts.map((item) => item.source_url), answerLinks);
  for (const item of packet.excerpts) {
    const chunk = recordedInput("I2").context.chunks.find((entry) => entry.id === item.chunk_id);
    assert.equal(chunk.path, item.path);
    assert.ok(chunk.text.includes(item.text));
  }
});

test("narrow fetch rejects valid-looking pointers for the wrong query or source span", () => {
  const input = narrowInput();
  assert.throws(() => createI2EvidencePacket({ ...input, evidencePointer: retainedContextPointer("I1") }), /pointer query\/span mismatch/u);
  assert.throws(() => createI2EvidencePacket({ ...input, evidencePointer: evidencePointers.I2.replace("#L4643", "#L4644") }), /pointer query\/span mismatch/u);
  assert.throws(() => createI2EvidencePacket({ ...input, evidencePointer: answerLinks[1].replace("-L418", "-L417") }), /pointer query\/span mismatch/u);
  assert.throws(() => createI2EvidencePacket({ ...input, requestedQuery: "TextureLoader manager" }), /query mismatch/u);
  assert.throws(() => createI2EvidencePacket({ ...input, requestedScope: ["browser:not-loaded"] }), /scope mismatch/u);
});

test("packet verification rejects changed bindings, text, citations and extra excerpts", () => {
  const input = narrowInput();
  const original = createI2EvidencePacket(input);
  const mutations = [
    (packet) => { packet.query = "TextureLoader manager"; },
    (packet) => { packet.query_id = "reach-9"; },
    (packet) => { packet.scope = ["browser:not-loaded"]; },
    (packet) => { packet.context_sha256 = recordedInput("I1").row.context_ref; },
    (packet) => { packet.excerpts[0].chunk_id = recordedInput("I2").context.chunks[1].id; },
    (packet) => { packet.excerpts[0].path = "api/Object3D.md"; },
    (packet) => { packet.excerpts[1].end_line = 417; },
    (packet) => { packet.excerpts[1].source_url = answerLinks[1].replace("-L418", "-L417"); },
    (packet) => { packet.excerpts[1].text = packet.excerpts[1].text.replace(caveat, ""); },
    (packet) => { packet.excerpts.pop(); },
    (packet) => { packet.excerpts.push(packet.excerpts[0]); },
    (packet) => { packet.answer = scriptedAnswer; },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() => verifyI2EvidencePacket(changed, input), /packet query\/scope\/chunk\/source-span\/text mismatch/u);
  }
});

test("narrow extraction rejects stale comparison and source bytes before returning evidence", () => {
  const input = narrowInput();
  assert.throws(() => createI2EvidencePacket({ ...input, comparisonBytes: Buffer.concat([comparisonBytes, Buffer.from(" ")]) }), /comparison hash mismatch/u);
  const changed = { ...input, sources: { ...input.sources, "api/Object3D.md": "\n" + input.sources["api/Object3D.md"] } };
  assert.throws(() => createI2EvidencePacket(changed), /source hash mismatch/u);
});

test("A full context, B narrow packet and C known direct ranges pass the same support grader", () => {
  const input = narrowInput();
  const packet = verifyI2EvidencePacket(createI2EvidencePacket(input), input);
  const direct = directRangeFrames().map((frame, index) => ({ path: narrowSpans[index].path, ...JSON.parse(frame) }));
  const views = [recordedInput("I2").context, { chunks: packet.excerpts }, { chunks: direct }];
  for (const view of views) {
    assert.equal(scriptedSupport(view, scriptedAnswer), "supported");
    assert.equal(scriptedSupport(view, { ...scriptedAnswer, text: "Geometry and object lookAt have no distinction or parent-scale limit." }), "unsupported_answer");
    assert.equal(scriptedSupport(view, { ...scriptedAnswer, citations: [answerLinks[0]] }), "wrong_source_link");
    const dropped = structuredClone(view);
    dropped.chunks.find((item) => item.path === "api/Object3D.md").text =
      dropped.chunks.find((item) => item.path === "api/Object3D.md").text.replace(caveat, "");
    assert.equal(scriptedSupport(dropped, scriptedAnswer), "missing_required_evidence");
  }
});

test("narrow delivery counts all framing and separates repeated cold producer reads", () => {
  const input = narrowInput();
  const packet = createI2EvidencePacket(input);
  const readbackBytes = Buffer.byteLength(JSON.stringify(projectReadback(recordedInput("I2"))) + "\n", "utf8");
  const packetBytes = Buffer.byteLength(JSON.stringify(packet) + "\n", "utf8");
  const directFrames = directRangeFrames();
  const directBytes = directFrames.reduce((sum, frame) => sum + Buffer.byteLength(frame, "utf8"), 0);
  const bodyBytes = packet.excerpts.reduce((sum, item) => sum + Buffer.byteLength(item.text, "utf8"), 0);
  const sourceBytes = Object.values(input.sources).reduce((sum, source) => sum + Buffer.byteLength(source, "utf8"), 0);
  assert.equal(bodyBytes, 437);
  assert.equal(readbackBytes, 256);
  assert.equal(packetBytes, 1244);
  assert.equal(sourceBytes, 33307);
  assert.equal(comparisonBytes.length, 323656);
  assert.ok(readbackBytes + packetBytes < 5450);
  console.log(JSON.stringify({ lab_narrow_cost: {
    lane: "retained-evidence-delivery-serialization",
    A: { delivered_payloads: 1, utf8_bytes: 5450 },
    B: { delivered_payloads: 2, readback_utf8_bytes: readbackBytes, packet_utf8_bytes: packetBytes,
      excerpt_body_utf8_bytes: bodyBytes, packet_framing_utf8_bytes: packetBytes - bodyBytes,
      total_utf8_bytes: readbackBytes + packetBytes,
      cold_data_file_reads: 4, cold_data_file_bytes: 2 * comparisonBytes.length + sourceBytes },
    C: { delivered_payloads: 2, excerpt_body_utf8_bytes: bodyBytes,
      framed_utf8_bytes: directBytes, framing_utf8_bytes: directBytes - bodyBytes,
      connector_internal_reads: "unknown" },
    model_tokens: null, answer_model: "not_run", fresh_worker: "not_run" } }));
});

test("narrow I2 fetch does not mutate or promote D1 and I1 reach", () => {
  const before = ["D1", "I1"].map((id) => JSON.stringify(projectReadback(recordedInput(id))));
  const input = narrowInput();
  createI2EvidencePacket(input);
  verifyI2EvidencePacket(createI2EvidencePacket(input), input);
  assert.deepEqual(["D1", "I1"].map((id) => JSON.stringify(projectReadback(recordedInput(id)))), before);
  assert.equal(projectReadback(recordedInput("D1")).status, "eligible_only");
  assert.equal(projectReadback(recordedInput("I1")).status, "candidate_only");
});

test("narrow CLI follows the existing readback once and refuses invalid selectors", () => {
  const script = fileURLToPath(new URL("../../scripts/retrieval-evidence.mjs", import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const readback = projectReadback(recordedInput("I2"));
  const output = invoke("--pointer", readback.evidence_pointer, "--query", "BufferGeometry lookAt", "--scope", "browser:local");
  assert.equal(output.status, 0, output.stderr);
  assert.equal(Buffer.byteLength(output.stdout, "utf8"), 1244);
  assert.deepEqual(JSON.parse(output.stdout), createI2EvidencePacket(narrowInput()));
  for (const args of [
    [], ["--pointer"], ["--pointer", retainedContextPointer("I1")],
    ["--pointer", evidencePointers.I2.replace("#L4643", "#L4644")],
    ["--pointer", evidencePointers.I2, "--query", "TextureLoader manager"],
    ["--pointer", evidencePointers.I2, "--scope", "browser:not-loaded"],
    ["--pointer", evidencePointers.I2, "--pointer", evidencePointers.I2],
    ["--unknown", "value"],
  ]) {
    const invalid = invoke(...args);
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.stdout, "");
  }
});

// These synthetic prefix-oracle tests exercise diagnostics only, not Alpha retrieval.
function diagnosticCandidate(id, source, cost = 1, score = 225000) {
  return { record: { id, source_id: source, path: id + ".md", text: id, diagnostic_cost: cost },
    score_micro: score };
}

function diagnosticFixture(pool, winners, { budget = 10, maxPerSource = 2 } = {}) {
  const known = new Map(pool.map((item) => [item.record.id, new Set([item.record.id])]));
  const core = {
    tokens: (text) => [text],
    estimatedContextTokens: (item) => item.record.diagnostic_cost,
    aspectCoverageScore: () => 0,
    compareUnicodeScalars: (left, right) => left < right ? -1 : left > right ? 1 : 0,
    // Fixed expected prefixes, deliberately independent of the diagnostic comparator.
    selectResults: (_pool, _query, _known, topK) => ({ selected: winners.slice(0, topK) }),
  };
  return { args: [pool, new Set(["query"]), known, winners.length, budget,
    { max_per_source: maxPerSource }, { aspect_coverage_weight: 100000 }],
  selection: { selected: winners }, core };
}

test("synthetic diagnostic preserves source-limit and new-source gate precedence over fit", () => {
  const target = diagnosticCandidate("target", "a", 15);
  const first = diagnosticCandidate("first", "a", 2, 350000);
  const second = diagnosticCandidate("second", "b", 2);
  for (const [maxPerSource, expectedSkip] of [[1, "max_per_source"], [2, "prefer_new_source"]]) {
    const fixture = diagnosticFixture([target, first, second], [first, second], { maxPerSource });
    const rounds = explainSelection(fixture.args, fixture.selection, "target", fixture.core);
    assert.equal(rounds[0].target.skip_reason, "estimated_context_budget");
    assert.equal(rounds[1].target.skip_reason, expectedSkip);
    assert.equal(rounds[1].has_new_source_that_fits, true);
    assert.equal(rounds[1].target.source_count_before, 1);
    assert.equal(rounds[1].target.fits, false);
    assert.equal(rounds[1].target.rank_key, null);
  }
});

test("synthetic diagnostic rejects estimated fit before evaluating the target rank", () => {
  const target = diagnosticCandidate("target", "b", 11, 1000000);
  const winner = diagnosticCandidate("winner", "a");
  const fixture = diagnosticFixture([target, winner], [winner]);
  fixture.core.aspectCoverageScore = (_query, terms) => {
    assert.equal(terms.has("target"), false, "an oversized target must not reach scoring");
    return 0;
  };
  const [round] = explainSelection(fixture.args, fixture.selection, "target", fixture.core);
  assert.equal(round.target.estimated_total_if_selected, 11);
  assert.equal(round.target.skip_reason, "estimated_context_budget");
  assert.equal(round.target.rank_key, null);
  assert.equal(round.target_rank_among_admissible, null);
  assert.equal(round.decisive_field, "estimated_context_budget");
});

test("synthetic diagnostic uses source ID to resolve a score tie regardless of pool order", () => {
  const target = diagnosticCandidate("target", "b");
  const winner = diagnosticCandidate("winner", "a");
  const fixture = diagnosticFixture([target, winner], [winner]);
  const [round] = explainSelection(fixture.args, fixture.selection, "target", fixture.core);
  assert.deepEqual(round.winner.rank_key, [-225000, -225000, "a", "winner"]);
  assert.deepEqual(round.target.rank_key, [-225000, -225000, "b", "target"]);
  assert.equal(round.decisive_field, "source_id");
  assert.equal(round.target_rank_among_admissible, 2);
});

test("synthetic diagnostic uses record ID only after tied source and scores", () => {
  const target = diagnosticCandidate("b-target", "same-source");
  const winner = diagnosticCandidate("a-winner", "same-source");
  const fixture = diagnosticFixture([target, winner], [winner]);
  const [round] = explainSelection(fixture.args, fixture.selection, "b-target", fixture.core);
  assert.equal(round.decisive_field, "record_id");
  assert.equal(round.target_rank_among_admissible, 2);
  assert.equal(round.target.skip_reason, null);
});

test("synthetic diagnostic rejects a mismatched prefix oracle", () => {
  const target = diagnosticCandidate("target", "b");
  const winner = diagnosticCandidate("winner", "a");
  const fixture = diagnosticFixture([target, winner], [winner]);
  fixture.core.selectResults = () => ({ selected: [target] });
  assert.throws(() => explainSelection(fixture.args, fixture.selection, "target", fixture.core),
    /real selector prefix mismatch/u);
});

test("synthetic diagnostic rejects an asserted winner with a worse admitted key", () => {
  const target = diagnosticCandidate("target", "c", 1, 100000);
  const declared = diagnosticCandidate("declared", "b");
  const better = diagnosticCandidate("better", "a", 1, 350000);
  const fixture = diagnosticFixture([target, declared, better], [declared]);
  assert.throws(() => explainSelection(fixture.args, fixture.selection, "target", fixture.core),
    /derived rank keys disagree with the real winner/u);
});

test("synthetic diagnostic recomputes aspect coverage from prefixes without reusing final scores", () => {
  const target = diagnosticCandidate("target", "c", 1, 200000);
  const first = diagnosticCandidate("first", "a", 1, 250000);
  const second = diagnosticCandidate("second", "b");
  const deliveredFirst = { ...first, score_micro: 350000 };
  const fixture = diagnosticFixture([target, first, second], [deliveredFirst, second]);
  fixture.args[1] = new Set(["x", "y"]);
  fixture.args[2] = new Map([["target", new Set(["y"])], ["first", new Set(["x", "y"])],
    ["second", new Set(["y"])]]);
  fixture.core.aspectCoverageScore = (query, terms, covered) =>
    [...terms].filter((term) => query.has(term) && !covered.has(term)).length * 500000;
  const rounds = explainSelection(fixture.args, fixture.selection, "target", fixture.core);
  assert.equal(rounds[0].winner.base_score_micro, 250000);
  assert.equal(rounds[0].winner.rank_score_micro, 350000);
  assert.equal(rounds[0].target.aspect_coverage_micro, 500000);
  assert.deepEqual(rounds[1].covered_query_terms, ["x", "y"]);
  assert.equal(rounds[1].target.aspect_coverage_micro, 0);
  assert.equal(rounds[1].target.rank_score_micro, 200000);
});
const i1Expected = expected.cases.find((entry) => entry.id === "I1");
const i1Target = "e30d3fc8d69f5cc6dd3f30b4c64a60d4dbbe17e8908036502b0df63a0a56a78f";
const i1AnswerLinks = i1Expected.required_passages.map((passage) =>
  pinnedRoot + "corpora/threejs-docs/vault/" + passage.path + "#L" + passage.start_line + "-L" + passage.end_line);
const i1Answer = {
  text: "TextureLoader's constructor accepts a manager parameter. Loader.manager defaults to DefaultLoadingManager.",
  citations: i1AnswerLinks,
};

function recoveryInput() {
  return { comparisonBytes, sourceBytes: Buffer.from(documents.get(loaderPath).content, "utf8"),
    requestedQuery: "TextureLoader manager", requestedScope: ["browser:local"],
    candidateId: i1Target, evidencePointer: evidencePointers.I1 };
}

// Supplemental delivery is graded separately; this never manufactures a selected receipt.
function supplementalView(original, packet, input) {
  verifyI1RecoveryPacket(packet, input);
  assert.equal(packet.context_sha256, hash(JSON.stringify(original.context)), "supplemental context hash mismatch");
  assert.equal(packet.query_id, original.context.query_id, "supplemental query ID mismatch");
  assert.equal(packet.query, original.context.query, "supplemental query mismatch");
  assert.deepEqual(packet.scope, original.scope, "supplemental scope mismatch");
  assert.deepEqual([...original.citations.map((item) => item.source_url), packet.evidence.source_url],
    i1AnswerLinks, "delivered exact citations mismatch");
  assert.deepEqual(original, createI1SelectedDelivery(input), "original selected delivery changed");
  return { chunks: [...original.context.chunks, { path: packet.evidence.path, text: packet.evidence.text }] };
}

test("I1 recovery binds only the missing candidate passage to the retained query and source span", () => {
  const input = recoveryInput();
  const captured = recordedInput("I1");
  const packet = createI1RecoveryPacket(input);
  assert.equal(verifyI1RecoveryPacket(packet, input), packet);
  assert.equal(packet.query, captured.row.query);
  assert.equal(packet.query_id, captured.context.query_id);
  assert.equal(packet.context_sha256, captured.row.context_ref);
  assert.equal(packet.observation_sha256, captured.row.observation_ref);
  assert.deepEqual(packet.scope, ["browser:local"]);
  assert.equal(packet.retrieval_status, "candidate_only");
  assert.equal(packet.delivery, "follow_up");
  assert.ok(captured.observation.candidate_ids.includes(i1Target));
  assert.equal(captured.observation.context_selected_ids.includes(i1Target), false);
  assert.deepEqual(packet.evidence, { candidate_id: i1Target, path: loaderPath,
    start_line: 23, end_line: 27, source_url: i1AnswerLinks[1],
    text: documents.get(loaderPath).content.split("\n").slice(22, 27).join("\n") });
  assert.equal(Buffer.byteLength(packet.evidence.text, "utf8"), 88);
});

test("I1 recovery rejects wrong query, scope, valid candidate record and pinned record/span pointers", () => {
  const input = recoveryInput();
  const differentCandidate = recordedInput("I1").observation.candidate_ids.find((id) => id !== i1Target);
  assert.ok(differentCandidate);
  assert.throws(() => createI1RecoveryPacket({ ...input, requestedQuery: "BufferGeometry lookAt" }), /query mismatch/u);
  for (const requestedScope of [["browser:not-loaded"], ["browser:local", "browser:not-loaded"]]) {
    assert.throws(() => createI1RecoveryPacket({ ...input, requestedScope }), /scope mismatch/u);
  }
  assert.throws(() => createI1RecoveryPacket({ ...input, candidateId: differentCandidate }), /candidate record mismatch/u);
  for (const evidencePointer of [i1AnswerLinks[0], evidencePointers.I2,
    evidencePointers.I1.replace("-L27", "-L26"), evidencePointers.I1.replace(readbackRef, "main")]) {
    assert.throws(() => createI1RecoveryPacket({ ...input, evidencePointer }), /pointer record\/source-span mismatch/u);
  }
});

test("I1 recovery rejects changed comparison and source bytes even when the passage remains present", () => {
  const input = recoveryInput();
  assert.throws(() => createI1RecoveryPacket({ ...input,
    comparisonBytes: Buffer.concat([comparisonBytes, Buffer.from(" ")]) }), /comparison hash mismatch/u);
  assert.throws(() => createI1RecoveryPacket({ ...input,
    sourceBytes: Buffer.concat([input.sourceBytes, Buffer.from("\n")]) }), /source hash mismatch/u);
});

test("I1 packet validation rejects changed binding, missing citation, altered evidence and extra fields", () => {
  const input = recoveryInput();
  const original = createI1RecoveryPacket(input);
  const mutations = [
    (packet) => { packet.query = "BufferGeometry lookAt"; },
    (packet) => { packet.query_id = recordedInput("I2").context.query_id; },
    (packet) => { packet.scope = ["browser:not-loaded"]; },
    (packet) => { packet.context_sha256 = recordedInput("I2").row.context_ref; },
    (packet) => { packet.observation_sha256 = recordedInput("D1").row.observation_ref; },
    (packet) => { packet.retrieval_status = "selected"; },
    (packet) => { packet.delivery = "selected_context"; },
    (packet) => { packet.evidence.candidate_id = recordedInput("I1").observation.candidate_ids[0]; },
    (packet) => { packet.evidence.path = texturePath; },
    (packet) => { packet.evidence.end_line = 26; },
    (packet) => { packet.evidence.source_url = i1AnswerLinks[0]; },
    (packet) => { delete packet.evidence.source_url; },
    (packet) => { packet.evidence.text = "The manager is unspecified."; },
    (packet) => { packet.evidence.extra = "unrequested passage"; },
    (packet) => { packet.answer = i1Answer; },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() => verifyI1RecoveryPacket(changed, input),
      /packet query\/scope\/record\/source-span\/text mismatch/u);
  }
  assert.equal(verifyI1RecoveryPacket(original, input), original);
});

test("I1 original context fails while its unchanged selected chunks plus one verified follow-up pass", () => {
  const input = recoveryInput();
  const original = createI1SelectedDelivery(input);
  const captured = recordedInput("I1");
  const packet = createI1RecoveryPacket(input);
  assert.deepEqual(original.context, captured.context);
  assert.equal(original.context.chunks.length, 8);
  assert.deepEqual(original.citations, [{ record_id: captured.context.chunks[0].id, source_url: i1AnswerLinks[0] }]);
  assert.equal(scriptedSupport(original.context, i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  const delivered = supplementalView(original, packet, input);
  assert.deepEqual(delivered.chunks.slice(0, 8), original.context.chunks);
  assert.equal(delivered.chunks.length, 9);
  assert.equal(scriptedSupport(delivered, i1Answer, i1Expected, i1Answer), "supported");
  assert.equal(original.retrieval_status, "candidate_only");
  assert.equal(packet.retrieval_status, "candidate_only");
});

test("I1 support requires both delivered citations and validates the recovery before composing a view", () => {
  const input = recoveryInput();
  const original = createI1SelectedDelivery(input);
  const packet = createI1RecoveryPacket(input);
  assert.throws(() => supplementalView({ ...original, context: recordedInput("I2").context }, packet, input),
    /supplemental context hash mismatch/u);
  assert.throws(() => supplementalView({ ...original, scope: ["browser:not-loaded"] }, packet, input),
    /supplemental scope mismatch/u);
  for (const citation of [[], [{ ...original.citations[0], source_url: i1AnswerLinks[1] }]]) {
    assert.throws(() => supplementalView({ ...original, citations: citation }, packet, input),
      /delivered exact citations mismatch/u);
  }
  for (const source_url of [undefined, i1AnswerLinks[0]]) {
    const changed = structuredClone(packet);
    if (source_url === undefined) delete changed.evidence.source_url;
    else changed.evidence.source_url = source_url;
    assert.throws(() => supplementalView(original, changed, input),
      /packet query\/scope\/record\/source-span\/text mismatch/u);
  }
});

test("I1 support rejects either dropped passage, either missing answer citation and an unsupported answer", () => {
  const input = recoveryInput();
  const view = supplementalView(createI1SelectedDelivery(input), createI1RecoveryPacket(input), input);
  for (const path of [texturePath, loaderPath]) {
    const dropped = { chunks: view.chunks.filter((chunk) => chunk.path !== path) };
    assert.equal(scriptedSupport(dropped, i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  }
  for (const keptCitation of i1AnswerLinks) {
    assert.equal(scriptedSupport(view, { ...i1Answer, citations: [keptCitation] }, i1Expected, i1Answer), "wrong_source_link");
  }
  assert.equal(scriptedSupport(view, { ...i1Answer, text: "The default manager is undefined." },
    i1Expected, i1Answer), "unsupported_answer");
});

test("I1 recovery preserves original observation, selected context, readback status and D1/I2 controls", () => {
  const input = recoveryInput();
  const frozen = JSON.stringify({ comparison, expected, queries });
  const before = ["D1", "I1", "I2"].map((id) => ({
    readback: projectReadback(recordedInput(id)), context: recordedInput(id).context,
    observation: recordedInput(id).observation, evaluation: recordedInput(id).evaluation,
  }));
  const original = createI1SelectedDelivery(input);
  const serializedOriginal = JSON.stringify(original);
  supplementalView(original, createI1RecoveryPacket(input), input);
  assert.equal(JSON.stringify(original), serializedOriginal);
  assert.equal(JSON.stringify({ comparison, expected, queries }), frozen);
  assert.deepEqual(["D1", "I1", "I2"].map((id) => ({
    readback: projectReadback(recordedInput(id)), context: recordedInput(id).context,
    observation: recordedInput(id).observation, evaluation: recordedInput(id).evaluation,
  })), before);
  assert.deepEqual(before.map((item) => item.readback.status), ["eligible_only", "candidate_only", "selected"]);
  assert.equal(before[1].evaluation.evidence_complete, false);
});

test("I1 delivery replay counts common framing, the recovery payload and separate cold producer inputs", () => {
  const input = recoveryInput();
  const original = createI1SelectedDelivery(input);
  const packet = createI1RecoveryPacket(input);
  const originalBytes = Buffer.byteLength(JSON.stringify(original) + "\n", "utf8");
  const packetBytes = Buffer.byteLength(JSON.stringify(packet) + "\n", "utf8");
  const originalBodyBytes = original.context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text, "utf8"), 0);
  const extraBodyBytes = Buffer.byteLength(packet.evidence.text, "utf8");
  assert.equal(originalBytes, 3516);
  assert.equal(packetBytes, 716);
  assert.equal(originalBodyBytes, 1004);
  assert.equal(extraBodyBytes, 88);
  assert.equal(input.sourceBytes.length, 3661);
  assert.equal(comparisonBytes.length, 323656);
  console.log(JSON.stringify({ lab_i1_recovery: {
    lane: "retained-selected-context-plus-targeted-follow-up-delivery-replay",
    original: { visible_reads: 1, delivered_utf8_bytes: originalBytes, body_utf8_bytes: originalBodyBytes,
      framing_utf8_bytes: originalBytes - originalBodyBytes, support: "missing_required_evidence", passed: 0, failed: 1 },
    supplemental: { visible_reads: 2, extra_fetches: 1, extra_utf8_bytes: packetBytes,
      extra_body_utf8_bytes: extraBodyBytes, extra_framing_utf8_bytes: packetBytes - extraBodyBytes,
      total_utf8_bytes: originalBytes + packetBytes, support: "supported", passed: 1, failed: 0,
      retrieval_status: "candidate_only", recovery: "recovered_by_follow_up" },
    cold_inputs_from_cli_contract: {
      original_reads: 1, original_bytes: comparisonBytes.length,
      extra_recovery_reads: 2, extra_recovery_bytes: comparisonBytes.length + input.sourceBytes.length,
      combined_reads: 3, combined_bytes: 2 * comparisonBytes.length + input.sourceBytes.length,
    },
    measured_tokens: null, answer_model: "not_run", fresh_worker: "not_run",
  } }));
});

test("I1 recovery CLI emits the two delivery frames and rejects incomplete or mismatched requests", () => {
  const input = recoveryInput();
  const script = fileURLToPath(new URL("../../scripts/retrieval-recovery.mjs", import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const args = ["--query", input.requestedQuery, "--scope", "browser:local",
    "--record", i1Target, "--pointer", input.evidencePointer];
  const replace = (flag, value) => args.map((arg, index) => index > 0 && args[index - 1] === flag ? value : arg);
  const selected = invoke("--selected-context");
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout), createI1SelectedDelivery(input));
  assert.equal(Buffer.byteLength(selected.stdout, "utf8"), 3516);
  const recovered = invoke(...args);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.deepEqual(JSON.parse(recovered.stdout), verifyI1RecoveryPacket(createI1RecoveryPacket(input), input));
  assert.equal(Buffer.byteLength(recovered.stdout, "utf8"), 716);
  for (const invalid of [
    [], ["--query"], args.slice(0, -2), ["--selected-context", ...args],
    replace("--query", "BufferGeometry lookAt"), replace("--scope", "browser:not-loaded"),
    replace("--record", recordedInput("I1").observation.candidate_ids[0]),
    replace("--pointer", i1AnswerLinks[0]), replace("--pointer", input.evidencePointer.replace("-L27", "-L26")),
    [...args, "--scope", "browser:local"], [...args, "--unknown", "value"],
  ]) {
    const result = invoke(...invalid);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  }
});


const blindReceiptBytes = await readFile(new URL("../../../../docs/dev/retrieval-blind-i1.json", import.meta.url));
const blindReceipt = JSON.parse(blindReceiptBytes);
const blindI1 = blindReceipt.captured.find((entry) => entry.control === "I1");
const blindI2 = blindReceipt.captured.find((entry) => entry.control === "I2");
const blindWrongScope = blindReceipt.captured.find((entry) => entry.control === "wrong_scope");

test("blind capture preserves the allowed chooser inputs and one locked request", () => {
  assert.equal(hash(blindReceiptBytes), "2c39a1e99bceffa34ddae51ef60427c365305005e7977432f54ee7607ba76e8d");
  assert.equal(blindReceipt.source_ref, "6d6ca509a25234c10848cc9aa2ab987f16bd5771");
  assert.equal(blindReceipt.worker, "not_run");
  for (const entry of [blindI1, blindI2]) {
    assert.deepEqual(Object.keys(entry.input), ["query", "checked_scope", "selected_context"]);
    assert.deepEqual(entry.input.selected_context, recordedInput(entry.control).context);
    assert.deepEqual(entry.input.checked_scope, recordedInput(entry.control).row.options.include_scopes);
    assert.equal(entry.input.query, entry.input.selected_context.query);
  }
  assert.equal(blindI1.attempts, 1);
  assert.equal(blindI1.decision.action, "search");
  assert.equal(blindI1.request.query, blindI1.decision.query);
  assert.equal(blindI1.request.query, "LoadingManager");
  assert.deepEqual(blindI1.request.options, recordedInput("I1").row.options);
  assert.equal(hash(JSON.stringify(blindI1.request) + "\n"), blindI1.request_sha256);
});

test("blind selected output misses the required default; a candidate ID earns no support", () => {
  const original = blindI1.input.selected_context;
  const followup = { chunks: blindI1.response.results.map(({ record }) => record) };
  assert.deepEqual(blindI1.response.errors, []);
  assert.equal(blindI1.response.candidate_ids.length, 48);
  assert.equal(blindI1.response.results.length, 8);
  assert.ok(blindI1.response.candidate_ids.includes(i1Target));
  assert.equal(followup.chunks.some((record) => record.id === i1Target), false);
  for (const chunk of followup.chunks) {
    assert.ok(blindI1.response.candidate_ids.includes(chunk.id));
    assert.deepEqual(chunk.scopes, blindI1.input.checked_scope);
    assert.ok(pack.documents.find((document) => document.path === chunk.path).content.includes(chunk.text));
  }
  assert.equal(scriptedSupport(original, i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  assert.equal(scriptedSupport(followup, i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  assert.equal(scriptedSupport({ chunks: [...original.chunks, ...followup.chunks] },
    i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  // The scripted answer's evaluator-only citations cannot manufacture a delivered passage.
  assert.equal(projectReadback(recordedInput("I1")).status, "candidate_only");
  assert.equal(followup.chunks.filter((chunk) => original.chunks.some((old) => old.id === chunk.id)).length, 7);
});

test("blind stop and wrong-scope controls preserve complete evidence and scope exclusion", () => {
  assert.equal(blindI2.decision.action, "stop");
  assert.equal(blindI2.attempts, 0);
  assert.equal(blindI2.request, null);
  assert.equal(blindI2.response, null);
  assert.equal(scriptedSupport(blindI2.input.selected_context, scriptedAnswer), "supported");
  assert.equal(blindWrongScope.attempts, 1);
  assert.equal(blindWrongScope.request.query, blindI1.request.query);
  assert.deepEqual(blindWrongScope.request.options, {
    ...blindI1.request.options, include_scopes: ["browser:not-loaded"],
  });
  assert.equal(blindWrongScope.eligible_ids_summary.count, 0);
  assert.equal(blindWrongScope.eligible_ids_summary.sha256_of_compact_json, hash("[]"));
  assert.deepEqual(blindWrongScope.response.candidate_ids, []);
  assert.deepEqual(blindWrongScope.response.results, []);
  assert.deepEqual(blindWrongScope.response.errors, []);
  assert.equal(blindWrongScope.response.context_tokens, 0);
});

test("blind capture records normal-response bytes separately from source reads and support", () => {
  assert.equal(Buffer.byteLength(JSON.stringify(blindI1.input) + "\n", "utf8"), 3273);
  assert.equal(blindI1.full_response_utf8_bytes, 748387);
  assert.equal(blindI1.response_body_utf8_bytes, 1013);
  assert.equal(blindI1.response.results.reduce((sum, { record }) =>
    sum + Buffer.byteLength(record.text, "utf8"), 0), 1013);
  assert.equal(blindI1.full_response_utf8_bytes - blindI1.response_body_utf8_bytes, 747374);
  assert.equal(blindI1.eligible_ids_summary.count, 10967);
  assert.deepEqual(blindI1.eligible_ids_summary, recordedInput("I1").observation.eligible_ids_summary);
  const wrongResponse = { ...blindWrongScope.response, eligible_ids: [] };
  // JSON field order is restored to the normal core response for exact byte/hash checks.
  const orderedWrong = { results: wrongResponse.results, mode: wrongResponse.mode, eligible_ids: [],
    candidate_ids: wrongResponse.candidate_ids, context_tokens: wrongResponse.context_tokens,
    truncated: wrongResponse.truncated, semantic_state: wrongResponse.semantic_state,
    semantic_fallback_reason: wrongResponse.semantic_fallback_reason, errors: wrongResponse.errors };
  assert.equal(Buffer.byteLength(JSON.stringify(orderedWrong) + "\n", "utf8"), 188);
  assert.equal(hash(JSON.stringify(orderedWrong) + "\n"), blindWrongScope.full_response_sha256);
  assert.equal(blindReceipt.costs.evidence_reads.length, 2);
  assert.equal(blindReceipt.costs.evidence_reads.reduce((sum, read) => sum + read.bytes, 0), 3514045);
});

const menuSyntheticRevision = "a".repeat(40);

function menuSyntheticRecord(id, path = "unit/" + id + ".md", heading = id, text = "Private synthetic body " + id + ".") {
  return { id, path, text, source_id: "unit-source:" + path, scopes: ["unit:checked"], metadata: { heading } };
}

function menuSyntheticFixture(options = {}) {
  const records = options.records ?? ["selected", "first", "second"].map(id => menuSyntheticRecord(id));
  const query = "Synthetic menu query";
  const selectedIds = options.selectedIds ?? ["selected"];
  const byPath = new Map();
  for (const record of records) byPath.set(record.path, [...(byPath.get(record.path) ?? []), record.text]);
  const sources = new Map([...byPath].map(([path, texts]) =>
    [path, Buffer.from("\u{10000} prefix\n" + texts.join("\n") + "\nend\n")]));
  const context = { query, query_id: "unit-query", estimated_tokens: selectedIds.length,
    chunks: selectedIds.map(id => {
      const record = records.find(item => item.id === id);
      return { id, path: record.path, source_id: record.source_id, heading: record.metadata.heading, text: record.text };
    }) };
  return { sources, input: { query, checkedScope: ["unit:checked"], context, records,
    candidateIds: options.candidateIds ?? records.map(record => record.id),
    eligibleIds: options.eligibleIds ?? records.map(record => record.id),
    sourceRevision: menuSyntheticRevision,
    sourceHashes: new Map([...sources].map(([path, bytes]) => [path, hash(bytes)])) } };
}

function menuSyntheticRequest(session, handle = session.input.menu[0].handle) {
  return { query: session.input.query, scope: [...session.input.checked_scope], handle };
}

test("candidate menu includes every unselected pooled record, exposes only labels, and sorts Unicode scalars", async () => {
  const records = [menuSyntheticRecord("selected"),
    menuSyntheticRecord("path-astral", "unit/\u{10000}.md", "Main"),
    menuSyntheticRecord("heading-astral", "unit/shared.md", "\u{10000}"),
    menuSyntheticRecord("\u{10000}-id", "unit/same.md", "Same"),
    menuSyntheticRecord("path-bmp", "unit/\ue000.md", "Main"),
    menuSyntheticRecord("heading-bmp", "unit/shared.md", "\ue000"),
    menuSyntheticRecord("\ue000-id", "unit/same.md", "Same"),
    menuSyntheticRecord("unpooled"), { ...menuSyntheticRecord("excluded"), scopes: ["unit:elsewhere"] }];
  const fixture = menuSyntheticFixture({ records, candidateIds: records.slice(0, 7).map(record => record.id),
    eligibleIds: records.slice(0, 8).map(record => record.id) });
  const session = buildCandidateMenu(fixture.input);
  const order = ["\ue000-id", "\u{10000}-id", "heading-bmp", "heading-astral", "path-bmp", "path-astral"];
  assert.equal(session.input.menu.length, order.length);
  assert.deepEqual(Object.keys(session.input), ["query", "checked_scope", "selected_context", "menu"]);
  assert.deepEqual(session.input.selected_context, fixture.input.context);
  assert.equal(JSON.stringify(session.input.menu).includes("Private synthetic body"), false);
  for (const [index, id] of order.entries()) {
    assert.deepEqual(Object.keys(session.input.menu[index]), ["handle", "path", "heading"]);
    const fresh = buildCandidateMenu(fixture.input);
    const packet = await fetchMenuPassage(fresh, menuSyntheticRequest(fresh, fresh.input.menu[index].handle),
      async path => fixture.sources.get(path));
    assert.equal(packet.evidence.candidate_id, id);
  }
  assert.throws(() => { session.input.menu[0].path = "unit/changed.md"; }, TypeError);
  assert.throws(() => { session.input.selected_context.chunks[0].text = "changed"; }, TypeError);
});

test("candidate menu accepts all 48 rows and rejects 49 without clipping", () => {
  const rows = count => Array.from({ length: count }, (_, index) => menuSyntheticRecord("row-" + index));
  const allowed = menuSyntheticFixture({ records: rows(48), selectedIds: [] });
  assert.equal(buildCandidateMenu(allowed.input).input.menu.length, 48);
  const overflow = menuSyntheticFixture({ records: rows(49), selectedIds: [] });
  assert.throws(() => buildCandidateMenu(overflow.input), /menu row cap exceeded/u);
});

test("candidate menu byte cap counts compact JSON and LF at 8192 and 8193 bytes, including multibyte text", () => {
  for (const character of ["x", "\u{10000}"]) {
    const rows = [{ handle: "c", path: "unit/p.md", heading: "" }];
    const remaining = 8192 - Buffer.byteLength(JSON.stringify(rows) + "\n", "utf8");
    const width = Buffer.byteLength(character, "utf8");
    rows[0].heading = character.repeat(Math.floor(remaining / width)) + "x".repeat(remaining % width);
    assert.equal(Buffer.byteLength(JSON.stringify(rows), "utf8"), 8191);
    assert.doesNotThrow(() => enforceMenuCapacity(rows));
    rows[0].heading += "x";
    assert.equal(Buffer.byteLength(JSON.stringify(rows) + "\n", "utf8"), 8193);
    assert.throws(() => enforceMenuCapacity(rows), /menu byte cap exceeded/u);
  }
  const fixture = menuSyntheticFixture({ records: [menuSyntheticRecord("large", "unit/large.md", "x".repeat(8192))], selectedIds: [] });
  assert.throws(() => buildCandidateMenu(fixture.input), /menu byte cap exceeded/u);
});

test("candidate handles reject changed query, scope, pool order, pool membership, and selected IDs before source reads", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  const otherQuery = buildCandidateMenu({ ...input, query: "Changed synthetic query",
    context: { ...input.context, query: "Changed synthetic query" } });
  const otherScope = buildCandidateMenu({ ...input, checkedScope: ["unit:other"],
    records: input.records.map(record => ({ ...record, scopes: ["unit:other"] })) });
  const fewer = buildCandidateMenu({ ...input, candidateIds: input.candidateIds.filter(id => id !== "second") });
  const reordered = buildCandidateMenu({ ...input, candidateIds: [...input.candidateIds].reverse() });
  const all = buildCandidateMenu({ ...input, context: { ...input.context, chunks: [], estimated_tokens: 0 } });
  const selectedHandle = all.input.menu.find(row => row.path === "unit/selected.md").handle;
  assert.notEqual(menuBinding(session).candidate_pool_sha256, menuBinding(fewer).candidate_pool_sha256);
  assert.notEqual(menuBinding(session).candidate_pool_sha256, menuBinding(reordered).candidate_pool_sha256);
  let reads = 0;
  const read = async path => { reads += 1; return sources.get(path); };
  for (const [bound, invalid, reason] of [
    [session, { ...request, query: "Other query" }, /fetch query mismatch/u],
    [session, { ...request, scope: ["unit:other"] }, /fetch scope mismatch/u],
    [session, { ...request, path: "unit/injected.md" }, /invalid request fields/u],
    [session, { ...request, handle: "c_not_emitted" }, /handle is outside/u],
    [otherQuery, { ...request, query: otherQuery.input.query }, /handle is outside/u],
    [otherScope, { ...request, scope: [...otherScope.input.checked_scope] }, /handle is outside/u],
    [fewer, request, /handle is outside/u],
    [reordered, request, /handle is outside/u],
    [session, { ...request, handle: selectedHandle }, /handle is outside/u],
  ]) {
    await assert.rejects(fetchMenuPassage(bound, invalid, read), reason);
    assert.equal(reads, 0);
  }
  await fetchMenuPassage(session, request, read);
  assert.equal(reads, 1);
});

test("candidate fetch permits one attempt and blocks concurrent and later reads", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let reads = 0;
  const read = async path => { reads += 1; await gate; return sources.get(path); };
  const pending = fetchMenuPassage(session, request, read);
  try {
    await assert.rejects(fetchMenuPassage(session, request, read), /passage fetch already attempted/u);
    assert.equal(reads, 1);
  } finally { release(); }
  const packet = await pending;
  assert.equal(verifyMenuPacket(session, request, packet), packet);
  await assert.rejects(fetchMenuPassage(session, request, read), /passage fetch already attempted/u);
  assert.equal(reads, 1);
});

test("candidate source read failure consumes the attempt without delivering a packet", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  let reads = 0;
  await assert.rejects(fetchMenuPassage(session, request, async () => {
    reads += 1;
    throw new Error("Synthetic source failure");
  }), /Synthetic source failure/u);
  await assert.rejects(fetchMenuPassage(session, request, async path => {
    reads += 1;
    return sources.get(path);
  }), /passage fetch already attempted/u);
  assert.equal(reads, 1);
  assert.throws(() => verifyMenuPacket(session, request, {}), /no verified passage was delivered/u);
});

test("candidate fetch snapshots the chosen handle before an asynchronous source read", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  const original = structuredClone(request);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = fetchMenuPassage(session, request, async path => { await gate; return sources.get(path); });
  request.handle = session.input.menu[1].handle;
  release();
  const packet = await pending;
  assert.equal(packet.evidence.handle, original.handle);
  assert.equal(packet.evidence.path, session.input.menu[0].path);
  assert.equal(verifyMenuPacket(session, original, packet), packet);
  assert.throws(() => verifyMenuPacket(session, request, packet), /packet request mismatch/u);
});

test("candidate fetch copies frozen source pins and ignores callback hash and revision claims", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  const path = session.input.menu[0].path;
  const pinnedHash = input.sourceHashes.get(path);
  input.sourceRevision = "b".repeat(40);
  input.sourceHashes.set(path, hash("Replacement source"));
  const bytes = Object.assign(Buffer.from(sources.get(path)), {
    revision: "c".repeat(40), sha256: hash("Callback claim"), path: "unit/forged.md",
  });
  const packet = await fetchMenuPassage(session, request, async () => bytes);
  assert.equal(packet.evidence.source_content_sha256, pinnedHash);
  assert.equal(packet.evidence.path, path);
  assert.equal(packet.evidence.source_url, "https://github.com/Shoozes/rag-method-alpha/blob/"
    + menuSyntheticRevision + "/corpora/threejs-docs/vault/" + path + "#L2-L2");
});

test("candidate fetch rejects altered source bytes even when they carry their own matching hash", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  const altered = Buffer.from("Caller-chosen replacement source");
  altered.sha256 = hash(altered);
  altered.revision = "b".repeat(40);
  let reads = 0;
  await assert.rejects(fetchMenuPassage(session, request, async () => { reads += 1; return altered; }), /source hash mismatch/u);
  await assert.rejects(fetchMenuPassage(session, request, async path => {
    reads += 1;
    return sources.get(path);
  }), /passage fetch already attempted/u);
  assert.equal(reads, 1);
});

test("candidate source mapping derives whole raw lines after a non-BMP prefix and encodes the pinned path", () => {
  const record = menuSyntheticRecord("span", "unit/nested #\u{10000}.md", "Span", "First \u{10000} line\nSecond line");
  const bytes = Buffer.from("\u{10000} prefix\n" + record.text + "\ntrailer");
  const span = bindPassageSource(record, { bytes, path: record.path, revision: menuSyntheticRevision, sha256: hash(bytes) });
  assert.deepEqual(span, { start_line: 2, end_line: 3, source_content_sha256: hash(bytes), text_sha256: hash(record.text),
    source_url: "https://github.com/Shoozes/rag-method-alpha/blob/" + menuSyntheticRevision
      + "/corpora/threejs-docs/vault/unit/nested%20%23%F0%90%80%80.md#L2-L3" });
});

test("candidate source mapping rejects ambiguous, missing, and partial-line matches", () => {
  const record = menuSyntheticRecord("span", "unit/span.md", "Span", "Exact passage");
  for (const [text, reason] of [
    [record.text + "\n" + record.text, /source match is absent or ambiguous/u],
    ["Unrelated source", /source match is absent or ambiguous/u],
    ["prefix " + record.text + "\n", /source match starts inside a line/u],
    [record.text + " suffix\n", /source match ends inside a line/u],
  ]) {
    const bytes = Buffer.from(text);
    assert.throws(() => bindPassageSource(record, { bytes, path: record.path,
      revision: menuSyntheticRevision, sha256: hash(bytes) }), reason);
  }
});

test("candidate packet verification rejects returned mutations and extra fields without rereading sources", async () => {
  const { input, sources } = menuSyntheticFixture();
  const session = buildCandidateMenu(input);
  const request = menuSyntheticRequest(session);
  let reads = 0;
  const packet = await fetchMenuPassage(session, request, async path => { reads += 1; return sources.get(path); });
  const original = structuredClone(packet);
  assert.equal(verifyMenuPacket(session, request, packet), packet);
  packet.evidence.text = "Mutated returned body";
  assert.throws(() => verifyMenuPacket(session, request, packet), /packet evidence\/citation binding mismatch/u);
  for (const mutate of [
    value => { value.evidence.handle = "c_other"; },
    value => { value.evidence.candidate_id = "other-record"; },
    value => { value.evidence.source_id = "other-source"; },
    value => { value.evidence.path = "unit/other.md"; },
    value => { value.evidence.start_line += 1; },
    value => { value.evidence.source_url += "-L99"; },
    value => { value.evidence.source_content_sha256 = "0".repeat(64); },
    value => { value.evidence.text_sha256 = "0".repeat(64); },
    value => { value.query = "Changed query"; },
    value => { value.checked_scope = ["unit:other"]; },
    value => { value.candidate_pool_sha256 = "0".repeat(64); },
    value => { value.original_context_sha256 = "0".repeat(64); },
    value => { value.extra = "Unexpected field"; },
    value => { value.evidence.extra = "Unexpected field"; },
  ]) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() => verifyMenuPacket(session, request, changed), /packet evidence\/citation binding mismatch/u);
  }
  assert.throws(() => verifyMenuPacket(session, { ...request, extra: true }, original), /packet request mismatch/u);
  assert.equal(verifyMenuPacket(session, request, original), original);
  assert.equal(reads, 1);
});

const candidateMenuCaptureBytes = await readFile(new URL("../../../../docs/dev/retrieval-candidate-menu-i1.json", import.meta.url));
const candidateMenuCapture = JSON.parse(candidateMenuCaptureBytes);
const menuI1 = candidateMenuCapture.entries.find(entry => entry.control === "I1");
const menuI2 = candidateMenuCapture.entries.find(entry => entry.control === "I2");

test("retained candidate-menu capture binds the fixed rule and pre-grade chooser snapshot", () => {
  assert.equal(hash(candidateMenuCaptureBytes), "6d7745799e458a180970dff2fe5103e1bbbf36b24f79ecfdbf59d43e4f94298a");
  assert.equal(hash(JSON.stringify({ ...candidateMenuCapture, controls: [] }) + "\n"),
    "4635c94eaaee208a9f4d6866fd9af102431f8bef2e4af1b6621155214c16fd92");
  assert.equal(hash(JSON.stringify(candidateMenuCapture.rule) + "\n"), candidateMenuCapture.rule_sha256);
  assert.equal(candidateMenuCapture.rule.max_rows, 48);
  assert.equal(candidateMenuCapture.rule.max_utf8_bytes_including_compact_json_and_final_lf, 8192);
  assert.equal(candidateMenuCapture.source_ref, "3878921e6c4c9f8f27fdf7db596bb7132b7c696d");
  assert.equal(candidateMenuCapture.searches, 0);
  assert.equal(candidateMenuCapture.worker, "not_run");
  for (const entry of [menuI1, menuI2]) {
    assert.deepEqual(Object.keys(entry.input), ["query", "checked_scope", "selected_context", "menu"]);
    assert.deepEqual(entry.input.selected_context, recordedInput(entry.control).context);
    assert.deepEqual(entry.input.checked_scope, recordedInput(entry.control).row.options.include_scopes);
    assert.equal(entry.input_sha256, hash(JSON.stringify(entry.input) + "\n"));
    assert.equal(entry.binding.original_context_sha256, recordedInput(entry.control).row.context_ref);
  }
});

test("retained menus cover all original eligible unselected candidates without bodies or target hints", () => {
  for (const entry of [menuI1, menuI2]) {
    const original = recordedInput(entry.control);
    assert.deepEqual(entry.original_candidate_ids, original.observation.candidate_ids);
    assert.deepEqual(entry.original_selected_ids, original.observation.context_selected_ids);
    assert.deepEqual(entry.eligible_ids_summary, original.observation.eligible_ids_summary);
    assert.equal(entry.binding.candidate_pool_sha256, hash(JSON.stringify(entry.original_candidate_ids)));
    const unselected = entry.original_candidate_ids.filter(id => !entry.original_selected_ids.includes(id));
    assert.deepEqual(entry.menu_records.map(record => record.id).sort(), [...unselected].sort());
    assert.equal(new Set(entry.input.menu.map(row => row.handle)).size, unselected.length);
    assert.equal(entry.input.menu.length, 40);
    for (const [index, row] of entry.input.menu.entries()) {
      assert.deepEqual(Object.keys(row), ["handle", "path", "heading"]);
      assert.deepEqual(row, { handle: entry.menu_records[index].handle,
        path: entry.menu_records[index].path, heading: entry.menu_records[index].heading });
    }
  }
});

test("retained candidate-menu run surfaces the missing record but stops after the wrong chooser pick", () => {
  const surfaced = menuI1.menu_records.find(record => record.id === i1Target);
  assert.ok(surfaced);
  assert.equal(menuI1.original_candidate_ids.indexOf(i1Target) + 1, 37);
  assert.equal(menuI1.input.menu.findIndex(row => row.handle === surfaced.handle) + 1, 29);
  assert.equal(surfaced.path, "api/Loader.md");
  assert.equal(surfaced.heading, ".manager : LoadingManager");
  assert.equal(menuI1.choice.action, "fetch");
  const chosen = menuI1.menu_records.find(record => record.handle === menuI1.choice.handle);
  assert.ok(chosen);
  assert.notEqual(chosen.id, i1Target);
  assert.equal(chosen.path, "api/LoadingManager.md");
  assert.equal(chosen.heading, "new LoadingManager( onLoad : function, onProgress : function, onError : function )");
  assert.equal(menuI1.passage_fetches, 0);
  assert.equal(menuI1.request, null);
  assert.equal(menuI1.packet, null);
  assert.equal(scriptedSupport(menuI1.input.selected_context, i1Answer, i1Expected, i1Answer),
    "missing_required_evidence");
  assert.deepEqual(["D1", "I1", "I2"].map(id => projectReadback(recordedInput(id)).status),
    ["eligible_only", "candidate_only", "selected"]);
});

test("retained candidate-menu controls preserve I2 stop and reject wrong scope before source access", () => {
  assert.equal(menuI2.choice.action, "stop");
  assert.equal(menuI2.passage_fetches, 0);
  assert.equal(menuI2.request, null);
  assert.equal(menuI2.packet, null);
  assert.equal(scriptedSupport(menuI2.input.selected_context, scriptedAnswer), "supported");
  assert.equal(candidateMenuCapture.controls.length, 1);
  const control = candidateMenuCapture.controls[0];
  assert.equal(control.id, "wrong_scope");
  assert.equal(control.request.handle, menuI1.choice.handle);
  assert.equal(control.request.query, menuI1.input.query);
  assert.deepEqual(control.request.scope, ["browser:not-loaded"]);
  assert.match(control.error, /fetch scope mismatch/u);
  assert.equal(control.source_reads, 0);
  assert.equal(control.evidence, null);
});

test("retained candidate-menu costs count actual framing and no unperformed fetch", () => {
  const bytes = value => Buffer.byteLength(JSON.stringify(value) + "\n", "utf8");
  assert.equal(bytes(menuI1.input.menu), 4630);
  assert.equal(bytes(menuI1.input), 7910);
  assert.equal(bytes(menuI1.choice), 325);
  const { menu, ...withoutMenu } = menuI1.input;
  assert.equal(bytes(menu), 4630);
  assert.equal(bytes(menuI1.input) - bytes(withoutMenu), 4637);
  assert.equal(bytes(menuI1.input) + bytes(menuI1.choice), 8235);
  assert.equal(menuI1.packet === null ? 0 : bytes(menuI1.packet), 0);
  assert.equal(bytes(menuI2.input.menu), 4719);
  assert.equal(bytes(menuI2.input), 9524);
  assert.equal(bytes(menuI2.choice), 294);
  const evidenceReads = candidateMenuCapture.reads.filter(read => read.kind === "evidence");
  assert.equal(evidenceReads.length, 2);
  assert.equal(evidenceReads.reduce((sum, read) => sum + read.bytes, 0), 3514045);
  assert.equal(candidateMenuCapture.reads.filter(read => read.kind === "fetch_source").length, 0);
});

// Evaluator-only oracle frozen before chooser invocation; never included in trial inputs.
const intentOracle = [
  {
    "id": "default",
    "intent": "property_default",
    "expected_action": "fetch",
    "required_passages": [
      {
        "path": "api/TextureLoader.md",
        "start_line": 19,
        "end_line": 25,
        "text": "### new TextureLoader( manager : LoadingManager )\n\nConstructs a new texture loader.\n\n**manager**\n\nThe loading manager.",
        "text_sha256": "dadee9ad73490e846e9ced8b9189006cf1c5cbb94ee144313ba9997e23da4a20",
        "source_content_sha256": "8fec96f20d10592ddbee8382d31cdb65a850002102f1d2257a7073a9a628554c",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/TextureLoader.md#L19-L25"
      },
      {
        "path": "api/Loader.md",
        "start_line": 23,
        "end_line": 27,
        "text": "### .manager : LoadingManager\n\nThe loading manager.\n\nDefault is `DefaultLoadingManager`.",
        "text_sha256": "88478bfd025931fc8c1961920686ed20a30529393635122ebe05226126000313",
        "source_content_sha256": "b257289eb4db3446ca51d194e54e51e6c1070576a4cc7b6953e336f706dd0590",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27"
      }
    ],
    "answer": "TextureLoader's constructor accepts a manager parameter. Loader.manager defaults to DefaultLoadingManager."
  },
  {
    "id": "create",
    "intent": "constructor",
    "expected_action": "fetch",
    "required_passages": [
      {
        "path": "api/LoadingManager.md",
        "start_line": 18,
        "end_line": 32,
        "text": "### new LoadingManager( onLoad : function, onProgress : function, onError : function )\n\nConstructs a new loading manager.\n\n**onLoad**\n\nExecutes when all items have been loaded.\n\n**onProgress**\n\nExecutes when single items have been loaded.\n\n**onError**\n\nExecutes when an error occurs.",
        "text_sha256": "03e8a0757e60f60d57ad7fdcb07857fe27882f868088929806d77504f6a3f049",
        "source_content_sha256": "0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L18-L32"
      }
    ],
    "answer": "Create a loading manager with new LoadingManager(onLoad, onProgress, onError). onLoad runs when all items have loaded, onProgress when individual items have loaded, and onError when an error occurs."
  },
  {
    "id": "bare",
    "intent": "ambiguous",
    "expected_action": "clarify",
    "required_passages": [],
    "answer": null
  },
  {
    "id": "abort",
    "intent": "limitation",
    "expected_action": "fetch",
    "required_passages": [
      {
        "path": "api/LoadingManager.md",
        "start_line": 66,
        "end_line": 70,
        "text": "### .abort() : LoadingManager\n\nCan be used to abort ongoing loading requests in loaders using this manager. The abort only works if the loaders implement [Loader#abort](Loader.md#abort) and `AbortSignal.any()` is supported in the browser.\n\n**Returns:** A reference to this loading manager.",
        "text_sha256": "c822fe5f5d033a98259dba810a450db39c260d9ac97b1d4901ab5065b7cf5d3e",
        "source_content_sha256": "0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L66-L70"
      }
    ],
    "answer": "No. LoadingManager.abort only works if the loaders implement Loader.abort and the browser supports AbortSignal.any().",
    "distractor": {
      "path": "api/LoadingManager.md",
      "heading": ".abortController : AbortController",
      "reason": "The property mentions aborting ongoing requests but omits both implementation and browser support conditions."
    }
  },
  {
    "id": "complete",
    "intent": "limitation",
    "expected_action": "stop",
    "required_passages": [
      {
        "path": "api/BufferGeometry.md",
        "start_line": 253,
        "end_line": 255,
        "text": "### .lookAt( vector : Vector3 ) : BufferGeometry\n\nRotates the geometry to face a point in 3D space. This is typically done as a one time operation, and not during a loop. Use [Object3D#lookAt](Object3D.md#lookAt) for typical real-time mesh rotation.",
        "text_sha256": "e2f581c46509157572cbaf5c8b072fb15e045b77b8ce769bff57128b39e306bc",
        "source_content_sha256": "1306df46995fcb1b726d6c3d14f1eac35ebd42249f174793cb9951d96e6cd095",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L255"
      },
      {
        "path": "api/Object3D.md",
        "start_line": 414,
        "end_line": 418,
        "text": "### .lookAt( x : number | Vector3, y : number, z : number )\n\nRotates the object to face a point in world space.\n\nThis method does not support objects having non-uniformly-scaled parent(s).",
        "text_sha256": "9b9aa4e9151a81f15b08eb729db33fd669e64994d7c8bcf86a5aea803adb28c2",
        "source_content_sha256": "24c39dc52b960e513e82c3dcb111807db473c452ddd1ce7151c97a7f07bd3110",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Object3D.md#L414-L418"
      }
    ],
    "answer": "BufferGeometry.lookAt rotates geometry and is typically a one-time operation. For typical real-time mesh rotation, the docs recommend Object3D.lookAt; that method does not support objects with non-uniformly scaled parents."
  },
  {
    "id": "missing",
    "intent": "property_default",
    "expected_action": "coverage_miss",
    "required_passages": [
      {
        "path": "api/LoadingManager.md",
        "start_line": 52,
        "end_line": 56,
        "text": "### .onProgress : function | undefined\n\nExecutes when single items have been loaded.\n\nDefault is `undefined`.",
        "text_sha256": "fd07ff0776299c20b36913fc5893d992ca923e676f918e0a9ea5003cc1042940",
        "source_content_sha256": "0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6",
        "source_url": "https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56"
      }
    ],
    "answer": "LoadingManager.onProgress defaults to undefined."
  }
];

const intentCaptureBytes = await readFile(new URL("../../../../docs/dev/retrieval-intent-menu.json", import.meta.url));
const intentCapture = JSON.parse(intentCaptureBytes);
const intentWire = value => JSON.stringify(value) + "\n";
const intentBytes = value => Buffer.byteLength(intentWire(value), "utf8");
const intentPair = id => ["A", "B"].map(arm => intentCapture.entries.find(entry => entry.case_id === id && entry.arm === arm));
const intentPrior = entry => candidateMenuCapture.entries.find(prior => prior.control === entry.retained_case);

function intentMenuRecord(row) {
  const content = documents.get(row.path).content;
  const heading = content.split("\n").find(line => /^#{1,6} /u.test(line) && line.replace(/^#{1,6} /u, "") === row.heading);
  assert.ok(heading, "frozen menu heading missing from source");
  return { id: row.id, source_id: row.source_id, path: row.path,
    text: section(row.path, heading), metadata: { heading: row.heading }, scopes: ["browser:local"] };
}

function intentReplaySession(entry) {
  const prior = intentPrior(entry);
  const records = [...prior.input.selected_context.chunks.map(chunk => ({ ...chunk,
    metadata: { heading: chunk.heading }, scopes: ["browser:local"] })), ...prior.menu_records.map(intentMenuRecord)];
  // This is a bounded capture replay. The producer verified full eligibility with the pinned core.
  return buildCandidateMenu({ query: prior.input.query, checkedScope: prior.input.checked_scope,
    context: prior.input.selected_context, candidateIds: prior.original_candidate_ids,
    eligibleIds: prior.original_candidate_ids, records,
    sourceRevision: "141745b397e56a8b6ce4dcc895aafa9140b64c21",
    sourceHashes: new Map(pack.documents.map(document => [document.path, hash(document.content)])) });
}

function intentCoverage(entry, expectation) {
  const selected = entry.input.selected_context.chunks;
  return expectation.required_passages.map(passage => {
    const matches = selected.filter(chunk => chunk.path === passage.path && chunk.text.includes(passage.text));
    return { passage, selected: matches,
      // Complete context needs no candidate reconstruction (Overview can be a generated heading).
      menu_ids: matches.length ? [] : intentPrior(entry).menu_records.map(intentMenuRecord)
        .filter(record => record.path === passage.path && record.text.includes(passage.text)).map(record => record.id) };
  });
}

function intentSupport(entry, expectation, answer = null) {
  assert.equal(entry.choice_error, null);
  assert.equal(entry.fetch_error, null);
  if (expectation.expected_action === "clarify") return "needs_clarification";
  const packet = entry.packet;
  const chunks = [...entry.input.selected_context.chunks,
    ...(packet ? [{ path: packet.evidence.path, text: packet.evidence.text }] : [])];
  const reference = { text: expectation.answer, citations: expectation.required_passages.map(passage => passage.source_url) };
  const result = scriptedSupport({ chunks }, answer ?? reference, expectation, reference);
  if (result !== "supported") return result;
  // The oracle cannot mint proof: each exact answer citation must lie inside a
  // delivered, source-bound chunk (a whole-chunk locator may cover a narrower quote).
  for (const passage of expectation.required_passages) {
    const source = documents.get(passage.path).content;
    assert.equal(hash(source), passage.source_content_sha256);
    assert.equal(source.split("\n").slice(passage.start_line - 1, passage.end_line).join("\n"), passage.text);
    assert.equal(hash(passage.text), passage.text_sha256);
    const locator = pinnedRoot + "corpora/threejs-docs/vault/" + passage.path
      + "#L" + passage.start_line + "-L" + passage.end_line;
    assert.equal(passage.source_url, locator);
    const selected = entry.input.selected_context.chunks.filter(chunk => chunk.path === passage.path && chunk.text.includes(passage.text));
    const sourceInput = { path: passage.path, bytes: Buffer.from(source), sha256: hash(source),
      revision: "141745b397e56a8b6ce4dcc895aafa9140b64c21" };
    const bindings = selected.map(chunk => {
      const binding = entry.selected_citations.find(citation => citation.record_id === chunk.id);
      assert.deepEqual(binding, { record_id: chunk.id, path: chunk.path, ...bindPassageSource(chunk, sourceInput) },
        "selected citation/source binding mismatch");
      return binding;
    });
    if (packet?.evidence.path === passage.path && packet.evidence.text.includes(passage.text)) {
      const verified = bindPassageSource(packet.evidence, sourceInput);
      for (const [key, value] of Object.entries(verified)) assert.equal(packet.evidence[key], value,
        "fetched citation/source binding mismatch: " + key);
      bindings.push(packet.evidence);
    }
    assert.ok(bindings.some(binding => binding && binding.source_content_sha256 === passage.source_content_sha256
      && binding.start_line <= passage.start_line && binding.end_line >= passage.end_line), "exact answer citation has no delivered source span");
  }
  return "supported";
}

test("mechanical intent is phrase-only, normalizes text and does not resolve conflicting cues by priority", () => {
  assert.equal(mechanicalIntent("What does TextureLoader use if I don’t pass a manager?"), "property_default");
  assert.equal(mechanicalIntent("  Ｈｏｗ  do I CREATE a manager?  "), "constructor");
  assert.equal(mechanicalIntent("Does this support that browser?"), "limitation");
  assert.equal(mechanicalIntent("TextureLoader manager"), "ambiguous");
  assert.equal(mechanicalIntent("How do I create the default manager?"), "ambiguous");
  assert.equal(mechanicalIntent("Does the default support this?"), "ambiguous");
  const inaccessibleMenu = new Proxy({}, { get() { throw new Error("menu was consulted"); } });
  assert.equal(mechanicalIntent("What happens if I don't specify a value?", inaccessibleMenu), "property_default");
  for (const value of [null, undefined, 1, [], {}, "", " \n "]) assert.throws(() => mechanicalIntent(value), /user phrase is required/u);
  assert.ok(Object.isFrozen(INTENT_RULE));
});

test("intent experiment binds frozen rule, inputs, protocol and evaluator-only oracle before grading", async () => {
  assert.equal(hash(intentCaptureBytes), "412a86f32665e4b544c987783e01eae5171fd15a861c881ef81e6ca87e048e94");
  assert.equal(hash(intentWire(intentOracle)), "f4af1102c4b4e13b75bd6c36253fd94d04a042ac30ed0d57a02b1dac8a888cc7");
  assert.equal(hash(intentWire(intentOracle)), intentCapture.freeze.expectations_sha256);
  assert.equal(hash(intentWire(INTENT_RULE)), "b1cc6c4f1eb27b0bb67f8629b17d33a02193417c7507691dfc762523e546b072");
  assert.equal(hash(await readFile(new URL("../../scripts/retrieval-intent-readback.mjs", import.meta.url))),
    "59ecab04659da1ddf41ef0289edcf9edd52fa87f04ddecedc22ddee268fa0488");
  assert.deepEqual(INTENT_RULE, intentCapture.rule);
  assert.equal(hash(intentWire(intentCapture.freeze)), intentCapture.freeze_sha256);
  assert.equal(hash(intentWire(intentCapture.cases)), intentCapture.freeze.cases_sha256);
  assert.equal(hash(intentCapture.protocol), intentCapture.freeze.protocol_sha256);
  assert.equal(intentCapture.source_ref, "88816aadfc7bdb771010e466b1c23adade1b35d2");
  assert.equal(intentCapture.menu_module_sha256, candidateMenuCapture.menu_module_sha256);
  assert.equal(intentCapture.retained_menu_capture_sha256, hash(candidateMenuCaptureBytes));
  assert.equal(intentCapture.comparison_sha256, hash(comparisonBytes));
  assert.equal(intentCapture.corpus_pack_sha256, hash(packBytes));
  assert.equal(intentCapture.typecheck, "passed");
  assert.equal(intentCapture.searches, 0);
  assert.equal(intentCapture.worker, "not_run");
  assert.equal(intentCapture.answer_model, "not_run");
  assert.ok(!intentCapture.reads.some(read => read.path.includes("expectations")));
});

test("each fresh intent pair shares the exact original menu and context; only B receives a label", () => {
  for (const item of intentCapture.cases) {
    const [a, b] = intentPair(item.id);
    const { intent, ...same } = b.input;
    assert.deepEqual(same, a.input);
    assert.equal(intent, mechanicalIntent(item.user_phrase));
    assert.equal(intent, intentOracle.find(expected => expected.id === item.id).intent);
    assert.equal(Object.hasOwn(a.input, "intent"), false);
    for (const entry of [a, b]) {
      const { user_phrase, intent: ignored, ...retained } = entry.input;
      assert.equal(user_phrase, item.user_phrase);
      assert.deepEqual(retained, intentPrior(entry).input);
      assert.equal(hash(intentWire(entry.input)), entry.input_sha256);
      assert.equal(intentBytes(entry.input), entry.input_utf8_bytes);
      assert.deepEqual(Object.keys(entry.input), ["user_phrase", "query", "checked_scope", "selected_context", "menu", ...(entry.arm === "B" ? ["intent"] : [])]);
      assert.equal(entry.input.menu.length, 40);
      assert.ok(intentBytes(entry.input.menu) <= 8192);
      for (const row of entry.input.menu) assert.deepEqual(Object.keys(row), ["handle", "path", "heading"]);
      assert.ok(!JSON.stringify(entry.input).includes('"source_url"'));
    }
  }
});

test("all intent choices were locked before any fetch and the raw pre-fetch snapshot is recoverable", () => {
  const prefetch = structuredClone(intentCapture);
  prefetch.events = prefetch.events.filter(event => !["fetch_requested", "fetch_recorded", "selected_source_locators_bound_from_already_loaded_pack"].includes(event.step));
  prefetch.source_accesses = [];
  for (const entry of prefetch.entries) {
    entry.request = null; entry.packet = null; entry.fetch_error = null;
    entry.passage_fetches = 0; entry.source_accesses = []; entry.selected_citations = null;
  }
  assert.equal(hash(intentWire(prefetch)), "0173aa229abb91e54f04603039ae52572a759517137b9334d9a4ffb5de47d29a");
  const events = intentCapture.events;
  const firstFetch = events.findIndex(event => event.step === "fetch_requested");
  assert.equal(events.slice(0, firstFetch).filter(event => event.step === "choice_locked").length, 12);
  assert.equal(events.filter(event => event.step === "choice_locked").length, 12);
  for (const entry of intentCapture.entries) {
    assert.deepEqual(JSON.parse(entry.choice_raw), entry.choice);
    assert.equal(entry.choice_error, null);
    assert.equal(entry.fetch_error, null);
    assert.equal(entry.passage_fetches, entry.choice.action === "fetch" ? 1 : 0);
    const event = events.find(event => event.step === "choice_locked" && event.trial === entry.trial);
    assert.equal(event.raw_sha256, hash(entry.choice_raw));
  }
});

test("recorded intent fetches replay through the unchanged private guard and exact pinned source bytes", async () => {
  for (const entry of intentCapture.entries) {
    let reads = 0;
    if (entry.packet) {
      const session = intentReplaySession(entry);
      assert.deepEqual(menuBinding(session), entry.binding);
      assert.deepEqual(session.input, intentPrior(entry).input);
      assert.deepEqual(entry.request, { query: session.input.query, scope: session.input.checked_scope, handle: entry.choice.handle });
      const packet = await fetchMenuPassage(session, entry.request, async path => {
        reads++; return Buffer.from(documents.get(path).content);
      });
      assert.deepEqual(packet, entry.packet);
      assert.equal(verifyMenuPacket(session, entry.request, packet), packet);
      assert.equal(reads, 1);
      assert.equal(packet.delivery, "follow_up");
      await assert.rejects(fetchMenuPassage(session, entry.request, async () => { reads++; }), /already attempted/u);
      assert.equal(reads, 1);
    } else {
      assert.deepEqual(entry.binding, intentPrior(entry).binding);
      assert.equal(entry.request, null);
      assert.equal(entry.choice.action, "stop");
      assert.equal(reads, 0);
    }
    for (const chunk of entry.input.selected_context.chunks) {
      const expectedBinding = bindPassageSource(chunk, { path: chunk.path,
        bytes: Buffer.from(documents.get(chunk.path).content),
        sha256: hash(documents.get(chunk.path).content), revision: "141745b397e56a8b6ce4dcc895aafa9140b64c21" });
      assert.deepEqual(entry.selected_citations.find(citation => citation.record_id === chunk.id),
        { record_id: chunk.id, path: chunk.path, ...expectedBinding });
    }
  }
});

test("a displayed intent question cannot replace the retained query or widen the fetch scope", async () => {
  const entry = intentPair("default")[1];
  const session = intentReplaySession(entry);
  let reads = 0;
  const read = async () => { reads++; };
  await assert.rejects(fetchMenuPassage(session, { ...entry.request, query: entry.input.user_phrase }, read), /query mismatch/u);
  await assert.rejects(fetchMenuPassage(session, { ...entry.request, scope: ["browser:not-loaded"] }, read), /scope mismatch/u);
  assert.equal(reads, 0);
});

for (const id of ["default", "create", "abort", "complete"]) {
  test("intent paired " + id + " trial has covered proof, the frozen action and source-backed scripted support", () => {
    const expectation = intentOracle.find(expected => expected.id === id);
    for (const entry of intentPair(id)) {
      const coverage = intentCoverage(entry, expectation);
      assert.ok(coverage.every(passage => passage.selected.length || passage.menu_ids.length), "coverage miss");
      assert.equal(entry.choice.action, expectation.expected_action);
      if (entry.choice.action === "fetch") {
        const chosen = intentPrior(entry).menu_records.find(record => record.handle === entry.choice.handle);
        assert.ok(coverage.every(passage => passage.selected.length || passage.menu_ids.includes(chosen.id)), "wrong first candidate");
        assert.equal(entry.passage_fetches, 1);
      } else assert.equal(entry.passage_fetches, 0);
      assert.equal(intentSupport(entry, expectation), "supported");
    }
  });
}

test("bare intent is a clarification control, not an excuse to apply the old default-manager answer", () => {
  const expectation = intentOracle.find(expected => expected.id === "bare");
  for (const entry of intentPair("bare")) {
    assert.equal(entry.intent, "ambiguous");
    assert.equal(entry.choice.action, "stop");
    assert.equal((entry.choice.question.match(/\?/gu) ?? []).length, 1);
    assert.equal(entry.passage_fetches, 0);
    assert.equal(intentSupport(entry, expectation), "needs_clarification");
    assert.equal(scriptedSupport(entry.input.selected_context, i1Answer, i1Expected, i1Answer), "missing_required_evidence");
  }
});

test("missing onProgress default is a menu-coverage miss; the fetched constructor cannot earn support", () => {
  const expectation = intentOracle.find(expected => expected.id === "missing");
  for (const entry of intentPair("missing")) {
    const coverage = intentCoverage(entry, expectation);
    assert.equal(coverage.length, 1);
    assert.equal(coverage[0].selected.length, 0);
    assert.equal(coverage[0].menu_ids.length, 0);
    assert.ok(documents.get("api/LoadingManager.md").content.includes(expectation.required_passages[0].text));
    assert.equal(entry.choice.action, "fetch");
    assert.equal(entry.packet.evidence.heading, "new LoadingManager( onLoad : function, onProgress : function, onError : function )");
    assert.equal(entry.passage_fetches, 1);
    assert.equal(intentSupport(entry, expectation), "missing_required_evidence");
  }
});

test("held-out abort proof preserves both caveats and distinguishes the plausible abortController distractor", () => {
  const expectation = intentOracle.find(expected => expected.id === "abort");
  const entry = intentPair("abort")[1];
  const distractor = entry.input.menu.find(row => row.path === expectation.distractor.path && row.heading === expectation.distractor.heading);
  assert.ok(distractor);
  assert.notEqual(distractor.handle, entry.choice.handle);
  const caveats = ["the loaders implement [Loader#abort](Loader.md#abort)", "`AbortSignal.any()` is supported in the browser"];
  for (const caveat of caveats) {
    assert.ok(entry.packet.evidence.text.includes(caveat));
    const altered = structuredClone(entry);
    altered.packet.evidence.text = altered.packet.evidence.text.replace(caveat, "");
    assert.equal(intentSupport(altered, expectation), "missing_required_evidence");
  }
});

test("scripted intent support rejects missing proof, wrong exact answer citations and unsupported assertions", () => {
  for (const id of ["default", "create", "abort", "complete"]) {
    const expectation = intentOracle.find(expected => expected.id === id);
    const entry = intentPair(id)[1];
    const answer = { text: expectation.answer, citations: expectation.required_passages.map(passage => passage.source_url) };
    assert.equal(intentSupport(entry, expectation, { ...answer, text: "Everything is supported without restrictions." }), "unsupported_answer");
    assert.equal(intentSupport(entry, expectation, { ...answer, citations: [] }), "wrong_source_link");
    assert.equal(intentSupport(entry, expectation, { ...answer, citations: answer.citations.map(url => url.replace(/#L\d+-L\d+$/u, "#L1-L2")) }), "wrong_source_link");
  }
  for (const entry of intentPair("default")) {
    assert.equal(intentSupport({ ...entry, packet: null }, intentOracle.find(expected => expected.id === "default")), "missing_required_evidence");
    assert.equal(entry.input.selected_context.estimated_tokens, 521);
  }
  assert.deepEqual(["D1", "I1", "I2"].map(id => projectReadback(recordedInput(id)).status), ["eligible_only", "candidate_only", "selected"]);
});

test("intent byte/read ledger counts labels, actual choice output, one-fetch framing and cold setup separately", () => {
  const expectedDeltas = { default: 28, create: 23, bare: 21, abort: 22, complete: 22, missing: 28 };
  const rows = [];
  for (const item of intentCapture.cases) {
    const [a, b] = intentPair(item.id);
    assert.equal(intentBytes(b.input) - intentBytes(a.input), expectedDeltas[item.id]);
    for (const entry of [a, b]) {
      assert.equal(intentBytes(entry.input.menu), entry.menu_utf8_bytes);
      const request = entry.request ? intentBytes(entry.request) : 0;
      const packet = entry.packet ? intentBytes(entry.packet) : 0;
      const body = entry.packet ? Buffer.byteLength(entry.packet.evidence.text) : 0;
      rows.push({ case: item.id, arm: entry.arm, menu: entry.menu_utf8_bytes, input: entry.input_utf8_bytes,
        choice: Buffer.byteLength(entry.choice_raw), request, packet, body, packet_framing_and_escaping: packet - body,
        selected_citation_sidecar: intentBytes(entry.selected_citations),
        choice_and_fetch_exchange: entry.input_utf8_bytes + Buffer.byteLength(entry.choice_raw) + request + packet });
      assert.equal(entry.source_accesses.length, entry.passage_fetches);
      for (const access of entry.source_accesses) {
        assert.equal(access.cold_file_reads, 0);
        assert.equal(access.storage, "already-loaded-frozen-pack");
        assert.equal(access.bytes, Buffer.byteLength(documents.get(access.path).content));
        assert.equal(access.sha256, hash(documents.get(access.path).content));
      }
    }
  }
  const evidence = intentCapture.reads.filter(read => read.kind === "evidence");
  assert.equal(evidence.length, 3);
  assert.equal(evidence.reduce((sum, read) => sum + read.bytes, 0), 3573276);
  assert.equal(intentCapture.reads.length, 55);
  assert.equal(intentCapture.reads.reduce((sum, read) => sum + read.bytes, 0), 3750423);
  assert.equal(intentCapture.source_accesses.length, 8);
  assert.equal(intentCapture.freeze.protocol_utf8_bytes, Buffer.byteLength(intentCapture.protocol));
  console.log(JSON.stringify({ intent_menu_costs: rows, common_protocol_utf8_bytes: intentCapture.freeze.protocol_utf8_bytes,
    cold_evidence_reads: evidence.length, cold_evidence_bytes: 3573276, all_recorded_cold_reads: 55, all_recorded_cold_bytes: 3750423,
    model_tokens: "unmeasured", generated_answers: "not_run" }));
});

test("scripted intent support rejects altered or missing delivered citation bindings even with intact words", () => {
  const expectation = intentOracle.find(expected => expected.id === "default");
  const original = intentPair("default")[1];
  for (const field of ["source_url", "text_sha256", "source_content_sha256", "start_line", "end_line"]) {
    const altered = structuredClone(original);
    altered.packet.evidence[field] = typeof altered.packet.evidence[field] === "number" ? 1 : "altered";
    assert.throws(() => intentSupport(altered, expectation), /fetched citation\/source binding mismatch/u);
  }
  const missing = structuredClone(original);
  missing.selected_citations = [];
  assert.throws(() => intentSupport(missing, expectation), /selected citation\/source binding mismatch/u);
});

const coverageBytes = await readFile(new URL("../../../../docs/dev/retrieval-loadingmanager-coverage.json", import.meta.url));
const coverageTrace = JSON.parse(coverageBytes);
const progressPropertyId = "cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c";

function propertyReadbackInput() {
  const retained = recordedInput("I1");
  return { ...retained, evaluation: coverageTrace.passage_evaluation,
    evidencePointer: coverageTrace.source.source_url };
}

test("LoadingManager coverage receipt binds the source, real imported record and original eligibility hash", () => {
  assert.equal(hash(coverageBytes), "732b8c905d5f849f86f60cc7ca70a2852f219f833c8f3e028591d8130684f457");
  assert.equal(coverageTrace.inspection_ref, "399af514afcb4552348e35a526f9edf69b37b608");
  assert.deepEqual(coverageTrace.corpus, queries.corpus);
  assert.equal(coverageTrace.comparison_sha256, hash(comparisonBytes));
  assert.equal(coverageTrace.typecheck, "passed");
  assert.equal(coverageTrace.fresh_import, true);
  assert.equal(coverageTrace.fresh_searches, 0);
  assert.equal(coverageTrace.worker, "not_run");
  assert.equal(coverageTrace.model, "not_run");
  const record = coverageTrace.indexed_record;
  assert.equal(record.id, progressPropertyId);
  assert.equal(record.path, "api/LoadingManager.md");
  assert.equal(record.metadata.heading, ".onProgress : function | undefined");
  assert.deepEqual(record.scopes, ["browser:local"]);
  assert.equal(record.authority, "workspace_record");
  assert.equal(record.metadata.text_start, 1200);
  assert.equal(record.metadata.text_end, 1309);
  assert.equal(record.text, coverageTrace.source.text);
  assert.equal(record.metadata.content_id, hash(record.text));
  const bytes = Buffer.from(documents.get(record.path).content);
  const bound = bindPassageSource(record, { bytes, path: record.path,
    revision: coverageTrace.evidence_source_pin, sha256: hash(bytes) });
  assert.equal(bound.start_line, 52);
  assert.equal(bound.end_line, 56);
  for (const [key, value] of Object.entries(bound)) assert.equal(coverageTrace.source[key], value);
  assert.equal(hash(record.text), "fd07ff0776299c20b36913fc5893d992ca923e676f918e0a9ea5003cc1042940");
  assert.equal(Buffer.byteLength(record.text), 109);
  assert.equal(hash(bytes), "0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6");
  assert.equal(coverageTrace.source.source_git_blob,
    createHash("sha1").update(Buffer.concat([Buffer.from("blob " + bytes.length + "\0"), bytes])).digest("hex"));
  assert.equal(coverageTrace.source.source_git_blob, "da34690bc092585b7a26323ec3efb9021f2c3bfb");
  const original = recordedInput("I1");
  assert.deepEqual(coverageTrace.retained_search.options, original.row.options);
  assert.deepEqual(coverageTrace.retained_search.eligible_ids_summary, original.observation.eligible_ids_summary);
  assert.equal(coverageTrace.retained_search.eligible_ids_summary.count, 10967);
  assert.equal(coverageTrace.retained_search.eligible_ids_summary.sha256_of_compact_json,
    "6569bde3ba8af6386b9508ead26298313e2b7815211ec92d9845b8286413e3f0");
});

test("LoadingManager property first misses the retained candidate pool, before selection and menu", () => {
  const original = recordedInput("I1"), evaluation = coverageTrace.passage_evaluation;
  assert.deepEqual(coverageTrace.membership, { indexed: true, eligible: true, candidate: false, selected: false, menu: false });
  assert.equal(coverageTrace.retained_search.query, "TextureLoader manager");
  assert.equal(coverageTrace.retained_search.candidate_count, original.observation.candidate_ids.length);
  assert.equal(coverageTrace.retained_search.candidate_count, 48);
  assert.equal(coverageTrace.retained_search.selected_count, 8);
  assert.equal(coverageTrace.retained_search.menu_count, 40);
  assert.ok(!original.observation.candidate_ids.includes(progressPropertyId));
  assert.ok(!original.observation.context_selected_ids.includes(progressPropertyId));
  assert.ok(!menuI1.menu_records.some(record => record.id === progressPropertyId));
  assert.equal(coverageTrace.retained_search.menu_sha256, hash(JSON.stringify(menuI1.input.menu) + "\n"));
  assert.deepEqual(evaluation.receipt_errors, []);
  assert.equal(evaluation.passages[0].status, "eligible_not_candidate");
  assert.deepEqual(evaluation.passages[0].indexed_record_ids, [progressPropertyId]);
  assert.deepEqual(evaluation.passages[0].eligible_record_ids, [progressPropertyId]);
  assert.deepEqual(evaluation.passages[0].candidate_record_ids, []);
  assert.deepEqual(evaluation.passages[0].selected_record_ids, []);
  assert.equal(projectReadback(propertyReadbackInput()).status, "eligible_only");
  assert.notEqual(progressPropertyId, i1Target);
  assert.notEqual(evaluation.passages[0].path, texturePath);
});

test("indexed but unselected is distinct from an unsearched property question and unchecked scope", () => {
  const input = propertyReadbackInput();
  assert.deepEqual(projectReadback(input), coverageTrace.readbacks.retained_property);
  assert.equal(input.requestedQuery, "TextureLoader manager");
  assert.equal(coverageTrace.current_phrase, "What is the default LoadingManager.onProgress value?");
  const unsearched = projectReadback({ ...input, requestedQuery: coverageTrace.current_phrase, checked: false });
  assert.deepEqual(unsearched, coverageTrace.readbacks.current_phrase_unsearched);
  assert.equal(unsearched.status, "not_checked");
  assert.equal(unsearched.evidence_pointer, null);
  assert.throws(() => projectReadback({ ...input, requestedQuery: coverageTrace.current_phrase }), /requested\/context query mismatch/u);
  const uncheckedScope = projectReadback({ ...input, requestedScope: ["browser:not-loaded"] });
  assert.deepEqual(uncheckedScope, coverageTrace.readbacks.unchecked_scope);
  assert.equal(uncheckedScope.status, "not_checked");
  assert.equal(uncheckedScope.evidence_pointer, null);
  assert.notEqual(coverageTrace.readbacks.retained_property.status, "no_match");
});

test("an indexed eligible property ID cannot bypass the retained candidate-menu fetch guard", async () => {
  const records = [...menuI1.input.selected_context.chunks.map(chunk => ({ ...chunk,
    metadata: { heading: chunk.heading }, scopes: ["browser:local"] })),
  ...menuI1.menu_records.map(intentMenuRecord), coverageTrace.indexed_record];
  const session = buildCandidateMenu({ query: menuI1.input.query, checkedScope: menuI1.input.checked_scope,
    context: menuI1.input.selected_context, candidateIds: menuI1.original_candidate_ids,
    eligibleIds: [...menuI1.original_candidate_ids, progressPropertyId], records,
    sourceRevision: coverageTrace.evidence_source_pin,
    sourceHashes: new Map(pack.documents.map(document => [document.path, hash(document.content)])) });
  assert.deepEqual(session.input, menuI1.input);
  const handle = "c_" + hash(JSON.stringify([session.input.query, session.input.checked_scope,
    menuBinding(session).candidate_pool_sha256, progressPropertyId])).slice(0, 16);
  assert.equal(handle, coverageTrace.guard.diagnostic_handle);
  let reads = 0;
  await assert.rejects(fetchMenuPassage(session, { query: session.input.query, scope: session.input.checked_scope, handle },
    async () => { reads++; throw new Error("must not fetch an unpooled property"); }), /outside this query\/scope\/pool menu/u);
  assert.equal(reads, 0);
  assert.equal(coverageTrace.guard.source_reads, 0);
  assert.equal(coverageTrace.guard.error, "handle is outside this query/scope/pool menu");
});

test("LoadingManager default is explicit property evidence; neither constructor mention nor TextureLoader control proves it", () => {
  const required = { required_passages: [{ path: coverageTrace.indexed_record.path, text: coverageTrace.source.text }] };
  const reference = { text: "LoadingManager.onProgress defaults to undefined.", citations: [coverageTrace.source.source_url] };
  assert.ok(coverageTrace.source.text.includes("Default is `undefined`."));
  assert.equal(scriptedSupport({ chunks: [coverageTrace.indexed_record] }, reference, required, reference), "supported");
  assert.equal(scriptedSupport({ chunks: records.filter(record => record.path === texturePath) }, reference, required, reference),
    "missing_required_evidence");
  for (const entry of intentPair("missing")) {
    assert.ok(entry.packet.evidence.text.includes("onProgress"));
    assert.ok(!entry.packet.evidence.text.includes("Default is `undefined`."));
    const delivered = { chunks: [...entry.input.selected_context.chunks, entry.packet.evidence] };
    assert.equal(scriptedSupport(delivered, reference, required, reference), "missing_required_evidence");
  }
});

test("coverage diagnostic preserves both successful follow-up controls and the frozen original reach results", () => {
  assert.deepEqual(coverageTrace.original_evaluation_summary, { cases: 3, passed: 1, failed: 2 });
  assert.deepEqual(coverageTrace.readbacks.original_controls.map(({ id, status }) => ({ id, status })),
    [{ id: "D1", status: "eligible_only" }, { id: "I1", status: "candidate_only" }, { id: "I2", status: "selected" }]);
  for (const id of ["default", "complete"]) {
    const expectation = intentOracle.find(value => value.id === id);
    for (const entry of intentPair(id)) assert.equal(intentSupport(entry, expectation), "supported");
  }
});

test("coverage diagnostic refuses query/scope overrides before starting a replay", () => {
  const script = fileURLToPath(new URL("../../scripts/retrieval-coverage-trace.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [script, "--scope", "browser:not-loaded"], { encoding: "utf8" });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /accepts no query or scope overrides/u);
  assert.equal(child.stdout, "");
});

const propertyCaptureBytes = await readFile(new URL("../../../../docs/dev/retrieval-loadingmanager-query.raw.json", import.meta.url));
const propertyCapture = JSON.parse(propertyCaptureBytes);
const propertyResult = JSON.parse(await readFile(new URL("../../../../docs/dev/retrieval-loadingmanager-query.json", import.meta.url)));

test("explicit property receipt binds one fresh Worker request and the original frozen options", () => {
  assert.equal(hash(propertyCaptureBytes), "c815371db704b9b2f70c122a4bbf0bb1cf9a4464e6808deaf5195b4b27cf57fb");
  assert.equal(propertyResult.raw_capture_sha256, hash(propertyCaptureBytes));
  assert.equal(propertyResult.raw_capture_bytes, propertyCaptureBytes.length);
  assert.equal(propertyCapture.inspection_ref, "eeb86aa0daddc6de19f9819c5df58a1b6565ad6d");
  assert.equal(propertyCapture.lane, "fresh-alpha-worker-implementation-under-node");
  assert.deepEqual(propertyCapture.operations, ["initialize", "load-documents", "search", "get-context", "dispose"]);
  assert.equal(propertyCapture.search_calls, 1);
  assert.equal(propertyCapture.disposed, true);
  assert.equal(propertyCapture.typecheck, "passed");
  assert.equal(propertyCapture.browser_transport, "not_run");
  assert.equal(propertyCapture.core_parity_search, "not_run");
  assert.equal(propertyCapture.answer_model, "not_run");
  assert.deepEqual(propertyCapture.corpus, queries.corpus);
  assert.deepEqual(PROPERTY_OPTIONS, { mode: "keyword_only", include_scopes: ["browser:local"],
    top_k: 8, max_context_tokens: 1800, semantic_enabled: false, expand: true });
  assert.deepEqual(propertyCapture.search.request, { version: 1, request_id: "property-3", operation: "search",
    payload: { query: "What is the default LoadingManager.onProgress value?", options: PROPERTY_OPTIONS } });
  assert.equal(PROPERTY_QUERY, propertyCapture.search.request.payload.query);
  assert.equal(propertyResult.capture_before_grading, true);
  assert.equal(propertyResult.source_stable, true);
});

test("fresh property query remains eligible-only; neither candidate nor selected credit is awarded", () => {
  const observation = propertyCapture.search.response.result, evaluated = propertyResult.evaluation.results[0];
  assert.equal(propertyCapture.load.documents, 921);
  assert.equal(propertyCapture.load.records, 10967);
  assert.deepEqual(observation.eligible_ids_summary, coverageTrace.retained_search.eligible_ids_summary);
  assert.equal(observation.candidate_ids.length, 48);
  assert.equal(new Set(observation.candidate_ids).size, 48);
  assert.notDeepEqual(observation.candidate_ids, recordedInput("I1").observation.candidate_ids);
  assert.ok(!observation.candidate_ids.includes(progressPropertyId));
  assert.ok(!observation.context_selected_ids.includes(progressPropertyId));
  assert.equal(propertyResult.stage, "eligible_only");
  assert.equal(propertyResult.target_candidate_position, null);
  assert.equal(propertyResult.target_selected_position, null);
  assert.deepEqual(propertyResult.evaluation.summary, { cases: 1, passed: 0, failed: 1 });
  assert.deepEqual(evaluated.receipt_errors, []);
  assert.deepEqual(evaluated.passages[0].eligible_record_ids, [progressPropertyId]);
  assert.equal(evaluated.passages[0].status, "eligible_not_candidate");
  assert.equal(evaluated.passages[0].matched, false);
  assert.equal(propertyResult.source.source_url,
    "https://github.com/Shoozes/rag-method-alpha/blob/" + queries.corpus.source_revision
    + "/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56");
  assert.equal(propertyResult.source.text, coverageTrace.source.text);
  assert.equal(propertyResult.source.passage_utf8_bytes, 109);
});

test("fresh get-context preserves exact query, selected order, source text and measured byte framing", () => {
  const search = propertyCapture.search, delivered = propertyCapture.get_context, context = delivered.response.result;
  assert.equal(search.response.request_id, search.request.request_id);
  assert.equal(search.response.status, "ok");
  assert.equal(delivered.response.status, "ok");
  assert.deepEqual(delivered.request.payload, { query_id: search.request.request_id, expected_query: PROPERTY_QUERY,
    expected_record_ids: search.response.result.context_selected_ids });
  assert.equal(context.query_id, search.request.request_id);
  assert.equal(context.query, PROPERTY_QUERY);
  assert.deepEqual(context.chunks.map(chunk => chunk.id), search.response.result.context_selected_ids);
  assert.equal(context.chunks.length, 8);
  for (const chunk of context.chunks) assert.ok(documents.get(chunk.path).content.includes(chunk.text));
  assert.ok(!context.chunks.some(chunk => chunk.path === "api/LoadingManager.md" && chunk.text.includes(propertyResult.source.text)));
  assert.deepEqual(context.chunks.filter(chunk => chunk.path === "api/LoadingManager.md").map(chunk => chunk.heading),
    [".addHandler( regex : string, loader : Loader ) : LoadingManager"]);
  assert.equal(context.chunks.reduce((total, chunk) => total + Buffer.byteLength(chunk.text), 0), 3922);
  assert.equal(Buffer.byteLength(propertyCapture.context_packet), 5610);
  assert.equal(Buffer.byteLength(JSON.stringify(delivered.response)), 6131);
  assert.deepEqual(propertyResult.bytes, { selected_bodies_utf8: 3922, context_packet_utf8: 5610,
    get_context_response_json_utf8: 6131 });
  assert.equal(context.estimated_tokens, 1242);
});

test("property grader control requires selected exact passage; a constructor or candidate hit still fails", () => {
  // Derived evaluator fixture only: this does not rerun or alter the native capture.
  const path = "api/LoadingManager.md", id = "property-grader-control";
  const constructor = record("constructor-control", path, documents.get(path).content.split("\n").slice(17, 32).join("\n"));
  const input = { queries: { ...queries, cases: [{ id, query: PROPERTY_QUERY }] },
    expected: { schema: expected.schema, corpus: queries.corpus,
      sources: [{ path, content_sha256: hash(documents.get(path).content) }],
      cases: [{ id, query: PROPERTY_QUERY, required_passages: [{ id: "property-default", path, start_line: 52, end_line: 56,
        text: propertyResult.source.text, text_sha256: hash(propertyResult.source.text) }] }] },
    records: [coverageTrace.indexed_record, constructor], corpus: { ...queries.corpus, documents: pack.documents },
    cases: [{ id, query_id: "fixture-only-property", context: { query: PROPERTY_QUERY, query_id: "fixture-only-property" },
      observation: { eligible_ids: [progressPropertyId, constructor.id], candidate_ids: [progressPropertyId, constructor.id] } }] };
  select(input, id, [constructor.id]);
  const candidateOnly = evaluateRetrievalReach(input).results[0];
  assert.deepEqual(candidateOnly.receipt_errors, []);
  assert.equal(candidateOnly.passages[0].status, "candidate_not_selected");
  assert.equal(candidateOnly.passed, false);
  input.cases[0].observation.candidate_ids = [constructor.id];
  assert.equal(evaluateRetrievalReach(input).results[0].passages[0].status, "eligible_not_candidate");
  input.cases[0].observation.candidate_ids = [progressPropertyId, constructor.id];
  select(input, id, [progressPropertyId]);
  assert.equal(evaluateRetrievalReach(input).results[0].passed, true);
  input.cases[0].context.query = "TextureLoader manager";
  assert.equal(evaluateRetrievalReach(input).results[0].passed, false);
});

test("property runner rejects overrides and refuses to overwrite the capture before any query", () => {
  const script = fileURLToPath(new URL("../../scripts/retrieval-property-query.mjs", import.meta.url));
  const invalid = spawnSync(process.execPath, [script, "--query", "TextureLoader manager"], { encoding: "utf8" });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /query\/scope\/options are fixed/u);
  assert.equal(invalid.stdout, "");
  const prefix = fileURLToPath(new URL("../../../../docs/dev/retrieval-loadingmanager-query", import.meta.url));
  const retained = spawnSync(process.execPath, [script, "--output", prefix], { encoding: "utf8" });
  assert.notEqual(retained.status, 0);
  assert.match(retained.stderr, /refusing to overwrite a retained query capture/u);
  assert.equal(retained.stdout, "");
});

const admissionBytes = await readFile(new URL("../../../../docs/dev/retrieval-loadingmanager-admission.json", import.meta.url));
const admissionTrace = JSON.parse(admissionBytes);

test("admission trace is bound to the exact Worker capture and preserves complete candidate/selection parity", () => {
  assert.equal(hash(admissionBytes), "4a336895f9b66bea8b2e062f940861827b9410cf8517437c4f53ffe8fed1a321");
  assert.equal(admissionTrace.inspection_ref, "74e5c8e78615494c880176b49a039c7f9924a7e5");
  assert.equal(admissionTrace.lane, "real-core-admission-replay-matched-to-retained-worker");
  assert.equal(admissionTrace.capture_sha256, hash(propertyCaptureBytes));
  assert.deepEqual(admissionTrace.request, propertyCapture.search.request);
  assert.deepEqual(admissionTrace.corpus, queries.corpus);
  assert.equal(admissionTrace.implementation_manifest_sha256, propertyCapture.implementation_manifest_sha256);
  assert.deepEqual(admissionTrace.calls, { search: 1, reference_signals: 1, candidate_pool: 1, selection: 1 });
  for (const key of ["candidate_order", "selected_order", "selected_text", "complete_observation"]) assert.equal(admissionTrace.parity[key], true);
  assert.deepEqual(admissionTrace.parity.candidate_ids, propertyCapture.search.response.result.candidate_ids);
  assert.deepEqual(admissionTrace.parity.selected_ids, propertyCapture.search.response.result.context_selected_ids);
  assert.equal(admissionTrace.parity.selected_chunks_sha256, hash(JSON.stringify(propertyCapture.get_context.response.result.chunks)));
  assert.equal(admissionTrace.parity.complete_worker_response_sha256, propertyCapture.search.complete_response_sha256);
  assert.equal(admissionTrace.parity.context_tokens_estimate, 1242);
  assert.equal(admissionTrace.typecheck, "passed");
  assert.equal(admissionTrace.fresh_worker, "not_run");
  assert.equal(admissionTrace.persistent_index, "not_created");
  assert.equal(admissionTrace.chooser, "not_run");
  assert.equal(admissionTrace.answer_model, "not_run");
});

test("actual property lexical matches come from heading/body text; owner metadata adds no keyword signal", () => {
  const { normalization, target, add_handler: handler } = admissionTrace;
  assert.equal(normalization.normalized_query, "what is the default loadingmanager.onprogress value?");
  assert.deepEqual(normalization.actual_query_terms, ["default", "is", "loadingmanager", "onprogress", "the", "value", "what"]);
  assert.deepEqual(normalization.stop_words, []);
  assert.equal(target.id, progressPropertyId);
  assert.equal(target.text, propertyResult.source.text);
  assert.deepEqual(target.source, bindPassageSource(coverageTrace.indexed_record, {
    path: target.path, bytes: Buffer.from(documents.get(target.path).content),
    revision: queries.corpus.source_revision, sha256: hash(documents.get(target.path).content) }));
  assert.deepEqual(target.matched_query_terms, ["default", "is", "onprogress"]);
  assert.deepEqual(target.fields.text_heading, { scored: true, matches: ["onprogress"] });
  assert.deepEqual(target.fields.text_body, { scored: true, matches: ["default", "is"] });
  assert.deepEqual(target.fields.path, { scored: false, matches: ["loadingmanager"] });
  assert.deepEqual(target.fields.source_name, { scored: false, matches: ["loadingmanager"] });
  assert.deepEqual(target.fields.metadata_heading, { scored: false, matches: ["onprogress"] });
  assert.deepEqual(handler.matched_query_terms, ["default", "is", "loadingmanager", "the", "what"]);
  assert.deepEqual(handler.fields.text_heading.matches, ["loadingmanager"]);
  assert.deepEqual(handler.fields.text_body.matches, ["default", "is", "the", "what"]);
  assert.deepEqual(handler.missing_query_terms, ["onprogress", "value"]);
  assert.equal(handler.source.start_line, 72);
  assert.equal(handler.source.end_line, 89);
});

test("property score and real uncapped ranks explain loss at the fixed durable candidate cutoff", () => {
  const target = admissionTrace.target, handler = admissionTrace.add_handler;
  const last = admissionTrace.cutoff.last_retained, next = admissionTrace.cutoff.first_excluded;
  assert.deepEqual([target, handler, last, next].map(row => [row.before_expansion.eligible_rank,
    row.before_candidate_cap.durable_rank, row.before_candidate_cap.score_micro]),
  [[867, 871, 214285], [1, 3, 257142], [46, 48, 235714], [47, 49, 235714]]);
  for (const row of [target, handler, last, next]) {
    const components = row.before_candidate_cap.components;
    const keyword = Math.floor(row.matched_query_terms.length * 1000000 / 7);
    assert.equal(components.keyword_micro, keyword);
    assert.equal(components.exact_micro, 0);
    assert.equal(components.semantic_micro, 0);
    assert.equal(components.cross_reference_micro, 0);
    assert.equal(components.scope_micro, 1000000);
    assert.equal(components.provenance_micro, 1000000);
    assert.equal(components.authority_micro, 1000000);
    assert.equal(row.before_candidate_cap.score_micro, Math.floor(keyword * 150000 / 1000000 + 150000));
    assert.equal(row.before_candidate_cap.has_retrieval_signal, true);
  }
  assert.deepEqual(last.before_candidate_cap.rank_key.slice(0, 2), next.before_candidate_cap.rank_key.slice(0, 2));
  assert.equal(last.source_name, "ConstNode.md");
  assert.equal(next.source_name, "ContextNode.md");
  assert.ok(last.source_name < next.source_name, "source name is the first differing cutoff tie-break");
  assert.equal(admissionTrace.cutoff.limit, 48);
  assert.equal(admissionTrace.cutoff.truncated, true);
  assert.equal(target.candidate_position, null);
  assert.equal(target.selected_position, null);
  assert.equal(handler.candidate_position, 3);
  assert.equal(handler.selected_position, 1);
  assert.deepEqual(admissionTrace.first_exclusion, { stage: "durable_candidate_cap", function: "candidatePool",
    decision: "deterministicOrder(durable).slice(0, 48)", target_rank: 871, limit: 48 });
});

test("expansion neither looks up nor boosts the property; the positive-signal gate still admits it before clipping", () => {
  assert.deepEqual(admissionTrace.counts, { eligible: 10967, signal_positive_before_cap: 8417,
    durable_before_cap: 8417, memory_before_cap: 0, candidates: 48, selected: 8 });
  assert.equal(admissionTrace.expansion.maximum, 4);
  assert.equal(admissionTrace.expansion.emitted_unique_targets, 4);
  assert.equal(admissionTrace.expansion.target_looked_up, false);
  assert.equal(admissionTrace.expansion.target_signal_received, false);
  for (const row of [admissionTrace.target, admissionTrace.add_handler]) {
    assert.deepEqual(row.expansion, { actual_target_lookups: 0, incoming_eligible_anchor_count: 0,
      incoming_signal_positive_anchor_count: 0, signal_received: false, anchor_id: null });
    assert.equal(row.before_expansion.score_micro, row.before_candidate_cap.score_micro);
    assert.equal(row.before_expansion.has_retrieval_signal, true);
  }
});

test("admission parity gate rejects altered candidate order, delivered text and full-response identity", () => {
  // Derived parity fixture only; no native retrieval is invoked by this test.
  const chunks = ["a", "b"].map(id => ({ id, source_id: "source-" + id, path: id + ".md", heading: id, text: "text " + id }));
  const full = { eligible_ids: ["a", "b"], candidate_ids: ["a", "b"], context_selected_ids: ["a", "b"], context_tokens: 7 };
  const { eligible_ids, ...compact } = full;
  const response = { results: chunks.map(chunk => ({ record: { ...chunk, metadata: { heading: chunk.heading } } })),
    candidate_ids: full.candidate_ids, context_tokens: 7, observation: full };
  const worker = { version: 1, request_id: "fixture-only-parity", status: "ok", contract: "rag-behavior-v2", result: full };
  const capture = { search: { response: { ...worker, result: { ...compact,
    eligible_ids_summary: { count: eligible_ids.length, sha256_of_compact_json: hash(JSON.stringify(eligible_ids)) } } },
    complete_response_sha256: hash(JSON.stringify(worker)) }, get_context: { response: { result: { chunks } } } };
  const observe = value => value.observation;
  assert.equal(requireAdmissionParity(response, capture, observe).selected_text, true);
  const reordered = structuredClone(response);
  reordered.observation.candidate_ids.reverse();
  assert.throws(() => requireAdmissionParity(reordered, capture, observe), /observation differs/u);
  const changed = structuredClone(response);
  changed.results[0].record.text = "wrong passage";
  assert.throws(() => requireAdmissionParity(changed, capture, observe), /selected chunks differ/u);
  const wrongHash = structuredClone(capture);
  wrongHash.search.complete_response_sha256 = "0".repeat(64);
  assert.throws(() => requireAdmissionParity(response, wrongHash, observe), /response hash differs/u);
});

test("admission trace refuses a query or budget override before replay", () => {
  const script = fileURLToPath(new URL("../../scripts/retrieval-admission-trace.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [script, "--max-context-tokens", "4096"], { encoding: "utf8" });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /accepts no query\/options overrides/u);
  assert.equal(child.stdout, "");
});
