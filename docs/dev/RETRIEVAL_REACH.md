# Frozen retrieval reach pilot

This benchmark checks whether every frozen required passage reaches Alpha's actual selected context. A relevant file, an unselected candidate, or a full-source read is insufficient. The existing documentation-corpus test remains a file-relevance smoke test; this is a separate, stricter measurement.

## Inputs and execution boundary

The reference revision is `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`. GitHub `main` matched it when this work started. The corpus is the existing 921-document Three.js pack, indexed into 10,967 records with the production importer. Its identity is `845ef40e642ed05c1fee4c7037e8c277490a79770110aeb966671f2f1f939fe7`; raw pack SHA-256 is `226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`. Neither the corpus nor the frozen method contracts change.

`tests/fixtures/retrieval-reach-queries.json` contains only query text and corpus identity. `retrieval-reach-expected.json` is an evaluator-only key binding exact passages to source lines and SHA-256 values. The runner saves raw search/context observations before loading that key. There is no answer model or solver prompt in this lane.

| Case | Frozen query | Required selected evidence |
| --- | --- | --- |
| D1 | `TextureLoader onProgress` | TextureLoader's explicit unsupported-onProgress passage. |
| I1 | `TextureLoader manager` | TextureLoader constructor's manager parameter and Loader.manager's DefaultLoadingManager passage. |
| I2 | `BufferGeometry lookAt` | BufferGeometry's Object3D.lookAt recommendation and Object3D.lookAt's parent-scale limitation, with its method heading. |

I1 measures those two frozen passages, not a separately required inheritance bridge. Passage completeness does not certify a generated answer. The key is frozen before measurement and must not be loosened to match observed output.

The runner calls the real Worker request implementation under Node and checks its record IDs, retrieval observations and selected text against the real core. It uses an ephemeral in-memory import of the existing pack. This is Alpha runtime evidence, distinct from the earlier GitHub-connector lookup pilot. It does not establish browser transport, answer quality, semantic retrieval, model latency or persistent-index coverage.

## Commands

With the module's locked dependencies already prepared, run from the repository root:

```sh
npm --prefix modules/browser-rag-ts run benchmark:reach -- --top-k 2
npm --prefix modules/browser-rag-ts run benchmark:reach -- --top-k 8
npm --prefix modules/browser-rag-ts run test:reach -- --top-k 8
```

Each command compares `expand=false` and `expand=true` using the same corpus, queries, `keyword_only` ranking, `browser:local` scope, `top_k`, and 1,800-token estimate budget. The only arm variable is `expand`. Comparing the separate k2 and k8 runs varies only the selection count; the token budget stays fixed. `--max-context-tokens` accepts 1 through 1,800 for a separate budget experiment.

Measurement mode can exit zero with failed retrieval cases. `test:reach` first runs evaluator regressions and then uses `--check`, which exits nonzero when any expanded-arm case lacks required evidence. At this revision, k8 deliberately reports two incomplete cases and exits 1. Do not report that as a passing reach gate.

Default receipts are under `modules/browser-rag-ts/.artifacts/proof/retrieval-reach/`. `--output <path>` changes the graded receipt path. A sibling `.raw.json` is saved first, including partial observations if runtime capture fails. Grading errors preserve that raw receipt and cannot leave a stale graded receipt at the requested path.

Receipts record the actual Git state and source hashes, selected compiler, pack identity, resolved edges from pooled candidates, eligible/candidate/selected IDs, query-bound `get-context` text, and per-passage grades. Resolved edges include disabled-expansion arms; they are not an ordered trace of the at-most-four expansion targets actually used. Body and context-packet byte counts are measured UTF-8 bytes. `context_tokens` is the core's scalar-count estimate, not a tokenizer measurement. Individual request durations are observations, not a repeated performance benchmark.

### Reproduce the production baseline without overwriting current work

From a checkout of the feature commit, create a detached worktree at the pilot and apply only the benchmark instruments:

```sh
git worktree add --detach ../alpha-reach-pilot ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2
git diff ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2 HEAD -- modules/browser-rag-ts/package.json modules/browser-rag-ts/scripts/retrieval-reach.mjs modules/browser-rag-ts/scripts/retrieval-reach-evaluator.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs modules/browser-rag-ts/tests/fixtures/retrieval-reach-queries.json modules/browser-rag-ts/tests/fixtures/retrieval-reach-expected.json | git -C ../alpha-reach-pilot apply
npm --prefix ../alpha-reach-pilot/modules/browser-rag-ts ci --ignore-scripts --no-audit --no-fund
node ../alpha-reach-pilot/modules/browser-rag-ts/scripts/retrieval-reach.mjs --top-k 8 --output .artifacts/proof/retrieval-reach/pilot-k8.json
node modules/browser-rag-ts/scripts/retrieval-reach.mjs --top-k 8 --output .artifacts/proof/retrieval-reach/candidate-k8.json
```

Repeat the final two commands with `--top-k 2` and distinct output names for the selection-count comparison. The baseline production resolver stays at the pilot; both worktrees receive identical benchmark inputs and tooling. Inspect receipt source hashes instead of treating their shared baseline HEAD as the identity of dirty candidate source.

## Observed result and repair

At the pilot, `Object3D.md#lookAt` falls through to the ID-sorted `.removed` record because the converted heading includes a method signature. The application resolver now tries a complete leading-dot method name after exact-heading matching and before the existing fallback. Typed properties, partial names, frozen indexing, ranking, selection and limits retain their existing behavior.

| Case | Pilot, k8, expand=false / true | Corrected resolver, k8, expand=false / true | Remaining boundary |
| --- | --- | --- | --- |
| D1 | fail / fail | fail / fail | Required passage is indexed and eligible, but absent from the pooled candidates. |
| I1 | fail / fail | fail / fail | Required Loader.manager passage is a candidate but never selected. |
| I2 | fail / fail | fail / pass | Correct method target becomes a candidate only with expansion. At k2 it still misses selection; at k8 it reaches context. |

At k2, neither version completes any case. The corrected I2 expanded run progresses from a missing candidate to a candidate omitted from context. At k8, its selected text grows from 1,827 to 2,530 bytes and the token estimate from 725 to 898, while gaining the required caveat. Completeness takes priority over this increase.

D1 stays the direct-case guard. At k2, selected IDs and text are unchanged by the resolver repair in both arms. At k8 with expansion disabled they are also unchanged. At k8 with expansion enabled, one selected record changes and body bytes decrease from 5,472 to 5,431; D1 still lacks its proof. This is neither a direct-case pass nor evidence that different irrelevant material is useful. All disabled-expansion outputs are unchanged before/after.

The [recorded comparison](retrieval-reach-pilot.json) retains candidate/selected IDs, exact context chunks, resolved targets, passage grades and source hashes for the four runs. It is a compact derivative of full receipts: full eligible-ID arrays are represented by their count/hash, and repeated record text is stored once. The runner emits the complete raw and graded receipts for reproduction.

## Verification performed

Commands below ran on Node `v24.22.3`, Linux, with the locked TypeScript `5.9.3` toolchain. No model or browser download was required.

| Command from repository root | Observed result |
| --- | --- |
| `node modules/browser-rag-ts/scripts/test.mjs application/documentReferences` | New regression fails against the pilot resolver (7 pass, 1 fail); corrected resolver passes all 8. |
| `node run.mjs test-browser-unit` | Exit 0: 53 artifact/presentation tests and 89 application/core/Worker tests; contract sync, core/vendor/Unicode checks and typecheck pass. Includes 17 new evaluator regressions. |
| `node run.mjs test-method` | Exit 0: all 12 indexing and 15 retrieval contract cases pass. |
| `npm --prefix modules/browser-rag-ts run build` | Exit 0: production compile, Worker bundle boundary and static artifact checks pass. This is not a browser journey or release acceptance. |
| `node modules/browser-rag-ts/scripts/retrieval-reach.mjs --top-k 8 --check --output .artifacts/proof/retrieval-reach/candidate-k8.json` | Equivalent candidate invocation with an absolute receipt path exits 1: expanded I2 passes, D1/I1 fail. |
| `git diff --cached --check` | Exit 0. |

A separate failure probe temporarily supplied an invalid evaluator schema in the disposable baseline worktree. The runner exited 1 after saving all six raw observations, omitted evaluation from the raw file, and removed a seeded stale graded receipt. All 14 probe assertions passed; the original expected fixture was restored and its SHA-256 rechecked. This is an error-path check, not another retrieval result.

## Remaining verification and next experiment

