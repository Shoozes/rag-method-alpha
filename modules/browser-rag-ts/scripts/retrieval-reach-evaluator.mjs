import { createHash } from "node:crypto";

const QUERY_SCHEMA = "rag-method-retrieval-reach-queries-v1";
const EXPECTED_SCHEMA = "rag-method-retrieval-reach-expected-v1";
const CORPUS_FIELDS = ["identity_sha256", "source_revision", "pack_sha256", "document_count"];

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function fail(message) {
  throw new Error("retrieval-reach: " + message);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) fail(label + " must be a nonempty string");
}

function keyed(values, key, label) {
  if (!Array.isArray(values)) fail(label + " must be an array");
  const result = new Map();
  for (const value of values) {
    if (!isObject(value)) fail(label + " contains a non-object");
    requireString(value[key], label + "." + key);
    if (result.has(value[key])) fail(label + " contains duplicate " + key + ": " + value[key]);
    result.set(value[key], value);
  }
  return result;
}

function validateCorpusIdentity(value, label) {
  if (!isObject(value)) fail(label + " is missing");
  for (const field of ["identity_sha256", "pack_sha256"]) {
    if (typeof value[field] !== "string" || !/^[0-9a-f]{64}$/u.test(value[field])) fail(label + "." + field + " is invalid");
  }
  if (typeof value.source_revision !== "string" || !/^[0-9a-f]{40}$/u.test(value.source_revision)) fail(label + ".source_revision is invalid");
  if (!Number.isInteger(value.document_count) || value.document_count < 1) fail(label + ".document_count is invalid");
}

function validatedFixtures({ queries, expected, corpus }) {
  if (queries?.schema !== QUERY_SCHEMA) fail("unsupported query fixture schema");
  if (expected?.schema !== EXPECTED_SCHEMA) fail("unsupported expected fixture schema");
  for (const [label, value] of [["queries.corpus", queries.corpus], ["expected.corpus", expected.corpus], ["corpus", corpus]]) {
    validateCorpusIdentity(value, label);
  }
  for (const field of CORPUS_FIELDS) {
    if (queries.corpus[field] !== expected.corpus[field] || corpus[field] !== expected.corpus[field]) fail("frozen corpus " + field + " mismatch");
  }

  const queryById = keyed(queries.cases, "id", "query cases");
  const expectedById = keyed(expected.cases, "id", "expected cases");
  if (queryById.size === 0 || queryById.size !== expectedById.size) fail("query and expected case sets differ");
  const documentByPath = keyed(corpus.documents, "path", "corpus documents");
  if (documentByPath.size !== corpus.document_count) fail("corpus document count mismatch");
  for (const document of documentByPath.values()) {
    if (typeof document.content !== "string") fail("corpus document content must be a string: " + document.path);
  }

  const sourceByPath = keyed(expected.sources, "path", "expected sources");
  const sourceChecks = [];
  for (const source of sourceByPath.values()) {
    if (typeof source.content_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(source.content_sha256)) fail("invalid source content hash: " + source.path);
    const document = documentByPath.get(source.path);
    if (!document) fail("expected source is absent from corpus: " + source.path);
    const actualHash = sha256(document.content);
    if (actualHash !== source.content_sha256) fail("source content hash mismatch: " + source.path);
    sourceChecks.push({ path: source.path, content_sha256: actualHash, verified: true });
  }

  const passageIds = new Set();
  const usedSources = new Set();
  for (const fixture of queryById.values()) {
    requireString(fixture.query, "query for " + fixture.id);
    const expectation = expectedById.get(fixture.id);
    if (!expectation || expectation.query !== fixture.query) fail("frozen query mismatch: " + fixture.id);
    const passages = keyed(expectation.required_passages, "id", "required passages for " + fixture.id);
    if (passages.size === 0) fail("case has no required passages: " + fixture.id);
    for (const passage of passages.values()) {
      if (passageIds.has(passage.id)) fail("duplicate passage id: " + passage.id);
      passageIds.add(passage.id);
      requireString(passage.path, "passage path");
      requireString(passage.text, "passage text");
      if (!sourceByPath.has(passage.path)) fail("passage has no frozen source hash: " + passage.id);
      usedSources.add(passage.path);
      if (typeof passage.text_sha256 !== "string" || passage.text_sha256 !== sha256(passage.text)) fail("passage hash mismatch: " + passage.id);
      const lines = documentByPath.get(passage.path).content.split("\n");
      if (!Number.isInteger(passage.start_line) || !Number.isInteger(passage.end_line)
        || passage.start_line < 1 || passage.end_line < passage.start_line || passage.end_line > lines.length) {
        fail("invalid passage line range: " + passage.id);
      }
      const sourceText = lines.slice(passage.start_line - 1, passage.end_line).join("\n");
      if (sourceText !== passage.text) fail("passage does not match frozen source lines: " + passage.id);
    }
  }
  if (usedSources.size !== sourceByPath.size) fail("expected sources contain an unused source");
  return { queryById, expectedById, documentByPath, sourceByPath, sourceChecks };
}

