import { sha256 } from './retrieval-reach-evaluator.mjs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const STAGES = ['eligible_not_candidate', 'candidate_not_selected', 'selected_context'];
const STATUSES = ['eligible_only', 'candidate_only', 'selected'];
const ACTIONS = { eligible_only: 'fetch_required_evidence', candidate_only: 'fetch_required_evidence',
  selected: 'read_selected_evidence', no_match: 'clarify_or_stop', not_checked: 'check_scope' };
const PINNED = /^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/blob\/[0-9a-f]{40}\/[^?#]+(?:#L[1-9]\d*(?:-L[1-9]\d*)?)?$/u;
const fail = (message) => { throw new Error(`retrieval-readback: ${message}`); };
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const nonempty = (value) => typeof value === 'string' && value.length > 0;

function ids(value, label) {
  if (!Array.isArray(value) || value.some((id) => !nonempty(id)) || new Set(value).size !== value.length) fail(`${label} is invalid`);
  return value;
}

function scope(value) {
  const values = typeof value === 'string' ? [value] : value;
  ids(values, 'scope');
  if (!values.length || values.some((item) => item !== item.trim())) fail('scope must be explicit');
  return [...values].sort();
}

function subset(left, right, label) {
  if (left.some((id) => !right.includes(id))) fail(`${label} mismatch`);
}

function validateContext(observation, context) {
  const candidates = ids(observation.candidate_ids, 'candidate IDs');
  const selected = ids(observation.context_selected_ids, 'selected IDs');
  subset(selected, candidates, 'candidate/selected IDs');
  if (!Array.isArray(observation.errors) || observation.errors.length) fail('observation errors');
  if (!nonempty(context.query) || !nonempty(context.query_id)) fail('context query identity is missing');
  if (!Number.isInteger(context.estimated_tokens) || context.estimated_tokens < 0
    || context.estimated_tokens !== observation.context_tokens) fail('context token estimate mismatch');
  if (observation.query_id !== undefined && observation.query_id !== context.query_id) fail('context query ID mismatch');
  if (!Array.isArray(context.chunks)) fail('context chunks are missing');
  const chunkIds = ids(context.chunks.map((chunk) => chunk?.id), 'context chunk IDs');
  if (!same(selected, chunkIds)) fail('selected/context IDs mismatch');
  if (observation.ordered_ids !== undefined && !same(selected, observation.ordered_ids)) fail('ordered IDs mismatch');
  if (observation.scores !== undefined && (!Array.isArray(observation.scores)
    || !same(selected, observation.scores.map((score) => score?.id)))) fail('score IDs mismatch');
  if (context.chunks.some((chunk) => !nonempty(chunk.path) || !nonempty(chunk.source_id) || !nonempty(chunk.text))) fail('context chunk is invalid');
  if (observation.eligible_ids !== undefined) subset(candidates, ids(observation.eligible_ids, 'eligible IDs'), 'eligible/candidate IDs');
  else if (!Number.isInteger(observation.eligible_ids_summary?.count) || observation.eligible_ids_summary.count < candidates.length
    || !/^[0-9a-f]{64}$/u.test(observation.eligible_ids_summary.sha256_of_compact_json)) fail('eligible summary is invalid');
  return { candidates, selected };
}

function containsPassage(chunk, passage) {
  const lines = chunk.text.split('\n');
  const count = passage.end_line - passage.start_line + 1;
  return lines.some((_, start) => sha256(lines.slice(start, start + count).join('\n')) === passage.text_sha256);
}

function requiredStage(evaluation, observation, context) {
  if (!evaluation || !Array.isArray(evaluation.receipt_errors) || evaluation.receipt_errors.length) fail('evaluation receipt errors');
  if (evaluation.query !== context.query || evaluation.query_id !== context.query_id) fail('evaluation/context query mismatch');
  if (!Array.isArray(evaluation.passages) || !evaluation.passages.length) fail('required passages are missing');
  ids(evaluation.passages.map((passage) => passage?.id), 'passage IDs');
  const stages = evaluation.passages.map((passage) => {
    const stage = STAGES.indexOf(passage.status);
    if (stage < 0) fail(`unsupported passage stage: ${passage.status}`);
    const indexed = ids(passage.indexed_record_ids, 'indexed passage IDs');
    const eligible = ids(passage.eligible_record_ids, 'eligible passage IDs');
    const candidates = ids(passage.candidate_record_ids, 'candidate passage IDs');
    const selected = ids(passage.selected_record_ids, 'selected passage IDs');
    const delivered = ids(passage.context_chunk_ids, 'delivered passage IDs');
    subset(eligible, indexed, 'indexed/eligible passage IDs');
    subset(candidates, eligible, 'eligible/candidate passage IDs');
    subset(selected, candidates, 'candidate/selected passage IDs');
    subset(candidates, observation.candidate_ids, 'observed candidate passage IDs');
    subset(selected, observation.context_selected_ids, 'observed selected passage IDs');
    if (!same(selected, delivered) || !eligible.length || (stage >= 1) !== Boolean(candidates.length)
      || (stage === 2) !== Boolean(delivered.length) || passage.matched !== (stage === 2)) fail('passage stage/IDs mismatch');
    if (observation.eligible_ids) subset(eligible, observation.eligible_ids, 'observed eligible passage IDs');
    if (!nonempty(passage.path) || !Number.isInteger(passage.start_line) || passage.start_line < 1
      || !Number.isInteger(passage.end_line) || passage.end_line < passage.start_line
      || !/^[0-9a-f]{64}$/u.test(passage.text_sha256)) fail('passage locator/hash is invalid');
    for (const id of delivered) {
      const chunk = context.chunks.find((item) => item.id === id);
      if (!chunk || chunk.path !== passage.path || !containsPassage(chunk, passage)) fail('selected passage text mismatch');
    }
    return stage;
  });
  const missing = evaluation.passages.filter((passage) => !passage.matched).map((passage) => passage.id);
  if (!same(evaluation.missing_passage_ids, missing) || evaluation.evidence_complete !== !missing.length
    || evaluation.passed !== !missing.length) fail('evaluation completeness mismatch');
  return Math.min(...stages);
}

/** Evaluator-side reach projection only; selected does not certify an answer. */
export function projectReadback({ requestedScope, requestedQuery, checkedScope, checked, observation, context, evaluation, evidencePointer = null }) {
  const requested = scope(requestedScope);
  const output = (status, pointer = null) => ({ requested_scope: requested, status,
    next_action: ACTIONS[status], evidence_pointer: pointer });
  if (checked !== true || checkedScope === undefined || !same(requested, scope(checkedScope))) return output('not_checked');
  if (!observation || !context) fail('completed check receipt is missing');
  if (!nonempty(requestedQuery) || context.query !== requestedQuery) fail('requested/context query mismatch');
  const { candidates, selected } = validateContext(observation, context);
  if (evaluation && (!Array.isArray(evaluation.receipt_errors) || evaluation.receipt_errors.length
    || evaluation.query !== context.query || evaluation.query_id !== context.query_id)) fail('evaluation receipt/query mismatch');
  if (!evaluation && !candidates.length && !selected.length) return output('no_match');
  const status = STATUSES[requiredStage(evaluation, observation, context)];
  if (evidencePointer !== null && (typeof evidencePointer !== 'string' || !PINNED.test(evidencePointer))) fail('evidence pointer must be one pinned GitHub URL');
  if (evidencePointer !== null) {
    const url = new URL(evidencePointer);
    const range = /^#L(\d+)(?:-L(\d+))?$/u.exec(url.hash);
    if (url.href !== evidencePointer || (range?.[2] && Number(range[2]) < Number(range[1]))) fail('evidence pointer is not canonical');
  }
  return output(status, evidencePointer);
}

/** Rehash compact retained tables; full eligible-ID arrays are not reconstructed. */
export function readRecordedCase(comparison, caseId, { runId = 'after-k8', expand = true } = {}) {
  if (comparison?.schema !== 'rag-method-retrieval-reach-comparison-v1') fail('unsupported comparison schema');
  if (typeof expand !== 'boolean' || !Array.isArray(comparison.runs)) fail('invalid recorded run request');
  const matchingRuns = comparison.runs.filter((run) => run.id === runId);
  if (matchingRuns.length !== 1) fail('recorded run is missing or ambiguous');
  const run = matchingRuns[0];
  if (run.source_stable !== true || run.capture_error !== null) fail('recorded source/capture is invalid');
  const expectedExperiment = { variable: 'expand', top_k: 8, mode: 'keyword_only', include_scopes: ['browser:local'], max_context_tokens: 1800 };
  for (const [key, value] of Object.entries(expectedExperiment)) if (!same(run.experiment?.[key], value)) fail('frozen experiment mismatch');
  const arms = run.arms?.filter((arm) => arm.expand === expand);
  if (arms?.length !== 1) fail('recorded arm is missing or ambiguous');
  const rows = arms[0].cases?.filter((row) => row.id === caseId);
  if (rows?.length !== 1) fail('recorded case is missing or ambiguous');
  const row = rows[0];
  const options = { mode: 'keyword_only', include_scopes: ['browser:local'], top_k: 8,
    max_context_tokens: 1800, semantic_enabled: false, expand };
  if (!same(Object.keys(row.options ?? {}).sort(), Object.keys(options).sort())) fail('frozen option keys mismatch');
  for (const [key, value] of Object.entries(options)) if (!same(row.options[key], value)) fail('frozen search options mismatch');
  const dereference = (field, table) => {
    const ref = row[field];
    if (typeof ref !== 'string' || !/^[0-9a-f]{64}$/u.test(ref) || !Object.hasOwn(comparison[table] ?? {}, ref)) fail(`missing ${field}`);
    const value = comparison[table][ref];
    if (sha256(JSON.stringify(value)) !== ref) fail(`${field} hash mismatch`);
    return value;
  };
  const observation = dereference('observation_ref', 'observations');
  const context = dereference('context_ref', 'contexts');
  const evaluation = dereference('evaluation_ref', 'evaluations');
  if (row.query !== context.query || evaluation.id !== caseId) fail('recorded query/case mismatch');
  projectReadback({ requestedScope: options.include_scopes, requestedQuery: row.query, checkedScope: options.include_scopes,
    checked: true, observation, context, evaluation });
  if (context.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text, 'utf8'), 0) !== row.selected_text_utf8_bytes) fail('selected body byte count mismatch');
  return { row, observation, context, evaluation };
}

