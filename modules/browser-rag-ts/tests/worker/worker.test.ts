import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../../src/worker/rag.worker.js";
import { BrowserRagWorkerClient, WorkerRequestTimeoutError } from "../../src/worker/client.js";
import { GetContextResult, WorkerProtocolError, WorkerRequest, validateRequest } from "../../src/worker/protocol.js";
import type { RetrievalObservation } from "../../src/reports/reportTypes.js";

function request(value: Record<string, unknown>): WorkerRequest {
  return validateRequest({ version: 1, ...value });
}

function okResult(response: Awaited<ReturnType<typeof handleRequest>>): unknown {
  assert.equal(response.status, "ok");
  if (response.status !== "ok") throw new Error("expected worker success");
  return response.result;
}

test("an active guide delivers its named dependencies ahead of lookalikes within the requested budget", async () => {
  const documents = [
    { path: "guide.md", content: "# Current\nSolar meter calibration protocol.\nInput: live/read.txt\nOutput: live/write.txt\nApproval: live/check.md" },
    { path: "live/read.txt", content: "Sample at dawn." },
    { path: "live/write.txt", content: "Save a timestamp." },
    { path: "live/check.md", content: "Compare both readings." },
    ...Array.from({ length: 6 }, (_, i) => ({ path: `archive/${i}.md`, content: `Meter log ${i}` })),
  ].map((doc) => ({ ...doc, format: doc.path.endsWith(".md") ? "markdown" : "text" }));
  okResult(await handleRequest(request({ request_id: "guide-load", operation: "load-documents", payload: { documents } })));
  const query = "solar meter calibration protocol";
  for (const expand of [true, false]) {
    const id = `guide-search-${expand}`;
    const observation = okResult(await handleRequest(request({ request_id: id, operation: "search",
      payload: { query, options: { mode: "keyword_only", top_k: 4, max_context_tokens: 240, expand } },
    }))) as RetrievalObservation;
    const context = okResult(await handleRequest(request({ request_id: `guide-context-${expand}`, operation: "get-context",
      payload: { query_id: id, expected_query: query, expected_record_ids: observation.context_selected_ids },
    }))) as GetContextResult;
    assert.ok(context.estimated_tokens <= 240);
    assert.equal(context.chunks[0]?.path, "guide.md");
    const linked = context.chunks.filter((chunk) => chunk.path.startsWith("live/"));
    assert.deepEqual(new Set(linked.map((chunk) => chunk.text)), new Set(expand ? documents.slice(1, 4).map((doc) => doc.content) : []));
    for (const chunk of linked) {
      assert.equal(observation.scores.find((score) => score.id === chunk.id)?.cross_reference_from_id, context.chunks[0]!.id);
    }
  }
});

test("explicit status protects current linked evidence under candidate and context pressure", async () => {
  const query = "current north garden irrigation schedule opening time valve pressure";
  const documents = [
    { path: "site/register.md", content: "North garden irrigation schedule.\nStatus: active\nSee field/dawn.md and field/pump.md." },
    { path: "field/dawn.md", content: "Opening time: 05:20." },
    { path: "field/pump.md", content: "Valve pressure: 2 bar." },
    ...Array.from({ length: 65 }, (_, i) => ({
      path: `catalog/p${i}.md`, content: `# Garden memo ${i}\nStatus: retired. ${query}\n${"For reference use only. ".repeat(48)}`,
    })),
  ].map((document) => ({ ...document, format: "markdown" }));
  okResult(await handleRequest(request({ request_id: "garden-load", operation: "load-documents", payload: { documents } })));
  const result = okResult(await handleRequest(request({ request_id: "garden-search", operation: "search",
    payload: { query, options: { mode: "keyword_only", top_k: 8, expand: true, include_scopes: ["browser:local"] } },
  }))) as RetrievalObservation;
  const context = okResult(await handleRequest(request({ request_id: "garden-context", operation: "get-context",
    payload: { query_id: "garden-search", expected_query: query, expected_record_ids: result.context_selected_ids },
  }))) as GetContextResult;
  assert.equal(result.candidate_ids.length, 48);
  assert.ok(context.chunks.length <= 8 && context.estimated_tokens <= 1800);
  for (const doc of documents.slice(0, 3)) assert.ok(context.chunks.some((chunk) => chunk.text === doc.content), doc.path);
});

