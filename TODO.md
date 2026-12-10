# TODO

## Retrieval reach pilot (2026-12-08)

**Task:** preserve the three frozen passage requirements and compare actual Worker/core context with expansion disabled/enabled. **Why:** the existing any-relevant-file smoke check cannot prove the required caveat or default is available to an answer. **Where:** `modules/browser-rag-ts/scripts/retrieval-reach.mjs`, its evaluator/fixtures, and the application reference resolver. See [commands, evidence and limits](docs/dev/RETRIEVAL_REACH.md).

- [x] Compare current main with pilot `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`: identical at inspection; preserve the pilot in a separate worktree.
- [x] Add evaluator-only, source-bound passage requirements; save actual search/get-context receipts before grading and keep connector results separate.
- [x] Reproduce the `#lookAt` wrong-heading target; add a focused regression and the minimal method-signature alias repair.
- [x] Compare k2 and k8 separately at fixed corpus, queries, scope, ranking and context budget. Expanded k8 coverage improves from 0/3 to 1/3; D1/I1 remain failed.
- [x] Trace I1's Loader.manager candidate at fixed k8/budget: the real selector reproduces all eight IDs; target passes source/fit gates, loses round 1 on score and rounds 2–8 on source-ID tie-breaks. D1/I2 observations and grades are unchanged. See [selector replay receipt](docs/dev/RETRIEVAL_REACH.md#i1-selector-replay-lab-only); this is not a fresh Worker run.
- [x] Test one query-bound fetch of candidate-only Loader.manager alongside the unchanged selected context: original support fails; one 716-byte recovery packet supplies the missing passage and exact citation. Report `candidate_only, recovered by follow-up`; original selection and D1/I2 remain unchanged. See [recovery receipt](docs/dev/RETRIEVAL_REACH.md#i1-candidate-recovery-lab-only).
- [x] Blind one-fetch recovery: the isolated chooser searched `LoadingManager`; the real pinned core returned eight constructors and missed the default-manager passage. Original I1 remains `candidate_only`; known-pointer, wrong-scope and already-complete I2 controls pass. Stop after one fetch; see [failure receipt](docs/dev/RETRIEVAL_REACH.md#blind-one-fetch-recovery-lab-only).
- [x] Blind original-candidate menu: all 40 eligible unselected rows fit the fixed 48-row/8-KiB cap; the required manager row surfaced, but the chooser picked the LoadingManager constructor. Stop at choice failure with zero passage fetches; I1 remains `candidate_only`. See [stage receipt](docs/dev/RETRIEVAL_REACH.md#original-candidate-menu-lab-only).
- [x] Mechanical intent A/B: six frozen pairs made identical actions and candidate choices. Each arm recovers three covered questions, clarifies the bare phrase, stops on complete I2, and spends one unhelpful fetch on a menu-coverage miss. Labels add 144 input bytes with no observed benefit; 92/92 focused checks pass. Keep this in Alpha; a GenAce Search Cards trial is not warranted by this sample. See [paired receipt](docs/dev/RETRIEVAL_REACH.md#mechanical-intent-readback-lab-only).
- [x] Trace the distinct LoadingManager.onProgress property: its documented default is `undefined`; pinned import and full eligibility-hash parity prove the record is indexed/in-scope but absent from the old `TextureLoader manager` candidate pool. That historical diagnostic marked the property question `not_checked`; the explicit-query result is recorded below. Existing diagnostics suffice. See [coverage receipt](docs/dev/RETRIEVAL_REACH.md#loadingmanager-property-coverage-lab-only).
- [x] Run the explicit LoadingManager.onProgress default question once through the real Worker implementation under Node with unchanged options. It remains `eligible_only`: absent from 48 candidates and eight selected chunks, required-passage gate 0/1, no receipt errors. Capture preceded grading; 104/104 focused diagnostic/grader tests pass. See [fresh query receipt](docs/dev/RETRIEVAL_REACH.md#explicit-loadingmanager-property-query-lab-only).
- [x] Explain the explicit property query's eligible-to-candidate loss: one real-core replay matches all 48 candidates and eight selected chunks from the Worker capture. The property has positive signal but ranks 871 before the fixed 48-record durable cap; expansion neither looks it up nor boosts it. Text-only 3/7 keyword overlap loses to `.addHandler`'s 5/7. 110/110 focused checks pass. See [admission receipt](docs/dev/RETRIEVAL_REACH.md#candidate-admission-trace-lab-only).
- [x] Test one opt-in lab route for exact qualified symbols using existing eligible path + heading before broad keyword admission. Five frozen requests ran once per arm through the Worker implementation under Node: qualified-property evidence 0/3 baseline → 3/3 lab, checked wrong scope empty, unqualified I1 unchanged. The unique lookup replaces the broad pool with one unchanged scored candidate before the existing selector; all displacement is recorded. 125/125 focused checks pass. See [qualified lookup receipt](docs/dev/RETRIEVAL_REACH.md#exact-qualified-lookup-lab-only). Production/default v2 is unchanged; no rollout is qualified.
- [x] Benchmark precise one-hop heading links separately from exact-symbol lookup. One frozen 27-query run compares no/current/precise expansion: positive evidence 0/3, 3/3, 3/3; precise rejects four missing/ambiguous Wiki/Markdown targets that current expansion delivers. Positive context is unchanged; four rejection controls remove 3,196 delivered UTF-8 bytes including citation framing. Wrong scope, 12-backlink distractor and no-link parity pass. 155/155 focused checks pass. See [one-hop receipt](docs/dev/RETRIEVAL_REACH.md#precise-one-hop-document-links-lab-only). Supplemental links are controlled fixtures; no production resolver or ranker change.
- [x] Compare current keyword overlap with frozen binary-presence BM25 using the same tokenizer, fields, admission, cap and selector, with expansion/vectors/qualified lookup disabled. Completed Worker-under-Node capture: evidence 1/5 → 2/5, only the held-out opacity caveat gains; LoadingManager.onProgress is candidate 4 but still unselected. No evidence-pass regression; wrong scope stays empty. 184/184 focused checks pass. See [lexical receipt](docs/dev/RETRIEVAL_REACH.md#keyword-overlap-versus-binary-bm25-lab-only), including the earlier citation-capture failure, separate setup/query costs and limited next-trial decision. No production default changed.
- [x] Run one additional frozen lexical trial without tuning: six fresh cases remain 4/6 complete in both arms, with zero gains and zero evidence-pass regressions. The predeclared qualification gate fails; retained direct-hit parity and wrong-scope controls pass. One Worker-under-Node invocation records all 16 search/get-context pairs before grading; 200/200 focused checks pass. Four complete cases use 42,332 → 36,010 framed bytes in aggregate, but Raycaster grows 740 bytes. Keep BM25 lab-only; H7's candidate-to-context loss is the next bounded diagnostic, not executed here. See [held-out receipt](docs/dev/RETRIEVAL_REACH.md#second-lexical-trial-frozen-held-outs-lab-only). Production defaults, prior experiments and consumer pins remain unchanged.
- [ ] Complete the remaining D1/I1 passage requirements before calling the reach gate passed. This batch does not establish browser execution or answer correctness.

The dated results below describe earlier batches and do not qualify the retrieval-reach change.

Updated 2026-11-06. The native GPU batch was published as `44712b39900a58604108fb512c7ac69e50193708`, following the retrieval repair in `a33bbcec7f179bca75334806680331b4a28f49b8`. This review, recheck, and cleanup repaired the two verified boundary defects below.

## Priority batch: GPU diagnostic lifetime and Worker vector keys — completed

**Ownership and stopping condition:** this repository owns both fixes. Preserve the native/software classification, public commands, frozen contracts, dependency pins, and verifier output paths. Finish when both defects have behavioral regressions, the browser unit lane and renewed native journey pass, the software-forced native attempt still fails with complete cleanup, and the local context route is valid. No performance optimization, graph-library change, public-media replacement, or release acceptance is selected.

- [x] **P2: bound the complete GPU diagnostic lifecycle.** Before repair, an in-memory probe with a five-millisecond timeout remained pending after forty milliseconds when either CDP session creation or detachment stalled. Only the protocol request had a deadline. **Done when:** waits for creation, request, and detachment are each bounded; unavailable evidence never qualifies native rendering; a late-created session is detached without requesting diagnostics; late replies cannot promote failure. **Result:** all nine GPU tests pass, including four new lifecycle regressions.
- [x] **P2: preserve all admitted Worker vector IDs.** Before repair, validating a JSON vector map containing `__proto__` dropped that own key, changed the output object's prototype to an array, and made a second validation reject it. **Done when:** `__proto__`, `constructor`, `toString`, and ordinary IDs survive validation, structured cloning, and JSON transport as own properties of a plain object, while malformed vectors remain rejected. **Result:** the new Worker regression and all neighboring tests pass; map construction now defines data properties through `Object.fromEntries`.
- [x] Run `node run.mjs test-browser-unit`. **Result:** exit 0; 85 application/core/Worker tests and 36 artifact/presentation tests, with contract synchronization, 44-file core boundaries, vendor integrity, Unicode checks, and typecheck passing.
- [x] Renew native capture proof and the software-forced rejection; inspect the four native images and verify receipt identities, image hashes, and resource cleanup. **Result:** `node run.mjs test-native-gpu` exits 0 with 55 checks and four hardware WebGL2 captures. With `LOCAL_BROWSER_SOFTWARE_WEBGL=1`, `node scripts/atlas_presentation.mjs --require-native-gpu` exits 1 as required, records SwiftShader, and keeps zero captures in its separate failed receipt. Both lanes record browser/server closure and real port release. Final source-bound receipts are renewed after this work-record update.
- [x] Update and validate the affected local Summary Bank route; verify every installed Gknome path remains ignored and untracked, then inspect the diff. **Result:** native context Audit passes all four groups, zero unmatched paths, and the 128 KiB budget; all 29 local Gknome paths remain ignored with zero tracked. The final diff is limited to the two fixes, their tests, and relevant documentation.

Current proof stays under the existing verifier-owned native and rejected-software paths. Baseline receipts and the four native images were retained before renewal under `D:\Compact_Evidence\rag-method-alpha\runs\review-cleanup-20261106\artifacts\baseline-native-gpu\` and `baseline-native-gpu-rejected-software\`. The same run's `summary.json` records the verified cleanup candidate; `publication.json` records closeout and the confirmed Git identity. Its cleanup captures and rejection receipt were preserved before closeout under `artifacts/verified-cleanup-native-gpu/` and `artifacts/verified-cleanup-native-gpu-rejected-software/`. Existing dependency/build outputs remain with their producers. No owned service is deliberately retained.

### Current review and recheck

The read-only phases started from clean `44712b3`; the prior review record is the 2026-10-23 review below, supplemented by the published 2026-10-24 native GPU batch. Native context `List` supplied the route map without writing packs. Reads covered the routed product/method guidance, native GPU classifier and capture journey, retrieval priorities, Worker request/client/runtime boundaries and tests, replay/context/import helpers, launcher cleanup, Lab HTTP/import/storage boundaries, and React search/report consumers. This is a repository-wide boundary review with deeper coverage of the changed owners, not a line-by-line dependency or release audit.

**Verified closed at the review baseline:** prior scope-priority inheritance and malformed-map findings remain repaired; replay cancellation, stale-source/modified-payload rejection, failed-journey cleanup, and active-listener ownership retain their implementation and regression coverage. The three retained presentation receipts matched baseline source fingerprint `6ffbc06f35685e1c4d87fadd56b59238f8be73d6913c4f42bef2baa3535db592`, artifact identity `5a16f04950cb91a171cfadf1ac8b39959a1386183546696aa0cd8c1f797cfcbd`, and all eight image hashes. Native admission revalidated all four hardware captures; the ordinary software run had 50 passing checks and the intentional software-native rejection remained failed with complete cleanup. These baseline receipts do not qualify changed source.

**New, selected above:** the GPU creation/detachment deadline gaps and prototype-like vector-key loss. No additional reproducible defect was established in the sampled Lab or launcher boundaries. The existing POSIX proof is historical; this pass does not rerun WSL or claim new backend, performance, WebGPU, physical-device, public-media, or release qualification.

The selected pass-down above is complete, with no remaining repair in this batch. Broader roadmap items remain separate. Historical results below describe their dated batches; the cleanup receipts above qualify the current source.

## Completed batch: native GPU rendering evidence (2026-10-24)

The previous batch has no remaining unchecked tasks. Native GPU rendering was its first remaining local proof gap. This pass qualifies the recorded host's WebGL2 path using the existing Atlas journey; performance targets, physical-device coverage, public-media replacement, and release acceptance remain separate decisions.

- [x] Add a native GPU task and record both the actual Atlas canvas renderer and Chromium GPU diagnostics. Preserve software and unverified classifications; require hardware evidence rather than inferring it from launch options or installed adapters.
- [x] Run `node run.mjs test-native-gpu`. **Done when:** all original presentation checks and the native checks pass, all four captures show a hardware WebGL2 renderer, current source/artifact identities match, the images are inspected, and browser/server/port cleanup is proven. **Result:** 55 checks and four captures pass on the RTX 4090 through ANGLE/D3D11; overview, source reader, evidence graph, and mobile images were inspected.
- [x] Verify a forced-software native attempt fails while recording successful owned cleanup. **Done when:** the native command exits nonzero, its separate receipt stays failed and identifies software rendering, and it cannot replace the native passing receipt. **Result:** exit 1, receipt `status: fail`, observed SwiftShader, zero captures; browser/server closure and port rebinding all pass.
- [x] Run the affected GPU regressions and neighboring browser unit/static checks. **Result:** all five new GPU regressions, the 84 application/core/Worker tests, existing artifact/presentation tests, contract synchronization, core/vendor/Unicode boundaries, and typecheck pass. The new portable task and local adapter dry runs reach the existing build/capture owners.

| Native GPU batch command | Result |
| --- | --- |
| `node --test modules/browser-rag-ts/tests/artifact/browser-gpu.test.mjs` | Exit 0; five regressions cover native admission, software/masked/conflicting evidence, bounded diagnostics, timeout, and protocol-session cleanup. |
| `node run.mjs test-browser-unit` | Exit 0; application/core/Worker and artifact/presentation checks pass, including the new GPU regressions. |
| `node run.mjs test-native-gpu` | Exit 0; builds and validates the current static artifact, then passes 55 checks and four native GPU captures. |
| `LOCAL_BROWSER_SOFTWARE_WEBGL=1 node scripts/atlas_presentation.mjs --require-native-gpu` | Expected exit 1; separate failed software receipt, with successful resource cleanup. The assignment is POSIX syntax; set the same environment variable explicitly in PowerShell. |
| `git diff --check` | Exit 0. |

Native evidence uses Node `26.5.0`, Playwright `1.62.0`, Chrome `155.0.8059.86`, and NVIDIA driver `32.0.16.1742`. The passing receipt and image hashes are under `.artifacts/proof/atlas-presentation/native-gpu/`; the negative receipt is under `native-gpu-rejected-software/`. These are declared subdirectories of the existing verifier-owned evidence root. Receipts bind the exact built source/artifact, and final captures are renewed after work-record changes. Public media and the release manifest remain unchanged. The batch qualifies this host's WebGL2 rendering, with no performance, WebGPU, physical-device, or release claim.

## Completed batch

- [x] Pull `origin/main` with `git pull --ff-only`: already up to date at `63666dc3783dfa600d92a4102a1d2008ad8907ae`. The starting checkout was clean; the completed changes below were subsequently published as `a33bbce`.
- [x] Fix scope-priority handling in the browser retrieval core. Valid `constructor`, `toString`, and `__proto__` scopes now receive their configured priority, or zero when absent, without inherited properties producing `NaN` scores. Normalization still rejects actual duplicate keys.
- [x] Reject non-object JSON scope-priority inputs with `ContractError`. Present values follow the frozen query schema's object requirement, including rejection of `null`; the Python function's optional `None` convenience is not a JSON-schema allowance.
- [x] Add five focused retrieval regressions and a Worker search/report regression. Before repair, the focused suite reproduced four failures; after repair, all five pass.
- [x] Document the Python 3.12 requirement for exhaustive adapter conformance in [Development](docs/DEVELOPMENT.md).

## Review and recheck coverage

At the start of the 2026-10-23 review, the checkout had no Summary Bank, repository AGENTS file, AI_PROVENANCE file, or previous TODO/review report. Context came from the manifests, READMEs, method/API contracts, implementation, consumers, tests, and recent commits; that review used direct reads. Later work uses the locally configured context bank. This is a bounded repository review, not a claim that every line or dependency was audited.

Reviewed browser retrieval, Worker validation/lifecycle, transactional imports, source/context access, graph coordination/replay, build identity, and verification tooling. An independent read-only review covered backend request/upload boundaries, persistence, React request cancellation, and query-report construction; it found no additional verified defect.

There was no formal previous review baseline. Recheck therefore used the specific fixes claimed by `512425e` and their current regressions:

- **Verified closed:** replay reentrancy/cancellation, stale-source and modified-payload capture rejection, failed-journey cleanup preserving failure, and Windows active-port ownership. The full Atlas journey passes on the current runtime changes.
- **New, now closed:** inherited scope-priority keys/non-finite scoring and missing core validation of malformed priority maps.
- **Follow-up verified closed:** POSIX `TIME_WAIT` rebinding and fresh source-bound Atlas presentation captures, as recorded below. Native-GPU behavior remains outside this batch; existing public screenshots qualify their recorded source only.

## Local verification

Windows PowerShell 7; Node `26.5.0`; Python `3.12.10` for locked Lab and adapter/browser checks. Initial standard-library contract/launcher checks also passed on Python `3.13.3`. Locked dependencies were prepared with `node run.mjs setup-browser` and `py -3.12 -B scripts/setup_lab.py`; dependency manifests and locks were not changed.

| Command | Result |
| --- | --- |
| `python -B scripts/rag_contract_validate.py` | Exit 0; 15/15 frozen retrieval cases. |
| `python -B scripts/rag_indexing_contract.py` | Exit 0; 12/12 frozen indexing cases. |
| `node modules/browser-rag-ts/scripts/test.mjs scopePriorities` | Exit 1 before repair (4 failed, 1 passed); exit 0 after repair (5 passed). |
| `node run.mjs test-browser-unit` | Exit 0; 84 application/core/Worker tests, 27 artifact/presentation tests, typecheck, contract synchronization, Unicode and core/vendor checks. |
| `py -3.12 -B scripts/browser_rag_adapter_conformance.py --prepared-module` | Exit 0; exhaustive Unicode and deterministic Python/Node adapter agreement. The initial `python -B` invocation exited 1 because default Python 3.13 differs from the owning 3.12 runtime; no tables were regenerated. |
| `.\.venv\Scripts\python.exe -B -m unittest discover -s tests` from `source/backend` | Exit 0; 159 tests run, one POSIX-only test skipped on Windows. Includes launcher regressions. |
| `npm --prefix source/frontend run test` | Exit 0; React typecheck and production build. Bundle-size warnings are not measured performance defects. |
| `py -3.12 -B scripts/browser_rag_smoke.py` | Exit 0; 44/44 Atlas checks and exact frozen Python/Node/actual-Worker comparisons. |
| `.\source\backend\.venv\Scripts\python.exe -B scripts/browser_smoke.py` | Exit 0; 11/11 Lab checks and validated exported report. |
| `node run.mjs build-browser` | Exit 0; static artifact, Worker bundle boundary, notices, payload/HTML/MIME checks, and source identity validated. |
| `node scripts/atlas_presentation.mjs` | Exit 0; 50/50 presentation checks and four captures reviewed. Used `LOCAL_BROWSER_SOFTWARE_WEBGL=1`. |

Both browser commands used `LOCAL_BROWSER_SOFTWARE_WEBGL=1`, Playwright `1.62.0`, and local Chrome `155.0.8059.86`. Receipts confirm Worker/browser/server cleanup, released ports, and Lab temporary-state removal. These checks preceded the guarded publication of `a33bbce`; no hosted checks ran.

Receipts remain in the repository's existing verifier-owned `.artifacts/proof/` paths, preserving their documented path contracts: `browser-rag-ts/browser.json`, `browser-rag-ts/adapter-conformance.json`, both three-way comparison reports, and `browser-smoke.json`. Prepared local dependencies and build outputs remain available for reruns. Public media and `PUBLIC_MANIFEST.json` were not regenerated; local builds remain unreviewed working-source artifacts.

## Accepted dropin/work batch — completed

The follow-up accepted the two outstanding proof items after checking current source and receipts. Prior scope-priority fixes remain verified complete; no separate architect feedback or research-inbox item was supplied or found. Work stayed in `rag-method-alpha` at the base commit recorded above, preserving the existing local edits. This batch owns this work-record update and the existing verifier output paths; no additional product-code change was needed.

- [x] Run `node run.mjs build-browser`, then `node scripts/atlas_presentation.mjs`; inspect the resulting four captures. **Done when:** all presentation checks pass against the current source fingerprint and actual images are reviewed. **Result:** 50 checks pass; overview, docked source reader, evidence graph, and mobile captures show readable content and reachable Search controls without pane overlap. The receipt at `.artifacts/proof/atlas-presentation/manifest.json` binds the exact captured source/artifact and image hashes. Public media was not replaced.
- [x] Qualify the POSIX launcher lane on an explicitly selected installed WSL2 distro or local POSIX host. **Done when:** the documented browser-runner, visual-run, and portable-runner tests pass, including real `TIME_WAIT` rebinding. **Result:** passed in `Codex-Compat-EOF`, Linux `6.6.87.2`, Python `3.10.12`, using the same mounted working tree at `/mnt/c/DevStuff/rag-method-alpha`.

The POSIX commands used `wsl.exe -d Codex-Compat-EOF --exec bash -lc` with `cd /mnt/c/DevStuff/rag-method-alpha` before each command:

| Linux command | Result |
| --- | --- |
| `python3 -B -m unittest discover -s source/backend/tests -p test_browser_rag_runner.py -v` | Exit 0; 7 passed, no skips, including real `TIME_WAIT` replacement-listener behavior. |
| `python3 -B -m unittest discover -s source/backend/tests -p test_visual_run.py -v` | Exit 0; 5 passed, no skips. |
| `python3 -B -m unittest discover -s source/backend/tests -p test_portable_runner.py -v` | Exit 0; 13 passed, one Windows-only process-group test skipped. |

The first selected distro, `Codex-Compat`, could not start because its registered `D:\WSL\Codex-Compat\ext4.vhdx` was missing (`Wsl/Service/CreateInstance/MountDisk/HCS/ERROR_PATH_NOT_FOUND`). The installed fallback supplied the required POSIX evidence; no WSL repair, installation, or configuration change was performed. That host issue does not block this repository batch.

No further repair or proof task remains in the completed 2026-10-23 batch. The selected 2026-10-24 native GPU batch is recorded above. Performance qualification, physical-device coverage, public-media replacement, and release acceptance remain separate scope. No graph-library change, frozen-contract rewrite, speculative optimization, or broader refactor is selected.
