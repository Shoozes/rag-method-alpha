import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './browser_runtime.mjs';
import { assertCaptureSource } from './capture_source.mjs';
import { readBrowserGpu, readCanvasGraphics, requireNativeGraphics } from './browser_gpu.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODULE = join(ROOT, 'modules/browser-rag-ts');
const SITE = join(MODULE, '.artifacts/release/browser-rag-ts');
const require = createRequire(join(MODULE, 'package.json'));
const { chromium } = require('playwright');
const updateMedia = process.argv.includes('--update-media');
const requireNativeGpu = process.argv.includes('--require-native-gpu');
const softwareRequested = process.env.LOCAL_BROWSER_SOFTWARE_WEBGL === '1';
if (process.argv.slice(2).some(arg => !['--update-media', '--require-native-gpu'].includes(arg))) {
  throw new Error('Supported options: --update-media, --require-native-gpu. Build the browser application first.');
}
const OUTPUT = join(ROOT, '.artifacts/proof/atlas-presentation', requireNativeGpu
  ? (softwareRequested ? 'native-gpu-rejected-software' : 'native-gpu') : '');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
await realpath(SITE);
const sourceIdentity = await assertCaptureSource(ROOT, SITE);
await mkdir(OUTPUT, { recursive: true });
const server = createServer(async (request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const file = await realpath(resolve(SITE, `.${path.endsWith('/') ? path + 'index.html' : path}`));
    const inside = relative(SITE, file);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('outside artifact');
    const content = await readFile(file);
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch { response.writeHead(404); response.end('Not found'); }
});
await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
const serverPort = server.address().port;
const origin = `http://127.0.0.1:${serverPort}`;
const checks = [];
const captures = [];
const errors = [];
const matrix = [];
let browser;
let runtime = {};
let failure;
const termination = { browser_closed: false, server_closed: false, server_port_released: false };
const check = (name, condition, details) => { assert.ok(condition, `${name}: ${JSON.stringify(details)}`); checks.push(name); };
const frames = page => page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
async function ready(page) {
  await page.locator('#copy-context:enabled').waitFor({ state: 'attached', timeout: 120000 });
  await page.waitForFunction(() => /graph ready:/u.test(document.querySelector('#graph-state')?.textContent ?? '') && document.querySelector('#app')?.dataset.operationOwner === 'idle', undefined, { timeout: 120000 });
}
async function quiet(page) {
  const disclosure = page.locator('.motion-disclosure');
  if (!await disclosure.evaluate(el => el.open)) await disclosure.locator('summary').click();
  await page.locator('#motion-style').selectOption('quiet');
  await disclosure.locator('summary').click();
  await page.locator('#fit-graph').click();
  await frames(page);
}
async function capture(page, name, state, fullPage = false) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await frames(page);
  const graphics = await readCanvasGraphics(page, runtime.graphics.browser_gpu, softwareRequested);
  if (requireNativeGpu) {
    requireNativeGraphics(graphics);
    check(`${name}: live canvas uses native GPU WebGL2`, graphics.status === 'native');
  }
  const path = join(OUTPUT, `${name}.png`);
  const bytes = await page.screenshot({ path, fullPage, animations: 'disabled' });
  captures.push({ name, state, file: `${name}.png`, viewport: page.viewportSize(), full_page: fullPage,
    renderer: await page.locator('#graph-surface').getAttribute('data-renderer'),
    backend: await page.locator('#graph-tsl-canvas').evaluate(canvas => JSON.parse(canvas.dataset.rendererDiagnostics ?? '{}').selected_backend ?? 'svg'),
    backend_status: await page.locator('#renderer-state').textContent(), graphics,
    sha256: sha256(bytes), bytes: bytes.length });
}
async function layout(page, name, desktop = false) {
  await frames(page);
  const result = await page.evaluate(() => {
    const rect = selector => { const element = document.querySelector(selector); const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height, shown: getComputedStyle(element).display !== 'none' && r.width > 0 && r.height > 0 }; };
    const parts = Object.fromEntries(['.hero', '.stage-heading', '.graph-pane', '.command-panel', '.evidence-pane', '#run-query'].map(s => [s, rect(s)]));
    const overlap = (a, b) => a.shown && b.shown && Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1;
    const pairs = [['.graph-pane', '.command-panel'], ['.graph-pane', '.evidence-pane'], ['.command-panel', '.evidence-pane'], ['.stage-heading', '.graph-pane']];
    const bad = pairs.filter(([a, b]) => overlap(parts[a], parts[b]));
    const targets = JSON.parse(document.querySelector('#graph-tsl-canvas').dataset.nodeTargets ?? '[]');
    return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
      overlaps: bad, parts, offscreenNodes: targets.filter(p => !p.visible).length, nodes: targets.length };
  });
  check(`${name}: no overlapping panes`, result.overlaps.length === 0, result.overlaps);
  check(`${name}: no horizontal overflow`, result.scrollWidth <= result.width + 1, result);
  check(`${name}: graph and Search remain usable`, result.parts['.graph-pane'].height >= 250 && result.parts['#run-query'].height >= 44, result.parts);
  if (desktop) check(`${name}: entire chrome fits the viewport`, result.scrollHeight <= result.height + 1 && result.parts['#run-query'].bottom <= result.height, result);
  matrix.push({ name, ...result });
}
function monitor(page) {
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('requestfailed', request => { if (request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(`${request.url()}: ${request.failure()?.errorText}`); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()}: ${response.url()}`); });
}
function hasParticleInk() {
  const canvas = document.querySelector('.atlas-particles');
  const ctx = canvas.getContext('2d');
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 120) return true;
  return false;
}

// Inspect the real particle canvas independently of the curve math and renderer diagnostics.
async function followParticle() {
  const path = document.querySelector('.evidence-connection');
  const canvas = document.querySelector('.atlas-particles');
  const ctx = canvas.getContext('2d');
  const length = path.getTotalLength();
  const a = path.getPointAtLength(0), b = path.getPointAtLength(length), mid = path.getPointAtLength(length / 2);
  const bend = Math.abs((b.x - a.x) * (mid.y - a.y) - (b.y - a.y) * (mid.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
  const samples = Array.from({ length: 101 }, (_, i) => path.getPointAtLength(length * i / 100));
  const scale = canvas.width / canvas.clientWidth;
  const bounds = path.getBBox();
  const x = Math.floor(bounds.x * scale), y = Math.floor(bounds.y * scale);
  const width = Math.ceil(bounds.width * scale) + 2, height = Math.ceil(bounds.height * scale) + 2;
  const start = performance.now();
  let first = -1;
  while (performance.now() - start < 4200) {
    await new Promise(requestAnimationFrame);
    const pixels = ctx.getImageData(x, y, width, height).data;
    // Ignore the fading tail and locate the bright leading edge.
    const head = samples.findLastIndex(p => pixels[
      ((Math.floor(p.y * scale) - y) * width + Math.floor(p.x * scale) - x) * 4 + 3
    ] > 215);
    if (head < 0) continue;
    if (first < 0 || head < first) first = head;
    if (head - first > 12) return { bend, length, first, last: head };
  }
  return { bend, length, first, last: -1 };
}

// Read the actual search controls, camera projections and lit pixels in the browser.
async function observeSearchFlight() {
  const surface = document.querySelector('#graph-surface');
  const graph = document.querySelector('#graph-tsl-canvas');
  const canvas = document.querySelector('.atlas-particles');
  const ctx = canvas.getContext('2d');
  const scale = canvas.width / canvas.clientWidth;
  const x = graph.clientWidth / 2, y = graph.clientHeight / 2;
  const buttons = [...document.querySelectorAll('#result-list button[data-record-id]')];
  const edges = new Set([...document.querySelectorAll('#graph-canvas path[data-link-id]')].map(p => p.dataset.linkId));
  const visits = new Set(), illuminated = new Set();
  let valid = true;
  const start = performance.now();
  while (surface.dataset.flightActive && performance.now() - start < 35000) {
    const rank = buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true');
    const node = JSON.parse(graph.dataset.nodeTargets).find(p => p.node_id === graph.dataset.selectedNodeId);
    if (!node || rank < 0 || document.querySelector('#flight-rank').textContent !== `${rank + 1} / ${buttons.length}`) valid = false;
    if (node?.visible && Math.hypot(node.x - x, node.y - y) < 1) visits.add(rank);
    const curve = document.querySelector('.tracked-link');
    if (curve) {
      valid &&= edges.has(curve.dataset.linkId);
      if (!illuminated.has(rank)) {
        const r = Math.round(Math.min(x, y) * .55 * scale);
        const left = Math.round(x * scale) - r, top = Math.round(y * scale) - r;
        const pixels = ctx.getImageData(left, top, 2 * r, 2 * r).data;
        const length = curve.getTotalLength();
        for (let i = 0; i <= 120; i++) {
          const p = curve.getPointAtLength(length * i / 120);
          const u = Math.floor(p.x * scale) - left, v = Math.floor(p.y * scale) - top;
          if (u >= 0 && u < 2 * r && v >= 0 && v < 2 * r && pixels[(v * r * 2 + u) * 4 + 3] > 200) {
            illuminated.add(rank);
            break;
          }
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 65));
  }
  return { valid, visits: [...visits], total: buttons.length, lit: illuminated.size, finished: !surface.dataset.traceActive };
}

async function checkAtlasCamera(context) {
  const page = await context.newPage();
  const canvas = page.locator('#graph-tsl-canvas');
  const projection = () => canvas.getAttribute('data-node-targets');
  let releaseRenderer;
  const rendererGate = new Promise(resolve => { releaseRenderer = resolve; });
  await page.route('**/graphRenderer-*.js', async route => {
    await rendererGate;
    await route.continue();
  });
  try {
    await page.goto(origin + '/', { waitUntil: 'commit' });
    await page.waitForURL(origin + '/browser/?vault=threejs', { waitUntil: 'commit' });
    await ready(page);
    await frames(page);
    check('the accepted graph can arrive before the optional 3D module',
      await page.locator('#graph-surface').getAttribute('data-renderer') === 'none');
    releaseRenderer();
    await page.waitForFunction(() => {
      const c = document.querySelector('#graph-tsl-canvas');
      return c?.dataset.buildActive === 'true' && Number(c.dataset.revealed) > 5;
    }, undefined, { timeout: 120000 });
    const partial = JSON.parse(await projection());
    const packet = await page.locator('#context-content').textContent();
    check('demo root starts a progressive opening on accepted results',
      partial.some(p => p.visible) && partial.some(p => !p.visible) && packet.includes('TextureLoader'));
    await page.waitForFunction(hasParticleInk, undefined, { timeout: 6000 });
    check('the opening lights real connections before all nodes arrive',
      Number(await canvas.getAttribute('data-revealed')) < partial.length);
    await page.waitForFunction(() => !document.querySelector('#graph-tsl-canvas').dataset.buildActive);
    check('the guided trace starts after the camera settles',
      await page.locator('#graph-surface').getAttribute('data-trace-active') === 'true');
    await ready(page);
    const flight = await page.evaluate(observeSearchFlight);
    check('the flight centers the ranked matches in order and ends on its own',
      flight.valid && flight.finished && flight.total >= 6 && flight.visits.length === flight.total &&
      flight.visits.every((rank, i) => rank === i), flight);
    check('the camera tracks a lit particle on real graph links near the viewport center', flight.lit >= 3, flight);
    check('automatic flight leaves the accepted search packet intact', packet === await page.locator('#context-content').textContent());
    const overview = await projection();
    const points = JSON.parse(overview);
    check('opening reaches the complete overview and leaves every node pickable',
      points.length === partial.length && points.every(p => p.visible) &&
      points.some((p, i) => Math.abs(p.x - partial[i].x) > 5) &&
      await page.locator('#skip-build').isHidden());
    const box = await canvas.boundingBox();
    await page.locator('#run-query').click();
    await page.waitForFunction(() => document.querySelector('#graph-surface').dataset.flightActive === 'true');
    await page.waitForFunction(hasParticleInk);
    check('a submitted search flies without blocking another search', await page.locator('#run-query').isEnabled() &&
      await projection() !== overview && await page.locator('#skip-trace').isVisible());
    await page.mouse.move(box.x + 90, box.y + 105);
    await page.mouse.down();
    await page.mouse.move(box.x + 285, box.y + 175, { steps: 8 });
    await page.mouse.up();
    const rotated = await projection();
    await frames(page);
    check('manual camera input takes over the flight in place',
      rotated === await projection() && await page.locator('#skip-trace').isHidden() &&
      !await page.locator('#graph-surface').getAttribute('data-flight-active'));
    check('drag orbits the graph without selecting a note', rotated !== overview && await page.locator('#evidence-pane').isHidden());
    await page.mouse.wheel(0, -270);
    await frames(page);
    const closer = await projection();
    check('wheel zoom changes the projection', closer !== rotated);
    await canvas.press('Shift+ArrowRight');
    check('keyboard pan changes the view', closer !== await projection());
    await canvas.press('Home');
    check('Home restores the exact overview', overview === await projection());

    await page.locator('#camera-expand').click();
    await frames(page);
    check('expanded view gives the graph the viewport', (await canvas.boundingBox()).height >= page.viewportSize().height - 1);
    await page.keyboard.press('Escape');
    await frames(page);
    check('Escape restores the search controls', await page.locator('#run-query').isVisible());
    await page.locator('#camera-orbit').click();
    await frames(page);
    const moving = await projection();
    await frames(page);
    check('automatic orbit keeps moving', moving !== await projection());
    await page.locator('#camera-orbit').click();
    const paused = await projection();
    await frames(page);
    check('pausing holds the current camera', paused === await projection() &&
      await page.locator('#camera-orbit').getAttribute('aria-pressed') === 'false');

    await page.locator('#fit-graph').click();
    await frames(page);
    check('Overview clears the traveling lights', !await page.evaluate(hasParticleInk));
    const note = points.find(p => p.node_id.startsWith('source:') && p.y > 70 && p.y < box.height - 70 &&
      Math.abs(p.x - box.width / 2) > box.width * .16 &&
      points.every(q => p === q || Math.hypot(q.x - p.x, q.y - p.y) > 12));
    assert.ok(note, 'expected an isolated note for picking');
    const x = box.x + note.x, y = box.y + note.y;
    await page.mouse.move(x, y);
    await page.waitForFunction(id => document.querySelector('.cinematic-layer')?.dataset.focus === id, note.node_id);
    check('hover lights only real incident links', await page.evaluate(id => {
      const links = [...document.querySelectorAll('#graph-canvas path[data-link-id]')];
      const curves = [...document.querySelectorAll('.evidence-connection')];
      return curves.length && curves.every(({ dataset: d }) => (d.sourceNodeId === id || d.targetNodeId === id) &&
        links.some(({ dataset: l }) => l.sourceNodeId === d.sourceNodeId && l.targetNodeId === d.targetNodeId));
    }, note.node_id));
    const motion = await page.evaluate(followParticle);
    check('a particle advances along a visibly bent path on hover',
      motion.bend > 5 && motion.first >= 0 && motion.last > motion.first, motion);
    await page.mouse.click(x, y);
    await page.locator('#copy-source:enabled').waitFor();
    check('the projected note opens the matching source', await canvas.getAttribute('data-selected-node-id') === note.node_id &&
      await page.locator('#source-content').textContent());
    await page.locator('#camera-center').click();
    await page.waitForFunction(id => {
      const c = document.querySelector('#graph-tsl-canvas');
      const p = JSON.parse(c.dataset.nodeTargets).find(n => n.node_id === id);
      return p?.visible && Math.hypot(p.x - c.clientWidth / 2, p.y - c.clientHeight / 2) < 1;
    }, note.node_id);
    check('centering and camera moves preserve the accepted packet', packet === await page.locator('#context-content').textContent());
    await page.locator('#close-inspector').click();
    await page.locator('.motion-disclosure summary').click();
    await page.locator('#replay-build').click();
    await page.locator('#skip-build').click();
    check('skip restores all nodes immediately', JSON.parse(await projection()).every(p => p.visible) &&
      await canvas.getAttribute('data-build-active') === null);
    await page.locator('.motion-disclosure summary').click();
    await page.locator('#replay-build').click();
    await page.locator('#skip-build').waitFor();
    await page.mouse.move(box.x + 90, box.y + 105);
    await page.mouse.down();
    await page.mouse.move(box.x + 205, box.y + 190, { steps: 5 });
    await page.mouse.up();
    check('manual navigation takes over the opening without snapping home',
      await canvas.getAttribute('data-build-active') === null && await projection() !== overview &&
      Number(await canvas.getAttribute('data-revealed')) === points.length);
  } finally {
    releaseRenderer();
    await page.close();
  }
}

async function checkTouchCamera(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  monitor(page);
  try {
    await page.goto(origin + '/browser/?vault=threejs');
    await ready(page);
    const canvas = page.locator('#graph-tsl-canvas');
    await canvas.waitFor();
    await page.waitForFunction(() => document.querySelector('#graph-tsl-canvas')?.dataset.motionEnabled === 'false');
    check('reduced motion opens directly at rest and disables automatic orbit',
      await page.locator('#camera-orbit').isDisabled() && !await canvas.getAttribute('data-build-active'));
    const bounds = await canvas.boundingBox();
    const span = () => canvas.evaluate(c => {
      const xs = JSON.parse(c.dataset.nodeTargets).map(p => p.x);
      return Math.max(...xs) - Math.min(...xs);
    });
    const initial = await span();
    const session = await page.context().newCDPSession(page);
    const fingers = distance => [-1, 1].map((side, id) => ({
      x: bounds.x + bounds.width / 2 + side * distance, y: bounds.y + bounds.height / 2, id,
    }));
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(72) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await frames(page);
    check('pinching zooms the graph without opening a source or scaling the page', await span() > initial * 1.3 &&
      await page.locator('#evidence-pane').isHidden() && await page.evaluate(() => visualViewport.scale === 1));
    await session.detach();
  } finally { await page.close(); }
}

try {
  const launched = await launchChromium(chromium, { headless: true }, 'BROWSER_RAG_CHROMIUM_PATH');
  browser = launched.browser;
  runtime = { browser: browser.version(), executable: launched.executable, playwright: require('playwright/package.json').version,
    software_webgl_requested: softwareRequested };
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
  context.on('page', monitor);
  await checkAtlasCamera(context);
  await checkTouchCamera(browser);
  const page = await context.newPage();
  await page.goto(`${origin}/browser/?backend=webgl2`);
  await page.locator('#open-demo-vault:enabled').waitFor();
  await page.locator('#open-demo-vault').click();
  await ready(page);
  await quiet(page);
  await page.waitForFunction(() => document.querySelector('#graph-surface')?.dataset.renderer === 'tsl', undefined, { timeout: 30000 });
  runtime.graphics = await readCanvasGraphics(page, await readBrowserGpu(browser), softwareRequested);
  if (requireNativeGpu) {
    requireNativeGraphics(runtime.graphics);
    check('browser and live Atlas canvas prove native GPU WebGL2', runtime.graphics.status === 'native');
  }
  check('real public vault loaded', (await page.locator('#active-collection').textContent()).includes('921 documents'));
  const initial = await page.locator('#result-list button[data-record-id]').evaluateAll(nodes => nodes.map(n => n.dataset.recordId));
  const packet = await page.locator('#context-content').textContent();
  check('accepted ranked results and verbatim context exist', initial.length >= 6 && packet.includes('TextureLoader'));
  await layout(page, 'desktop overview', true);
  // Wait for traveling light to reach the outer branches before capturing the overview.
  await page.locator('.motion-disclosure summary').click();
  await page.locator('#motion-style').selectOption('full');
  await page.locator('.motion-disclosure summary').click();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.atlas-particles');
    const { width, height } = canvas;
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let bright = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 180 && Math.abs((i >> 2) % width - width / 2) > width * .1 && ++bright > 50) return true;
    }
    return false;
  }, undefined, { timeout: 6000 });
  await capture(page, 'atlas-overview', 'Curved vault links with traveling particles on the accepted search matches.');
  await quiet(page);
  await page.locator('#toggle-inspector').click();
  await page.locator('#result-list button[data-record-id]').first().click();
  await page.locator('#copy-source:enabled').waitFor();
  check('selected result exposes a pinned source', (await page.locator('#source-origin').getAttribute('href')).startsWith('https://github.com/mrdoob/three.js/blob/'));
  check('source text is readable', (await page.locator('#source-content').textContent()).length > 100);
  await page.locator('#fit-graph').click();
  await layout(page, 'desktop evidence', true);
  await capture(page, 'atlas-evidence', 'First accepted result opened in the docked source reader.');
  await page.locator('#close-inspector').click();
  check('close evidence returns keyboard focus', await page.locator('#toggle-inspector').evaluate(element => document.activeElement === element));
  // Presentation changes must not change retrieval IDs or the exact context packet.
  await page.locator('#graph-view').selectOption('evidence');
  await page.waitForFunction(() => document.querySelector('#graph-state')?.textContent.includes('Evidence graph ready:'));
  await page.locator('#run-query').click();
  await ready(page);
  check('graph view and quiet effects preserve ranking', JSON.stringify(initial) === JSON.stringify(await page.locator('#result-list button[data-record-id]').evaluateAll(nodes => nodes.map(n => n.dataset.recordId))));
  check('graph view and quiet effects preserve complete context', packet === await page.locator('#context-content').textContent());
  await page.locator('#fit-graph').click();
  await capture(page, 'atlas-evidence-graph', 'Accepted evidence neighborhood with curved relationship highlights.');
  const evidenceLabels = await page.locator('.atlas-label[data-kind="chunk"][data-hit="true"]').evaluateAll(nodes =>
    nodes.filter(n => getComputedStyle(n).visibility === 'visible').map(n => n.textContent));
  check('evidence labels identify owning notes and the legend switches to excerpts',
    evidenceLabels.length > 0 && evidenceLabels.every(text => text.includes(' · ')) &&
    await page.locator('.graph-legend [data-kind="chunk"]').isVisible() &&
    await page.locator('.graph-legend [data-kind="folder"]').isHidden(), evidenceLabels);
  // Exercise projection changes independently of retrieval state.
  const overlays = await page.evaluate(async () => {
    const canvas = document.querySelector('#graph-tsl-canvas');
    const path = document.querySelector('.evidence-connection');
    if (!path) return false;
    const saved = canvas.dataset.nodeTargets;
    const id = path.dataset.sourceNodeId;
    const token = path.dataset.linkId;
    const wait = () => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const show = async visible => {
      canvas.dataset.nodeTargets = JSON.stringify(JSON.parse(saved).map(point => point.node_id === id ? { ...point, visible } : point));
      canvas.dispatchEvent(new Event('rag-camera-frame'));
      await wait();
    };
    try {
      await show(false);
      const hidden = path.style.visibility === 'hidden';
      await show(true);
      return hidden && path.style.visibility === 'visible' && [...document.querySelectorAll('.evidence-connection')].filter(p => p.dataset.linkId === token).length === 1;
    } finally { canvas.dataset.nodeTargets = saved; canvas.dispatchEvent(new Event('rag-camera-frame')); }
  });
  check('camera visibility restores existing evidence curves without duplicate paths', overlays);
  await page.locator('.motion-disclosure summary').click();
  await page.locator('#motion-style').selectOption('full');
  await page.waitForFunction(hasParticleInk, undefined, { timeout: 5000 });
  await page.locator('#link-particles').uncheck();
  await frames(page);
  check('the particle switch leaves curves and the accepted packet intact',
    !await page.evaluate(hasParticleInk) && await page.locator('.evidence-connection').count() > 0 &&
    packet === await page.locator('#context-content').textContent());
  await page.locator('#link-particles').check();
  await page.waitForFunction(hasParticleInk, undefined, { timeout: 5000 });
  check('WebGL2 restores traveling particles without another search', await page.locator('#run-query').isEnabled());
  await page.locator('#replay-build').click();
  await page.waitForFunction(() => Number(document.querySelector('#graph-tsl-canvas')?.dataset.spawnActive) > 0);
  check('replay clears the menu from the graph', !await page.locator('.motion-disclosure').evaluate(menu => menu.open));
  await page.locator('#fit-graph').click();
  await frames(page);
  check('Overview settles transient node growth as well as camera motion', await page.locator('#graph-tsl-canvas').getAttribute('data-spawn-active') === '0');
  await page.locator('#replay-trace').click();
  await page.locator('#graph-surface[data-trace-active="true"]').waitFor();
  check('WebGL2 replay follows the current evidence view',
    await page.locator('#graph-surface').getAttribute('data-flight-active') === 'true' &&
    await page.locator('#graph-view').inputValue() === 'evidence');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await frames(page);
  check('particles clear when the document is hidden', !await page.evaluate(hasParticleInk));
  check('hidden-tab signal cancels replay without changing accepted context',
    await page.locator('#graph-surface').getAttribute('data-trace-active') !== 'true' && packet === await page.locator('#context-content').textContent());
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  check('returning to a tab does not auto-restart a cancelled replay', await page.locator('#graph-surface').getAttribute('data-trace-active') !== 'true');
  await quiet(page);

  for (const viewport of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    await page.locator('#fit-graph').click();
    await page.evaluate(() => scrollTo(0, 0));
    await layout(page, `${viewport.width}x${viewport.height}`, viewport.width > 1000 && viewport.height >= 768);
    if (viewport.width === 390) {
      await capture(page, 'atlas-mobile', 'Mobile evidence graph and complete Search controls; natural page scroll.', true);
      const settings = page.locator('details.retrieval-options');
      await settings.locator(':scope > summary').click();
      const expanded = await settings.locator('.query-grid').isVisible();
      const outsideGraph = await page.evaluate(() => document.querySelector('.query-grid').getBoundingClientRect().top >= document.querySelector('.graph-pane').getBoundingClientRect().bottom);
      await settings.locator(':scope > summary').click();
      check('mobile retrieval settings open and close without covering the graph', expanded && outsideGraph && !await settings.evaluate(element => element.open));
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await layout(page, '200% text zoom');
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.motion-disclosure summary').click();
  await page.locator('#motion-style').selectOption('full');
  await page.locator('.motion-disclosure summary').click();
  await page.locator('#run-query').click();
  await ready(page);
  check('reduced motion never starts a trace', await page.locator('#graph-surface').getAttribute('data-trace-active') !== 'true');
  check('reduced motion disables automatic camera tracking', await page.locator('#follow-results').isDisabled() &&
    !await page.locator('#graph-surface').getAttribute('data-flight-active'));
  check('reduced motion disables moving lights and preserves curves',
    await page.locator('#link-particles').isDisabled() && !await page.evaluate(hasParticleInk) && await page.locator('.evidence-connection').count() > 0);
  check('reduced motion preserves complete context', packet === await page.locator('#context-content').textContent());
  const svg = await context.newPage();
  await svg.goto(`${origin}/browser/?renderer=svg`);
  await svg.locator('#open-demo-vault:enabled').waitFor();
  await svg.locator('#open-demo-vault').click();
  await ready(svg);
  await quiet(svg);
  check('explicit SVG fallback remains available', await svg.locator('#graph-surface').getAttribute('data-renderer') === 'svg');
  check('the SVG alternative keeps the accepted links as curves', await svg.locator('#graph-canvas path[data-link-id]').evaluateAll(paths =>
    paths.length > 0 && paths.every(p => p.dataset.sourceNodeId && p.dataset.targetNodeId && p.getAttribute('d').includes(' Q '))));
  await layout(svg, 'SVG overview', true);
  await svg.locator('.motion-disclosure summary').click();
  await svg.locator('#motion-style').selectOption('full');
  await svg.waitForFunction(hasParticleInk, undefined, { timeout: 5000 });
  await svg.locator('#link-particles').uncheck();
  await frames(svg);
  check('SVG uses the shared particle switch', !await svg.evaluate(hasParticleInk));
  await svg.close();
  // Check the real landing page image after loading, not merely its HTML attributes.
  const landing = await context.newPage();
  await landing.goto(`${origin}/#home`);
  await landing.locator('figure img').evaluate(image => image.decode());
  const preview = await landing.locator('figure img').evaluate(image => ({ fit: getComputedStyle(image).objectFit, shown: image.clientWidth / image.clientHeight, native: image.naturalWidth / image.naturalHeight }));
  check('landing preview retains its complete image ratio', preview.fit === 'contain' && Math.abs(preview.shown - preview.native) < .02, preview);
  await landing.close();
  await context.close();
  check('healthy journeys report no browser errors', errors.length === 0, errors);
  await assertCaptureSource(ROOT, SITE);
} catch (error) {
  failure = error.stack ?? String(error);
  console.error(failure);
} finally {
  try {
    if (browser) {
      await browser.close();
      termination.browser_closed = !browser.isConnected();
    }
  } catch (error) { failure ??= `Browser cleanup failed: ${error.message}`; }
  try {
    await new Promise((ok, fail) => {
      server.close(error => error ? fail(error) : ok());
      server.closeAllConnections();
    });
    termination.server_closed = !server.listening;
    const probe = createNetServer();
    await new Promise((ok, fail) => {
      probe.once('error', fail);
      probe.listen(serverPort, '127.0.0.1', () => probe.close(error => error ? fail(error) : ok()));
    });
    termination.server_port_released = true;
  } catch (error) { failure ??= `Server cleanup failed: ${error.message}`; }
}
if (!Object.values(termination).every(Boolean)) failure ??= 'Presentation resource cleanup is incomplete';
let sourceCommit = 'unavailable';
try { sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* Archive verification has no Git metadata. */ }
const manifest = { schema: 'rag-method-atlas-presentation-v1', status: failure ? 'fail' : 'pass',
  source_commit: sourceCommit, source_identity: sourceIdentity, native_gpu_required: requireNativeGpu,
  runtime, checks, responsive_matrix: matrix, captures, errors, termination, ...(failure ? { failure } : {}) };
await writeFile(join(OUTPUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
if (failure) process.exitCode = 1;
else if (updateMedia) {
  await assertCaptureSource(ROOT, SITE);
  const media = join(ROOT, 'docs/media');
  await mkdir(media, { recursive: true });
  for (const [source, destination] of [['atlas-overview', 'rag-method-evidence-workbench'], ['atlas-evidence', 'rag-method-source-reader'], ['atlas-mobile', 'rag-method-evidence-mobile'], ['atlas-evidence-graph', 'rag-method-evidence-graph']]) {
    await copyFile(join(OUTPUT, `${source}.png`), join(media, `${destination}.png`));
  }
  await copyFile(join(OUTPUT, 'atlas-overview.png'), join(MODULE, 'demo/media/explorer-preview.png'));
  // Keep executable paths and detailed driver information in the local proof only.
  const graphicsSummary = ({ status, software_webgl_requested }) => ({ status, software_webgl_requested });
  const publicReceipt = {
    ...manifest,
    runtime: { browser: runtime.browser, playwright: runtime.playwright,
      software_webgl_requested: softwareRequested, graphics: graphicsSummary(runtime.graphics) },
    captures: captures.map(({ graphics, ...capture }) => ({ ...capture, graphics: graphicsSummary(graphics) })),
  };
  await writeFile(join(media, 'atlas-presentation.json'), JSON.stringify(publicReceipt, null, 2) + '\n');
}
console.log(`Atlas presentation: ${failure ? 'FAIL' : 'PASS'}; ${checks.length} checks; ${captures.length} captures; ${OUTPUT}`);
