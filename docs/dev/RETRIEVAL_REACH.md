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