test("ticket searches retrieve body declarations and cited evidence under keyword pressure", async () => {
  const documents = [
    { path: "greenhouse/record.md", content: "# Misting procedure\nStatus: approved\nIncident: GH-410\nConsult greenhouse/valve.md." },
    { path: "greenhouse/valve.md", content: "Valve timing is five seconds." },
    { path: "archive/record.md", content: "# Misting procedure\nIssue ID: GH-410\nThe old threshold was twenty seconds." },
    ...Array.from({ length: 52 }, (_, index) => ({
      path: `examples/example-${index}.md`,
      content: `# Misting procedure example ${index}\nGH-410 current approved threshold valve timing.\nArchived misting procedure comparison, current versus previous.`,
    })),
  ].map((document) => ({ ...document, format: "markdown" }));
  okResult(await handleRequest(request({ request_id: "ticket-pressure-load", operation: "load-documents", payload: { documents } })));
  for (const [index, query] of [
    "current approved GH-410 misting procedure threshold valve timing",
    "compare current versus archived GH-410 misting procedure threshold valve timing",
  ].entries()) {
    const queryId = `ticket-pressure-${index}`;
    const result = okResult(await handleRequest(request({ request_id: queryId, operation: "search",
      payload: { query, options: { mode: "keyword_only", top_k: 8, expand: true, include_scopes: ["browser:local"] } },
    }))) as RetrievalObservation;
    const context = okResult(await handleRequest(request({ request_id: queryId + "-context", operation: "get-context",
      payload: { query_id: queryId, expected_query: query, expected_record_ids: result.context_selected_ids },
    }))) as GetContextResult;
    const paths = new Set(context.chunks.map((chunk) => chunk.path));
    assert.ok(paths.has("greenhouse/record.md"));
    assert.ok(paths.has("greenhouse/valve.md"));
    if (index === 1) assert.ok(paths.has("archive/record.md"));
    assert.ok(result.candidate_ids.length <= 48 && context.chunks.length <= 8 && context.estimated_tokens <= 1800);
    assert.ok(result.scores.filter((score) => score.components.cross_reference_micro > 0).length <= 4);
  }
});

test("a selected guide can retain two cited sections without raising result or source limits", async () => {
  const query = "current orchard irrigation pressure timing";
  const documents = [
    { path: "guide.md", content: "Current orchard irrigation: [pressure](manual.md#pump) and [timing](manual.md#clock)" },
    { path: "manual.md", content: "# Pump\nPressure is 12.\n## Clock\nTiming is noon." },
    ...Array.from({ length: 10 }, (_, i) => ({ path: `memo/${i}.md`, content: `Orchard notes ${i}` })),
  ].map((doc) => ({ ...doc, format: "markdown" }));
  okResult(await handleRequest(request({ request_id: "orchard-load", operation: "load-documents", payload: { documents } })));
  for (const expand of [true, false]) {
    const id = `orchard-${expand}`;
    const result = okResult(await handleRequest(request({ request_id: id, operation: "search",
      payload: { query, options: { mode: "keyword_only", top_k: 4, expand, max_context_tokens: 200 } },
    }))) as RetrievalObservation;
    const context = okResult(await handleRequest(request({ request_id: id + "-context", operation: "get-context",
      payload: { query_id: id, expected_query: query, expected_record_ids: result.context_selected_ids },
    }))) as GetContextResult;
    assert.equal(context.chunks.length, 4);
    assert.ok(context.estimated_tokens <= 200);
    assert.ok(context.chunks.some((chunk) => chunk.path === "guide.md"));
    assert.ok(context.chunks.every((chunk) => result.candidate_ids.includes(chunk.id)));
    const sections = context.chunks.filter((chunk) => chunk.path === "manual.md");
    if (expand) assert.deepEqual(sections.map((chunk) => chunk.heading).sort(), ["Clock", "Pump"]);
    else assert.ok(sections.length <= 1);
  }
});