The selected-context reach gate remains red for D1 and I1. The original Worker receipt locates D1's loss at candidate admission and I1's loss between candidates and context, without per-round selection decisions. The [I1 selector replay below](#i1-selector-replay-lab-only) now distinguishes the source gates, budget, scores and tie-breaks against the real selected order. Browser Worker execution, answer generation/use of the caveat, and repeated latency measurements remain unverified in this lane.

The [supplemental candidate-evidence fetch below](#i1-candidate-recovery-lab-only) now passes its separate support check; the original selected-context reach remains incomplete for D1/I1. Preserve D1 as the no-gain context guard and retain the I2 resolver regression. No phrase dictionary, model, SymbioRAG or GenAce change follows from these results.

## Scoped readback prototype (lab only)

`scripts/retrieval-readback.mjs` projects the existing corrected-k8 expanded
comparison; it does not run retrieval or alter the frozen method contract.
Its input is the comparison retained at
`141745b397e56a8b6ce4dcc895aafa9140b64c21`, SHA-256
`56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14`.
The CLI rehashes that file and its referenced observation, context and grade
tables before returning exactly `requested_scope`, `status`, `next_action`
and zero or one immutable `evidence_pointer`.

Run from the repository root:

```sh
node modules/browser-rag-ts/scripts/retrieval-readback.mjs --case D1
node modules/browser-rag-ts/scripts/retrieval-readback.mjs --case I1
node modules/browser-rag-ts/scripts/retrieval-readback.mjs --case I2
node modules/browser-rag-ts/scripts/retrieval-readback.mjs --case I2 --scope browser:not-loaded
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

| Case | Readback | Evidence boundary |
| --- | --- | --- |
| D1 | `eligible_only` | The required unsupported-progress passage misses candidates. |
| I1 | `candidate_only` | The constructor is selected; the manager-default passage is not. |
| I2 | `selected` | Both required passages are present in captured context. |
| Missing-query unit control | `no_match` | Synthetic completed empty observation; no actual Alpha control run. |
| I2 in `browser:not-loaded` | `not_checked` | No matching scope observation; no pointer is emitted. |

The weakest necessary passage determines a frozen case's status. Unrelated
selected chunks cannot upgrade D1/I1. Known eligible evidence remains
`eligible_only` even with an empty candidate pool. `no_match` requires a
completed, query-bound empty observation without a known required passage
grade. Malformed receipts throw; they do not certify absence. An unobserved
scope is not an Alpha access-control test. `selected` certifies captured
delivery only, never answer correctness.

This is an evaluator-side retrospective projection. The compact comparison
does not retain the full eligible-ID array; its original eligibility grades
are reused, not independently regenerated. Expected passages and the scripted
reference answer stay in the evaluator tests, outside the readback.

The I2 pointer targets the existing captured-context block at
[lines 4643–4705](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/docs/dev/retrieval-reach-pilot.json#L4643-L4705).
One fetch returns both source passages. A pointer to Object3D alone would
omit the required BufferGeometry recommendation.

| I2 delivery | Visible requests | Delivered UTF-8 bytes |
| --- | --- | ---: |
| Full retained context block | One connector range read | 5,450 |
| Readback, then that same block | One local readback plus one connector range read | 256 + 5,450 = 5,706 |

The 256 bytes include the CLI newline and pointer. Separate connector reads
confirmed identical full/follow-up text. The unit test measures serialization
and a scripted answer-support oracle; it does not itself fetch evidence or
run an answer model. Both views support the same reference answer and two
exact source links; dropping the caveat, changing the answer or dropping a
citation fails the appropriate check. The readback adds 256 delivered bytes
when the complete packet is fetched; there is no demonstrated byte saving.

A cold readback also reads the 323,656-byte comparison file once. That input
I/O is additional to the 5,706 delivered bytes (329,362 observable bytes
combined), not free context. Fixture/source verification is separate setup,
not answerer input. Connector-internal reads, network framing and model tokens
are unknown. Body bytes remain 2,530; the original formatted Alpha packet is
4,331 bytes, a different serialization from this JSON range.

Fresh Node v24.22.3 checks passed all 30 evaluator/readback tests: the existing
17 plus 13 sidecar/support/CLI checks. Fresh Worker execution and the real
missing-query control were not run because the module's TypeScript toolchain
was not prepared. The original reach gate remains incomplete for D1/I1.

## Narrow I2 evidence fetch (lab only)

This follow-up keeps the readback unchanged and adds
`modules/browser-rag-ts/scripts/retrieval-evidence.mjs`. The new CLI accepts
the existing I2 pointer as a selector for a source-verified projection of the
recorded selected chunks. Opening that URL directly still returns the full
context block; this is a lab fetch command, not a new GitHub endpoint or Worker
response. It supports only the retained `BufferGeometry lookAt` query in
`browser:local`, corrected k8 with expansion.

Run from the repository root:

```sh
node modules/browser-rag-ts/scripts/retrieval-readback.mjs --case I2
node modules/browser-rag-ts/scripts/retrieval-evidence.mjs --pointer 'https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/docs/dev/retrieval-reach-pilot.json#L4643-L4705' --query 'BufferGeometry lookAt' --scope browser:local
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The producer verifies the same pinned comparison SHA-256 as the readback,
its query/scope binding and referenced tables, selected chunk membership, and
the full frozen source hashes. It locates each selected chunk uniquely in its
source, derives the excerpt from that chunk, and checks its absolute source
lines and passage hash. The packet carries query ID `reach-13`, query, scope,
context hash, and exactly these two excerpts with chunk IDs and citations:

| Source at `141745b397e56a8b6ce4dcc895aafa9140b64c21` | Selected chunk ID | Excerpt UTF-8 bytes |
| --- | --- | ---: |
| [BufferGeometry.md:253–255](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L255) | `24e964c52c69e2e5da0064f221c90b66fff42cbf6bc0f4a697983304445199c7` | 249 |
| [Object3D.md:414–418](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Object3D.md#L414-L418) | `9d80b501937c9f25f7c1d6287f7a11602b7e691a246d979d65cd3f1f79253c4d` | 188 |

The full source SHA-256 values are respectively
`1306df46995fcb1b726d6c3d14f1eac35ebd42249f174793cb9951d96e6cd095`
and `24c39dc52b960e513e82c3dcb111807db473c452ddd1ce7151c97a7f07bd3110`.
The query-bound context hash is
`11cb4ccdf2dc59f5ffed8834f9b7a771b9a52ac1cca7e7706f6c70520c0e2d76`.

### Measured delivery and producer costs

| Route | Visible delivery reads | Body bytes | Framing/readback bytes | Delivered UTF-8 bytes |
| --- | --- | ---: | ---: | ---: |
| A: full I2 context block | 1 GitHub connector range read | 2,530 | 2,920 JSON | 5,450 |
| B: unchanged readback, then narrow packet | 1 local readback + 1 local evidence fetch | 437 | 807 packet JSON + 256 readback | 1,500 |
| C: two already-known pinned source ranges | 2 GitHub connector range reads | 437 | 352 lab citation/JSON framing | 789 |

A and C were actually read through the GitHub connector. Their returned text
matched the retained selected chunks and the narrow packet. C frames each
range as compact `{source_url,text}` JSON plus LF; its 789 bytes include that
explicit delivery format, not hidden connector/network envelopes. B includes
both CLI newlines and all binding metadata. No answer text is included in any
delivery count.

The two B commands were also executed in separate Node processes with
evidence-file reads observed at the `readFile` boundary. The readback consumed
the 323,656-byte comparison once. The packet producer consumed it again plus
the 12,251-byte BufferGeometry and 21,056-byte Object3D source files:
three reads / 356,963 bytes for the fetch, or **four reads / 680,619 bytes**
for B end to end. Those cold producer inputs are separate from the 1,500
delivered bytes. Module loading and OS/network overhead are not included;
connector-internal reads and physical disk/cache behavior are unknown.

The packet output (compact JSON plus LF) hashes to
`093682625ffaa1f4ec6f748432137418f171d73519b503b5ee4c3141d4f97b5e`;
the unchanged readback output hashes to
`46518d2543a6fe1298ba4a708e64b3306b991894f20cf5ffb61978abbff0c9ec`.

### Verification and limits

All **38 focused evaluator/readback tests passed** on Node v24.22.3: the
existing 30 plus eight narrow-fetch tests. The unchanged scripted support
grader accepts A, B and C for the same geometry-versus-object distinction,
non-uniform parent-scale caveat, and both exact citations. Dropping the caveat,
changing the reference answer or omitting a citation fails the appropriate
check. Valid-looking pointers for I1 or an altered I2 range, a wrong query or
scope, stale comparison/source bytes, altered chunk/span/citation fields and
extra excerpts are rejected.

This proves a smaller delivered representation of already-selected evidence:
B saves 3,950 delivered bytes relative to A while retaining the required
support. It does not show a smaller producer workload. C is a connector
shortcut with known locators, not evidence of Alpha retrieval. D1 stays
`eligible_only`, I1 stays `candidate_only`, and I2 stays `selected`;
a fallback or projection does not promote a case. No fresh Worker retrieval,
answer-model run, token measurement, latency benchmark, ranking change or
frozen fixture/schema change was performed.

## I1 selector replay (lab only)

`modules/browser-rag-ts/scripts/retrieval-selection-trace.mjs` replays the real
core at source ref `c152fa366671fcde87381edd13895a11137ad940`, using the same
frozen pack and corrected `after-k8` comparison bound above. It reconstructs
all 10,967 records with the existing indexer and corrected application resolver.
The actual request remains `TextureLoader manager`, `keyword_only`,
`browser:local`, expansion enabled, k8, and a 1,800-token estimate budget.

With the module's locked TypeScript 5.9.3 already prepared, run from the repo root:

```sh
node modules/browser-rag-ts/scripts/retrieval-selection-trace.mjs
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The command accepts no query, ranking, k or budget overrides. It verifies the
retained comparison, implementation manifest, source bytes and corpus; typechecks
and compiles 47 unchanged source files to disposable CommonJS; and captures the
real engine's call to the unmodified selector. All three cases must match the
retained eligible count/hash, candidate order, selected order, score components,
flags, selected text and estimated context tokens. The independent passage
grader must reproduce each complete prior evaluation without receipt errors.
No persistent index or generated build output is retained.

This is **core/selector replay, not a fresh Worker run**. Round diagnostics are
derived from captured selector inputs and verified real selection prefixes
(k1 through k8, never above eight). They are not per-round events emitted by the
original Worker receipt. Source gates and estimated fit are checked before rank
keys. The diagnostic minimum must agree with the real winner in every round.

### Exact I1 order and loss

The reproduced eight selected IDs, in order:

```text
3679c5d515ad12fb6ad2d90f072f032a9bbcaa27546edb637a8c1e23554cc0da
f9e3439b482513b831cd7b155493f32954a7e611fbe1477be24e5cf92887d9e5
03f33315c0420965553637e8c03bd4fac1e33508c40e6b1ac4b81f746939cc63
77c595579c8f4e337763a7cc9e55e2321a134573edcdc7e819c6b0e061a42028
04429f556ec0e2cc1881b7e5d4b603cde0e98a4068503df3e60cb242be6bc5f2
bfa2be602bb90eafc1e0a427862ee541d728d70d20526af7dc11e9ca92bffb80
024486e3c427c1e3b77f361a71851a928644055c2ec7a4b15f2e0e6c798ce924
18c62340b700e3e5341038e632a8c9e0f43940bc23aff8e9689bf74ed50babe7
```

The required [Loader.manager passage](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27),
record `e30d3fc8d69f5cc6dd3f30b4c64a60d4dbbe17e8908036502b0df63a0a56a78f`,
is 37th in the candidate array. Its selection-round rank is different.
The target has source count 0, maximum per source 2, and a 54-token estimate
in **every** round. It passes the source-limit and new-source gates and fits in
every round; no target skip gate fires.

| Round | Winning constructor | Used estimate before round | Target rank / admissible records | Target / winner rank score | Decisive field |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | TextureLoader | 0 | 46 / 48 | 250,000 / 350,000 | Rank score |
| 2 | BufferGeometryLoader | 63 | 45 / 47 | 225,000 / 225,000 | Source ID |
| 3 | FileLoader | 130 | 44 / 46 | 225,000 / 225,000 | Source ID |
| 4 | EXRLoader | 191 | 43 / 45 | 225,000 / 225,000 | Source ID |
| 5 | ImageBitmapLoader | 251 | 42 / 44 | 225,000 / 225,000 | Source ID |
| 6 | CompressedTextureLoader | 317 | 41 / 43 | 225,000 / 225,000 | Source ID |
| 7 | AnimationLoader | 390 | 40 / 42 | 225,000 / 225,000 | Source ID |
| 8 | LWOLoader | 454 | 39 / 41 | 225,000 / 225,000 | Source ID |

The [real selector](https://github.com/Shoozes/rag-method-alpha/blob/c152fa366671fcde87381edd13895a11137ad940/modules/browser-rag-ts/src/core/retrieval/selection.ts)
compares `[-rankScore, -baseScore, source_id, record_id]`. Initially the target
matches only `manager`, giving base 225,000 and an aspect bonus of 25,000.
The TextureLoader constructor matches both query terms, with base 300,000 and
a 50,000 bonus. After it wins, both query terms are covered. The target and
the remaining winning constructors then have base and rank scores of 225,000,
so their source IDs decide. All seven winners' source IDs sort before the
target source `f333dc9c1077dd49ccdcda304a114d1eb3fa529b780f756911e60d8522b9110d`.
Record-ID comparison is not reached against those winners. The target has no
cross-reference boost.

Selection stops on k8 at 521 estimated tokens. Unused budget is an observed
result, not the explanation for the loss. Candidate-pool order uses a
different comparator and is not the selection priority.

D1, I1 and I2 reproduce their full retained observations and passage grades:
8/8 selected-order parity each; estimated tokens 1,623 / 521 / 898; evidence
complete false / false / true. The lab script does not make the reach gate
green. No fresh Worker, browser, answer model, tokenizer or latency benchmark
was run. The focused diagnostic unit controls use synthetic inputs and remain
separate from this real selector replay.

Fresh checks passed on Node v24.22.3 / TypeScript 5.9.3: the 47-source
typecheck and real selector replay, plus all 45 focused tests (38 existing
tests and seven synthetic diagnostic controls). This run's complete JSON
stdout has SHA-256
`eb7e45c5c4b0994b187d98b454ead206a408e833c66c876ca1bb7cc070ce1b4e`.

The [candidate recovery experiment below](#i1-candidate-recovery-lab-only)
executes that one-fetch follow-up while preserving the original I1 status
`candidate_only` and scoring supplemental delivery separately.

## I1 candidate recovery (lab only)

`scripts/retrieval-recovery.mjs` adds one targeted delivery replay for
`TextureLoader manager`, `browser:local`, using the unchanged corrected k8
expanded observation. The original eight selected chunks and their 521-token
estimate remain intact. The recovery is a separate packet, not an added
selected record or a modified Worker receipt.

Run from the repository root:

```sh
node modules/browser-rag-ts/scripts/retrieval-recovery.mjs --selected-context
node modules/browser-rag-ts/scripts/retrieval-recovery.mjs --query 'TextureLoader manager' --scope browser:local --record e30d3fc8d69f5cc6dd3f30b4c64a60d4dbbe17e8908036502b0df63a0a56a78f --pointer 'https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27'
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The request must match the exact query, scope, full candidate ID and pinned
source span before file reads. The producer rehashes the existing comparison
and its query-bound tables, checks the target's candidate membership and
absence from selection, verifies the full Loader source hash, and extracts
only lines 23–27. The 88-byte passage is:

```text
### .manager : LoadingManager

The loading manager.

Default is `DefaultLoadingManager`.
```

The original-context envelope adds the selected constructor's
[exact citation](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/TextureLoader.md#L19-L25)
equally to both arms. Recovery delivers the
[manager-default citation](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27).
Neither citation is silently supplied from the answer key at delivery time.

| Arm | Visible local delivery operations | Passage body bytes | Framing/metadata bytes | Delivered UTF-8 bytes | Support verdict |
| --- | --- | ---: | ---: | ---: | --- |
| Original selected context | 1 context read | 1,004 | 2,512 | 3,516 | Fail: missing manager-default evidence |
| Identical context + one recovery fetch | 1 context read + 1 fetch | 1,092 | 3,140 | 4,232 | Pass: both passages and exact citations |

The extra fetch costs **716 delivered bytes**: 88 body + 628 framing/metadata.
All output counts include compact JSON and each CLI's final LF. The original
context object, ordered IDs and estimate are unchanged; only its common
delivery envelope adds scope/status and the constructor citation.

Cold evidence-file reads were observed at the Node `readFile` boundary:
the original-context command reads the 323,656-byte comparison once; the
recovery command reads it again plus the 3,661-byte Loader source. Recovery
therefore costs **2 reads / 327,317 producer bytes**; the complete two-command
path costs **3 reads / 650,973 bytes**, separate from delivered context.
No readback CLI was needed. Module loading, OS/network overhead, cache
behavior and hidden connector behavior are outside these counts.

The comparison SHA-256 remains
`56fc98bb4bb0650120b79581a42f1cbc1c163516dfd27f9e08f6464ead8d2e14`;
Loader source SHA-256 is
`b257289eb4db3446ca51d194e54e51e6c1070576a4cc7b6953e336f706dd0590`.
Actual CLI output hashes, including LF, are
`c2b8326706a679aee9e127b7ad6d3573985a69174cfc7fe0d721bd0513ee5b09`
(original) and
`5d1815fe11e4376c64840374b33e5d6d6463e5e95a83e360a61a86c5250f6dce`
(recovery).

The existing scripted support helper is parameterized for I1 while preserving
its I2 defaults. It grades a separate supplemental view only after packet
verification, original-context identity checks and delivered-citation checks.
The frozen selected-context evaluator is unchanged. Original support still
fails; supplemental support passes. Wrong query, scope, valid-but-wrong record
and wrong record locator were also exercised through the CLI: each exited 1
with empty stdout and zero evidence-file reads.

Fresh Node v24.22.3 checks passed **55/55 focused tests**: the previous 45
plus ten recovery tests. They cover the expected original failure and
supplemental pass, request/packet/source corruption, exact citation and
context binding, both required passages, unsupported answers and unchanged
D1/I2 controls. These are mechanical fixture/grader checks, not model results.

Report the successful route as **candidate_only, recovered by follow-up**.
Candidate identity is bound through the immutable observation and retained
passage grade; this command does not re-index or independently recompute the
candidate ID. This is a known-candidate delivery replay, not autonomous
discovery, a fresh Worker run or generated-answer quality proof. D1/I2 and
the original I1 reach result remain unchanged. No token savings are claimed.



## Blind one-fetch recovery (lab only)

At base `6d6ca509a25234c10848cc9aa2ab987f16bd5771`, the branch was unchanged,
open and draft, with the owner's prior free-branch confirmation still in effect.
The [captured blind attempt](retrieval-blind-i1.json) records a **miss**. I1's
original status remains **candidate_only**; this attempt did not recover it.

### What the recovery chooser saw

Each of two separate ChatGPT agents started with `fork_turns=none`. Each was
directed to read only its assigned JSON input: `query`, `checked_scope`, and
the original `selected_context` containing ordered chunk IDs, source IDs,
paths, headings, text, query ID and token estimate. The case key, candidate
pool, evaluator, required passage IDs, known-pointer packet and pinned source
URLs were withheld. Isolation was procedural, not an OS sandbox. No answer
model or external model API was run; the chooser itself was a model decision.

Both decisions were locked before executing any follow-up. I1 chose
`LoadingManager`, because the selected text named that type but repeated
constructor boilerplate without explaining it. I2 chose to stop because the
selected context already included the referenced method documentation.

The one I1 request was:

```json
{"query":"LoadingManager","options":{"mode":"keyword_only","include_scopes":["browser:local"],"top_k":8,"max_context_tokens":1800,"semantic_enabled":false,"expand":true}}
```

The request and full normal core response were written before grading. The
executor compiled the unchanged, hash-verified TypeScript core with 5.9.3 on
Node v24.22.3, rebuilt the same frozen 921-document / 10,967-record snapshot
in memory, and called `RagEngine.search` once. It did not rerun the original
queries or invoke Worker transport. The wrong-scope control made one separate
search against the same in-memory snapshot, changing only the scope to
`browser:not-loaded`. There was no second I1 fetch or query revision.

### Outcomes

| Arm or control | Follow-up searches | Required passages available | Result |
| --- | ---: | --- | --- |
| Original I1 selected context | 0 | 1/2 | Expected support failure |
| Known-pointer positive control | 1 bound fetch, separate lane | 2/2 and both exact citations | Pass |
| Blind I1, original + returned results | 1 | 1/2; follow-up alone is 0/2 | Fail: missing required evidence |
| Wrong scope | 1 control search | No eligible records, candidates or results | Pass |
| Already-complete I2 | 0 | Original 2/2 preserved | Stop control passes |

The blind response has 48 candidates and eight selected results. The missing
manager record is again in the candidate pool but absent from returned text.
Seven results duplicate original chunks; the sole new result is the
CubeTextureLoader constructor. Candidate membership is not evidence delivery.
This capture does not explain the new request's per-round selection losses,
and no reason is inferred from candidate order or unused budget.

The same existing scripted-support helper rejects original I1 and
original-plus-blind-results. The known-pointer control still passes its
separate delivered-citation validation. The blind core response contains
record metadata, not exact pinned GitHub range citations; its missing passage
already prevents success. No blind citation or generated-answer success is
claimed. I2's control establishes the stop decision and preserved passage
coverage, not a new generated answer.

### Measured bytes and reads

All JSON byte counts below include compact UTF-8 serialization and final LF.
They are payload measurements, not tokenizer measurements or estimates of
hidden ChatGPT context.

| Item | UTF-8 bytes |
| --- | ---: |
| I1 chooser input | 3,273 |
| Locked I1 chooser decision | 301 |
| Chosen search request | 171 |
| Full normal core response | 748,387 |
| Of that response: selected passage bodies | 1,013 |
| Of that response: remaining metadata/framing | 747,374 |
| I1 input + response | 751,660 |
| Input + decision + request + response | 752,132 |
| I2 chooser input; no follow-up response | 4,798 |
| Wrong-scope request / response | 176 / 188 |

The full response includes 10,967 eligible IDs and 48 candidate IDs. This
experiment deliberately counts that normal response; the much smaller
published receipt replaces only eligible-ID arrays with their count/hash.
That compaction is storage, not a claimed delivery saving. Known-pointer
delivery remains 3,516 original + 716 recovery = 4,232 bytes in its own
existing framing.

The chooser-input export reads the 323,656-byte comparison once. Cold core
execution then reads that comparison plus the 3,190,389-byte corpus pack:
**2 evidence-file reads / 3,514,045 bytes**, or **3 / 3,837,701 bytes**
including the initial export. The wrong-scope control reuses that snapshot.
The explicit integrity checks additionally read 47 implementation files
(181,741 bytes), one compiler configuration (518 bytes), and the locked
input/decision file (10,169 bytes). Each chooser reads its own input file
once. Compiler/module-loader internals, dependency acquisition, exploratory
inspection, grading setup, OS/network/cache behavior and hidden connector
traffic are outside those source-read counts.

The full pre-grade capture SHA-256 is
`6362573561af8f7e8af284a03e2b7561133598994822abdfbe297d3d85148ea2`;
I1's exact response SHA-256 is
`ef3f49896a5d60542ea8e2eead3dac034839d71951cd90fc777cc14126377766`.
The compact receipt retains every returned result, candidate ID, request,
chooser input and decision, with full-response byte counts and hashes.
Its tests regrade that capture without executing another search:

```sh
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

Fresh focused verification passed **59/59 tests**: the previous 55 plus four
blind-capture regressions. The expected blind recovery miss is a passing
regression assertion, not a retrieval success.

No ranking, budget, slot limit, frozen fixture, consumer or other repository
changed. Retrieval stopped on the miss.

## Original-candidate menu (lab only)

At base `3878921e6c4c9f8f27fdf7db596bb7132b7c696d`, the live draft head was
unchanged and the owner's free-branch authorization still applied. This pass
uses the **original** corrected-k8 expanded I1 pool. It performs no new search,
ranking or selection. The [raw capture](retrieval-candidate-menu-i1.json) retains
the emitted menus, chooser inputs and choices, pool bindings and source reads.

Before constructing or grading either menu, the rule was fixed:
include every eligible, in-scope original pooled candidate absent from the
original selected IDs; sort by Unicode-scalar path, heading, then record ID;
emit only `handle`, `path` and `heading`. The entire menu must fit **48 rows
and 8,192 UTF-8 bytes**, including compact JSON and final LF. Overflow stops
the attempt; no prefix, relevance rule or target-specific inclusion is used.
The rule SHA-256 is
`3cf02e7eb1ac319ac2d38ade342dd90fa609a43e8fee9b98880402c07f03df7a`.

`scripts/retrieval-candidate-menu.mjs` is a lab-only helper. It retains a
private emitted-menu session and derives opaque handles from the exact query,
checked scope, ordered original-pool hash and record ID. Records, IDs, bodies,
source hashes and citation URLs are not menu fields. A one-attempt resolver
checks query, scope and emitted-handle membership before source access. It
derives citations from unique, complete-line matches in the frozen source;
it never uses the expected passage spans. The helper does not determine or
promote the original retrieval status.

### Observed stage results

| Stage | Result |
| --- | --- |
| Menu coverage | Pass: all 40 eligible unselected I1 candidates fit in 4,630 bytes. The required manager record is present, at menu row 29; its original pooled position was 37. Metadata visibility earns no passage-delivery credit. |
| Chooser | Fail: chose `c_c88d0830d22b57c2`, `api/LoadingManager.md`, heading `new LoadingManager( onLoad : function, onProgress : function, onError : function )`. |
| Passage fetch | Not run: stopped at the wrong-choice gate, with zero passage reads and zero returned evidence bytes. |
| Final supplemental support | Not run. Original selected evidence remains 1/2 and I1 remains `candidate_only`. |
| Known-pointer positive | Existing separate control still requires both passages and both exact citations. It is not blind-choice credit. |
| Wrong scope | Reused the emitted handle with `browser:not-loaded`; rejected before source access, no evidence returned. |
| Already-complete I2 | A separate fresh chooser stopped; original 2/2 passage coverage is preserved, with no follow-up. |

The missing row was `c_2a97cc4cbf7fee73`, `api/Loader.md`,
`.manager : LoadingManager`. It was not highlighted or accompanied by a
passage body, score, source URL, requirement label or expected answer.
The chooser instead wanted the LoadingManager constructor's callback
information. Its choice was recorded before grading. The failure is at
**choice**, not menu truncation or absence from the original pool.

Each chooser started with `fork_turns=none` and was directed to read one
assigned file only. The explicit payload was `query`, `checked_scope`,
unchanged `selected_context`, and `menu`. The expected fixture and previous
recovery receipts were withheld. This was procedural isolation, not an OS
sandbox. No chooser was retried or shown a grade.

### Cost and execution boundary

| I1 payload | UTF-8 bytes, compact JSON plus LF |
| --- | ---: |
| Menu array | 4,630 |
| Menu contribution inside the chooser-input envelope | 4,637 |
| Complete chooser input, including original context | 7,910 |
| Recorded chooser decision | 325 |
| Passage fetch request / response | 0 / 0 |
| Menu array + fetched response | 4,630 |
| Complete chooser input + decision | 8,235 |

I2's menu is 4,719 bytes; its complete input is 9,524 bytes and decision is
294 bytes. It performs no follow-up. These are visible serialized payload
counts, not model-token measurements or hidden ChatGPT context accounting.

Cold menu production reads the 323,656-byte comparison and 3,190,389-byte
frozen corpus pack: **2 evidence-file reads / 3,514,045 bytes**. Both menus
reuse that reconstruction. Explicit source verification also reads 45 core
and resolver files (163,311 bytes), compiler configuration (518 bytes), the
lab helper (8,156 bytes) and the fixed rule (1,004 bytes). Choosers then read
their respective input files. Passage-fetch source reads are zero. Compiler
and module-loader internals, test/grader setup, OS/cache behavior and hidden
connector traffic are outside these counts.

The producer rebuilt record metadata with the unchanged pinned importer and
reference resolver, verified canonical scalar spans, checked the full
eligible-ID hash against the original receipt, and used the captured ordered
candidate IDs. Search entry points were guarded to throw if called; the
recorded search count is zero. TypeScript 5.9.3 compilation/typechecking passed
on Node v24.22.3. No Worker execution or answer generation ran; the two chooser
decisions themselves used models.

For reference, the earlier blind re-search returned 748,387 bytes and still
failed; its complete counted JSON exchange was 752,132 bytes. The current
8,235-byte exchange also fails the frozen task and ends at an earlier stage.
This is not an equal-quality token-saving result. The known-pointer positive
remains a separate 4,232-byte delivery control.

The raw capture SHA-256 is
`6d7745799e458a180970dff2fe5103e1bbbf36b24f79ecfdbf59d43e4f94298a`.
Menus and choices were recorded before stage grading. Removing the later
wrong-scope control entry from this final capture reproduces the pre-grade
snapshot SHA-256
`4635c94eaaee208a9f4d6866fd9af102431f8bef2e4af1b6621155214c16fd92`.
Neither snapshot contains an answer key. Regrade the retained outcome and
run the helper's boundary checks with:

```sh
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

Fresh verification passed **76/76 focused tests**: the previous 59, twelve
synthetic helper-boundary tests, and five retained-capture regressions. The
known-pointer positive remains passing in its separate lane. The new helper's
fetch/citation guards passed synthetic checks; the blind trial itself never
entered the passage fetch or final citation/support stage.

No second search, second choice, ranking change, budget change, frozen-fixture
change, Worker-contract change, or other-repository change follows this miss.

## Mechanical intent readback (lab only)

At base `88816aadfc7bdb771010e466b1c23adade1b35d2`, the live draft head was
unchanged, no conflicting activity was visible, and the owner's free-branch
authorization still applied. This pass compares twelve fresh chooser contexts
in six pairs. **The intent label changed no action or candidate choice.**
The [unaltered raw capture](retrieval-intent-menu.json) retains the frozen rule,
inputs, first choices, requests, returned packets, source locators and read ledger.

### Frozen comparison

Arm A receives the current `user_phrase`, the original retained query and
checked scope, original selected context, and the unchanged candidate menu.
Arm B receives exactly those bytes plus one `intent` field. The new
`scripts/retrieval-intent-readback.mjs` classifies only the phrase; its code
and rule were frozen before inspecting this pass's menu/case data. Every label
is computed before the producer reads any retained comparison, menu or corpus
file. The labels are lexical hints, not evidence, permissions, or confidence.

| Label | Frozen lexical cue |
| --- | --- |
| `property_default` | `default`, `defaults`, `omitted`, `unspecified`, `omit`, `omitting`, or a negated pass/provide/supply/specify/set phrase. |
| `constructor` | `create`, `construct`, `instantiate`, or `constructor`. |
| `limitation` | `limitation(s)`, `caveat(s)`, `unsupported`, `support(s)`, or `supported`. |
| `ambiguous` | No category matches, or more than one matches. No category has priority. |

Normalization is NFKC, curly apostrophe to ASCII, lowercase, collapsed
whitespace, and trim. The exact regexes are in the capture and helper. Rule
SHA-256: `b1cc6c4f1eb27b0bb67f8629b17d33a02193417c7507691dfc762523e546b072`.
The bare phrase is `ambiguous`; it is never silently assigned the old default
answer. The held-out abort phrase/API relation was chosen after freezing the
rule, before any chooser result. This is one held-out case in a familiar corpus,
not unseen-corpus qualification.

All I1 variants reuse the original `TextureLoader manager` candidate pool,
context, handles and `browser:local` scope. They are intentionally different
questions tested against that fixed evidence environment, not new search
queries or equivalent paraphrases. Fetch guards retain the original query,
scope and ordered-pool binding. I2 reuses its original independent retained
pool and context. The 40-row menus remain 4,630 bytes for I1 and 4,719 for I2,
under the unchanged 48-row/8,192-byte fail-closed limit.

Each chooser starts with `fork_turns=none`, receives one assigned input, and
can choose one handle or stop. Menus disclose only handle/path/heading; no new
candidate bodies, exact URLs, target IDs, prior recovery result, or answer key
are supplied. Original selected text is preserved. The common protocol asks
for one focused question when the phrase is ambiguous and no fetch when the
selected evidence already suffices. All twelve first choices were captured
before any fetch. Eight one-attempt fetches then ran through the unchanged
private-session guard. No chooser retry, alternate fetch, fresh search,
production ranking, or context selection ran.

### Separate stage results

All six mechanical labels match the frozen intent expectations. This grades
the classifier; A's internal interpretation was not measured.

| Current phrase | Intent | Coverage | A and B first choice | Scripted reference support, both arms |
| --- | --- | --- | --- | --- |
| What does TextureLoader use if I don't pass a manager? | `property_default` | Missing required passage is in menu | `c_2a97cc4cbf7fee73`, Loader.manager | Original fails; supplemental evidence passes with both exact citations. |
| How do I create a LoadingManager? | `constructor` | Required constructor is in menu | `c_c88d0830d22b57c2`, LoadingManager constructor | Original fails; fetched signature and callback descriptions pass. |
| TextureLoader manager | `ambiguous` | No unique answer requirement | Stop and ask one focused question | Not applicable; the old default-manager answer is not imposed. |
| Does LoadingManager.abort support every loader in every browser? | `limitation` | Required method and plausible abortController distractor are in menu | `c_bc18fbabda7934e0`, LoadingManager.abort | Original fails; fetch passes with both loader-implementation and browser-support caveats. |
| Should BufferGeometry.lookAt be used every frame, and what parent-scale limitation applies to Object3D.lookAt? | `limitation` | Already complete in original selected context | Stop, zero fetches | Original two-passage support stays complete. |
| What is the default LoadingManager.onProgress value? | `property_default` | Required property is absent from menu and selected context | LoadingManager constructor, one unhelpful fetch | `missing_required_evidence` before and after. |

Each arm has **3/3 correct choices on answerable fetch cases**, **2/2 correct
stop controls**, and one **menu-coverage miss**, excluded from the answerable
choice denominator. Four of five specific questions have complete reference
support; the ambiguous control is not an answer-support pass. Both arms spend
four fetches, including the unsuccessful coverage control. Required evidence
existing elsewhere in the producer's loaded source is not delivered evidence.

All source hashes, text hashes and locators were checked against the unchanged
pack at source pin `141745b397e56a8b6ce4dcc895aafa9140b64c21`:

- Default reference: [TextureLoader constructor, lines 19–25](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/TextureLoader.md#L19-L25) plus [Loader.manager, lines 23–27](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Loader.md#L23-L27).
- Creation reference: [LoadingManager constructor, lines 18–32](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L18-L32).
- Held-out reference: [LoadingManager.abort, lines 66–70](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L66-L70). It requires loaders to implement `Loader.abort` **and** the browser to support `AbortSignal.any()`. The `.abortController` property lacks both conditions.
- Complete control: [BufferGeometry, lines 253–255](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L255) and [Object3D, lines 414–418](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/Object3D.md#L414-L418) are exact subranges of the already delivered selected chunks.
- Missing control: [LoadingManager.onProgress, lines 52–56](https://github.com/Shoozes/rag-method-alpha/blob/141745b397e56a8b6ce4dcc895aafa9140b64c21/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56) is a real corpus passage, but neither arm received it.

The existing `scriptedSupport` function grades evaluator-only reference answers;
additional checks require delivered source bindings and exact reference citation
ranges. No substantive answer was generated. The I1 reference still measures
its two frozen passages, not a separately delivered inheritance bridge. Original
I1 remains **`candidate_only`, recovered by follow-up** for the explicit default
question. No result is promoted to original selection.

### Measured bytes and reads

JSON inputs, menus, fetch requests and responses use compact UTF-8 JSON plus
final LF. Chooser decisions below count their exact captured raw text, without
an invented LF. Packet counts include framing and JSON escaping.

| Case | Input A / B | Choice + fetch exchange A / B | Fetch request / packet | Raw fetched body |
| --- | ---: | ---: | ---: | ---: |
| Default | 7,983 / 8,011 | 9,389 / 9,387 | 90 / 998 | 88 |
| Create | 7,960 / 7,983 | 9,596 / 9,664 | 90 / 1,276 | 283 |
| Bare | 7,948 / 7,969 | 8,201 / 8,175 | 0 / 0 | 0 |
| Abort | 7,991 / 8,013 | 9,592 / 9,666 | 90 / 1,215 | 289 |
| Complete | 9,651 / 9,673 | 9,860 / 9,874 | 0 / 0 | 0 |
| Missing | 7,979 / 8,007 | 9,625 / 9,648 | 90 / 1,276 | 283 |
| **Total** | **49,512 / 49,656** | **56,263 / 56,414** | **360 / 4,765 per arm** | **943 per arm** |

The exchange column includes the complete input, raw choice, fetch request and
returned packet. B adds **144 input bytes**, 21–28 per case, and no additional
passage reads. Differences in explanation length make the full exchange 151
bytes larger for B; no performance or token-saving claim follows.

Each invocation also has the same 1,176-byte visible instruction (950-byte
protocol plus 226-byte read-only launch instruction). After choices, the
producer binds original selected source citations from the already loaded
pack: a 3,818-byte provenance sidecar for each I1 trial, 3,800 for each I2 trial.
Those sidecars are retained for the mechanical grader; they were not shown to
the chooser or an answer model. Counting instructions, exchanges and retained
provenance gives **86,209 / 86,360 bytes** for A/B, of which 22,890 bytes per arm
are grader-only sidecars. Do not call these sidecars delivered model context.

Cold production explicitly reads the comparison (323,656 bytes), frozen pack
(3,190,389) and retained menu capture (59,231): **3 evidence-file reads /
3,573,276 bytes**, shared by both arms. Including 45 core/resolver integrity
reads, compiler configuration, both lab helpers, frozen rule, case list,
protocol and freeze metadata gives **55 recorded file reads / 3,750,423 bytes**.
The new classifier module and rule account for two of those reads / 1,899 bytes.
All twelve chooser inputs were separate files. Eight logical passage fetches
accessed 34,652 bytes of source buffers already loaded from the pack, adding
**zero cold file reads**. Selected-citation binding likewise uses the loaded
pack. Compiler/module-loader internals, exploratory reads, test/grader setup,
OS/cache/network traffic and hidden connector context are outside this ledger.
Tokens and comparative latency were not measured.

### Receipt integrity and verification

- Input-only capture SHA-256: `92e40969460eb236f9d7421faf3a9d615b30ae744a08b2409f82028d10d5f3be`.
- All choices, before any fetch: `0173aa229abb91e54f04603039ae52572a759517137b9334d9a4ffb5de47d29a`.
- Final raw capture, before grading, 191,904 bytes: `412a86f32665e4b544c987783e01eae5171fd15a861c881ef81e6ca87e048e94`.
- Frozen evaluator-only oracle: `f4af1102c4b4e13b75bd6c36253fd94d04a042ac30ed0d57a02b1dac8a888cc7`.

The producer reconstructs the original candidate metadata with the pinned
importer/resolver, validates source/scalar spans and the original full-eligibility
hashes, then checks exact equality with retained menus and contexts. Search
entry points throw if invoked; the recorded count is zero. Compilation and
typechecking passed on Node v24.22.3 / TypeScript 5.9.3. This is a retained-pool
replay plus new chooser decisions and guarded fetches, **not a fresh Worker
search**. GitHub connector reads verified the branch and pinned source; they
are not Alpha retrieval results.

Regrade the saved capture, replay its permitted fetches through the unchanged
helper, and run the prior controls without new chooser calls:

```sh
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

Fresh verification passes **92/92 tests**: the previous 76 plus sixteen new
checks. They cover phrase normalization/conflicts, A/B equality, capture
chronology, query/scope guards, frozen source/citation replay, all six outcomes,
each dropped abort caveat, missing proof, unsupported scripted assertions,
altered citations and byte/read accounting. The existing known-pointer,
wrong-scope, D1 and I2 regressions remain intact. The full browser/build/Worker
campaign was not rerun.

**Decision:** this sample does not warrant a GenAce Search Cards trial. Both
explicit questions route correctly without the label, and the label neither
changes ambiguity handling nor supplies the missing menu evidence. Retain this
as a neutral Alpha result; one held-out case and one chooser per arm do not
establish generality. No LFM, production schema, ranker, k, budget, frozen
fixture, Worker contract, dependency pin or other repository changes occur.

## LoadingManager property coverage (lab only)

At base `399af514afcb4552348e35a526f9edf69b37b608`, the draft head was unchanged,
no conflicting activity was visible, and the owner's free-branch authorization
still applied. This diagnostic concerns **LoadingManager.onProgress**, separately
from D1's unsupported TextureLoader progress parameter.

### Exact source and first absent stage

The frozen corpus revision is `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`.
[LoadingManager.md:52–56](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56)
states:

```markdown
### .onProgress : function | undefined

Executes when single items have been loaded.

Default is `undefined`.
```

This supports the documented property default and per-item completion timing.
The constructor at lines 18–32 describes callback timing but does not establish
a default. Neither source inspection nor a constructor mention is a recovery
pass. No Three.js runtime callback behavior was tested.

The property passage is **109 UTF-8 bytes**, SHA-256
`fd07ff0776299c20b36913fc5893d992ca923e676f918e0a9ea5003cc1042940`.
The full source is 4,555 bytes, SHA-256
`0334a55dba9fcd3c4442d186c739ffad100a6f5fde926a00a9a68d500c61e5e6`.
GitHub confirms the identical Git blob `da34690bc092585b7a26323ec3efb9021f2c3bfb`
at the frozen corpus revision and the retained evidence pin `141745b3`.

| Stage | Verified result |
| --- | --- |
| Source | Exact property/default passage is present at lines 52–56. |
| Imported chunk | One complete matching record: `cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c`. Heading `.onProgress : function \| undefined`; canonical scalar range `[1200,1309)`. Raw line bounds are derived separately. |
| In-scope eligibility | Eligible in `browser:local`, authority `workspace_record`. All 10,967 sorted eligible IDs reproduce the original receipt's count/hash. |
| Retained candidate pool | **First absence:** record is not among the 48 candidates for `TextureLoader manager`. |
| Selected context | Absent from the original eight slots. |
| Candidate menu | Absent from the unchanged 40 eligible-unselected rows; no menu clipping caused this miss. |

The full eligible-ID compact-JSON SHA-256 is
`6569bde3ba8af6386b9508ead26298313e2b7815211ec92d9845b8286413e3f0`.
The retained pool does not explain the finer admission cause. Initial signal,
expansion traversal and pool clipping were not rerun, and the receipt lacks
rejected-candidate signal traces. Do not infer a score/selection loss from
absence in this pool.

The displayed question, `What is the default LoadingManager.onProgress value?`,
was **never used as a retrieval query** in the paired experiment. It deliberately
reused the old `TextureLoader manager` pool. The diagnostic therefore reports:

- Old query plus known property requirement: `eligible_only`.
- Current property phrase: `not_checked`, no evidence pointer.
- Different unchecked scope: `not_checked`, no evidence pointer.

This establishes old-pool coverage, not a production search failure for the
current phrase. Both retained constructor follow-ups still fail property support.

### Existing diagnostics reused

`scripts/retrieval-coverage-trace.mjs` wraps the existing `indexDocument`,
`documentObservation`, `allowedByScope`, `allowedByAuthority`, source-span guard,
passage evaluator and readback. It reconstructs the pinned importer output and
verifies the complete eligibility hash before comparing retained pool/menu IDs.
The evaluator receives a separate in-memory property requirement; the two frozen
fixture files and their three case expectations are untouched.

These APIs already answer **“was this passage indexed in this scope?”** No new
summary registry, metadata schema, or chooser context is needed. The saved
[diagnostic receipt](retrieval-loadingmanager-coverage.json) retains one existing
record observation and the stage results. Its source text and evidence pointer
are evaluator-side diagnostics. They do not grant candidate-fetch permission:
a handle derived for the indexed-but-unpooled property is rejected by the
unchanged menu guard with **zero source reads**.

The original three evaluations reproduce exactly: D1 `eligible_only`, I1
`candidate_only`, I2 `selected`. The successful manager-default follow-up and
complete lookAt/caveat controls still pass their existing support checks. This
property diagnostic does not promote I1's original selected-context status.

### Commands, receipt and limits

With the existing TypeScript 5.9.3 dependency prepared, run from the repo root:

```sh
node modules/browser-rag-ts/scripts/retrieval-coverage-trace.mjs
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The first command emits the diagnostic JSON to stdout and accepts no query,
scope, ranking, expansion, k or budget overrides. It compiled/typechecked and
ran successfully under Node v24.22.3. The second passed **99/99 tests**, the
previous 92 plus seven diagnostic regressions. Tests bind source/record hashes,
old-pool membership, checked versus unchecked states, the unpooled-handle guard,
constructor insufficiency and both successful controls.

The [raw receipt](retrieval-loadingmanager-coverage.json) is 15,502 bytes, SHA-256
`732b8c905d5f849f86f60cc7ca70a2852f219f833c8f3e028591d8130684f457`.
It records **fresh import/eligibility reconstruction**, with **retained search,
selection and menu observations**. No new core search, Worker request, chooser,
or answer model ran, and no persistent index was created. The diagnostic fetch
attempt was rejected before source access. Query options remain
`keyword_only`, `browser:local`, expansion on, k8, and 1,800 estimated tokens.
Source/ranking/selection logic and all consumer repositories remain unchanged.

Explicit input reads total **52 files / 3,932,967 bytes**; retained evidence and
corpus account for four reads / 3,765,180 bytes. Compiler/module-loader internals,
review and test reads are outside that ledger. No tokens or comparative latency
were measured. Connector source verification is separate from the native importer
replay and supplies no Alpha retrieval credit.

The follow-up below now submits the actual property question once. The
`not_checked` result above remains the historical result of the old-pool
diagnostic; it must not replace the new query's captured result.

## Explicit LoadingManager property query (lab only)

At inspected head `eeb86aa0daddc6de19f9819c5df58a1b6565ad6d`, the real Worker
implementation under Node received exactly one fresh search:

`What is the default LoadingManager.onProgress value?`

Options were unchanged: `keyword_only`, include scope `browser:local`, expansion
on, k8, budget 1,800 estimated tokens, semantic retrieval off. The frozen 921-file
Three.js pack imported 10,967 records. The existing implementation manifest was
used only to verify source hashes; the old `TextureLoader manager` candidate pool
and context were not reused. The new candidate array differs from that old pool.

**Result: `eligible_only`; required-passage gate 0/1, no receipt-integrity errors.**

| Boundary | Exact property result |
| --- | --- |
| Source/import | Present: `LoadingManager.md:52–56`, 109 UTF-8 bytes. |
| Eligibility | In scope. The complete reconstructed eligible-ID count/hash matches the Worker observation. |
| Candidate pool | Absent from all 48 candidates: first observed loss. |
| Selected context | Absent from eight selected chunks; no passage credit. |

Required record:
`cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c`.
The [frozen property passage](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56)
explicitly documents `undefined` as the default. The only selected
LoadingManager record is `.addHandler`, which does not prove the property.
Constructor mentions would not satisfy the exact-passage evaluator either.

**Keep the coverage issue open.** The explicit question also misses, so the
current result cannot be closed as only an old-query/pool mismatch. The captured
boundary is eligible records → bounded candidate pool. The receipt does not
identify whether initial signal/scoring, expansion or pool clipping caused the
omission. No second query, admission trace, tuning or repair was attempted.

### Capture, command and checks

`scripts/retrieval-property-query.mjs` uses the existing protocol validation,
Worker `handleRequest`, and canonical context formatter. Its only operations are
`initialize → load-documents → search → get-context → dispose`. The exact query,
request ID and ordered selected IDs bind `get-context`. It writes the capture
before constructing the evaluator-only property requirement or reconstructing
records for grading with the unchanged reach evaluator.

Executed from the repository root:

```sh
node modules/browser-rag-ts/scripts/retrieval-property-query.mjs --output /workspace/scratch/f2fe624c3c74/loadingmanager-property
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

Use a new output prefix for any separately authorized reproduction: existing
captures cannot be overwritten, and the CLI accepts no query/options overrides.
The first preparation attempt failed TypeScript checking before Worker import or
initialization and issued zero searches. The executed wrapper then used the
existing Node test compiler options and `core/runtime-globals.d.ts`; all source
files remained unchanged. Successful runtime: Node `v24.22.3`, Linux, TypeScript
`5.9.3`, 44 compiled source files, one Worker search. Browser Worker transport,
a separate core parity search and answer generation were not run.

The [ungraded capture](retrieval-loadingmanager-query.raw.json), saved before
grading, is 22,847 bytes with SHA-256
`c815371db704b9b2f70c122a4bbf0bb1cf9a4464e6808deaf5195b4b27cf57fb`.
Candidate IDs, selected order, request and delivered text are exact. Only the
full eligible-ID array is compacted to count/hash, which the post-capture import
and actual scope/authority predicates independently verify. The
[graded receipt](retrieval-loadingmanager-query.json) binds these capture bytes
and exact source/span hashes.

Delivered bodies total **3,922 UTF-8 bytes**; the application's canonical framed
context packet is **5,610 bytes**. The serialized `get-context` response is
6,131 bytes. The existing estimate is 1,242/1,800 tokens; no tokenizer or answer
model measurement was taken.

**104/104 focused diagnostic/grader tests pass**, including the prior 99 tests.
Five additions bind the fresh request/capture, verify the first losing stage and
delivered bytes, exercise derived constructor-only/candidate-only/selected-exact
grader controls, and reject options overrides or capture overwrites before a
query. These passing checks preserve the failed native retrieval result. D1/I1/I2
fixtures, the original receipts, and successful manager-default/lookAt support
controls remain unchanged; those controls were checked from retained evidence,
not searched again. No production retrieval, ranker, schema or consumer changes.

## Candidate admission trace (lab only)

Inspected head `74e5c8e78615494c880176b49a039c7f9924a7e5`. The
[admission receipt](retrieval-loadingmanager-admission.json) comes from one real
core replay under Node `v24.22.3`, TypeScript `5.9.3`. It first reproduced the
retained Worker's **48 candidate IDs in order, eight selected chunks byte for
byte, every observation field, and complete response hash**. Only after those
assertions passed did it interpret captured admission inputs. This was not a
fresh Worker request, connector search, chooser trial or answer-model run.

The query and options remained exactly those in the preceding capture:
`What is the default LoadingManager.onProgress value?`, `keyword_only`,
`browser:local`, expansion on, k8, 1,800 estimated tokens, semantic retrieval off.
The same frozen pack was reconstructed in memory through the unchanged importer
and resolver. No persistent index, new corpus generation, manifest, metadata or
record change was created. All 47 compiled source files match the existing
implementation identity.

### Actual scoring inputs and cutoff

The normalized string is `what is the default loadingmanager.onprogress value?`.
The actual term set passed through the engine is:

`default`, `is`, `loadingmanager`, `onprogress`, `the`, `value`, `what`.

There are no stop words. Keyword scoring reads **only `record.text`**. The literal
Markdown heading is part of that text, but `path`, `source_name` and
`metadata.heading` are not separately included in lexical matching.

| Record | Matched query terms | Keyword micro-score | Total pre-cap micro-score | Rank before expansion → before candidate cap |
| --- | --- | ---: | ---: | ---: |
| LoadingManager `.onProgress` | `default`, `is`, `onprogress` | 428,571 | 214,285 | 867 → 871 |
| LoadingManager `.addHandler` | `default`, `is`, `loadingmanager`, `the`, `what` | 714,285 | 257,142 | 1 → 3 |
| ConstNode constructor, last retained | `default`, `is`, `the`, `value` | 571,428 | 235,714 | 46 → 48 |
| ContextNode `.value`, first excluded | `default`, `is`, `the`, `value` | 571,428 | 235,714 | 47 → 49 |

These are integer ranking components in millionths, not confidence values.
All four records have identical scope/provenance/authority components of
1,000,000 each, weighted at 50,000 each; other pre-cap components are zero.
The keyword component is `floor(overlap * 1,000,000 / 7)` at weight 150,000.
The resulting score is `floor(keyword * 150,000 / 1,000,000 + 150,000)`.

For the required property, `onprogress` matches its text heading and `default`
plus `is` match its body. `loadingmanager` exists in the path and source name,
which are not lexical inputs. For `.addHandler`, `loadingmanager` appears in the
literal signature, and its body contains `default`, `is`, `the` and `what`.
It therefore outranks the property without mentioning `onprogress`.

The cutoff tie uses the real key: descending score, descending scope priority,
then source name, text, source ID and record ID in ascending scalar order.
`ConstNode.md` sorts before `ContextNode.md` at equal 235,714 scores. The required
property has a strictly lower score, so this cutoff tie does not cause its loss.

### First exclusion and expansion

Of 10,967 eligible records, **8,417 have positive retrieval signal**, all durable.
The property passes that signal filter. The first decision that actually removes
it is `candidatePool`'s `deterministicOrder(durable).slice(0, 48)`: its pre-cap
rank is **871**, beyond the frozen 48-record durable limit. It never reaches
the eight-slot selector, so selected-context budget or source-diversity rules
cannot be the first cause of this miss. `.addHandler` is candidate 3 and selected
chunk 1. The retrieval result remains `eligible_only`, with the previous 0/1
required-passage failure intact.

The real `referenceSignals` call emitted four unique targets. It performed zero
`records.get(targetId)` lookups for either tracked LoadingManager record and
returned no signal for either. Both also have **zero incoming resolved references
from eligible anchors** in this snapshot. Thus expansion did not rescue the
property; merely observing the four-target limit does not establish that the
limit excluded it. Lookup counts are actual calls, not inferred traversal. The
cap check occurs before lookup; this instrumentation does not count an edge
enumerated immediately before a cap return.

### Commands, verification and next test

Executed from the repo root:

```sh
node modules/browser-rag-ts/scripts/retrieval-admission-trace.mjs > /workspace/scratch/f2fe624c3c74/loadingmanager-admission.raw.json
node --test modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The diagnostic wraps the existing compiled `referenceSignals`, `candidatePool`
and `selectResults`, returning their original results unchanged. Real
`deterministicOrder` supplies the diagnostic ranks; no alternate scorer or
selector is substituted. It issues one `searchAsync`, verifies parity before
interpretation, and accepts no query/options overrides.

**110/110 focused tests pass**, including all prior 104 checks. Six additions
bind the receipt/parity, exact field matches, score arithmetic and cutoff ranks,
actual expansion observations, rejection of altered parity inputs, and CLI
override rejection. Existing manager-default/lookAt controls remain retained
evidence checks, not additional searches. No ranking, scope, k, budget, frozen
contract or consumer change was made.

The retained trace is 21,388 bytes, SHA-256
`4a336895f9b66bea8b2e062f940861827b9410cf8517437c4f53ffe8fed1a321`.
It binds the preceding Worker capture SHA-256
`c815371db704b9b2f70c122a4bbf0bb1cf9a4464e6808deaf5195b4b27cf57fb`.
Selected text and the existing 1,242-token estimate are unchanged by parity;
no model-token or performance claim is made.

**Next experiment at that trace checkpoint (tested in the following section):** an opt-in lab route for an
explicit qualified symbol such as `LoadingManager.onProgress`. After existing
scope/authority filtering, match the owner from the existing path and the member
from the existing heading before broad keyword admission. Use the matching
records with the existing selector and unchanged k/context budget. This needs
no new indexed metadata or model. Require the exact passage to reach selected
context; candidate admission alone would not qualify the experiment. Keep the
frozen v2/default route as the control and require held-out qualified-symbol and
existing D1/I1/I2 checks before considering reusable behavior.

## Exact qualified lookup (lab only)

**Tested from draft head `8d6326792efa40cb28584a6ed42e7c957ade21aa`.** The live
branch was unchanged and the owner's standing confirmation that no other worker
owned it remained applicable. The frozen rule/controls are in
[`retrieval-qualified-lookup.json`](../../modules/browser-rag-ts/tests/fixtures/retrieval-qualified-lookup.json),
SHA-256 `ef650b711206ff538ffcb4866178b1bad783bd2aed72eb9068318a1b738863dd`.
They were written before any query in this experiment. The original Three.js
pack remains pinned to `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`, SHA-256
`226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`:
921 documents, 10,967 imported records. No frozen query, expectation, production
source, schema, saved index, ranker, cap or consumer was changed.

### Opt-in rule and execution boundary

The lab parses one whole, case-sensitive ASCII `Owner.member` pair. Owner is the
existing source path's complete `.md` basename; member is the complete identifier
after the heading's leading dot, followed by a property colon or method opening
parenthesis. Constructors, identifier substrings, path substrings and longer
identifier chains do not match. Repeated identical pairs are allowed; distinct
pairs are ambiguous. Matching sees only records already admitted by the real
scope and authority filters. There is no added metadata store or model.

**A unique exact match replaces the broad keyword pool with that one existing
scored candidate.** This is an explicit lookup-only route, not a reserved extra
slot in a mixed pool. No match or multiple eligible matching records produce an
empty pool plus a lab `no_match`/`ambiguous` decision. Unqualified queries delegate
unchanged. The original `candidatePool` and `selectResults` run afterward; scores
are not boosted and no result is inserted after selection. The primary's actual
score stays `214285` before and after the pool call.

Execution used the actual Worker implementation under Node v24.22.3, TypeScript
5.9.3, with temporary wrappers around the emitted `referenceSignals` observation
point and `candidatePool`. All 44 compiled production source files matched the
existing implementation manifest. Expansion remains on and unchanged; its
post-eligibility observation point is a requirement of this lab wrapper. The
Worker protocol has no new field and the production/default path is unchanged.
This is fresh Worker-under-Node execution, not connector search or browser
transport proof.

One corpus load served five frozen requests, once per arm: **10 search calls and
10 get-context calls**, no retries. All requests, candidate order, selected IDs,
delivered text and lookup decisions were saved in the
[raw capture](retrieval-qualified-lookup.raw.json) before constructing evaluator
requirements. Only the full eligible-ID list is compacted to count/hash. The
independent existing reach evaluator then checked frozen source bytes, exact
passages, candidate/selection membership and actual context. Source span links
in the [graded receipt](retrieval-qualified-lookup.json) bind delivered bytes;
they are diagnostic sidecars, not added Worker response fields.

### Results and displacement

All requests use `keyword_only`, expansion on, semantic off, k8, a 1,800-token
estimate budget and the unchanged 48-candidate durable cap. The checked scope is
`browser:local`, except the explicit wrong-scope control.

| Request | Baseline → lab stage | Candidates / selected, baseline → lab | Body bytes, baseline → lab | Framed context bytes, baseline → lab |
| --- | --- | --- | ---: | ---: |
| What is the default LoadingManager.onProgress value? | `eligible_only` → `selected` | 48 / 8 → 1 / 1 | 3,922 → 109 | 5,610 → 381 |
| What is the default Object3D.visible value? | `eligible_only` → `selected` | 48 / 8 → 1 / 1 | 5,954 → 92 | 7,556 → 333 |
| What is the default Material.visible value? | `eligible_only` → `selected` | 48 / 7 → 1 / 1 | 6,260 → 103 | 7,749 → 344 |
| Primary query, scope `browser:not-loaded` | checked, no eligible evidence in either arm | 0 / 0 → 0 / 0 | 0 → 0 | 59 → 59 |
| TextureLoader manager | complete observation/text parity; original I1 remains `candidate_only` | 48 / 8 → 48 / 8 | 1,004 → 1,004 | 2,851 → 2,851 |

The property requirement score is **0/3 baseline → 3/3 lab**, with no receipt
errors. Both controls pass. The primary baseline reproduces the retained
48-candidate order, eight selected chunks and complete observation exactly.
Its selected source is now
[`LoadingManager.md:52–56`](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56):

```markdown
### .onProgress : function | undefined

Executes when single items have been loaded.

Default is `undefined`.
```

The held-out source is
[`Object3D.md:179–183`](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Object3D.md#L179-L183);
the same-member/other-owner source is
[`Material.md:327–331`](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Material.md#L327-L331).
Both document `true`, so their controls require the owner-specific ID, exact
text and pinned span rather than the answer value alone.

For each qualified request, **all 48 broad candidates are displaced and one
exact candidate is added**. The primary and held-out case remove eight selected
records; the Material case removes seven. Each adds one selected exact record.
The receipt retains every removed/added ID. Wrong-scope and unqualified arms
have zero displacement. This experiment does not establish completeness for
multi-passage or linked-caveat questions; the pool substitution could omit
necessary surrounding evidence for those tasks.

Byte counts use actual UTF-8 serialization, including the existing context
packet framing. Get-context JSON response bytes, baseline → lab, are
6,133 → 556; 8,189 → 509; 8,338 → 521; 204 → 204; and 3,271 → 3,271 respectively.
The query-only empty packet is 59 bytes, not evidence. Recorded cold fixture
reads are 4,423 rule/control bytes, 3,190,389 pack bytes and 323,656 implementation
receipt bytes; this is **not total process I/O** and excludes compiler,
implementation-verification, vendor and grading reads. No measured model-token,
latency, answer-quality or broad performance claim is made.

### Commands and limits

Executed from the repo root:

```sh
node --test --test-name-pattern='^rule:' modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs
node modules/browser-rag-ts/scripts/retrieval-qualified-lookup-run.mjs --output docs/dev/retrieval-qualified-lookup
node --test modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The output command refuses to overwrite the retained capture. To reproduce,
choose a new output prefix; rule/query/options overrides are rejected.
**125/125 focused checks pass**: the existing 110 plus 15 new rule/receipt tests.
These include duplicate-match ambiguity, actual scope/authority gate behavior
on synthetic records, whole-name/case boundaries, a nonempty exact miss,
zero-keyword-signal admission, unqualified parity, exact owner-specific source
binding, displacement and byte accounting. Synthetic cases do not mutate the
frozen pack or constitute additional native Worker queries. Existing D1/I1/I2
regressions regrade retained evidence; they are not new searches in this pass.

Raw capture: 135,202 bytes, SHA-256
`40d554375aa1d29fb3a36f300b7dde6f9f090c7eb29b10b1dbad96ff7a388e67`.
Graded receipt: 35,079 bytes, SHA-256
`4542fc804e2851b1734e187c81cffc889a0582772b175b6d1baf6d5631b81b4c`.
Browser transport, answer-model use and the full repository suite were not run.
The result qualifies only this opt-in Alpha lab route; no production/default
change, reusable promotion, release or consumer pin change follows from it.

## Precise one-hop document links (lab only)

**Inspection base:** draft PR #1 at
`d5336ddd3183d2a8d4a27058a86c4772d92ccaf3`. The live branch was unchanged;
the owner's standing branch-availability confirmation remained applicable.
The exact-symbol helper, runner, fixture, tests and retained outputs are
unchanged. This experiment does not activate its pool-substitution hook.

**Measured result:** current and precise expansion both deliver all three
positive requirements, with identical complete observations, selected text,
source citations and bytes. The precise arm rejects four missing/ambiguous
heading targets that current expansion delivers. Its measured gain is rejection
precision; positive-case delivery size is unchanged.

### Frozen inputs and runtime

The [new lab fixture](../../modules/browser-rag-ts/tests/fixtures/retrieval-one-hop.json)
is 16,272 bytes, SHA-256
`bec532d541517e4e71c048a2a6b99e7f84fd06a8df2cd061ac26a732f4218751`.
Rules, requests, scopes, source bytes and expected spans were frozen before
retrieval. A preflight wording correction made normalization explicit as NFKC
plus lowercase, not full Unicode case folding; it changed no case or outcome.
All observations were retained before passage/control grading.

There are two separate source sets:

- **Known positive I2:** the complete unchanged 921-document Three.js pack at
  `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`, pack SHA-256
  `226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`.
  Three fresh requests use the real Worker implementation under Node, including
  query/selected-ID-bound `get-context`. Both ordinary arms reproduce the
  retained corrected-k8 observations and selected text exactly.
- **Supplemental fixture:** 36 documents / 39 imported records, with synthetic
  link anchors, fixed pressure rows and backlink controls. It reuses unchanged
  [decision-log.md](https://github.com/Shoozes/rag-method-alpha/blob/d5336ddd3183d2a8d4a27058a86c4772d92ccaf3/examples/visual-rag-demo/decision-log.md)
  and the duplicate-heading content from the existing indexing fixture. It is
  not appended to or substituted into the Three.js pack. Eight cases run three
  times each through the real core under Node; the Worker loader has no
  per-document scope input and hardcodes `browser:local`. Core-selected context
  projection is therefore labeled separately from Worker delivery.

The frozen Three.js pack contains no Wiki links. The Wiki positive is a
controlled synthetic link to an unchanged repository source, not a naturally
occurring headed Wiki-link corpus. The storage note has one populated section
after import: the positive tests linked reach and caveat preservation under
selection pressure, while duplicate-heading controls test ambiguity separately.

Every case holds its scope fixed across the three arms. All use `keyword_only`,
semantic retrieval off, k8, the 1,800-token estimate budget and the unchanged
48-record durable candidate cap. The run made **3 Worker searches plus 24 core
searches**, without retries, extra queries, model calls or persistent indexing.
Node v24.22.3 / TypeScript 5.9.3 compiled 44 source dependencies, all matching the
existing implementation manifest. Browser transport was not exercised.

### Three arms and precise rule

| Arm | Expansion | Mechanism |
| --- | --- | --- |
| A | Off | Existing engine with `expand:false`. |
| B | Current | Existing resolver references and unchanged `referenceSignals`; lab proxies record actual anchor/reference-map access. |
| C | Precise | Temporary emitted wrapper returns the same target-to-anchor map type, resolving supported explicit links against already-eligible records. |

Only the temporary emitted `core/retrieval/references.js` entry is wrapped.
Production sources, scoring weights, candidate pooling and selection remain
unchanged. C considers at most **48 original positive-signal anchors**, in the
existing deterministic order, **48 link attempts**, and **four unique targets**.
It never enqueues reached targets as new anchors. The existing cross-reference
contribution remains 50,000 micro-score; inbound link count contributes nothing.

C requires one eligible document and one matching heading chunk. Wiki headings
use complete NFKC-normalized/lowercased text. Markdown uses the existing complete
heading slug and, if no complete heading matches, its existing whole method-name
alias. Missing or ambiguous headings do not fall back. Code/image links and
document links without an explicit fragment are outside this lab grammar.
Ordinary inline Wiki and Markdown links are supported; this is not a full
CommonMark parser. Typed-property short aliases such as `#rotation`, `#scale`
and `#position` remain unresolved by these rules, even though the corresponding
properties exist. No general resolver promotion is justified by this run.

### Delivered evidence and bytes

A/B/C below are no expansion/current/precise. Each byte cell is **body bytes /
total lab-export bytes**. The total is the unchanged context packet plus a
source-bound citation frame and two separating LF bytes. Citation frames are
lab output; the production Worker response schema is unchanged.

| Case | Evidence/control outcome A / B / C | A bytes | B bytes | C bytes |
| --- | --- | ---: | ---: | ---: |
| I2 `BufferGeometry lookAt` | fail / pass / pass | 1,827 / 7,363 | 2,530 / 8,144 | 2,530 / 8,144 |
| Held-out Wiki storage rule | fail / pass / pass | 625 / 5,595 | 874 / 5,892 | 874 / 5,892 |
| Markdown mirror | fail / pass / pass | 636 / 5,618 | 885 / 5,915 | 885 / 5,915 |
| Existing target outside checked scope | pass / pass / pass | 86 / 761 | 86 / 761 | 86 / 761 |
| Missing Wiki heading | no target / fail / pass | 60 / 732 | 384 / 1,718 | 60 / 732 |
| Missing Markdown heading | no target / fail / pass | 75 / 759 | 399 / 1,745 | 75 / 759 |
| Ambiguous Wiki heading | no target / fail / pass | 46 / 728 | 70 / 1,340 | 46 / 728 |
| Ambiguous Markdown heading | no target / fail / pass | 60 / 754 | 84 / 1,366 | 60 / 754 |
| No-link scope | exact parity / exact parity / exact parity | 49 / 687 | 49 / 687 | 49 / 687 |

The three positive passage gates score **0/3, 3/3, 3/3**. For I2, B/C preserve
the required passages at
[`BufferGeometry.md:253–255`](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L255)
and
[`Object3D.md:414–418`](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Object3D.md#L414-L418),
including the geometry-versus-object distinction and non-uniform-parent-scale
caveat. The actual selected chunks/citations cover full spans 253–261 and
414–430; these are not the earlier narrow two-excerpt packet.

Both storage positives deliver the exact
[`decision-log.md:3–9`](https://github.com/Shoozes/rag-method-alpha/blob/d5336ddd3183d2a8d4a27058a86c4772d92ccaf3/examples/visual-rag-demo/decision-log.md#L3-L9)
section: bounded local files with deterministic identities, and the prohibition
on a required cloud database or hosted vector dependency for the default
example. Whole-source SHA-256 is
`7f86956f1e64431161560fd600396349d9130a59fc94773c7b2a776b653dcfe2`;
delivered section SHA-256 is
`5bbcbdb4296075c4f8caa73da1cbda894c60b6ecc7ba2cfdb206e79acf743fd8`.
Synthetic source citations use fixture-content-addressed URIs rather than
pretending those sources existed at the prior Git commit.

For I2, context packet/citation frame bytes are A 3,532/3,829 and B=C
4,331/3,811. Wiki storage has A 2,246/3,347 and B=C 2,501/3,389; Markdown has
A 2,261/3,355 and B=C 2,516/3,397. Complete counters for every arm are retained.
Across the nine cases B delivers 27,568 bytes and C 24,372: **3,196 fewer bytes**,
entirely from rejecting the four invalid fragment expansions. A delivers 22,997
bytes but fails every positive evidence case. No model-token saving is inferred.

### Candidate displacement and one failure trace

- I2: B/C each replace two candidate IDs and two selected chunks relative to A.
  `Object3D.lookAt` reaches candidate position 2 and selected position 3. B and C
  have identical full observations and delivered text.
- Wiki/Markdown positives: candidate membership remains 14 IDs. The decision
  moves from candidate position 14 to 2 and selected position 2, replacing
  `crowd-07.md`. B and C have identical ordering, scores and delivery.
- Each missing/ambiguous case: B adds one candidate and one selected target.
  C accepts no target and exactly matches A's observation, selected text and
  delivery. The query anchor remains selected in every arm.

For the missing Wiki heading, the eligible anchor contains:

```markdown
Follow [[decision-log#No such heading]].
```

B's stored edge points to record
`a124933b2cece661f394dbb9e4791d6a86d16dcd7e409f3aa80d8d6f29071929`, heading
`D-014 — Local durable storage`. Its actual target-map lookup succeeds, it gets
an expansion signal, and its 324-byte section enters context. The requested
heading does not exist. C records `missing_heading`, returns no target IDs,
and delivers only the 60-byte anchor. Total export falls from 1,718 to 732 bytes.

Wiki and Markdown results remain separate even where the output matches. Wiki
resolution strips the fragment before document resolution. Markdown missing
fragments use first-record fallback; duplicated Markdown headings use the first
matching record. For `#Two`, both current arms choose the **second source
occurrence**, `## Two\nSecond duplicate.` (24 bytes), according to record order.
C identifies both eligible matches and returns `ambiguous_heading`.

### Boundary controls and limits

The wrong-scope source exists, while its query anchor is eligible. All arms keep
the target out of candidate and selected evidence. B's trace shows one in-memory
target-map access with `eligible:false` before rejection; C resolves only inside
the already-eligible set and reports `not_eligible_or_missing_document`. These
are already-loaded fixture records, not proof of a remote document ACL.

The popular hub has **12 eligible inbound backlink records** in each positive
scope. It is absent from candidates, selected context and accepted signals in
all arms. Those backlink notes have no query signal, so this tests degree alone;
it does not test many relevant competing linked anchors. No-link observations,
selected chunks and exports are identical across all three arms, with no target
signals or target lookups/attempts.

I2 C accepts three targets versus B's four, removing an irrelevant `.removed`
fallback signal. This changes no delivered evidence or bytes. B examines 46
anchors and makes eight target-map lookups; C examines 48 anchors and ten link
attempts. C reaches its anchor cap. These are different work units and provide
no speed or latency result. Named cold input bytes are 3,190,389 for the pack,
16,272 for the supplemental fixture, 323,656 for the retained comparison, and
576 for the original query fixture. This subtotal excludes compiler, vendor,
source-verification, prior-experiment and grading reads.

### Commands, checks and retained receipt

Executed from the repository root:

```sh
node --test modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs
node modules/browser-rag-ts/scripts/retrieval-one-hop-run.mjs --output docs/dev/retrieval-one-hop
node --test modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The runner refuses query/scope/rule overrides and overwriting retained output;
reproduction requires a new output prefix. **155/155 focused checks pass**:
the previous 125 plus 19 pure one-hop/grader controls and 11 retained-receipt
checks. No extra retrieval is performed by the artifact suites. All 27 receipt
integrity checks pass; source spans, candidate/selected membership, citations,
request bindings and bytes are checked independently of expansion success.

- [Raw capture](retrieval-one-hop.raw.json): 384,157 bytes; SHA-256
  `0264e00caf089c1bdbf15321637652020d303be192cfda3692a468d920711890`.
- [Graded receipt](retrieval-one-hop.json): 67,748 bytes; SHA-256
  `6341c50d52e9f9d95f38af46375a8ca29297a9b61f000e0bf4c2036102fa114f`.

Browser transport, answer-model use, repeated latency testing and the full
repository suite were not run. No production/default resolver, frozen contract,
ranker, index, external repository or consumer pin changed. This is one Alpha
lab benchmark checkpoint, with no merge, release or rollout.

## Keyword overlap versus binary BM25 (lab only)

Inspected draft PR #1 at `fbeafff71d931d43a006ed3a8b461226e211340b` on
`codex/alpha-retrieval-reach`. The live head was unchanged; the owner's existing
confirmation that no other worker used this branch still applied, with no new
ownership signal in the draft. This experiment changes only a temporary emitted
lexical scorer. Production files, prior exact-symbol/one-hop experiments, frozen
contracts, corpus, pins and defaults are unchanged.

**Result: required evidence completion is 1/5 for overlap and 2/5 for BM25.**
Only the held-out material-opacity case gains complete evidence. No evidence-pass
regression occurs in this small set. The known LoadingManager property moves into
the pool but remains unselected; a better pool position is not a pass.

### Frozen inputs and method

- [Query/rule fixture](../../modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25.json),
  5,067 bytes; SHA-256
  `612f040adb8255fe6eeea2be0058177428f0a56786c587982072238352be50e2`.
- [Evaluator-only exact passages](../../modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-expected.json),
  4,338 bytes; SHA-256
  `eef81708cdf9cf2c797a34f233fde6054b852805dfd13daf37abb4826a68aa2b`.
- Same frozen Three.js pack at `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`:
  921 documents / 10,967 records. Its 3,190,389 bytes hash to
  `226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`.

Five evidence cases use `browser:local`; the paired scope control uses
`browser:not-loaded`. All other settings are identical: `keyword_only`, k8,
1,800 estimated tokens, 48 durable candidates, authority policy `all`, expansion
false and semantic retrieval false, with no vectors. Both older lab overrides
must be absent. The unchanged engine applies scope and authority filters before
the temporary hook. Both arms retain the same eligible IDs, source fields,
weights, candidate cap, aspect bonus, source diversity and selector.

Current `tokens()` already removes repetition. Consequently this is explicitly
**binary-presence BM25**, using the unchanged sorted distinct terms from
`record.text` only. Headings already in that text remain; source paths, owner
identity and metadata are not added. No frequency-preserving tokenizer, stopword
filter or stemming is introduced. With `k1=1.2`, `b=0.75`, and `tf=1` for a
present term, the frozen formula is:

```text
idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))
S(q,d) = sum over distinct matching terms:
         idf(t) * 2.2 / (1 + 1.2 * (0.25 + 0.75 * unique_length(d) / avgdl))
keyword_micro = floor(1,000,000 * S / (1 + S))
```

`N`, DF and average unique length use only admitted records. Empty/no-overlap
inputs return zero. The positive IDF and parameter starting points are described
in [Lucene's BM25 documentation](https://lucene.apache.org/core/10_3_1/core/org/apache/lucene/search/similarities/BM25Similarity.html);
binary frequency, unique-token length and fixed normalization are this lab's
constraints, not Lucene implementation parity. The fixed normalization changes
the lexical contribution relative to the unchanged aspect bonus. It was not
fitted to observed outcomes.

### Delivered evidence, not just ranking

Positions below are one-based. Bytes are UTF-8, **body / complete framed export**.
Every ordinary pool still contains 48 records.

| Case and exact required source | Overlap pool → context | BM25 pool → context | Bodies / export, overlap → BM25 |
| --- | --- | --- | --- |
| K1 `What is the default LoadingManager.onProgress value?`; [LoadingManager:52–56](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/LoadingManager.md#L52-L56) | Absent → absent; fail | 4 → absent; fail | 4,152 / 10,421 → 1,357 / 7,501 |
| H1 `If a material's transparent flag is false, does lowering its opacity make it transparent?`; [Material:181–187](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Material.md#L181-L187) | 10 → absent; fail | 1 → 1; **pass** | 6,747 / 9,106 → 1,765 / 7,865 |
| H2 `If I disable automatic matrix updates on an Object3D, who recomputes the local matrix?`; [Object3D:69–75](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Object3D.md#L69-L75) | 6 → absent; fail | 11 → absent; fail | 6,405 / 11,142 → 1,975 / 8,123 |
| N1 `Does TextureLoader report download progress through onProgress?`; [TextureLoader:41–43](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/TextureLoader.md#L41-L43) | Absent → absent; fail | Absent → absent; fail | 6,096 / 12,784 → 3,307 / 9,865 |
| P1 `BufferGeometry lookAt`; [BufferGeometry:253–261](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/BufferGeometry.md#L253-L261) | 1 → 1; pass | 1 → 1; pass | 1,827 / 7,956 → 821 / 6,806 |
| S0 same K1 question, wrong scope | Empty eligible/pool/context; pass | Empty eligible/pool/context; statistics N=0; pass | 0 / 75 → 0 / 75 |

H1 retains the exact qualification that the material remains fully opaque unless
`transparent` is true, and otherwise opacity only affects its color. H2 requires
the application's `updateMatrix()` responsibility, which neither context
delivers. N1 requires TextureLoader's own unsupported-progress statement;
LoadingManager defaults or generic Loader callbacks cannot substitute.

P1 deliberately grades the direct BufferGeometry facet already present in the
retained no-expansion observation. That complete overlap observation and selected
text reproduce exactly. **This does not relabel original full I2 as complete:**
its separately required Object3D non-uniform-parent-scale caveat remains part of
the unchanged original evaluator.

K1's target `cdb4a603e98a9207153f9013aeabe772c1b67bddd11c5796a33e113569d41f6c`
is now a candidate, but still earns no delivery credit. H2 also remains
candidate-only. This receipt has no selector-round trace, so it does not infer
whether their losses were caused by source limits, fit, aspect coverage or ties.
The H2 pool position worsens from 6 to 11 without a change in its failed evidence
verdict.

| Case | Candidate IDs removed / added | Selected IDs removed / added |
| --- | --- | --- |
| K1 | 44 / 44 | 7 / 7 |
| H1 | 40 / 40 | 3 / 8 |
| H2 | 40 / 40 | 4 / 6 |
| N1 | 12 / 12 | 6 / 6 |
| P1 | 31 / 31 | 5 / 5 |
| S0 | 0 / 0, exact order parity | 0 / 0, exact order parity |

### Cost and timing boundaries

Across all six paired cases, bodies total **25,227 → 9,225 bytes**; framed
exports total **51,484 → 40,235 bytes**. An export is the existing context packet,
two LF bytes and a lab citation frame. Frame bytes are measured separately in the
receipt. Production Worker context has not gained a citation-schema field. The
new lab frame binds selected IDs, unique source text, source/text SHA-256, exact
UTF-8 half-open byte offsets and a pinned covering-line URL. Partial-line chunks
are explicitly marked; the successful required passages have whole-line spans.
Smaller failed contexts are not counted as successful savings.

One shared Worker corpus load/import/index took **4,120.985 ms**, separate from
**1,652.509 ms** for typecheck/emission and **5.153 ms** for initialization. It
loaded 2,662,352 source UTF-8 bytes. BM25 additionally builds an ephemeral admitted
term-statistics table per search, without caching or a persisted index. For each
in-scope query: N=10,967; 228,562 distinct-term occurrences; average length
20.840886295249383; vocabulary 12,581. Serialized statistics occupy **213,624
bytes** (not a heap measurement), hash
`98e645e979790b6da3189a1cb3225548dfca67544bae38708295160d5e5643e5`.

| Case | Overlap Worker search ms | BM25 statistics setup ms | BM25 search excluding measured setup ms | BM25 total Worker search ms |
| --- | ---: | ---: | ---: | ---: |
| K1 | 911.399 | 549.451 | 793.912 | 1,343.363 |
| H1 | 840.799 | 539.690 | 781.082 | 1,320.772 |
| H2 | 863.291 | 536.045 | 802.277 | 1,338.321 |
| N1 | 765.731 | 531.941 | 761.160 | 1,293.100 |
| P1 | 751.597 | 534.539 | 756.112 | 1,290.652 |
| S0 | 3.641 | 0.009 | 6.949 | 6.958 |

These are single instrumented, counterbalanced observations, including Worker
cooperative scheduling. The subtracted number is not pure CPU time, and this is
not a speed benchmark. Statistics serialization and lab citation framing occur
outside search timing. `get-context` took 1.108–1.438 ms across the twelve calls,
recorded separately. Named cold input reads total **3,907,607 bytes** (pack,
query/rule/key fixtures and two retained receipts); this excludes source,
compiler/vendor, integrity-check and grading reads and is not total process I/O.

### Execution, capture incident and limits

The completed invocation made **12 fresh Worker-under-Node searches and 12 bound
get-context calls**, not connector-replay searches. Raw requests, candidate order,
selected text, citations and measurements were saved before the existing passage
evaluator parsed the answer key. Node v24.22.3, TypeScript 5.9.3, Linux; 44 compiled
production source files verified unchanged before and after. There was no answer
model and no parameter/query change after outcomes.

**An earlier execution aborted before grading and before saving its partial raw
capture.** The reused whole-line citation helper rejected an ordinary selected
chunk starting inside a source line. Its exact search count was not retained
(the runner bounded it to 1–12); the completed capture's 12 must not be presented
as the total across both attempts. The repair only changed lab source binding
and capture failure retention, with Unicode/midline regressions. Both frozen
fixture hashes and the lexical formula stayed unchanged. The completed capture
contains four such baseline manual chunks, with truthful byte bounds and
covering-line citations; no citation errors remain. Future citation errors are
retained before grading rather than discarding completed observations.

Executed from the repository root:

```sh
node --test modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25.test.mjs
node modules/browser-rag-ts/scripts/retrieval-lexical-bm25-run.mjs --output docs/dev/retrieval-lexical-bm25
node --test --test-reporter=dot modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The runner refuses fixture overrides and overwriting retained output. Use a new
output prefix for a deliberate future reproduction. **184/184 focused checks
pass**: the prior 155 plus 22 pure lexical/citation controls and seven retained
capture/grader checks. They reject candidate-only evidence, a dropped caveat and
incorrect citations. An independent audit verifies all 73 selected chunk/source
bindings and the twelve frozen requests; artifact checks do not issue retrieval
requests.

- [Raw capture](retrieval-lexical-bm25.raw.json): 512,393 bytes; SHA-256
  `f0296dcc04d7da4a2f9dc5192031a9b515d5a7ee2fa13a0293182e9ec46ec92c`.
- [Graded receipt](retrieval-lexical-bm25.json): 83,309 bytes; SHA-256
  `30d20c40dba90158bfedc5b464b090686a96214560d1cacd4421910003afe7ba`.

**Decision:** BM25 earned one further held-out lab trial at these frozen
parameters, not adoption. One new complete caveat-bearing result and the preserved
direct control justify that limited step; three of five evidence cases still
fail. A separate selector trace for K1 can explain its new candidate-to-context
boundary without tuning this scorer. Actual browser transport, answer quality,
frequency-aware BM25, repeated timing, full repository checks, persistent indexing
and consumer rollout remain untested. No production default, shared repository,
contract, pin, release or merge changed.

## Second lexical trial: frozen held-outs (lab only)

Continue from `40676f54acdc90d6b8f27471b3eb5bc81d50f025` on the same draft
PR #1 branch. The live head and prior owner confirmation were rechecked. The
disposable checkout had expired, so pinned GitHub files were restored and
verified against their Git blob identities. TypeScript 5.9.3 was restored with
its existing lockfile integrity, without a dependency change. The original 184
focused checks passed after restoration; no earlier native campaign was rerun.

**Fresh cases: overlap 4/6, binary BM25 4/6; zero gains and zero evidence-pass
regressions. The predeclared qualification gate fails.** The six new questions
are scored separately from the retained direct-hit and wrong-scope controls.
Both controls pass. This stops promotion from this trial; no parameters were
tuned after results.

### Inputs frozen before any new native query

The corpus, tokenizer, text fields, BM25 helper, formula, normalization, scope,
access checks, 48-candidate cap, selector, k8 and 1,800-token estimate budget are
identical to the first lexical trial. Expansion, vectors, exact-symbol lookup
and one-hop override remain disabled in both arms. The unchanged helper hashes to
`df18ec4e7f6a290dff8d530bf7a116b69f9c66522a71d0332e958780d88b0602`.
This remains binary-presence BM25 on distinct terms, not frequency-aware BM25.

- [Query/rule fixture](../../modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-heldout.json):
  6,920 bytes; SHA-256
  `bf892483c12e5aa90860d2cd091c9b688592242438c8da29699a7fddfa1a0d55`.
- [Evaluator-only key](../../modules/browser-rag-ts/tests/fixtures/retrieval-lexical-bm25-heldout-expected.json):
  6,646 bytes; SHA-256
  `e024de2c9905394b2fce561444dd9f823bcfa30b5e733faf905994ac4ed8181a`.
- Frozen corpus revision: `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`, the same
  921 documents / 10,967 records and 3,190,389-byte pack.

The questions were chosen from source semantics without score or retrieval
probes. Their owners and required symbols are absent from the earlier query/key
fixtures; this does not claim those records never appeared incidentally in old
candidate pools. The sealed decision rule requires at least one new complete
gain, zero new evidence-pass regressions, both-arm P1 observation/text parity and
complete evidence, and empty S0. Rank improvements and smaller incomplete
contexts receive no success credit.

### Exact evidence results

Each in-scope arm has 48 candidates. Positions are **pool position / selected
position**, not selector-round rank; a dash means not selected. Bytes show
overlap → BM25.

| Case and frozen question | Required source | Pool / selected, overlap → BM25 | Evidence | Body bytes | Framed delivery bytes |
| --- | --- | --- | --- | ---: | ---: |
| H3 Can I set a PerspectiveCamera's near clipping plane to zero? | [PerspectiveCamera:90–96](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/PerspectiveCamera.md#L90-L96) | 27 / — → 4 / — | Fail → fail | 6,455 → 1,900 | 8,801 → 8,177 |
| H4 Does the OrthographicCamera documentation allow a near plane of zero, and is its range wording consistent? | [OrthographicCamera:84–90](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/OrthographicCamera.md#L84-L90) | 3 / 3 → 1 / 1 | Pass → pass | 6,138 → 2,827 | 11,731 → 9,151 |
| H5 Why can a Raycaster miss a mesh face when the ray approaches it from behind? | [Raycaster:88](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Raycaster.md#L88-L88) | 1 / 2 → 24 / 1 | Pass → pass | 6,370 → 3,924 | 9,551 → 10,291 |
| H6 What does setting a Texture's needsUpdate flag to true do, and what is its default? | [Texture:209–213](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Texture.md#L209-L213) | 6 / 4 → 2 / 5 | Pass → pass | 6,219 → 1,935 | 10,814 → 7,975 |
| H7 After changing instance transforms with setMatrixAt, what else must I mark for update? | [InstancedMesh:137–139](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/InstancedMesh.md#L137-L139) | 45 / — → 3 / — | Fail → fail | 6,153 → 2,329 | 10,869 → 8,520 |
| H8 For an integer BufferAttribute, what changes when normalized is true instead of false? | [BufferAttribute:69–71](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/BufferAttribute.md#L69-L71) | 1 / 2 → 2 / 1 | Pass → pass | 6,408 → 2,412 | 10,236 → 8,593 |

H4 preserves both contradictory statements: the stated range is greater than
zero, while its explicit note allows zero. The evaluator does not silently
reconcile them. H5 retains the back-face limitation and `THREE.DoubleSide`
remedy; its exact delivered containing chunk/citation is Raycaster:82–108. H6
preserves next-render update, GPU upload/configuration and the false default.
H8 preserves the integer-only condition and both mapping directions. These are
source-completeness results; no answer model was tested.

P1 (`BufferGeometry lookAt`, direct geometry facet) passes in both arms, and
**both complete observations and selected chunks match the first lexical
capture exactly**. Its body/export bytes remain 1,827 / 7,956 → 821 / 6,806. The
original full two-passage I2 gate remains separate. S0 has zero eligible records,
candidates and selected chunks in both arms; BM25 statistics N=0; each empty
framed export is 75 bytes.

### Where retrieval still stops

H3 and H7 are candidate-only in both arms. H7's exact record
`266411328f37a3787217eb51f2d2854fdf74e4375526e0854f1cba3e8f1a33fb`
reaches BM25 pool position 3, but is absent from all eight selected chunks. H3's
target `004e5ce33012bb32f63b2ff59cab79a921cb51e63af280f23ddfe0315d3d9755`
reaches pool position 4 with the same delivery failure. The first observed loss
is candidate → selected context. This capture has no per-round selector trace;
unused estimated budget does not prove why either lost.

Candidate IDs removed/added by BM25 are H3 41/41, H4 30/30, H5 41/41, H6 33/33,
H7 35/35 and H8 42/42. Selected removals/additions are respectively 3/8, 5/6,
2/6, 3/5, 3/5 and 3/6. Exact ID lists and orders are retained in the receipt.

### Bytes and measured cost

For the six new cases, selected bodies total **37,743 → 15,327 bytes** and framed
exports **62,002 → 52,707 bytes**. Restricting the comparison to the same four
complete cases gives **25,135 → 11,098 body bytes** and **42,332 → 36,010 framed
bytes**, a measured 6,322-byte reduction while preserving those requirements.
This is an aggregate, not a universal reduction: H5's body shrinks but its
export grows **740 bytes**, as selected slots rise from four to eight and
citation framing rises from 2,219 to 4,401 bytes. The full packet/frame costs
are retained; failed contexts earn no savings claim.

One shared corpus import/index took **4,545.770 ms**, separate from **1,924.420
ms** for typecheck/emission and **5.748 ms** for Worker initialization. For the
six new in-scope queries:

| Measured operation | Overlap | BM25 |
| --- | ---: | ---: |
| Worker search elapsed | 930.595–1,036.666 ms | 1,392.572–1,669.087 ms |
| Additional scoped statistics setup, included above | 0 | 560.052–674.679 ms |
| Search elapsed minus measured setup | 930.595–1,036.666 ms | 832.519–994.408 ms |
| Bound get-context | 1.242–1.477 ms | 1.228–1.390 ms |

The same 213,624-byte serialized statistics table is rebuilt per in-scope BM25
query; no cache or persisted index is added. These are single instrumented
counterbalanced observations, including Worker scheduling, not a speed claim or
CPU-time benchmark. Named cold inputs total **4,424,161 bytes**, excluding code,
compiler/vendor, integrity-check and grading reads. The native journal adds
**209,748 bytes of producer writes**, separately from delivered context and
outside search/get-context timing. No measured model tokens are reported.

### Capture and verification

One completed invocation made **16 fresh Worker-under-Node searches and 16 bound
get-context calls**, without failed or retried native requests. The journal has
71 events, with attempted/responded/succeeded counts all 16 for each operation.
Requests are saved before execution and responses before validation/citation
work. Journal bytes/hash and events are incorporated into the verified raw
capture before the redundant partial file is removed. Load detail and eligible
ID lists are explicitly summarized; full search/load response digests cannot be
recomputed from those summaries alone. Candidate IDs, selected IDs, selected
text and exact source bindings are retained. The key is parsed for grading only
after raw capture is saved.

The existing runner accepts only the two sealed trial names; the old default
remains available. Its original source is retained as an inert, hash-bound
[historical fixture](../../modules/browser-rag-ts/tests/fixtures/retained/retrieval-lexical-bm25-run-40676f54.mjs.txt)
so the older receipt stays independently verifiable. The scorer and original
query/key/raw files remain byte-identical. All 44 compiled production sources
were verified unchanged before/after execution.

```sh
node modules/browser-rag-ts/scripts/retrieval-lexical-bm25-run.mjs --output docs/dev/retrieval-lexical-bm25-heldout --trial heldout-v2
node --test --test-reporter=dot modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25-heldout.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

Existing outputs and partial journals are overwrite-protected; deliberate
reproduction requires a new prefix. Preflight and focused retained-output checks
use no additional native queries.

**200/200 focused checks pass**: the original 184 plus nine new preflight and
seven retained-capture/derived-grader checks. They verify all 16 frozen request
pairs, 95 exact source/citation bindings, journal counts and integrity, both-arm
P1 parity and empty S0. Candidate-only evidence, either dropped OrthographicCamera
statement and an incorrect owner citation fail their derived controls. An
independent read-only audit confirms these bindings, outcomes and cost arithmetic.

- [Raw capture](retrieval-lexical-bm25-heldout.raw.json): 929,205 bytes; SHA-256
  `316e84e1a5f2d5cf10cf81a8add5d98a6ede483b3d37e01d8e95fa5f6a2ba594`.
- [Graded receipt](retrieval-lexical-bm25-heldout.json): 128,525 bytes; SHA-256
  `26ccb7869472296cec7bbf9310115c710a5f54265230704b1bd0e9cbc55211d9`.

**Decision:** the frozen gate failed because there was no new complete gain.
Keep BM25 as a recorded lab result. The useful next diagnostic is a selector
trace for H7 at these unchanged settings, checking source/fit gates before
scores and tie-breaks. This pass does not execute that trace or infer its cause.
Actual browser transport, answer quality, repeated timing, frequency-aware BM25,
full repository checks and rollout remain untested. No production default,
frozen contract, consumer pin, other repository, release or merge changed.

## Method combinations and size costs (lab only)

This continuation starts from draft PR #1 at
`490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589`. The historical H7 next-step above
is completed here. Production sources, defaults, dependencies, saved records,
consumer pins and frozen contracts are unchanged. The trial modifies only
disposable compiled modules through explicit lab hooks. It uses Node 24.22.3,
TypeScript 5.9.3 and the real Worker/core implementations, without browser
transport or an answer model. GitHub connector inspection is not runtime proof.

**Decision: no combined route qualifies for rollout.** BM25 plus the narrow
selector experiment is the strongest broad-query arm in this set; exact routing
can sharply reduce delivered context. Unconditional pre-selection expansion
regresses two useful passages. Caching preserves results and reduces repeated
work, but does not remove the linear record scan. These findings support a
conditional route, not enabling every method together.

### Frozen inputs and quality matrix

The [query fixture](../../modules/browser-rag-ts/tests/fixtures/retrieval-combination.json)
and [evaluator-only key](../../modules/browser-rag-ts/tests/fixtures/retrieval-combination-expected.json)
were sealed before the first query. SHA-256 values are respectively
`eb3f6ee75da055f653819fc7ef79e81cc67f8f1dd923b8c230cbeeba249af3ff`
and `a26af4c288caad465cd8e1c08161bd32ccd504df000f518aedeb486d21e1263f`.
The key is never passed into search. The same 921-document, 10,967-record pack
is pinned to corpus `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`, pack SHA-256
`226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`.
Its 3,190,389 serialized bytes contain 2,662,352 source UTF-8 bytes.

Every arm keeps keyword_only, browser:local admission, vectors off, k8, the
1,800 estimated-token budget, 48-candidate cap and two-chunk per-source limit.
BM25 remains binary-presence BM25 on the existing unique-token fields,
`k1=1.2`, `b=0.75`, normalized by `raw/(1+raw)` into existing micro scores.
No query, parameter, arm or source span changed after results were observed.

| Arm | Change from previous arm | Six fresh cases complete | Thirteen diagnostic cases complete |
| --- | --- | ---: | ---: |
| A | Existing overlap, default selector, no expansion | 2/6 | 4/13 |
| B | Frozen binary BM25 | 5/6 | 6/13 |
| C | Remove only the hard unseen-source veto; keep scores, source cap and fit gates | 5/6 | 7/13 |
| D | Add existing precise, bounded one-hop link expansion | 4/6 | 7/13 |
| E | Scope-first exact qualified seed plus eligible link targets; unqualified queries use D | 4/6 | 8/13 |

Passing requires every frozen passage in actual selected context, with exact
source citations. Candidate rank improvement is not a pass. The original
TextureLoader D1/I1 and full two-passage I2 remain diagnostic controls; the old
I1 observation is not rewritten when a new BM25 arm succeeds.

| Fresh case | Required frozen source | A / B / C / D / E |
| --- | --- | --- |
| F1: depthWrite default and overlay use | [Material 139–145](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Material.md#L139-L145) | fail / pass / pass / pass / pass |
| F2: reparent while preserving world transform, with non-uniform-scale limit | [Object3D 238–240](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Object3D.md#L238-L240) | pass / pass / pass / pass / pass |
| F3: setFromRotationMatrix requires an unscaled rotation matrix | [Quaternion 300–306](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Quaternion.md#L300-L306) | pass / pass / pass / pass / pass |
| F4: ambient-occlusion map channel, UV requirement and color caveat | [MeshStandardMaterial 44–50](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/MeshStandardMaterial.md#L44-L50) | fail / pass / pass / pass / pass |
| F5: RenderTarget GPU disposal | [RenderTarget 181–183](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/RenderTarget.md#L181-L183) | fail / pass / pass / fail / fail |
| F6: CCDIKHelper disposal and the linked base-method limitation | [CCDIKHelper 67–71](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/CCDIKHelper.md#L67-L71), [Object3D 292–296](https://github.com/Shoozes/rag-method-alpha/blob/ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2/corpora/threejs-docs/vault/api/Object3D.md#L292-L296) | fail / fail / fail / fail / fail |

The declared E gate requires a fresh gain, no fresh regression, preservation of
every diagnostic pass from A or B, complete I2 and passing controls. E gains F1
and F4 over A and completes I2, but loses H5, so **the gate fails**. All five
wrong-scope runs stay empty. E also correctly returns no_match for the missing
qualified symbol and ambiguous/multiple_query_symbols for two explicit symbols.
Those two route-specific controls do not grade A–D's broad navigation output.

One invocation captured 110 full-corpus and 18 small-corpus search/get-context
pairs before grading: **128 searches and 128 get-context calls, no retries**.
The 64-document small subset has 1,576 records and 357,553 source bytes. It is
deliberately seeded with the required evidence sources, then filled by a frozen
path-hash rule. It is a competition diagnostic, not a representative small vault.
On its six fresh cases both A and E pass 5/6; F6 still fails. E completes I2,
while A does not. These results do not define a safe document-count threshold.

### Why the combinations fail

The [baseline selector receipt](retrieval-combination-selection.json) reproduces
the original four H3/H7 selections exactly before explaining them. H7's required
passage is third in the BM25 pool, but rounds 4–8 reject it under the hard
unseen-source veto despite fit and an available second source slot. C removes
that veto only and recovers H7. H3 then exposes a different boundary: its
constructor and far-plane chunks consume both permitted PerspectiveCamera
slots, so the near-plane passage fails max_per_source in rounds 5–8.

The [loss receipt](retrieval-combination-losses.json) reproduces five additional
real-selector results from captured candidates, with exact IDs, order, text,
scores, per-round gates and tie-breaks. These are selector replays, not new
Worker queries.

| Case | First proven decision leading to loss |
| --- | --- |
| H5 Raycaster | In C the required passage wins round 1 at rank 314995. D gives the existing 50000 reference contribution to Object3D.raycast and Mesh.raycast. They win first, consuming query coverage. The required passage fits in every round but loses on rank in all eight; no source or budget veto occurs. |
| F5 RenderTarget | C selects the required dispose passage eighth. D boosts Pass.dispose and InstancedMesh.dispose into the first two slots. The target still fits; in round 8 it is admissible rank 3 and loses a source-ID tie to Texture.dispose. Slot exhaustion, not budget, excludes it. |
| F6 linked disposal caveat | E finds the unique CCDIKHelper seed. The explicit Object3D.md#dispose link matches both the Methods `.dispose()` section at 292–296 and the Events `.dispose` section at 846–848. The resolver returns ambiguous_heading before its method-alias fallback. The missing caveat never reaches E's pool. |

The F6 requirement is the wording of the overridden base method. It does not
establish how the subclass implementation manages every resource. No resolver,
cap, ranking weight or query was tuned to erase these failures.

### Context bytes and cold work

For the six cases complete in both A and B, selected bodies fall from
**37,769 to 16,525 UTF-8 bytes** and framed delivery from **63,565 to 54,097**.
For eleven cases complete in both B and C, delivery is effectively unchanged:
95,788 to 95,795 bytes; H7 recovery is a separate completeness gain.
For eleven cases complete in both D and E, bodies fall from 26,558 to 19,878
and delivery from 94,549 to 77,141 bytes. F1 alone falls from 11,170 to 1,112
framed bytes; F3 from 8,493 to 1,143. F6's short but incomplete output is never
counted as a successful saving. Full per-case displacement and byte fields are
retained in the report, including regressions.

Delivery counts selected text plus the lab packet and exact citation frame.
They are not tokenizer measurements, model context estimates or production
serializer guarantees. The quality runner separately reads 27,732 input-fixture,
21,113 evaluator and 3,190,389 pack bytes; these named cold inputs exclude compiler,
runtime and source-module I/O. Full/small Worker imports measured 5,285.15 and
995.74 ms. Each quality BM25 query rebuilds statistics; it uses no cache.

### Cache and size trial

The [separate frozen scale plan](../../modules/browser-rag-ts/tests/fixtures/retrieval-combination-scale.json)
uses E regardless of its quality outcome. It runs H7, I2, F6 and wrong-scope S0
at four sizes: one uncached execution, one cold cached execution and three warm
repeats per group. **80 real core-under-Node searches; zero Worker requests**.
No warmup is discarded. F6 remains a failure, and this lane does not grade new
evidence quality.

The cache binds immutable generation and tokenizer identity. Term payloads are
record-bound; document frequencies are keyed to the actual admitted ID set,
with two-view LRU retention. Scope and authority filtering happen before those
statistics. Unknown, changed, stale or closed inputs reject. The cache neither
changes admission nor introduces persistent indexing.

The following is the same H7 query at each size. Warm values are medians of
three ordered repetitions; uncached/cold values are single samples. Milliseconds
are instrumented measurements on this host, not production latency targets.

| Stored / eligible records | Uncached core ms | Cold cached core ms | Warm core ms | Uncached / cold / warm iteration ms | Serialized cache bytes |
| --- | ---: | ---: | ---: | --- | ---: |
| 1,576 / 1,576, 64 real docs | 249.13 | 146.29 | 41.56 | 258.20 / 172.79 / 65.49 | 956,565 |
| 10,967 / 10,967, 921 real docs | 1,493.68 | 1,012.12 | 340.48 | 1,520.84 / 1,270.58 / 487.10 | 6,600,019 |
| 50,000 / 10,967, denied replicas | 1,475.07 | 986.35 | 342.35 | 1,502.16 / 1,159.39 / 473.18 | 6,600,019 |
| 50,000 / 50,000, admitted replicas | 7,287.38 | 4,846.59 | 2,046.28 | 7,404.21 / 5,808.23 / 2,856.35 | 29,309,877 |

Iteration time starts before cache construction/session/journal setup and ends
after receipt construction and cache serialization. It excludes final archive
writing, grading and group invalidation controls. Cached cold execution also
avoids repeated within-query record tokenization; it is not a warm cache.
Warm checks mean zero new **record** normalizations/tokenizations in the helper;
the query itself is still processed. Each query group gets a new cache, so this
does not measure a mixed-query or multi-tenant workload.

The cache byte measure includes full normalized text, distinct terms and admitted
statistics views; it excludes original source-record objects and JavaScript heap
overhead. The retained report's shorter phrase "excludes source bodies" must not
be read as excluding normalized text. Process memory snapshots are not isolated
cache consumption or peak memory. Core construction and generation identity
setup are separate: 52.48 ms small, 240.74 ms full, 2,105.57 ms denied stress and
1,964.94 ms admitted stress. Core import adds 706.34 ms small and 4,017.66 ms full;
the initial full-record engine used to obtain frozen templates adds another
297.47 ms before those per-size setups. Compilation measured 1,862.79 ms. The
scale lane separately reads its 6,363-byte plan, the same 27,732-byte combination
fixture and 3,190,389-byte pack, and the shared runtime reads the 21,113-byte
evaluator without using it to grade scale quality. These are named input bytes,
not a complete filesystem-I/O measurement.

All **64/64 cached/uncached comparisons**, **80/80 source bindings**, **20/20
wrong-scope controls**, **20/20 denied-addition comparisons**, **48/48 warm record
tokenization controls**, and **16/16 stale/closed generation controls pass**.
Parity covers candidates, selected order, scores, text, exact locators, lexical
statistics and stable framed bytes; it excludes timings, cache bookkeeping,
transport query IDs and the corresponding context-JSON size field.

All 40 real-corpus core phases also match their retained Worker E observations,
selected chunks, route decisions and exact citations. The extra explicit
citation-kind tag and request IDs are the only framing differences. These
fixtures use authority_policy=all: scope exclusion is proven here, not an
exhaustive permission-policy matrix.

The 50,000-record arms add 39,033 deterministic replicas within the existing
core limit, with unique IDs/paths and explicit synthetic provenance. Denied
replicas do not change original evidence, statistics or selection. Admitted
replicas can change all three: six H7 and five I2 slots contain replicas, and
F6's exact owner/member becomes ambiguous. Synthetic results use fixture://
locators, never fabricated GitHub source spans. This is capacity/cache stress,
not proof on a heterogeneous 50,000-record vault or database. The unchanged
Worker limit is 16,000 records; the 50,000-record test uses core directly.

Admission still scans every stored record and scoring scans every admitted
record. Warm caching removes repeated lexical work, not that linear cost.
The larger-vault follow-up, after evidence quality is qualified, is a scoped
postings/owner lookup path with exact-result parity against this scan. No such
index, DB adapter, vector search or permission shortcut was built here.

### Reproduction, receipts and next boundary

```sh
node modules/browser-rag-ts/scripts/retrieval-combination-run.mjs --output docs/dev/retrieval-combination
node modules/browser-rag-ts/scripts/retrieval-combination-audit.mjs --raw docs/dev/retrieval-combination.raw.json --report docs/dev/retrieval-combination.json
node modules/browser-rag-ts/scripts/retrieval-combination-scale.mjs --output docs/dev/retrieval-combination-scale
node --test modules/browser-rag-ts/tests/artifact/retrieval-combination*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The two execution commands above are the commands actually run once. They refuse
to overwrite sealed raw/report/partial captures; use a new output prefix only
for a deliberate fresh reproduction. The audit and retained-artifact tests do
not issue new retrieval requests. The loss-selector and default-contract receipts
embed their exact commands and source reproducers. The baseline selector's exact
historical producer is preserved separately in
[the recovery evidence](recovery-2026-12-10/historical-selector-replay.mjs); its
original scratch paths are retained as provenance, not a portable command.
The frozen default Worker retrieval
contracts pass **15/15**, and indexing contracts **12/12**, with all lab hooks
absent and all 44 production source hashes unchanged.

The final focused command passes **274/274 tests**, including the retained raw
captures, derived failing evidence/citation controls, the new cache/route tests,
and the existing lexical, one-hop, qualified-symbol and reach evaluator tests.
The independent scale audit verifies all 80 ordered responses, four generation
derivations, 280 pinned-source and 55 synthetic selected passage bindings,
byte arithmetic and control counts without a retrieval or corpus reimport.
The archive does not retain the full record stream or serialized cache payload,
so their recorded digests/counters cannot be reconstructed solely from the
compacted archive. Synthetic template position in original engine order remains
bound by the runner's original source check.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| [Quality raw](retrieval-combination.raw.json) | 4,769,184 | `37736af14acd87d01a0b269b1030b6dcf320bf4670a0189c4cd700c84e0342d3` |
| [Quality report](retrieval-combination.json) | 1,129,269 | `a947a2986b808e8d726f67b4ee58edea0e3209020febc3829e357ba5a5c2f7ff` |
| [Baseline selector replay](retrieval-combination-selection.json) | 73,087 | `51b5bb6114154a42f9ffd25a4bf6aec31b508ea8b009c7f62effc5aa71e420d6` |
| [Combination loss replay](retrieval-combination-losses.json) | 218,678 | `e1fd1789d3261885228d4f5f76599dc73be46d2dc630d3b085707bbcc7c744b6` |
| [Default contracts](retrieval-combination-contracts.json) | 106,570 | `b4b7218b7fea8beefd9e876ef369282cff07599ad2c5838aeae40165554c0946` |
| [Scale raw](retrieval-combination-scale.raw.json) | 2,455,507 | `e6d47bb561b4048087309aba310262ca0a3359f5c166f897ddd24666efe2bb1b` |
| [Scale report](retrieval-combination-scale.json) | 78,831 | `d7f0ef05095c899264158e70300523e9f8fdb75aa878d9b0860400613e172f5f` |

The independent quality audit binds 128 request/response pairs, 859 selected
source/citation chunks and 130 reconstructible full-response digests. Compacted
search/load/full-core hashes cannot be reconstructed from the summaries alone;
they are not claimed as independently rehashed full responses.

**Follow-up now completed:** the [conditional completion checkpoint](RETRIEVAL_COMPLETION.md)
preserves Arm C selection and passes its bounded gate: I2 and fresh N1 gain the
missing cited passage, while H5/F5/N3 stay complete and unchanged.

The original planned boundary was to preserve base selection, then use a bounded source hop
only to supply a missing requirement or caveat. H5 and F5 must remain complete
while I2 retains both passages. Keep F6's method/event disambiguation and H3's
per-source cap as separate regression cases rather than guessing at them. Exact
symbol routing and scoped generation caching are useful components, but neither
turns an incomplete context into a correct answer. Browser transport, generated
answer quality, real heterogeneous large vaults/DBs, full repository checks,
model-token savings and production rollout remain untested.

### Interrupted-save recovery (2026-12-10)

The draft was rechecked at `490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589` before
recovery. The surviving partial source tree contains exactly 21 unpublished lab
files and two documentation edits. All 145 other recovered repository files
match that commit's Git blobs, including all 72 production source files and all
78 entries in the pinned implementation manifest. Missing files from the partial
tree are inherited from the complete Git checkout, not deleted.

The [recovery receipt](recovery-2026-12-10/receipt.json) binds the reconstructed
23-path patch, the original and renewed focused-test logs, the untouched frozen
inputs and seven experiment receipts, the original fresh-case proposal, and the
separately recovered baseline selector producer. The exact pre-recovery delta
is retained as [a compressed patch](recovery-2026-12-10/recovered.patch.gz).
The only correction to recovered experiment prose identifies the baseline
selector producer accurately; the sealed experiment helpers, inputs and results
are unchanged.

Renewed verification passes 274/274 focused tests, 15/15 default retrieval
contracts and 12/12 default indexing contracts. The independent quality audit
verifies 128 search/context pairs and 859 selected source/citation chunks. The
focused suite revalidates all 40 real-corpus core-to-Worker comparisons. The
historical 128-query quality and 80-query scale campaigns were not rerun.
The qualification result remains failed, for the same H5 regression; recovery
does not change the next quality trial or qualify production rollout.

### Conditional completion checkpoint (2026-12-10)

[The frozen follow-up](RETRIEVAL_COMPLETION.md) compares existing Arm C against
the same finished context plus at most one precisely linked, in-scope passage.
Five parent captures are reused; only four fresh Worker queries and one core
scope-control query are executed. I2 and N1 become complete, H5/F5/N3 remain
byte-identical, and all base picks are preserved. Two reads add 2,091 fully framed
bytes. There are no lost complete cases, scope leaks or budget overruns; four
source-anchored rejection controls pass. N2 remains an admission miss, while H3
and F6 retain their separate diagnostics. The final focused suite passes 315/315.
This qualifies the bounded lab trial only. Original sources, defaults, scorer
parameters, previous receipts and historical qualification results are unchanged.
