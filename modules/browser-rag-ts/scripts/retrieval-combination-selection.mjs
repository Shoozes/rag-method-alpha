import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {explainSelection} from './retrieval-selection-trace.mjs';
import {MODULE_ROOT} from './tool.mjs';
const moduleRoot=MODULE_ROOT;
const root=resolve(moduleRoot,'../..');
const require=createRequire(resolve(moduleRoot,'package.json'));
const ts=require('typescript');
const hash=b=>createHash('sha256').update(b).digest('hex');

export const SELECTOR_HOOK = 'alpha.lab.allowRepeatedSource';

/** Only the hard preference for an unseen source is optional. All other gates and keys remain. */
export function instrumentSelection(source) {
  const original = '(hasNewSource && sourceCount > 0)';
  assert.equal(source.split(original).length, 2, 'unexpected emitted selector seam');
  assert.ok(!source.includes(SELECTOR_HOOK), 'selector already instrumented');
  return source.replace(original,
    `(!globalThis[Symbol.for(${JSON.stringify(SELECTOR_HOOK)})] && hasNewSource && sourceCount > 0)`);
}

export async function replayCombinationSelection() {
  assert.equal(globalThis[Symbol.for(SELECTOR_HOOK)], undefined, 'diagnostic replays unchanged selection only');
const rawBytes=await readFile(resolve(root,'docs/dev/retrieval-lexical-bm25-heldout.raw.json'));
assert.equal(hash(rawBytes),'316e84e1a5f2d5cf10cf81a8add5d98a6ede483b3d37e01d8e95fa5f6a2ba594');
const raw=JSON.parse(rawBytes);
const comparison=JSON.parse(await readFile(resolve(root,'docs/dev/retrieval-reach-pilot.json')));
const manifest=comparison.implementation_files[raw.implementation_manifest_sha256];
assert.equal(hash(JSON.stringify(manifest)),raw.implementation_manifest_sha256);
const sources=manifest.filter(f=>f.path.startsWith('modules/browser-rag-ts/src/core/') || f.path==='modules/browser-rag-ts/src/application/documentReferences.ts' || f.path.startsWith('modules/browser-rag-ts/src/reports/'));
for(const f of sources)assert.equal(hash(await readFile(resolve(root,f.path))),f.sha256,f.path);
const packBytes=await readFile(resolve(moduleRoot,'demo/public/corpora/threejs-docs.pack.json'));
assert.equal(hash(packBytes),raw.corpus.pack_sha256);
const pack=JSON.parse(packBytes);
const temp=await mkdtemp(resolve(tmpdir(),'alpha-selector-only-'));
try{
 await writeFile(resolve(temp,'package.json'),'{"type":"commonjs"}\n');
 const config=ts.readConfigFile(resolve(moduleRoot,'tsconfig.json'),ts.sys.readFile);
 const converted=ts.convertCompilerOptionsFromJson(config.config.compilerOptions,moduleRoot);
 const program=ts.createProgram(sources.map(f=>resolve(root,f.path)),{...converted.options,module:ts.ModuleKind.CommonJS,moduleResolution:ts.ModuleResolutionKind.Node10,noEmit:false,noEmitOnError:true,rootDir:resolve(moduleRoot,'src'),outDir:temp});
 const emitted=program.emit();const diag=[...ts.getPreEmitDiagnostics(program),...emitted.diagnostics];
 assert.equal(diag.length,0,ts.formatDiagnostics(diag,{getCanonicalFileName:x=>x,getCurrentDirectory:()=>root,getNewLine:()=> '\n'}));
 const load=p=>require(resolve(temp,p));
 const scoring=load('core/retrieval/scoring.js');const selection=load('core/retrieval/selection.js');const unicode=load('core/shared/unicode.js');const scopes=load('core/retrieval/scopes.js');
 const {indexDocument}=load('core/indexing/indexDocument.js');
 const {resolveDocumentReferences}=load('application/documentReferences.js');
 const indexed=[];for(const doc of pack.documents){indexed.push(...(await indexDocument(doc.content,{format:doc.format,path:doc.path,pocket:'browser',scopes:['browser:local'],authority:'workspace_record',priority:0})).records);}
 const records=resolveDocumentReferences(indexed);assert.equal(records.length,10967);const byId=new Map(records.map(r=>[r.id,r]));
 assert.equal(hash(JSON.stringify([...byId.keys()].sort())),raw.load.sorted_chunk_ids.sha256_of_compact_json);
 const rows=[];
 for(const run of raw.runs.filter(r=>['H3','H7'].includes(r.id))){
  const opt=run.search_request.payload.options, profile=raw.production_profile, limits=raw.production_limits;
  assert.deepEqual(opt,{mode:'keyword_only',top_k:8,max_context_tokens:1800,semantic_enabled:false,expand:false,authority_policy:'all',include_scopes:['browser:local']});
  const lexical=new Map(run.lexical_trace.candidate_lexical_rows.map(r=>[r.id,r]));
  const terms=new Map();
  const pool=run.observation.candidate_ids.map(id=>{
   const record=byId.get(id);assert.ok(record);
   assert.ok(scopes.allowedByScope(record,opt.include_scopes,[])&&scopes.allowedByAuthority(record,opt.authority_policy));
   const recordTerms=new Set(scoring.tokens(scoring.canonicalQueryText(record.text)));terms.set(id,recordTerms);
   const q=new Set(scoring.tokens(scoring.canonicalQueryText(run.query)));
   const keyword=lexical.get(id).keyword_micro;
   if(run.arm==='overlap')assert.equal(keyword,scoring.keywordScoreTerms(q,recordTerms));
   const initial={record,score_micro:0,exact_micro:0,semantic_micro:0,keyword_micro:keyword,scope_micro:scoring.scopeScore(record,opt.include_scopes),provenance_micro:scoring.provenanceScore(record),authority_micro:scoring.authorityScore(record,profile),priority_micro:scoring.priorityScore(record.priority),aspect_coverage_micro:0,cross_reference_micro:0,scope_priority:0,cross_reference_from_id:null,has_retrieval_signal:Boolean(keyword)};
   return {...initial,score_micro:scoring.totalScore(initial,profile)};
  });
  assert.deepEqual(selection.deterministicOrder(pool).map(x=>x.record.id),run.observation.candidate_ids);
  const q=new Set(scoring.tokens(scoring.canonicalQueryText(run.query)));
  assert.deepEqual([...q],run.lexical_trace.query_terms);
  const args=[pool,q,terms,opt.top_k,opt.max_context_tokens,limits,profile];
  const actual=selection.selectResults(...args);
  const actualChunks=actual.selected.map(({record})=>({id:record.id,source_id:record.source_id,path:record.path,heading:String(record.metadata.heading??''),text:record.text}));
  assert.deepEqual(actualChunks,run.context.chunks);
  assert.deepEqual(actual.selected.map(x=>x.record.id),run.observation.context_selected_ids);
  assert.equal(actual.contextTokens,run.context.estimated_tokens);
  assert.deepEqual(actual.selected.map(x=>x.score_micro),run.observation.scores.map(x=>x.score_micro));
  const targetId=run.id==='H7'?'266411328f37a3787217eb51f2d2854fdf74e4375526e0854f1cba3e8f1a33fb':'004e5ce33012bb32f63b2ff59cab79a921cb51e63af280f23ddfe0315d3d9755';
  const rounds=explainSelection(args,actual,targetId,{...scoring,...selection,...unicode});
  rows.push({id:run.id,arm:run.arm,query:run.query,query_terms:[...q],candidate_ids:run.observation.candidate_ids,selected_ids:actual.selected.map(x=>x.record.id),selected_order_parity:true,selected_text_and_score_parity:true,context_tokens_estimate:actual.contextTokens,target_id:targetId,target_text:byId.get(targetId).text,target_heading:byId.get(targetId).metadata.heading,target_pool_position:run.observation.candidate_ids.indexOf(targetId)+1,rounds});
 }
 const out={lane:'selector-only-replay-of-retained-inputs',source_ref:'490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589',capture_sha256:hash(rawBytes),corpus_pack_sha256:hash(packBytes),compiled_sources:sources.length,query_calls:0,worker_calls:0,notes:['Re-imported frozen source solely to reconstruct record identities and metadata. No RagEngine search, lexical rescoring, new candidate admission, or Worker execution.','Captured candidate keyword_micro values feed unchanged totalScore and real selector. Real selector prefixes verify every diagnostic round.'],rows};
 return out;
}finally{await rm(temp,{recursive:true,force:true});}

}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 4 && process.argv[2] === '--output' && process.argv[3],
      'usage: retrieval-combination-selection.mjs --output <new-trace-json>');
    const output = resolve(process.argv[3]);
    const {access} = await import('node:fs/promises');
    const exists = await access(output).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, false, 'refusing to overwrite retained selector trace');
    const report = await replayCombinationSelection();
    const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
    await writeFile(output, bytes, {flag: 'wx'});
    console.log(JSON.stringify({output, utf8_bytes: bytes.length, sha256: hash(bytes),
      selected_order_parity: report.rows.every(row => row.selected_order_parity),
      query_calls: report.query_calls, worker_calls: report.worker_calls}));
  } catch (error) {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  }
}