for (const [count, current] of [[10, true], [65, true], [10, false]] as const) {
  test(`${current ? "current" : "neutral"} parallel guides retain independently matching leaves against ${count} distractors`, async () => {
    const query = (current ? "current " : "") + "greenhouse schedule west east humidity fan watering hours cutoff temperature";
    const documents = [
      { path: "active/start.md", content: "Current greenhouse schedule west east humidity fan watering. See ops/w.md and ops/e.md" },
      { path: "ops/w.md", content: current ? "West: west/h.md west/f.md" : "West greenhouse schedule watering hours cutoff west/h.md west/f.md" },
      { path: "ops/e.md", content: current ? "East: east/h.md east/f.md" : "East greenhouse schedule watering hours cutoff east/h.md east/f.md" },
      ...["west", "east"].flatMap((side) => [
        { path: side + "/h.md", content: "Humidity: 30." },
        { path: side + "/f.md", content: "Fan: 45." },
      ]),
      ...Array.from({ length: count }, (_, i) => ({ path: `memo/${i}.md`, content: "Humidity fan temperature schedule hours " + i })),
    ].map((doc) => ({ ...doc, format: "markdown" }));
    okResult(await handleRequest(request({ request_id: `branches-load-${current}-${count}`, operation: "load-documents", payload: { documents } })));
    const result = okResult(await handleRequest(request({ request_id: `branches-search-${current}-${count}`, operation: "search",
      payload: { query, options: { mode: "keyword_only", top_k: 8, expand: true, include_scopes: ["browser:local"] } },
    }))) as RetrievalObservation;
    const context = okResult(await handleRequest(request({ request_id: `branches-context-${current}-${count}`, operation: "get-context",
      payload: { query_id: `branches-search-${current}-${count}`, expected_query: query, expected_record_ids: result.context_selected_ids },
    }))) as GetContextResult;
    assert.equal(result.scores.filter((score) => score.components.cross_reference_micro).length, 4);
    assert.equal(context.chunks.length, 8);
    assert.ok(result.candidate_ids.length <= 48 && context.estimated_tokens <= 1800);
    assert.ok(context.chunks.every((chunk) => result.candidate_ids.includes(chunk.id)));
    for (const doc of documents.slice(0, 7)) assert.ok(context.chunks.some((chunk) => chunk.path === doc.path), doc.path);
  });
}

test("Worker searches admit prototype-like scope priority keys and preserve query reports", async () => {
  okResult(await handleRequest(request({ request_id: "scope-keys-load", operation: "load-documents", payload: {
    documents: [{ path: "scope.md", format: "text", content: "scope priority beacon" }],
  } })));
  const searched = await handleRequest(request({ request_id: "scope-keys-search", operation: "search", payload: {
    query: "scope priority beacon", options: { mode: "exact_only", scope_priorities: Object.fromEntries([
      ["constructor", 1], ["toString", 2], ["__proto__", 3], ["browser:local", 23],
    ]) },
  } }));
  const observation = okResult(searched) as { scores: Array<{ score_micro: number; components: { priority_micro: number } }> };
  assert.equal(observation.scores.length, 1);
  assert.equal(observation.scores[0]?.components.priority_micro, 230_000);
  assert.ok(Number.isFinite(observation.scores[0]?.score_micro));
  const report = okResult(await handleRequest(request({ request_id: "scope-keys-report", operation: "export-report", payload: {
    kind: "query", expected_query: "scope priority beacon",
  } }))) as { observation: unknown };
  assert.deepEqual(report.observation, observation);
});

function initializationResult(): Record<string, unknown> {
  const identity = (id: "rag-indexing-v1" | "rag-behavior-v2") => ({
    id,
    version: id === "rag-indexing-v1" ? 1 : 2,
    runtime_snapshot_digest: "a".repeat(64),
    input_digests: { "fixture.json": "b".repeat(64) },
  });
  return {
    status: "initialized",
    records: 3,
    synthetic_record_count: null,
    contracts: { indexing: identity("rag-indexing-v1"), retrieval: identity("rag-behavior-v2") },
    chunks: [0, 1, 2].map((index) => ({ id: `record-${index}`, source_id: `source-${index}`, path: `fixture-${index}.md`, excerpt: `fixture ${index}`, heading: "Overview", heading_level: 0 })),
  };
}

