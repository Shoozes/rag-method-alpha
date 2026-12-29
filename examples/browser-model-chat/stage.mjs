// Assemble the editable chat modules with the published standalone runtime.
// Only the pinned public Pages commit supplies unchanged browser assets.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = dirname(fileURLToPath(import.meta.url));
const base = 'e587e982947072426844e26e053eb1f13e91b3d2';
const baseline = '9d999607ce9e9d085882c460dd210e7bf03cefc4745d8a6c78c235934b741692';
const hash = data => createHash('sha256').update(data).digest('hex');
const identity = value => hash(JSON.stringify(value));
const descriptor = (path, data) => ({ path, bytes: data.length, sha256: hash(data) });

export const changes = [
  'app.mjs',
  'memory/automatic-context.mjs', 'memory/automatic-memory.mjs', 'memory/context.mjs',
  'memory/recall.mjs', 'memory/grounding.mjs', 'memory/fields.mjs', 'memory/followups.mjs', 'memory/phrasing.mjs',
  'memory/connections.mjs', 'memory/constellation.mjs',
  'memory/panel.mjs', 'memory/panel.css',
];

export function readBase() {
  const read = name => execFileSync('git', ['--no-optional-locks', '--no-replace-objects', 'cat-file', 'blob',
    base + ':model-chat/' + name], { cwd: home, maxBuffer: 32 * 1024 * 1024 });
  const { identitySha256, ...original } = JSON.parse(read('site-manifest.json'));
  if (identitySha256 !== baseline || identity(original) !== baseline) throw Error('Unexpected Memory Chat release.');
  const assets = new Map();
  for (const file of original.files) {
    const bytes = read(file.path);
    if (bytes.length !== file.bytes || hash(bytes) !== file.sha256) throw Error('Changed release input ' + file.path);
    assets.set(file.path, bytes);
  }
  return { original, assets };
}

export function assemble({ original, assets } = readBase()) {
  const result = new Map(assets);
  for (const name of changes) result.set(name, readFileSync(join(home, name)));
  const files = [...result.keys()].sort().map(name => descriptor(name, result.get(name)));
  const updated = files.filter(file => changes.includes(file.path));
  const memoryUpdate = { base, baseline, files: updated, fingerprint: identity(updated) };
  const body = { ...original, files, memoryUpdate };
  const manifest = { ...body, identitySha256: identity(body) };
  result.set('site-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return { files: result, manifest };
}

export function stage(directory) {
  const { files, manifest } = assemble();
  mkdirSync(directory);
  for (const [name, bytes] of files) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: 'wx' });
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Supply a new output directory for the standalone chat.');
  const manifest = stage(resolve(process.argv[2]));
  console.log('Memory Chat', manifest.identitySha256, manifest.files.length, 'verified files');
}