/**
 * Pure integrity check. The runner verifies the raw full-pack hash before import;
 * this function also rehashes every required source and its exact passage bytes.
 */
export function validateRetrievalReachFixtures(input) {
  const { sourceChecks } = validatedFixtures(input);
  return { corpus: { ...input.queries.corpus }, source_checks: sourceChecks };
}

function receiptIds(value, label, errors) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || id.length === 0)) {
    errors.push(label + " must be an array of nonempty IDs");
    return [];
  }
  if (new Set(value).size !== value.length) errors.push(label + " contains duplicate IDs");
  return value;
}

function sameIds(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function evaluateCase(fixture, expectation, actual, records, recordById, documentByPath, sourceByPath) {
  const errors = [];
  const context = isObject(actual.context) ? actual.context : {};
  const observation = isObject(actual.observation) ? actual.observation : {};
  if (!isObject(actual.context)) errors.push("selected context is missing");
  if (!isObject(actual.observation)) errors.push("retrieval observation is missing");
  if (context.query !== fixture.query) errors.push("context query does not match the frozen query");
  if (typeof context.query_id !== "string" || context.query_id.length === 0) errors.push("context query_id is missing");
  if (actual.query_id !== undefined && actual.query_id !== context.query_id) errors.push("context query_id does not match the receipt");
  if (observation.query_id !== undefined && observation.query_id !== context.query_id) errors.push("context query_id does not match the observation");
  if (!Number.isInteger(context.estimated_tokens) || context.estimated_tokens < 0) errors.push("context estimated_tokens is invalid");
  if (observation.context_tokens !== undefined && observation.context_tokens !== context.estimated_tokens) errors.push("context token estimate does not match the observation");

  const eligibleIds = receiptIds(observation.eligible_ids, "eligible_ids", errors);
  const candidateIds = receiptIds(observation.candidate_ids, "candidate_ids", errors);
  const selectedIds = receiptIds(observation.context_selected_ids, "context_selected_ids", errors);
  const eligible = new Set(eligibleIds);
  const candidates = new Set(candidateIds);
  const selected = new Set(selectedIds);
  for (const [label, ids] of [["eligible_ids", eligibleIds], ["candidate_ids", candidateIds], ["context_selected_ids", selectedIds]]) {
    const unknown = ids.filter((id) => !recordById.has(id));
    if (unknown.length) errors.push(label + " contains unknown core record IDs: " + unknown.slice(0, 5).join(", "));
  }
  if (candidateIds.some((id) => !eligible.has(id))) errors.push("candidate IDs are not a subset of eligible IDs");
  if (selectedIds.some((id) => !candidates.has(id))) errors.push("selected IDs are not a subset of candidate IDs");

  const chunks = Array.isArray(context.chunks) ? context.chunks : [];
  if (!Array.isArray(context.chunks)) errors.push("context chunks are missing");
  const chunkIds = receiptIds(chunks.map((chunk) => chunk?.id), "context chunk IDs", errors);
  if (!sameIds(chunkIds, selectedIds)) errors.push("ordered context chunk IDs do not match selected IDs");
  if (observation.ordered_ids !== undefined && !sameIds(receiptIds(observation.ordered_ids, "ordered_ids", errors), selectedIds)) {
    errors.push("ordered_ids do not match selected IDs");
  }
  if (observation.scores !== undefined) {
    const scoreIds = Array.isArray(observation.scores) ? observation.scores.map((score) => score?.id) : undefined;
    if (!sameIds(receiptIds(scoreIds, "score IDs", errors), selectedIds)) errors.push("score IDs do not match selected IDs");
  }

  const verifiedChunks = [];
  for (const chunk of chunks) {
    if (!isObject(chunk) || typeof chunk.id !== "string" || typeof chunk.path !== "string"
      || typeof chunk.text !== "string" || chunk.text.length === 0 || typeof chunk.source_id !== "string" || chunk.source_id.length === 0) {
      errors.push("context contains an invalid chunk");
      continue;
    }
    const record = recordById.get(chunk.id);
    if (!record || record.path !== chunk.path || record.text !== chunk.text
      || (record.source_id !== undefined && record.source_id !== chunk.source_id)) {
      errors.push("context chunk does not match its core record: " + chunk.id);
      continue;
    }
    const document = documentByPath.get(chunk.path);
    if (!document || !document.content.includes(chunk.text)) {
      errors.push("context chunk is not verbatim content from its source: " + chunk.id);
      continue;
    }
    if (eligible.has(chunk.id) && candidates.has(chunk.id) && selected.has(chunk.id)) verifiedChunks.push(chunk);
  }

  const passages = expectation.required_passages.map((passage) => {
    const matchingRecords = records.filter((record) => record.path === passage.path && record.text.includes(passage.text));
    const indexedIds = matchingRecords.map((record) => record.id);
    const eligibleMatches = indexedIds.filter((id) => eligible.has(id));
    const candidateMatches = indexedIds.filter((id) => candidates.has(id));
    const selectedMatches = indexedIds.filter((id) => selected.has(id));
    const contextIds = verifiedChunks.filter((chunk) => chunk.path === passage.path && chunk.text.includes(passage.text)).map((chunk) => chunk.id);
    const status = contextIds.length ? "selected_context"
      : selectedMatches.length ? "selected_context_mismatch"
        : candidateMatches.length ? "candidate_not_selected"
          : eligibleMatches.length ? "eligible_not_candidate"
            : indexedIds.length ? "indexed_not_eligible" : "passage_not_in_indexed_chunk";
    return {
      id: passage.id, path: passage.path, start_line: passage.start_line, end_line: passage.end_line,
      source_content_sha256: sourceByPath.get(passage.path).content_sha256, text_sha256: passage.text_sha256,
      matched: contextIds.length > 0, context_chunk_ids: contextIds, indexed_record_ids: indexedIds,
      eligible_record_ids: eligibleMatches, candidate_record_ids: candidateMatches, selected_record_ids: selectedMatches, status,
    };
  });
  const missingPassageIds = passages.filter((passage) => !passage.matched).map((passage) => passage.id);
  const evidenceComplete = missingPassageIds.length === 0;
  return {
    id: fixture.id, query: fixture.query, query_id: context.query_id ?? null,
    passed: evidenceComplete && errors.length === 0, evidence_complete: evidenceComplete,
    receipt_errors: errors, missing_passage_ids: missingPassageIds, passages,
  };
}

/**
 * Evaluate one retrieval arm after all raw receipts have been collected.
 * Inputs: queries/expected JSON fixtures; cases [{id, context, observation}];
 * actual core records [{id, path, text, ...}]; corpus {...queries.corpus, documents}.
 * Only verified selected context chunks can satisfy a passage. Full source bodies
 * and unselected records serve integrity checks and diagnostics, never credit.
 */
export function evaluateRetrievalReach({ queries, expected, cases, records, corpus }) {
  const validated = validatedFixtures({ queries, expected, corpus });
  const actualById = keyed(cases, "id", "runtime cases");
  if (actualById.size !== validated.queryById.size || [...actualById.keys()].some((id) => !validated.queryById.has(id))) {
    fail("runtime case set does not match the frozen queries");
  }
  const recordById = keyed(records, "id", "core records");
  for (const record of recordById.values()) {
    requireString(record.path, "core record path");
    requireString(record.text, "core record text");
  }
  const results = [...validated.queryById.values()].map((fixture) => evaluateCase(
    fixture, validated.expectedById.get(fixture.id), actualById.get(fixture.id), records, recordById,
    validated.documentByPath, validated.sourceByPath,
  ));
  const passed = results.filter((result) => result.passed).length;
  return {
    schema: "rag-method-retrieval-reach-evaluation-v1", corpus: { ...queries.corpus },
    source_checks: validated.sourceChecks, summary: { cases: results.length, passed, failed: results.length - passed }, results,
  };
}