test("worker protocol rejects malformed envelopes and untyped search values", () => {
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "initialize", unexpected: true }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "", operation: "initialize" }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "search", payload: { query: "ok", options: { top_k: "1" } } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "search", payload: { query: "ok", options: { query_vector: ["1"], vectors: { one: [1] }, query_embedding_profile_id: "fixture" } } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "cancel", payload: { request_id: "bad id" } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "get-graph", payload: { view: "tags" } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "export-report", payload: { kind: "query" } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "valid", operation: "export-report", payload: { kind: "indexing", expected_query: "wrong owner" } }), WorkerProtocolError);
  const documents = validateRequest({ version: 1, request_id: "documents", operation: "load-documents", payload: { documents: [{ path: "notes\\local.md", format: "markdown", content: "# Local\nMarker" }] } });
  assert.deepEqual(documents.payload, { documents: [{ path: "notes/local.md", format: "markdown", content: "# Local\nMarker" }] });
  assert.throws(() => validateRequest({ version: 1, request_id: "empty-documents", operation: "load-documents", payload: { documents: [] } }), WorkerProtocolError);
  assert.throws(() => validateRequest({ version: 1, request_id: "duplicate-documents", operation: "load-documents", payload: { documents: [{ path: "notes/local.md", format: "markdown", content: "one" }, { path: "notes\\local.md", format: "text", content: "two" }] } }), WorkerProtocolError);
});

test("Worker vector maps preserve prototype-like IDs through validation and transport", () => {
  const vectors = Object.fromEntries(["__proto__", "constructor", "toString", "ordinary"].map(id => [id, [1, 0, 0]]));
  const parsed = request({ request_id: "vector-keys", operation: "search", payload: {
    query: "marker", options: { query_vector: [1, 0, 0], vectors, query_embedding_profile_id: "test" },
  } });
  assert.equal(parsed.operation, "search");
  if (parsed.operation !== "search") throw new Error("expected search request");
  const retained = parsed.payload.options?.vectors;
  assert.deepEqual(retained, vectors);
  assert.equal(Object.getPrototypeOf(retained), Object.prototype);
  for (const id of Object.keys(vectors)) assert.equal(Object.hasOwn(retained!, id), true, id);
  assert.deepEqual(validateRequest(parsed), parsed);
  assert.deepEqual(validateRequest(structuredClone(parsed)), parsed);
  assert.deepEqual(validateRequest(JSON.parse(JSON.stringify(parsed))), parsed);
  assert.throws(() => request({ request_id: "invalid-vector-key", operation: "search", payload: {
    query: "marker", options: { query_vector: [1, 0, 0], vectors: Object.fromEntries([["__proto__", ["invalid"]]]), query_embedding_profile_id: "test" },
  } }), WorkerProtocolError);
});

test("worker exports complete actual-only indexing and retrieval reports", async () => {
  const initialized = await handleRequest(request({ request_id: "actual-init", operation: "initialize" }));
  assert.deepEqual(okResult(initialized) && (okResult(initialized) as { status: string }).status, "initialized");
  const indexing = await handleRequest(request({ request_id: "actual-indexing", operation: "run-indexing-contract" }));
  const retrieval = await handleRequest(request({ request_id: "actual-retrieval", operation: "run-retrieval-contract" }));
  const indexingReport = okResult(indexing) as { schema: string; summary: { cases: number }; results: Array<Record<string, unknown>> };
  const retrievalReport = okResult(retrieval) as { schema: string; summary: { cases: number }; results: Array<Record<string, unknown>> };
  assert.equal(indexingReport.schema, "browser-rag-ts-worker-actual-report-v1");
  assert.equal(retrievalReport.schema, "browser-rag-ts-worker-actual-report-v1");
  assert.equal(indexingReport.summary.cases, 12);
  assert.equal(retrievalReport.summary.cases, 15);
  assert.equal("expected" in indexingReport.results[0]!, false);
  assert.equal("passed" in retrievalReport.results[0]!, false);
  const exported = await handleRequest(request({ request_id: "actual-export", operation: "export-report", payload: { kind: "retrieval" } }));
  assert.deepEqual(okResult(exported), retrievalReport);
});

