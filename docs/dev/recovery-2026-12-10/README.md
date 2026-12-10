# Interrupted experiment recovery

This checkpoint recovers the unfinished combination/cache experiment from draft
PR #1 at `490d1fbe8ebf9a1e2c12aa0a34e02b3821b8b589`. The live branch was still
`codex/alpha-retrieval-reach`, owned by Shoozes, open and draft at inspection.

The recovered source was a partial tree without Git metadata. Comparing exact
Git blob hashes recovered 21 new lab files and two documentation edits; all 145
other recovered files match the remote base. A complete checkout supplies the
remaining baseline files. No missing reconstructed path is treated as a deletion.

## Preserved evidence

- [receipt.json](receipt.json) records the base, patch tree, source/fixture hashes,
  artifact sizes, verification results and remaining limits.
- [recovered.patch.gz](recovered.patch.gz) contains the exact reconstructed
  23-path delta before this recovery's documentation and provenance additions.
  Applying it to the base through a temporary Git index reproduces tree
  `6fb14d791f1d39a2f0e845b21fe582280d441498`.
- [frozen-fresh-proposal.json](frozen-fresh-proposal.json) is the original proposal
  bound by the frozen query fixture's SHA-256. It was outside the recovered tree.
- [historical-selector-replay.mjs](historical-selector-replay.mjs) is the original
  baseline selector producer. Its historical paths are preserved unchanged; it
  is an archived producer, not a portable command. The loss-selector and original
  contract receipts already embed their own complete producers.
- [original-focused-tests.tap](original-focused-tests.tap) is the interrupted
  session's surviving 274/274 log. [focused-tests.tap](focused-tests.tap) is the
  renewed 274/274 run on the complete base plus recovered source.
- [quality-audit.json](quality-audit.json) rechecks 128 paired Worker captures,
  859 selected source/citation chunks and 130 reconstructible response digests.
- [default-contracts.json](default-contracts.json) is a separate renewed receipt:
  15/15 retrieval and 12/12 indexing contracts, with lab hooks absent.
  [verify-default-contracts.mjs](verify-default-contracts.mjs) preserves the
  original producer logic with only its output path and command metadata changed.

The seven original experiment receipts remain under `docs/dev/`, byte-identical
to the recovered files. The 128-query quality campaign and 80-query scale
campaign were not repeated. The existing focused suite checks all 40 real-corpus
core phases against the original Worker captures, including selected text,
exact citations, candidates, scores and route decisions.

## Verify without rerunning the campaigns

From the repository root, with the repository's pinned TypeScript 5.9.3 available:

```sh
node modules/browser-rag-ts/scripts/retrieval-combination-audit.mjs --raw docs/dev/retrieval-combination.raw.json --report docs/dev/retrieval-combination.json
node --test --test-reporter=tap modules/browser-rag-ts/tests/artifact/retrieval-combination*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-lexical-bm25*.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-one-hop.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-qualified-lookup.test.mjs modules/browser-rag-ts/tests/artifact/retrieval-reach-evaluator.test.mjs
```

The contract producer deliberately refuses to overwrite its retained output.
For a new contract execution, use a disposable checkout and a new output path;
its recorded command source makes that change explicit. The quality and scale
runners likewise refuse to overwrite sealed captures.

## Result and next boundary

**The combined route still fails its frozen qualification gate.** H5 regresses;
recovery does not convert passing integrity checks into passing evidence quality.
The strongest broad-query arm in this sample is binary BM25 with the narrow
selector change. Unconditional link expansion causes H5/F5 displacement. The
next trial should preserve base selections and test bounded evidence completion,
with H5/F5 preservation and complete I2 as gates. Keep F6's method/event ambiguity
and H3's source-cap failure separate.

The small subset is deliberately evidence-seeded. The 50,000-record sets are
synthetic core stress, and the Worker limit remains 16,000. Caching preserves
measured output but retains a linear record scan. Browser transport, generated
answers, heterogeneous large vaults/databases and production latency remain
unqualified. Compact archives do not retain the full record stream or serialized
cache, so those recorded digests cannot be independently rebuilt from the
archive alone. Production source, scope checks, defaults, dependencies and other
repositories are unchanged by this recovery.
