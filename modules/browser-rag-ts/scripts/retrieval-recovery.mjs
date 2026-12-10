import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { projectReadback, readRecordedCase } from './retrieval-readback.mjs';

const PIN = '141745b397e56a8b6ce4dcc895aafa9140b64c21';
const ROOT = 'https://github.com/Shoozes/rag-method-alpha/blob/' + PIN + '/';
const POINTER = ROOT + 'corpora/threejs-docs/vault/api/Loader.md#L23-L27';
const COMPARISON_SHA = '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14';
const TARGET = 'e30d3fc8d69f5cc6dd3f30b4c64a60d4dbbe17e8908036502b0df63a0a56a78f';
const QUERY = 'TextureLoader manager';
const SCOPE = ['browser:local'];
const fail = (message) => { throw new Error('retrieval-recovery: ' + message); };

function validateRequest(input, followUp = false) {
  if (input.requestedQuery !== QUERY) fail('requested query mismatch');
  const scope = typeof input.requestedScope === 'string' ? [input.requestedScope] : input.requestedScope;
  if (!isDeepStrictEqual(scope, SCOPE)) fail('requested scope mismatch');
  if (followUp && input.candidateId !== TARGET) fail('candidate record mismatch');
  if (followUp && input.evidencePointer !== POINTER) fail('evidence pointer record/source-span mismatch');
}

function readI1(input) {
  validateRequest(input);
  if ((!Buffer.isBuffer(input.comparisonBytes) && typeof input.comparisonBytes !== 'string')
    || sha256(input.comparisonBytes) !== COMPARISON_SHA) fail('pinned comparison hash mismatch');
  const recorded = readRecordedCase(JSON.parse(input.comparisonBytes.toString('utf8')), 'I1');
  if (recorded.row.query !== input.requestedQuery) fail('retained query mismatch');
  const readback = projectReadback({ requestedScope: SCOPE, requestedQuery: QUERY, checkedScope: SCOPE,
    checked: true, ...recorded, evidencePointer: POINTER });
  if (readback.status !== 'candidate_only') fail('retained I1 reach is not candidate_only');
  return recorded;
}

/** Common delivery framing; the original eight chunks and estimate stay unchanged. */
export function createI1SelectedDelivery(input) {
  const { context, evaluation } = readI1(input);
  const constructor = evaluation.passages.find((passage) => passage.id === 'textureloader-manager-constructor');
  if (constructor?.status !== 'selected_context' || constructor.path !== 'api/TextureLoader.md'
    || constructor.start_line !== 19 || constructor.end_line !== 25
    || constructor.context_chunk_ids.length !== 1) fail('selected constructor binding mismatch');
  return { retrieval_status: 'candidate_only', scope: [...SCOPE], context,
    citations: [{ record_id: constructor.context_chunk_ids[0],
      source_url: ROOT + 'corpora/threejs-docs/vault/api/TextureLoader.md#L19-L25' }] };
}

/** Fetch only the missing candidate passage; this never changes original selection. */
export function createI1RecoveryPacket(input) {
  validateRequest(input, true);
  const { row, observation, context, evaluation } = readI1(input);
  const passage = evaluation.passages.find((item) => item.id === 'loader-manager-default');
  if (passage?.status !== 'candidate_not_selected' || passage.path !== 'api/Loader.md'
    || passage.start_line !== 23 || passage.end_line !== 27
    || !passage.candidate_record_ids.includes(input.candidateId)
    || !observation.candidate_ids.includes(input.candidateId)
    || observation.context_selected_ids.includes(input.candidateId)
    || passage.context_chunk_ids.length !== 0) fail('candidate/source-span binding mismatch');
  if ((!Buffer.isBuffer(input.sourceBytes) && typeof input.sourceBytes !== 'string')
    || sha256(input.sourceBytes) !== passage.source_content_sha256) fail('frozen source hash mismatch');
  const text = input.sourceBytes.toString('utf8').split('\n').slice(22, 27).join('\n');
  if (sha256(text) !== passage.text_sha256) fail('source passage hash mismatch');
  return { query_id: context.query_id, query: context.query, scope: [...SCOPE],
    context_sha256: row.context_ref, observation_sha256: row.observation_ref,
    retrieval_status: 'candidate_only', delivery: 'follow_up',
    evidence: { candidate_id: input.candidateId, path: passage.path,
      start_line: passage.start_line, end_line: passage.end_line, source_url: POINTER, text } };
}

/** Validate bindings and delivered bytes before supplemental support grading. */
export function verifyI1RecoveryPacket(packet, input) {
  if (!isDeepStrictEqual(packet, createI1RecoveryPacket(input))) {
    fail('packet query/scope/record/source-span/text mismatch');
  }
  return packet;
}

async function main(argv) {
  const comparisonPath = new URL('../../../docs/dev/retrieval-reach-pilot.json', import.meta.url);
  if (argv.length === 1 && argv[0] === '--selected-context') {
    const comparisonBytes = await readFile(comparisonPath);
    console.log(JSON.stringify(createI1SelectedDelivery({
      comparisonBytes, requestedQuery: QUERY, requestedScope: SCOPE,
    })));
    return;
  }
  const input = {};
  const names = { '--query': 'requestedQuery', '--scope': 'requestedScope',
    '--record': 'candidateId', '--pointer': 'evidencePointer' };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!Object.hasOwn(names, flag) || seen.has(flag)) fail('invalid or repeated argument: ' + flag);
    const value = argv[index + 1];
    if (typeof value !== 'string' || !value.length || value.startsWith('--')) fail('missing value for ' + flag);
    seen.add(flag);
    input[names[flag]] = value;
  }
  validateRequest(input, true);
  const [comparisonBytes, sourceBytes] = await Promise.all([
    readFile(comparisonPath),
    readFile(new URL('../../../corpora/threejs-docs/vault/api/Loader.md', import.meta.url)),
  ]);
  console.log(JSON.stringify(createI1RecoveryPacket({ ...input, comparisonBytes, sourceBytes })));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
