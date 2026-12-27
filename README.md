# RAG Method

See how a search becomes context. Follow the links between source documents or inspect what a small model remembers from a conversation.

| [Open Knowledge Atlas](https://shoozes.github.io/rag-method-alpha/) | [Open Memory Chat](https://shoozes.github.io/rag-method-alpha/model-chat/?memory=1) |
| :--- | :--- |
| [![Knowledge Atlas showing connected sources for a TextureLoader search](docs/media/demo-atlas.png)](https://shoozes.github.io/rag-method-alpha/) | [![Memory Chat with the Memory button, a draft field and the option to load a local model](docs/media/demo-chat.png)](https://shoozes.github.io/rag-method-alpha/model-chat/?memory=1) |
| Fly through a 3D map of 921 Three.js documents. Select a result to read the exact passage. No model required. | Chat with an on-device model. Open **Memory** to explore saved passages and the connections between them. |

Switch demos in the header. On small screens, look for **Atlas** and **Chat**. A small arrow means the other demo will open in a new tab to keep your work in place. Your vault and chat stay separate.

Memory Chat is an experimental preview. You can explore **Memory** before loading the model. **Load model** downloads 153.4 MB on first use, or you can choose a matching local file. Chat history and memory stay in your browser. The model can miss details, so check the linked sources.

## Explore Knowledge Atlas

[Open the live Knowledge Atlas](https://shoozes.github.io/rag-method-alpha/) to watch a sample search light up the 3D graph. The example uses 921 pinned Three.js and TSL documents. Select a point to read its source or switch **Graph** to **Evidence** to explore individual excerpts and their references. You can also select your own bounded Markdown/text files or an Obsidian folder. Selected files stay in the browser Worker session: there is no upload, database, or model call.

Explore the [vault overview](docs/media/rag-method-evidence-workbench.png), [evidence graph](docs/media/rag-method-evidence-graph.png), [source reader](docs/media/rag-method-source-reader.png), and [mobile layout](docs/media/rag-method-evidence-mobile.png). Capture details are available for the [two demo previews](docs/media/demo-previews.json) and the [Atlas views](docs/media/atlas-presentation.json).

Use Node.js 22.12 or newer with npm. Dependency setup is an explicit action:

```text
node run.mjs setup-browser
node run.mjs run-browser
```

Open the loopback URL printed by Vite to start the same demo locally. The root menu is also available through `run.cmd` on Windows or `node run.mjs` in a terminal. Use `node run.mjs --list` to inspect tasks and `--dry-run` to inspect their commands.

Drag to orbit, Shift-drag to pan, and scroll or pinch to zoom. **Orbit** rotates the camera automatically. Select a node and choose **Center selection** to orbit around it. **Overview** returns to the full graph.

As the atlas fills in, colored lights travel along the curves. **Search** flies you from one ranked result to the next behind a gold particle. In **Vault**, it follows folder links. In **Evidence**, it can cross document references or move between excerpts of the same note. If two results have no connecting path in the visible graph, the camera pulls back and enters the next group without drawing a link.

Drag or zoom to take over mid-flight. **Skip flight** returns to your starting view, and **Replay trace** repeats the trip. Turn off **Follow results** in **Motion Studio** to watch the lights from a fixed camera. **Quiet** and reduced-motion preferences stop automatic movement. The animation leaves ranking and context unchanged. [Camera controls and first steps](docs/user/SETUP.md#browser-documentation-explorer)

## How the browser pipeline works

RAG Method defines the language-neutral `rag-indexing-v1` and `rag-behavior-v2` contracts, a Python reference implementation, and a browser-native TypeScript implementation. The reusable `@ours/forcegraph-tsl` library provides graph layout and rendering.

![RAG Method infographic: selected files, local Worker indexing, scoped ranking, and ordered context; graph presentation is a separate consumer](docs/media/retrieval-flow.svg)

The diagram describes the default browser application, not model inference. The graph presents indexed relationships and accepted result IDs. It does not determine retrieval scores or hold back the context packet. [Text explanation and boundaries](docs/METHOD.md).

## Graphs and the search-scan companion

Atlas packs real path families into distinct neighborhoods, highlights accepted relationships with smooth curves, and docks evidence beside the desktop graph instead of covering Search. On narrow screens, the graph, query, and evidence stack in normal page flow. The landing preview retains its original image ratio.

The separate [TSL Search scan example](https://github.com/Shoozes/tsl-smooth-graph-alpha/tree/caa8b5033fcca94dd2d0292628c49851ec4f38b3/examples/showcase/examples/search-scan) demonstrates the spider-like scanner, planted contacts, seekable replay, and camera handoffs. It is a **synthetic presentation example**, not a screenshot of RAG Method and not part of the pinned package's public exports.

RAG still owns search, ranked order, source IDs, and context. A future scanner integration must consume already accepted IDs, preserve repeated group visits and cancellation guards, and never delay results behind animation. The current Atlas improvements do not claim that the scanner prefab is integrated.

## Explore the local Lab

RAG Method Lab pairs a bounded FastAPI backend with a React frontend. Load its built-in synthetic collection, compare retrieval modes, inspect backend-owned scores and source provenance, select evidence in the graph, and export a validated query report. Advanced tools disclose detailed controls while the initial view stays focused on the query and evidence.

The locked backend setup is tested with **Python 3.12**. NumPy `2.5.1` in `requirements.lock` requires Python 3.12 or newer; the range-based development manifest has a separate `>=3.10` runtime declaration. Start with the [setup guide](docs/user/SETUP.md).

## Read and verify

- [Method and ownership](docs/METHOD.md): frozen contracts, reference behavior, and application boundaries.
- [Setup and user journeys](docs/user/SETUP.md): browser explorer and local Lab.
- [Development commands](docs/DEVELOPMENT.md): tests, builds, conformance, and corpus maintenance.
- [Release and redistribution](docs/RELEASE.md): source fingerprints, public-surface policy, and licenses.
- [Backend integration contract](docs/dev/RAG_CONTRACT.md): routes, limits, authentication, and storage.

`node run.mjs test-browser-unit` checks the browser implementation; `node run.mjs test-method` runs the frozen Python conformance cases. The focused Atlas capture journey uses the built static application and an installed Chromium browser:

```text
node run.mjs build-browser
node scripts/atlas_presentation.mjs
```

Use `--update-media` only to replace public screenshots after that journey passes, then review the actual images. The command rejects stale builds and edited payloads; rebuild after source or media changes. The script does not install dependencies or download a browser. See [presentation verification](docs/DEVELOPMENT.md#atlas-presentation-and-public-media) for capture provenance, replay checks, and the full three-runtime browser journey.

Browser journeys are explicit tasks and use an installed local Chromium browser when available. Run/test/build tasks do not install packages, fetch documentation, or download models.

Knowledge Atlas and the local Lab demonstrate retrieval and context assembly without a model. Memory Chat is hosted separately and is outside the Atlas build and test commands above. Semantic model setup, authenticated remote browser access, persistence in the browser explorer, and large-corpus performance are outside this release's demonstrated scope.

MIT licensed. The pinned graph archive, Three.js runtime, and redistributed Three.js documentation retain their own MIT notices. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
