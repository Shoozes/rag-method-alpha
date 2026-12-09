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

The selected-context reach gate remains red for D1 and I1. The trace locates D1's loss at candidate admission and I1's loss between candidates and context; it does not expose every selection rejection reason. A browser Worker run, answer generation/use of the caveat, and repeated latency measurements have not been performed in this lane.

The single next retrieval experiment should instrument I1's candidate-to-context decision at fixed k8 and budget, recording the rejection reason for Loader.manager before changing selection policy. Preserve D1 as the no-gain context guard and retain the I2 resolver regression. No phrase dictionary, model, SymbioRAG or GenAce change follows from these results.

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

