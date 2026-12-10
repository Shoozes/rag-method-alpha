# Conditional completion after Arm C — lab checkpoint

## Decision

The frozen post-selection trial **passes**. Arm C plus one conditional, precise
completion passage supplies both I2 requirements and one fresh missing requirement
(N1), while H5, F5 and the fresh already-complete control remain byte-identical.
Every base pick and citation stays in its original position. No complete case is
lost, no target crosses the admitted scope boundary, and neither delivery cap is
exceeded. This is a bounded evidence-delivery result, not a production rollout or
a claim that all retrieval failures are solved.

The live draft head was checked at `ac77a2ffc62018a5db425c518ea0f11956cc0ebd`.
The experiment reuses five exact Arm C captures from that checkpoint and executes
only four fresh Worker searches and one real-core scope-control search. The
historical 128-query quality and 80-query cache/scale campaigns are not repeated.
The [prior recovery receipt](recovery-2026-12-10/receipt.json), seven original
experiment receipts, production source and scorer inputs remain unchanged.

## Frozen comparison

Both arms use the existing binary-presence BM25 parameters and normalization,
tokenizer, record fields, admitted records, candidate cap, k8 selector and two
chunks per source. Arm C removes only the hard unseen-source veto. Link expansion,
qualified-symbol routing and semantic retrieval remain disabled in the base.
No scoring parameter, semantic weight or production default changes.

The [source-only fresh proposal](retrieval-completion-fresh-proposal.json) was
selected without running or viewing fresh-query rankings. The [input plan](../../modules/browser-rag-ts/tests/fixtures/retrieval-completion.json),
[exact evaluator spans](../../modules/browser-rag-ts/tests/fixtures/retrieval-completion-expected.json)
and all nine new source/test/input files were [sealed together](retrieval-completion-freeze.json)
before the first fresh retrieval. The runner refuses changed frozen bytes and
refuses to overwrite a capture. Each full, cited base is written and synchronized
before completion begins. The raw capture is synchronized before the new evaluator
is parsed. Evaluator labels and required passage IDs never enter retrieval.

The trigger is deliberately mechanical:

1. Inspect only the finished base's selected method passages. The query's normalized
   whole identifier tokens must name that method's file-stem owner and member.
2. Require exactly one distinct explicit heading referral introduced by sentence-initial
   `Use` or `See`, or line-initial `**Overrides:**`. Code, images and `See also` do
   not qualify. Exact duplicate referrals collapse; multiple distinct referrals stop.
3. Resolve through the unchanged precise resolver against already scope/authority-filtered
   identity and heading metadata. The target must be one unambiguous, cross-source
   heading that is not already selected and does not exceed the two-per-source cap.
4. Fetch at most one indexed passage, recheck admission, bind its exact source citation,
   and append it whole only if it fits. Otherwise return the exact base delivery.
   There is no eviction, reranking, truncation, second hop or retry.

Here a gap means an absent explicitly referred heading, not an evaluator verdict
or general semantic completeness classifier. The result supports that narrow
rule for these cases only.

The original **1,800 estimated-context-unit** limit is retained, using the actual
production estimator, including record metadata. A separate **16,384-byte cap**
for the complete context packet plus citation frame was frozen for both arms.
These are distinct measures; 1,800 units does not mean a 7,200-byte fully framed
packet. Base selection remains k8; completion can deliver at most a ninth passage.
An already over-budget base would remain unchanged and fail the gate.

## Exact delivered evidence

Counts below refer to frozen, source-bound requirements actually present in the
delivered, cited chunks. Candidate rank and source-file hits receive no credit.