test("worker transactionally indexes and searches bounded browser documents", async () => {
  await handleRequest(request({ request_id: "documents-init", operation: "initialize" }));
  const loaded = await handleRequest(request({
    request_id: "documents-load",
    operation: "load-documents",
    payload: {
      documents: [
        { path: "notes/local.md", format: "markdown", content: "# Local note\nBrowser-only copper compass marker." },
        { path: "notes/second.txt", format: "text", content: "A separate source describes a silver sextant." },
      ],
    },
  }));
  const result = okResult(loaded) as { status: string; documents: number; records: number; source_utf8_bytes: number; chunks: Array<{ id: string; path: string; excerpt: string }> };
  assert.equal(result.status, "loaded");
  assert.equal(result.documents, 2);
  assert.equal(result.records, result.chunks.length);
  assert.ok(result.source_utf8_bytes > 0);
  const localChunk = result.chunks.find((chunk) => chunk.path === "notes/local.md");
  if (!localChunk) throw new Error("local document chunk was not returned");
  assert.equal(localChunk.excerpt, "# Local note Browser-only copper compass marker.");
  const source = await handleRequest(request({ request_id: "documents-source", operation: "get-source", payload: { record_id: localChunk.id } }));
  assert.equal((okResult(source) as { content: string }).content, "# Local note\nBrowser-only copper compass marker.");

  const searched = await handleRequest(request({ request_id: "documents-search", operation: "search", payload: { query: "copper compass", options: { mode: "keyword_only", include_scopes: ["browser:local"], top_k: 3 } } }));
  const observation = okResult(searched) as { ordered_ids: string[] };
  assert.equal(observation.ordered_ids[0], localChunk.id);
  const queryReport = await handleRequest(request({ request_id: "documents-query-report", operation: "export-report", payload: { kind: "query", expected_query: "copper compass" } }));
  assert.deepEqual((okResult(queryReport) as { observation: unknown }).observation, observation);
  const mismatchedReport = await handleRequest(request({ request_id: "documents-query-report-mismatch", operation: "export-report", payload: { kind: "query", expected_query: "different query" } }));
  assert.equal(mismatchedReport.status, "error");
  if (mismatchedReport.status === "error" || mismatchedReport.status === "cancelled") assert.equal(mismatchedReport.error.code, "contract_mismatch");

  const proof = await handleRequest(request({ request_id: "documents-proof", operation: "run-retrieval-contract" }));
  assert.equal((okResult(proof) as { summary: { cases: number } }).summary.cases, 15);
  const stillLocal = await handleRequest(request({ request_id: "documents-search-after-proof", operation: "search", payload: { query: "copper compass", options: { mode: "keyword_only", include_scopes: ["browser:local"], top_k: 3 } } }));
  assert.equal((okResult(stillLocal) as { ordered_ids: string[] }).ordered_ids[0], localChunk.id);

  const rejected = await handleRequest(request({ request_id: "documents-rejected", operation: "load-documents", payload: { documents: [{ path: "empty.txt", format: "text", content: "   " }] } }));
  assert.equal(rejected.status, "error");
  if (rejected.status === "error" || rejected.status === "cancelled") assert.equal(rejected.error.code, "invalid_payload");
  const afterFailure = await handleRequest(request({ request_id: "documents-search-after-failure", operation: "search", payload: { query: "copper compass", options: { mode: "keyword_only", include_scopes: ["browser:local"], top_k: 3 } } }));
  assert.equal((okResult(afterFailure) as { ordered_ids: string[] }).ordered_ids[0], localChunk.id);
});

test("worker bounds display headings without rejecting valid long source headings", async () => {
  await handleRequest(request({ request_id: "long-heading-init", operation: "initialize" }));
  const heading = "H".repeat(1_025);
  const loaded = okResult(await handleRequest(request({
    request_id: "long-heading-load",
    operation: "load-documents",
    payload: { documents: [{ path: "long-heading.md", format: "markdown", content: `# ${heading}\nLong heading marker.` }] },
  }))) as { chunks: Array<{ id: string; heading: string }> };
  assert.equal(loaded.chunks[0]?.heading.length, 512);
  assert.equal(loaded.chunks[0]?.heading.endsWith("…"), true);
  const source = okResult(await handleRequest(request({ request_id: "long-heading-source", operation: "get-source", payload: { record_id: loaded.chunks[0]?.id } }))) as { heading: string; content: string };
  assert.equal(source.heading, loaded.chunks[0]?.heading);
  assert.equal(source.content.includes(heading), true);
});

