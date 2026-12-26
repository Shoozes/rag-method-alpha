import assert from "node:assert/strict";
import test from "node:test";
import { assertContextMatches, formatContextPacket } from "../../src/application/contextPacket.js";
import { createDocumentSearch } from "../../src/application/documentSearch.js";
import { indexDocument } from "../../src/core/indexing/indexDocument.js";
import { retrievalObservation } from "../../src/reports/observations.js";
import { validateOperationResult, validateRequest, type WorkerOperation } from "../../src/worker/protocol.js";
import { handleRequest } from "../../src/worker/rag.worker.js";

const query = "How do we verify tuning and tempo before the overture?";
const options = (scope: string) => ({ mode: "keyword_only", expand: true, include_scopes: [scope] } as const);
const schedule = async () => undefined;
const utf8 = new TextEncoder();

async function edition(name: string, note: string, score: string) {
  // Scope length contributes to the token estimate. Match the importer's browser:local length.
  const scope = `concert:${name}`;
  const documents = [
    { path: `${name}/check.md`, content: note },
    { path: `${name}/copy.md`, content: note },
    { path: `${name}/score.md`, content: score },
  ].map((doc) => ({ ...doc, format: "markdown" as const }));
  const indexed = await Promise.all(documents.map(({ content, path, format }) =>
    indexDocument(content, { path, format, pocket: "browser", scopes: [scope], authority: "workspace_record" })));
  return { scope, documents, records: indexed.flatMap((doc) => doc.records) };
}

async function request<O extends WorkerOperation>(operation: O, request_id: string, payload?: unknown) {
  const response = await handleRequest(validateRequest({ version: 1, operation, request_id, payload }));
  if (response.status !== "ok") throw new Error(`${operation} failed: ${JSON.stringify(response)}`);
  return validateOperationResult(operation, response.result);
}

test("a qualified wiki link reaches the same section in the Worker context and evidence graph", async () => {
  const documents = [
    { path: "guide.md", content: "Inspect the drive train. See [[shop/shaft#Clearance|gap]]." },
    { path: "shop/shaft.md", content: "# Specs\nSteel.\n## Clearance\nAllow 5 mm." },
    { path: "shop-shaft.md", content: "Allow 30 mm." },
  ].map((doc) => ({ ...doc, format: "markdown" }));
  try {
    await request("initialize", "init-shop");
    await request("load-documents", "load-shop", { documents });
    const query = "inspect drive train";
    const found = await request("search", "find-shop", { query, options: options("browser:local") });
    const context = await request("get-context", "read-shop", {
      query_id: "find-shop", expected_query: query, expected_record_ids: found.context_selected_ids,
    });
    assertContextMatches(context, "find-shop", query, found);
    assert.deepEqual(context.chunks.map((chunk) => chunk.path), ["guide.md", "shop/shaft.md"]);
    assert.equal(context.chunks[1]!.heading, "Clearance");
    const graph = await request("get-graph", "shop-graph", { view: "evidence" });
    const links = graph.links.filter((edge) => edge.kind === "reference");
    assert.equal(links.length, 1);
    const ids = [links[0]!.source, links[0]!.target].map((id) => graph.nodes.find((n) => n.id === id)?.record_id);
    assert.deepEqual(ids, found.context_selected_ids);
  } finally {
    await request("dispose", "dispose-shop");
  }
});

// Independent half-open UTF-8 ranges in the original files, including both copies of the note.
const expected = {
  amber: [["amber/check.md", "Amber", 0, 89], ["amber/copy.md", "Amber", 0, 89],
    ["amber/score.md", "Pitch", 31, 59], ["amber/score.md", "Pulse", 60, 95]],
  coral: [["coral/check.md", "Coral", 0, 89], ["coral/copy.md", "Coral", 0, 89],
    ["coral/score.md", "Pitch", 33, 61], ["coral/score.md", "Pulse", 62, 97]],
} as const;

