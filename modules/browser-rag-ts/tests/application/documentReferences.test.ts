import assert from "node:assert/strict";
import test from "node:test";
import { resolveDocumentReferences } from "../../src/application/documentReferences.js";
import { indexDocument } from "../../src/core/indexing/indexDocument.js";

const API_METHOD_HEADING = ".lookAt( x : number | Vector3, y : number, z : number )";
const API_DOCUMENT = [
  "# Object3D",
  "Base class for 3D objects.",
  "### .removed",
  "This object was removed from its parent.",
  "### .rotation : Euler",
  "Local rotation represented as Euler angles.",
  `### ${API_METHOD_HEADING}`,
  "Rotates the object to face a point in world space.",
  "This method does not support objects having non-uniformly-scaled parent(s).",
  "### .lookAtTarget( target : Vector3 )",
  "An unrelated method with a similar name.",
  "### .rotateX( angle : number )",
  "Rotates the object about its local X axis.",
].join("\n");

function indexMarkdown(content: string, path: string) {
  return indexDocument(content, { format: "markdown", path, pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
}

test("standard relative Markdown links resolve to the requested source section", async () => {
  const owner = await indexDocument("# TextureLoader\nUses [Loader.load](Loader.md#load).", { format: "markdown", path: "api/TextureLoader.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const target = await indexDocument("# Loader\n## load\nLoads a resource.\n## parse\nParses it.", { format: "markdown", path: "api/Loader.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences([...owner.records, ...target.records]);
  const linked = records.find((record) => record.source_id === owner.source_id);
  const load = records.find((record) => record.source_id === target.source_id && record.metadata.heading === "load");
  if (!linked || !load) throw new Error("expected linked records were not indexed");
  assert.deepEqual(linked.references, [load.id]);
});

test("external Markdown links remain prose and do not create graph edges", async () => {
  const source = await indexDocument("# Links\nRead [upstream](https://threejs.org).", { format: "markdown", path: "manual/links.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  assert.deepEqual(resolveDocumentReferences(source.records)[0]?.references, []);
});

test("fragment-only Markdown links resolve within the owning document", async () => {
  const source = await indexDocument("# Guide\nSee [cleanup](#cleanup).\n## cleanup\nDispose every owned resource.", { format: "markdown", path: "manual/guide.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences(source.records);
  const guide = records.find((record) => record.metadata.heading === "Guide");
  const cleanup = records.find((record) => record.metadata.heading === "cleanup");
  if (!guide || !cleanup) throw new Error("expected same-document sections were not indexed");
  assert.deepEqual(guide.references, [cleanup.id]);
});

test("malformed link escapes do not reject a vault or hide valid references", async () => {
  const source = await indexDocument("# Guide\nSee [bad path](bad%ZZ.md), [bad fragment](#bad%ZZ), and [progress](#100%25-ready).\n## 100% ready\nProgress is complete.", { format: "markdown", path: "guide.md", pocket: "browser", scopes: ["browser:local"], authority: "workspace_record" });
  const records = resolveDocumentReferences(source.records);
  const guide = records.find((record) => record.metadata.heading === "Guide");
  const progress = records.find((record) => record.metadata.heading === "100% ready");
  if (!guide || !progress) throw new Error("expected percent-bearing heading was not indexed");
  assert.deepEqual(guide.references, [progress.id]);
});

test("short API method anchors resolve the signature section with its limitation", async () => {
  const owner = await indexMarkdown("# BufferGeometry\nUse [Object3D#lookAt](Object3D.md#lookAt) for typical real-time mesh rotation.", "api/BufferGeometry.md");
  const target = await indexMarkdown(API_DOCUMENT, "api/Object3D.md");
  const records = resolveDocumentReferences([...owner.records, ...target.records]);
  const linked = records.find((record) => record.source_id === owner.source_id);
  const lookAt = records.find((record) => record.source_id === target.source_id && record.metadata.heading === API_METHOD_HEADING);
  if (!linked || !lookAt) throw new Error("expected API method sections were not indexed");
  assert.deepEqual(linked.references, [lookAt.id]);
  assert.ok(lookAt.text.includes("This method does not support objects having non-uniformly-scaled parent(s)."));
});

test("typed property anchors retain the existing unmatched-fragment fallback", async () => {
  const owner = await indexMarkdown("# Mesh\nUse [rotation](Object3D.md#rotation).", "api/Mesh.md");
  const target = await indexMarkdown(`${API_DOCUMENT}\n## lookAt\nAn overview of the method.`, "api/Object3D.md");
  const records = resolveDocumentReferences([...owner.records, ...target.records]);
  const linked = records.find((record) => record.source_id === owner.source_id);
  const rotation = records.find((record) => record.source_id === target.source_id && record.metadata.heading === ".rotation : Euler");
  const fallbackId = target.records.map((record) => record.id).sort()[0];
  if (!linked || !rotation || !fallbackId) throw new Error("expected API property sections were not indexed");
  assert.ok(fallbackId !== rotation.id, "fixture must distinguish fallback from the typed property");
  assert.deepEqual(linked.references, [fallbackId]);
});

test("exact ordinary and full-heading anchors take priority over API member aliases", async () => {
  const owner = await indexMarkdown("# Guide\nRead [overview](Object3D.md#lookAt) and [signature](Object3D.md#lookat-x-number-vector3-y-number-z-number).", "api/Guide.md");
  const target = await indexMarkdown(`${API_DOCUMENT}\n## LOOKAT\nReference for the scene orientation method.`, "api/Object3D.md");
  const records = resolveDocumentReferences([...owner.records, ...target.records]);
  const linked = records.find((record) => record.source_id === owner.source_id);
  const overview = records.find((record) => record.source_id === target.source_id && record.metadata.heading === "LOOKAT");
  const signature = records.find((record) => record.source_id === target.source_id && record.metadata.heading === API_METHOD_HEADING);
  if (!linked || !overview || !signature) throw new Error("expected competing heading sections were not indexed");
  assert.ok(signature.id < overview.id, "fixture must put the member alias before the exact heading in ID order");
  assert.deepEqual(linked.references, [overview.id, signature.id]);
});

test("partial API member names retain the deterministic unmatched-fragment fallback", async () => {
  const owner = await indexMarkdown("# Guide\nRead [partial](Object3D.md#look), [missing](Object3D.md#missing), and [document](Object3D.md).", "api/Guide.md");
  const target = await indexMarkdown(API_DOCUMENT, "api/Object3D.md");
  const fallbackId = target.records.map((record) => record.id).sort()[0];
  const lookAt = target.records.find((record) => record.metadata.heading === API_METHOD_HEADING);
  if (!fallbackId || !lookAt) throw new Error("expected fallback and API sections were not indexed");
  assert.ok(fallbackId !== lookAt.id, "fixture must distinguish fallback from the API method");
  for (const candidates of [target.records, [...target.records].reverse()]) {
    const records = resolveDocumentReferences([...owner.records, ...candidates]);
    const linked = records.find((record) => record.source_id === owner.source_id);
    if (!linked) throw new Error("expected linking section was not indexed");
    assert.deepEqual(linked.references, [fallbackId]);
  }
});