test("graph projection is additive and cannot alter retrieval ordering", async () => {
  await handleRequest(request({ request_id: "graph-init", operation: "initialize" }));
  const before = await handleRequest(request({ request_id: "graph-search-before", operation: "search", payload: { query: "stable marker", options: { mode: "exact_only", top_k: 3, expand: true } } }));
  const graph = await handleRequest(request({ request_id: "graph-projection", operation: "get-graph", payload: { view: "evidence" } }));
  const projection = okResult(graph) as { view: string; nodes: Array<{ record_id: string | null; source_id: string | null }>; links: Array<{ kind: string }> };
  assert.equal(projection.view, "evidence");
  assert.equal(projection.nodes.some((node) => node.record_id !== null && node.source_id !== null), true);
  assert.equal(projection.links.some((link) => link.kind === "reference"), true);
  const after = await handleRequest(request({ request_id: "graph-search-after", operation: "search", payload: { query: "stable marker", options: { mode: "exact_only", top_k: 3, expand: true } } }));
  assert.deepEqual(okResult(after), okResult(before));

  const folders = await handleRequest(request({ request_id: "graph-folders", operation: "get-graph", payload: { view: "folders" } }));
  assert.equal((okResult(folders) as { view: string }).view, "folders");
});

test("cancelled document replacement preserves the active corpus", async () => {
  await handleRequest(request({ request_id: "documents-cancel-init", operation: "initialize" }));
  const baseline = await handleRequest(request({
    request_id: "documents-cancel-baseline",
    operation: "load-documents",
    payload: { documents: [{ path: "baseline.md", format: "markdown", content: "# Baseline\nPersistent amber anchor." }] },
  }));
  const baselineChunk = (okResult(baseline) as { chunks: Array<{ id: string }> }).chunks[0];
  if (!baselineChunk) throw new Error("baseline document chunk was not returned");

  const pending = handleRequest(request({
    request_id: "documents-cancel-load",
    operation: "load-documents",
    payload: {
      documents: Array.from({ length: 64 }, (_, index) => ({
        path: `replacement/${index}.txt`,
        format: "text",
        content: `Replacement document ${index} ${"bounded work ".repeat(64)}`,
      })),
    },
  }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const acknowledgement = await handleRequest(request({ request_id: "documents-cancel-control", operation: "cancel", payload: { request_id: "documents-cancel-load" } }));
  assert.deepEqual(okResult(acknowledgement), { cancelled: "documents-cancel-load" });
  assert.equal((await pending).status, "cancelled");

  const afterCancellation = await handleRequest(request({ request_id: "documents-cancel-search", operation: "search", payload: { query: "amber anchor", options: { mode: "keyword_only", include_scopes: ["browser:local"], top_k: 1 } } }));
  assert.equal((okResult(afterCancellation) as { ordered_ids: string[] }).ordered_ids[0], baselineChunk.id);
});

test("a cancellation arriving after document commit is acknowledged as too late", async () => {
  await handleRequest(request({ request_id: "documents-late-cancel-init", operation: "initialize" }));
  const loaded = await handleRequest(request({
    request_id: "documents-late-cancel-load",
    operation: "load-documents",
    payload: { documents: [{ path: "committed.txt", format: "text", content: "Committed copper marker." }] },
  }));
  assert.equal(loaded.status, "ok");
  const acknowledgement = await handleRequest(request({
    request_id: "documents-late-cancel-control",
    operation: "cancel",
    payload: { request_id: "documents-late-cancel-load" },
  }));
  assert.deepEqual(okResult(acknowledgement), { cancelled: null });
});

test("cooperative retrieval cancellation is request-scoped and a newer query completes", async () => {
  await handleRequest(request({ request_id: "cancel-init", operation: "initialize", payload: { synthetic_record_count: 4_096 } }));
  const pending = handleRequest(request({ request_id: "cancel-search", operation: "search", payload: { query: "release", options: { mode: "exact_only", top_k: 1 } } }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const overlapping = await handleRequest(request({ request_id: "cancel-overlap", operation: "search", payload: { query: "release", options: { mode: "exact_only", top_k: 1 } } }));
  assert.equal(overlapping.status, "error");
  if (overlapping.status === "error" || overlapping.status === "cancelled") assert.equal(overlapping.error.code, "operation_busy");
  const acknowledgement = await handleRequest(request({ request_id: "cancel-control", operation: "cancel", payload: { request_id: "cancel-search" } }));
  assert.deepEqual(okResult(acknowledgement), { cancelled: "cancel-search" });
  const cancelled = await pending;
  assert.equal(cancelled.status, "cancelled");
  const next = await handleRequest(request({ request_id: "cancel-next", operation: "search", payload: { query: "release", options: { mode: "exact_only", top_k: 1 } } }));
  const observation = okResult(next) as { ordered_ids: string[] };
  assert.equal(observation.ordered_ids.length, 1);
});

test("dispose cancels active retrieval and suppresses its later success response", async () => {
  await handleRequest(request({ request_id: "dispose-active-init", operation: "initialize", payload: { synthetic_record_count: 4_096 } }));
  const pending = handleRequest(request({ request_id: "dispose-active-search", operation: "search", payload: { query: "release", options: { mode: "exact_only", top_k: 1 } } }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const disposing = handleRequest(request({ request_id: "dispose-active-control", operation: "dispose" }));
  const cancelled = await pending;
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(okResult(await disposing), { disposed: true });
});

test("worker rejects duplicate request IDs rather than replaying stale results", async () => {
  const first = await handleRequest(request({ request_id: "duplicate-id", operation: "initialize" }));
  assert.equal(first.status, "ok");
  const repeated = await handleRequest(request({ request_id: "duplicate-id", operation: "initialize" }));
  assert.equal(repeated.status, "error");
  if (repeated.status === "error" || repeated.status === "cancelled") assert.equal(repeated.error.code, "duplicate_request_id");
});

test("dispose cancels future use until an explicit reinitialization", async () => {
  await handleRequest(request({ request_id: "dispose-init", operation: "initialize" }));
  const disposed = await handleRequest(request({ request_id: "dispose-control", operation: "dispose" }));
  assert.deepEqual(okResult(disposed), { disposed: true });
  const rejected = await handleRequest(request({ request_id: "dispose-search", operation: "search", payload: { query: "release" } }));
  assert.equal(rejected.status, "error");
  if (rejected.status === "error" || rejected.status === "cancelled") assert.equal(rejected.error.code, "disposed");
  const reinitialized = await handleRequest(request({ request_id: "dispose-reinit", operation: "initialize" }));
  assert.equal((okResult(reinitialized) as { status: string }).status, "initialized");
});

test("worker client validates responses, ignores valid stale responses, and enters a terminal failed state", async () => {
  class FakeWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
    readonly posted: WorkerRequest[] = [];
    terminated = false;

    postMessage(value: WorkerRequest): void {
      this.posted.push(value);
      queueMicrotask(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "ok", contract: null, result: initializationResult() } } as MessageEvent<unknown>));
    }

    terminate(): void { this.terminated = true; }
  }

  const fake = new FakeWorker();
  const failures: string[] = [];
  const client = new BrowserRagWorkerClient(fake as unknown as Worker, { onFailure: (error) => failures.push(error.message) });
  const handle = client.requestHandle("initialize");
  fake.onmessage?.({ data: { version: 1, request_id: "stale", status: "ok", contract: null, result: { ok: false } } } as MessageEvent<unknown>);
  assert.deepEqual(await handle.promise, initializationResult());
  const invalid = client.request("initialize");
  fake.onmessage?.({ data: { version: 1, request_id: "request-2", status: "ok", contract: null, result: { ok: true }, unexpected: true } } as MessageEvent<unknown>);
  await assert.rejects(invalid, /worker response is invalid/);
  assert.equal(fake.terminated, true);
  assert.equal(client.isActive, false);
  assert.deepEqual(failures, ["worker response is invalid: worker response has invalid fields"]);
  await assert.rejects(client.request("initialize"), /worker client is failed/);
});

test("worker client bounds pending cancellable work and sends cancellation on deadline", async () => {
  class TimeoutWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
    readonly posted: WorkerRequest[] = [];
    terminated = false;

    postMessage(value: WorkerRequest): void {
      this.posted.push(value);
      if (value.operation === "cancel") {
        queueMicrotask(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "ok", contract: null, result: { cancelled: value.payload.request_id } } } as MessageEvent<unknown>));
      }
      if (value.operation === "initialize") {
        queueMicrotask(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "ok", contract: null, result: initializationResult() } } as MessageEvent<unknown>));
      }
    }

    terminate(): void { this.terminated = true; }
  }

  const worker = new TimeoutWorker();
  const client = new BrowserRagWorkerClient(worker as unknown as Worker, { requestTimeoutMs: 5, maxPendingRequests: 2 });
  const search = client.requestHandle("search", { query: "release" });
  await assert.rejects(search.promise, WorkerRequestTimeoutError);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(worker.posted.some((request) => request.operation === "cancel" && request.payload.request_id === search.requestId), true);
  assert.equal((await client.request("initialize")).status, "initialized");
  const load = client.requestHandle("load-documents", { documents: [{ path: "slow.txt", format: "text", content: "bounded local content" }] });
  await assert.rejects(load.promise, WorkerRequestTimeoutError);
  const lateResult = {
    status: "loaded",
    documents: 1,
    records: 1,
    source_utf8_bytes: 21,
    chunks: [{ id: "late-record", source_id: "late-source", path: "slow.txt", excerpt: "bounded local content", heading: "Overview", heading_level: 0 }],
  };
  worker.onmessage?.({ data: { version: 1, request_id: load.requestId, status: "ok", contract: null, result: lateResult } } as MessageEvent<unknown>);
  assert.equal(worker.terminated, true);
  assert.equal(client.isActive, false);
  await assert.rejects(client.request("initialize"), /worker client is failed/);

  const graphWorker = new TimeoutWorker();
  const graphClient = new BrowserRagWorkerClient(graphWorker as unknown as Worker, { requestTimeoutMs: 5, maxPendingRequests: 2 });
  const graph = graphClient.requestHandle("get-graph", { view: "evidence", request_generation: 1 });
  await assert.rejects(graph.promise, WorkerRequestTimeoutError);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(graphWorker.posted.some((request) => request.operation === "cancel" && request.payload.request_id === graph.requestId), true);
  assert.equal(graphClient.isActive, true);
  assert.equal((await graphClient.request("initialize")).status, "initialized");
});