| Case | Base evidence | With completion | Framed UTF-8 bytes, base → final | Extra passage reads | Resolver ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| I2 — BufferGeometry.lookAt | 1/2 | **2/2** | 6,806 → 7,955 | 1 | 1.690 |
| H5 — Raycaster back-face caveat | 1/1 | **1/1, unchanged** | 10,388 → 10,388 | 0 | 0 |
| F5 — RenderTarget.dispose | 1/1 | **1/1, unchanged** | 7,202 → 7,202 | 0 | 0 |
| N1 — WebXRManager depth-mesh referral | 1/2 | **2/2** | 7,322 → 8,264 | 1 | 1.761 |
| N2 — BloomPass.render/base obligation | 0/2 | 0/2, unchanged | 8,140 → 8,140 | 0 | 0 |
| N3 — Vector3.normalize, already complete | 1/1 | **1/1, unchanged** | 7,912 → 7,912 | 0 | 0 |
| N4 — ViewHelper.dispose ambiguity control | 0/2 | 0/2, unchanged | 7,365 → 7,365 | 0 | 0 |
| N5 — N1 with linked target out of scope | 1/2 | 1/2, unchanged | 7,322 → 7,322 | 0 | 1.729 |
| H3 — PerspectiveCamera near-zero diagnostic | 0/1 | 0/1, unchanged | 8,185 → 8,185 | 0 | 0 |
| F6 — CCDIKHelper.dispose diagnostic | 1/2 | 1/2, unchanged | 9,098 → 9,098 | 0 | 0 |

I2 preserves `api/BufferGeometry.md:253–255` and adds the parent-scale limitation
in `api/Object3D.md:414–418`. N1 preserves `api/WebXRManager.md:85–91` and adds the
plane-mesh/depth-texture explanation in `api/WebXRDepthSensing.md:37–45`. Both added
passages were absent from the base candidate pool, so these are actual delivered
evidence gains. The citations bind the entire selected chunks to the unchanged
source revision `ca55f6ec6ba3fa714397a1e4d6805624e8e39fe2`.

N2 is still incomplete: neither the BloomPass.render requirement nor its Pass.render
obligation entered the candidate pool. No selected owner method means no trigger.
The rule is left unchanged after observing this miss.

Across all ten main rows, complete cases rise from 3 to 5 and framed delivery rises
from 79,740 to 81,831 bytes: **2,091 added bytes for two complete-evidence gains**.
That aggregate includes deliberate failure/scope controls and separate diagnostics;
it is not an accuracy estimate for a real query distribution. The four fresh
Worker questions rise from one complete case to two; the separately labeled core
scope control is not a fifth Worker quality case. The predeclared gate also
requires at least one fresh N1/N2 gain and passes through N1.

## Controls and separate diagnostics

The unmodified Worker assigns every imported document to `browser:local`; it does
not accept per-document scope overrides. That was discovered in source inspection
before freezing or executing any fresh query. N5 therefore uses the real core with
the exact same frozen query and options, changing only WebXRDepthSensing's scope to
`completion:denied`. Source text and stored record IDs stay unchanged. The admitted
view excludes its 11 records, including the target. The selected public referral
is preserved, the real resolver rejects the missing admitted target, and no target
body is read. The fixture records this pre-execution lane correction explicitly.

N4's native Worker base never selects ViewHelper.dispose, so its native no-op alone
does not exercise the ambiguous resolver. Four separately labeled source-anchored
controls use actual indexed passages, without claiming new retrieval success:

| Control | Actual condition | Decision | Reads / delivery change |
| --- | --- | --- | --- |
| AC0 | N1 owner and target both selected | `already_selected` | 0 / none |
| AM0 | ViewHelper.dispose selected; Object3D.dispose is both method and event | `ambiguous_heading` | 0 / none |
| SC0 | N1 owner selected; target denied by real scope | `not_eligible_or_missing_document` | 0 / none |
| F6_AM0 | CCDIKHelper.dispose selected; same method/event collision | `ambiguous_heading` | 0 / none |

H3 remains a separate selector/source-cap miss: its required near-plane passage is
in the candidate pool but not delivered; the earlier selector replay attributes
this to the two-chunks-per-source cap. No cap was relaxed here. F6's original
Arm C result delivers the Object3D caveat but never admits the CCDIKHelper.dispose
anchor to candidates, so completion does not trigger. F6_AM0 separately proves
that presenting that anchor still cannot silently choose between the method and
event. Neither diagnostic is relabeled as complete.

Synthetic focused tests additionally cover budget equality and overflow, UTF-8
and citation framing, multiple referrals, no second hop, source caps, invalid
identities, scope exclusion and callback failures. Source controls and these unit
tests do not establish an exhaustive authority-policy or permission matrix; this
corpus lane retains `authority_policy=all`.

## Costs and their limits

The corpus is the unchanged 921-document, 10,967-record pack. Its SHA-256 is
`226d56cf321ce542f3cba84e86193c74b55c61d4adcc6860e1f22fd2e2dc8a0c`.
Full and denied metadata views contain 10,967 and 10,956 descriptors. A resolver
call scans the admitted heading view; its size is recorded, but exact comparison
counts are not instrumented.

