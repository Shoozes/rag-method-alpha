# Knowledge Atlas · browser RAG

A browser-native TypeScript implementation of the frozen RAG indexing/retrieval method, with a graph-first documentation explorer. It runs in a Worker without Python, uploads, persistence, or a model call.

The bundled example contains 921 pinned Three.js/TSL API and guide documents. Local Markdown/text and Obsidian-folder imports use bounded source selection. Replacing the accepted corpus is transactional: invalid input and acknowledged cancellation preserve the previous corpus. Rendering has explicit source/chunk mappings, shared evidence selection, responsive camera ownership, and SVG/list recovery.

Keyword search recognizes unique compound filenames in imported documents. For example, `LoadingManager` and `loading manager` both prioritize `LoadingManager.md`. Duplicate stems among eligible documents receive no name preference. With expansion enabled, up to four directly linked sources share that preference. The browser supplies the existing record priority input, visible in the score breakdown. A result still needs a retrieval signal and must fit the requested scopes and context budget.

The browser importer assigns every local document to `browser:local`. For applications that index several scopes, [document search](src/application/documentSearch.ts) applies scope exclusions and authority filters before resolving search links. An excluded copy of `Gearbox.md` cannot intercept `[[Gearbox]]` or consume a citation slot. The original note retains its text, including links to unavailable files. A search leaves the full collection graph unchanged.

For API references, try `Texture.colorSpace` or `colorSpace on Texture`. A unique filename and member heading pair gets first choice in the candidate pool and final selection. A whole ticket code such as `Q154` or `OPS-243` in a heading also gets this preference. Groups of ticket matches large enough to fill the result list fall back to normal ranking. Current-version searches skip this ticket boost for archived material and for examples or drafts unless requested. These matches can come ahead of higher scoring prose and can include two sections from one source. All scope, per-source, result count and token limits still apply.

To connect documents, use Markdown links, wiki links, or a complete path from the imported root such as `guides/setup.md`. Plain paths must include a directory and extension and contain no spaces. Use `./` or `../` for paths relative to the citing document. A heading fragment such as `guides/setup.md#power` or `[[guides/setup#Power]]` targets a matching section. Markdown links and path-qualified wiki links require the named section to exist. A qualified wiki path never falls back to a similarly named file such as `guides-setup.md`. Whole-document Markdown links and plain paths prefer the first indexed level-one heading, then the first chunk.

Ticket queries can also match field declarations such as `Incident: OPS-243` in the document body. A prose mention can receive the same preference when its record has a current or historical source label and cites related evidence. Equally strong matches within the same version category use normal ranking. Explicit archive comparisons can favor one record from each version category. With expansion enabled, a preferred record's citations use the existing expansion budget.

For keyword queries asking about a current or active version, the browser uses English labels in paths, first indexed headings and status fields in the first chunk to favor current material over archived copies. Explicit historical comparisons skip this preference. These labels are hints and cannot verify which version is authoritative.

With expansion enabled, the browser follows citations through intermediate sections within the same four-target priority budget. When more than 48 chunks match and a guide links to multiple branches, the browser can direct priority toward their destinations and downrank passages matching only very common terms.

A selected guide can bring related sections from the candidate pool into the results by replacing lower-priority matches. This requires either a selected target or a selected upstream citation with independently matching targets. The browser keeps the original selection if the revised set cannot fit the same number of results within the token and per-source limits.

From the repository root:

```text
node run.mjs setup-browser
node run.mjs browser-rag-run
```

The setup task explicitly installs this module's locked dependencies. From this directory, `npm run dev` also starts Vite directly. Run `npm run typecheck`, `npm test`, or `npm run build` with prepared dependencies; no run/test/build command installs them.

`src/core/` owns the independent method implementation. `src/worker/` owns its typed lifecycle and operation boundary. `src/application/` owns local file loading, source/context access, graph projection, renderer, and trace presentation. `src/presentation/` owns bounded replay of accepted graph state, without changing indexing or scoring. `demo/` owns the landing page and explorer. The separately reusable graph dependency is pinned under `vendor/`; its API never affects retrieval order.

Motion Studio offers **Replay build** and **Quiet** mode; operating-system reduced motion takes priority. The first-party node-scale helper is an MIT snapshot of [`tsl-smooth-graph-alpha`](https://github.com/Shoozes/tsl-smooth-graph-alpha/blob/2421a5938f73be86a774d1fd870d20c20cf1d5c0/examples/showcase/examples/runtime/node-spawn-motion.js). Native TSL rendering and the accessible SVG/list route use the same accepted graph and actual ranked evidence.

Generated contract snapshots and Python-compatible Unicode tables are shipped and checked against the frozen sources. Expected fixture data stays out of the production Worker bundle. Public artifact staging binds the actual source SHA-256 manifest and runtime notices; [release documentation](../../docs/RELEASE.md) explains ancestry-only fields in older report envelopes.

See [development commands](../../docs/DEVELOPMENT.md) for the explicit Python/Node/Worker browser journey and static output. Browser viewport emulation is not physical-device qualification; persistence, model-backed semantics, and unrestricted corpus sizes are outside the demonstrated release.