test("worker client accepts forward import progress, renews its active deadline, and rejects progress for reads", async () => {
  class ProgressWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
    terminated = false;

    postMessage(value: WorkerRequest): void {
      if (value.operation === "load-documents") {
        setTimeout(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "progress", contract: null, result: { phase: "indexing", completed: 1, total: 1 } } } as MessageEvent<unknown>), 20);
        setTimeout(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "ok", contract: null, result: { status: "loaded", documents: 1, records: 1, source_utf8_bytes: 7, chunks: [{ id: "record", source_id: "source", path: "note.md", excerpt: "# Note", heading: "Note", heading_level: 1 }] } } } as MessageEvent<unknown>), 40);
      }
    }

    terminate(): void { this.terminated = true; }
  }

  const worker = new ProgressWorker();
  const progress: number[] = [];
  const client = new BrowserRagWorkerClient(worker as unknown as Worker, { requestTimeoutMs: 30 });
  const loaded = await client.requestHandle("load-documents", { documents: [{ path: "note.md", format: "markdown", content: "# Note" }] }, (value) => progress.push(value.completed)).promise;
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(progress, [1]);
  assert.equal(client.isActive, true);

  class InvalidProgressWorker extends ProgressWorker {
    override postMessage(value: WorkerRequest): void {
      queueMicrotask(() => this.onmessage?.({ data: { version: 1, request_id: value.request_id, status: "progress", contract: null, result: { phase: "indexing", completed: 1, total: 1 } } } as MessageEvent<unknown>));
    }
  }
  const invalidWorker = new InvalidProgressWorker();
  const invalidClient = new BrowserRagWorkerClient(invalidWorker as unknown as Worker, { requestTimeoutMs: 30 });
  await assert.rejects(invalidClient.request("search", { query: "note" }), /cannot report indexing progress/);
  assert.equal(invalidWorker.terminated, true);
  assert.equal(invalidClient.isActive, false);
});
