import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from './retrieval-reach-evaluator.mjs';
import { readRecordedCase } from './retrieval-readback.mjs';

const PIN = '141745b397e56a8b6ce4dcc895aafa9140b64c21';
const ROOT = 'https://github.com/Shoozes/rag-method-alpha/blob/' + PIN + '/';
const POINTER = ROOT + 'docs/dev/retrieval-reach-pilot.json#L4643-L4705';
const COMPARISON_HASH = '56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14';
const QUERY = 'BufferGeometry lookAt';
const SCOPE = ['browser:local'];
const SPANS = [
  { path: 'api/BufferGeometry.md', start_line: 253, end_line: 255 },
  { path: 'api/Object3D.md', start_line: 414, end_line: 418 },
];
const fail = (message) => { throw new Error('retrieval-evidence: ' + message); };

function validateRequest({ requestedQuery, requestedScope, evidencePointer }) {
  if (requestedQuery !== QUERY) fail('requested query mismatch');
  const scopes = typeof requestedScope === 'string' ? [requestedScope] : requestedScope;
  if (!isDeepStrictEqual(scopes, SCOPE)) fail('requested scope mismatch');
  if (evidencePointer !== POINTER) fail('evidence pointer query/span mismatch');
}

/** Project only source-verified excerpts of the retained selected I2 chunks. */
export function createI2EvidencePacket(input) {
  validateRequest(input);
  const { comparisonBytes, sources } = input;
  if ((!Buffer.isBuffer(comparisonBytes) && typeof comparisonBytes !== 'string')
    || sha256(comparisonBytes) !== COMPARISON_HASH) fail('pinned comparison hash mismatch');
  const comparison = JSON.parse(comparisonBytes.toString('utf8'));
  const { row, observation, context, evaluation } = readRecordedCase(comparison, 'I2');
  if (context.query !== input.requestedQuery || !isDeepStrictEqual(row.options.include_scopes, SCOPE)
    || !evaluation.evidence_complete || !evaluation.passed) fail('retained I2 binding mismatch');
  if (evaluation.passages.length !== SPANS.length) fail('required excerpt count mismatch');

  const excerpts = SPANS.map((span, index) => {
    const passage = evaluation.passages[index];
    if (passage.path !== span.path || passage.start_line !== span.start_line
      || passage.end_line !== span.end_line) fail('retained source span mismatch');
    if (passage.context_chunk_ids.length !== 1) fail('selected chunk identity is ambiguous');
    const chunkId = passage.context_chunk_ids[0];
    const chunk = context.chunks.find((item) => item.id === chunkId);
    if (!chunk || chunk.path !== span.path || !observation.context_selected_ids.includes(chunkId)) {
      fail('required chunk was not selected');
    }
    const source = sources?.[span.path];
    if (typeof source !== 'string' || sha256(source) !== passage.source_content_sha256) {
      fail('frozen source hash mismatch: ' + span.path);
    }
    const offset = source.indexOf(chunk.text);
    if (offset < 0 || source.indexOf(chunk.text, offset + 1) !== -1
      || (offset > 0 && source[offset - 1] !== '\n')) fail('selected chunk source span is ambiguous');
    const chunkStartLine = source.slice(0, offset).split('\n').length;
    const relativeStart = span.start_line - chunkStartLine;
    const count = span.end_line - span.start_line + 1;
    const chunkLines = chunk.text.split('\n');
    if (relativeStart < 0 || relativeStart + count > chunkLines.length) fail('source span exceeds selected chunk');
    const text = chunkLines.slice(relativeStart, relativeStart + count).join('\n');
    const sourceText = source.split('\n').slice(span.start_line - 1, span.end_line).join('\n');
    if (text !== sourceText || sha256(text) !== passage.text_sha256) fail('selected/source excerpt mismatch');
    return { chunk_id: chunk.id, path: span.path, start_line: span.start_line, end_line: span.end_line,
      source_url: ROOT + 'corpora/threejs-docs/vault/' + span.path + '#L' + span.start_line + '-L' + span.end_line, text };
  });
  return { query_id: context.query_id, query: context.query, scope: [...SCOPE],
    context_sha256: row.context_ref, excerpts };
}

/** Verify the complete lab packet, including exact locators and absence of extras. */
export function verifyI2EvidencePacket(packet, input) {
  const expected = createI2EvidencePacket(input);
  if (!isDeepStrictEqual(packet, expected)) fail('packet query/scope/chunk/source-span/text mismatch');
  return packet;
}

async function main(argv) {
  const input = { requestedQuery: QUERY, requestedScope: 'browser:local', evidencePointer: undefined };
  const names = { '--query': 'requestedQuery', '--scope': 'requestedScope', '--pointer': 'evidencePointer' };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!Object.hasOwn(names, flag) || seen.has(flag)) fail('invalid or repeated argument: ' + flag);
    seen.add(flag);
    const value = argv[index + 1];
    if (typeof value !== 'string' || !value.length || value.startsWith('--')) fail('missing value for ' + flag);
    input[names[flag]] = value;
  }
  validateRequest(input);
  const [comparisonBytes, ...contents] = await Promise.all([
    readFile(new URL('../../../docs/dev/retrieval-reach-pilot.json', import.meta.url)),
    ...SPANS.map(({ path }) => readFile(new URL('../../../corpora/threejs-docs/vault/' + path, import.meta.url), 'utf8')),
  ]);
  const sources = Object.fromEntries(SPANS.map(({ path }, index) => [path, contents[index]]));
  console.log(JSON.stringify(createI2EvidencePacket({ ...input, comparisonBytes, sources })));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