async function main(argv) {
  let caseId = 'I2';
  let requestedScope = 'browser:local';
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!['--case', '--scope'].includes(flag) || seen.has(flag)) fail(`invalid or repeated argument: ${flag}`);
    seen.add(flag);
    const value = argv[index + 1];
    if (!nonempty(value) || value.startsWith('--')) fail(`missing value for ${flag}`);
    if (flag === '--case') caseId = value;
    else requestedScope = value;
  }
  if (!['D1', 'I1', 'I2'].includes(caseId)) fail(`unknown case: ${caseId}`);
  const bytes = await readFile(new URL('../../../docs/dev/retrieval-reach-pilot.json', import.meta.url));
  if (sha256(bytes) !== '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14') fail('pinned comparison file hash mismatch');
  const recorded = readRecordedCase(JSON.parse(bytes.toString('utf8')), caseId);
  const base = 'https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/';
  const pointers = {
    D1: 'corpora/threejs-docs/vault/api/TextureLoader.md#L41-L43',
    I1: 'corpora/threejs-docs/vault/api/Loader.md#L23-L27',
    I2: 'docs/dev/retrieval-reach-pilot.json#L4643-L4705',
  };
  console.log(JSON.stringify(projectReadback({ requestedScope, requestedQuery: recorded.row.query,
    checkedScope: recorded.row.options.include_scopes, checked: true, ...recorded, evidencePointer: base + pointers[caseId] })));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