test("scoped Markdown links deliver exact UTF-8 citations without changing order when decoys are present", async () => {
  const editions = {
    amber: await edition("amber",
      "# Amber\nBefore the overture, verify [tuning](score.md#pitch) and [tempo](score.md#pulse).",
      "# Étude 𝄞\nÉdition dorée.\n## Pitch\nA = 442 Hz ± 1 Hz.\n## Pulse\nCount 84 beats per minute."),
    coral: await edition("coral",
      "# Coral\nBefore the overture, verify [tuning](score.md#pitch) and [tempo](score.md#pulse).",
      "# Étude 𝄞\nÉdition cuivrée.\n## Pitch\nA = 438 Hz ± 2 Hz.\n## Pulse\nCount 96 beats per minute."),
  };
  const combined = createDocumentSearch([...editions.amber.records, ...editions.coral.records]);
  try {
    await request("initialize", "init-concert");
    for (const name of ["amber", "coral"] as const) {
      const { scope, records, documents } = editions[name];
      const result = await combined.searchAsync(query, options(scope), schedule);
      const alone = await createDocumentSearch(records).searchAsync(query, options(scope), schedule);
      assert.deepEqual(result.eligible_ids, records.map((r) => r.id).sort());
      assert.deepEqual(result.candidate_ids, alone.candidate_ids);
      assert.deepEqual(result, alone);
      const observation = retrievalObservation(result);
      assert.deepEqual(observation.errors, []);

      // The importer assigns browser:local. Require its isolated search to reproduce the
      // mixed-index observation before accepting context bound to the scoped result IDs.
      await request("load-documents", `load-${name}`, { documents });
      const id = `search-${name}`;
      const replay = await request("search", id, { query, options: options("browser:local") });
      assert.deepEqual(replay, observation);
      const context = await request("get-context", `context-${name}`, {
        query_id: id, expected_query: query, expected_record_ids: observation.context_selected_ids,
      });
      assertContextMatches(context, id, query, observation);
      const packet = formatContextPacket(context);
      const citations = [];
      for (const [i, chunk] of context.chunks.entries()) {
        const { record, cross_reference_from_id, keyword_micro } = result.results[i]!;
        assert.deepEqual(record.scopes, [scope]);
        const source = await request("get-source", `source-${name}-${i}`, { record_id: chunk.id });
        assert.equal(source.record_id, record.id);
        assert.equal(source.source_id, record.source_id);
        assert.equal(source.path, record.path);
        assert.equal(source.content, documents.find((doc) => doc.path === record.path)?.content);
        assert.deepEqual(chunk, { id: record.id, source_id: source.source_id, path: source.path, heading: source.heading, text: record.text });
        const scalars = Array.from(source.content);
        const byteOffset = (offset: unknown) => {
          if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > scalars.length) {
            throw new Error(`Invalid scalar offset for ${chunk.path}`);
          }
          return utf8.encode(scalars.slice(0, offset).join("")).length;
        };
        const start = byteOffset(record.metadata.text_start);
        const end = byteOffset(record.metadata.text_end);
        assert.deepEqual(utf8.encode(chunk.text), utf8.encode(source.content).subarray(start, end));
        citations.push([chunk.path, chunk.heading, start, end]);
        assert.ok(packet.includes(`[${i + 1}] ${chunk.path} · ${chunk.heading}\nRecord: ${chunk.id}\nSource: ${chunk.source_id}\n\n${chunk.text}`));
        if (chunk.path.endsWith("/score.md")) {
          assert.equal(keyword_micro, 0, "the linked target must not match the question by itself");
          const anchor = result.results.find((r) => r.record.id === cross_reference_from_id);
          assert.ok(anchor?.record.references.includes(chunk.id), "linked passage lost its note");
        }
      }
      assert.deepEqual(citations.sort(), expected[name]);
      for (const denied of combined.records.filter((r) => r.scope !== scope)) {
        assert.ok(!result.candidate_ids.includes(denied.id));
        for (const value of [denied.id, denied.source_id, denied.path, denied.text]) assert.ok(!packet.includes(value));
      }
    }
  } finally {
    await request("dispose", "dispose-concert");
  }
});