| Added read | Passage body bytes | Additional framed bytes | Production estimated units, base → final | Source binding bytes | Whole helper ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| I2 | 374 | 1,149 | 471 → 597 | 21,056 | 60.516 |
| N1 | 162 | 942 | 553 → 628 | 1,160 | 35.678 |

The two logical indexed-passage reads total 536 body bytes. Each separately binds
against one already-loaded full source document, totaling 22,216 source bytes
consulted. They are in-memory accesses, not measured disk I/O or remote downloads.
The read callback's 2.107/1.699 ms includes citation binding and its synchronized
receipt write. The complete helper timing also includes cloning/validating the
admitted heading view, trigger handling and output checks; it excludes initial
base sealing and final raw/report writes. Per-main-case helper time is
26.774–60.516 ms, median 30.074 ms. Reporting only the 1.690/1.761 ms resolver cost
would hide most of this instrumented overhead. Even no-trigger calls currently
validate the full metadata view.

One-time lab setup is separate: compilation/typecheck 1,782.160 ms; full and denied
core imports/construction 3,975.485 and 3,721.180 ms; heading-view builds 8.334 and
7.778 ms. The actual Worker import takes 3,801.577 ms. Fresh Worker search times
are 1,409.224–1,584.289 ms; the core scope-control search takes 1,311.996 ms.
These use the unchanged uncached Arm C path. Reused baseline timings remain
explicitly historical and are never added to new completion timings.

This is one instrumented Node execution, not a browser transport measurement,
latency percentile, model-token claim or heterogeneous large-vault benchmark.
The previous cache/scale receipts are reused, not requalified as completion
measurements. The result supports the compact composition of frozen Arm C and
conditional completion when the selected anchor exists. It does not prove that
this is globally minimal, nor that the current per-call metadata scan is the
best implementation for a large vault.

## Preserved proof and reproduction

The independent audit reimports the pinned sources, verifies both full indexed
record streams and admitted heading views, rebinds every selected/read chunk and
citation, preserves the parent C identities, and checks durable base/read/output
journal payloads. It verifies 69 ordered events and six reconstructible full
Worker-response hashes. Compacted search/load/full-core response digests cannot
all be recomputed from their compact forms and are not claimed as fully replayed.

The final focused suite passes **315/315**, with zero failed, cancelled or skipped:
274 existing checks and 41 new completion/runner/auditor checks. It includes
negative mutations of the saved proof and an independent audit of this new capture
with **zero retrieval queries and zero Worker requests**. Production typecheck
covers the same 44 source files. All 72 production sources and 78 pinned
implementation-manifest files match the parent. The earlier 15/15 retrieval and
12/12 indexing contract receipts are retained at unchanged source identity; they
are not represented as freshly rerun in this trial.

- [Checkpoint/source/test receipt](retrieval-completion-checkpoint.json)
- [Frozen inputs and implementation hashes](retrieval-completion-freeze.json)
- [Full raw journal and sealed contexts](retrieval-completion.raw.json)
- [Independent evidence/byte/control report](retrieval-completion.json)
- [315-test TAP log](retrieval-completion-tests.tap)
- [Setup-only preflight](retrieval-completion-preflight.json)
- [Bounded execution log](retrieval-completion-run.log)

The execution command below was run once after freezing. It refuses to replace
retained output. Use the audit command for verification of the existing capture;
it performs source reindexing but no retrieval.

```sh
node modules/browser-rag-ts/scripts/retrieval-completion-run.mjs --output docs/dev/retrieval-completion
node modules/browser-rag-ts/scripts/retrieval-completion-run.mjs --audit --raw docs/dev/retrieval-completion.raw.json --report docs/dev/retrieval-completion.json
node --test --test-reporter=tap modules/browser-rag-ts/tests/artifact/retrieval-completion*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-combination*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

**Next boundary:** retain this passing completion rule. Use the frozen N2 miss to
inspect owner-method admission before proposing another retrieval capability.
Keep H3's source cap and F6's method/event ambiguity as independent tasks. For a
future efficiency pass, any reused/accelerated heading lookup must preserve this
exact result and rejection behavior across scoped views before measuring small
and large vaults. None of those follow-ups is executed in this checkpoint.
