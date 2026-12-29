import { createLoaderController } from './loader-controller.mjs';
import { createRuntimeAdapter } from './runtime-adapter.mjs';
import { MODEL, RUNTIME } from './model-contract.mjs';
import { formatRuntimeError } from './runtime-errors.mjs';
import { renderMessageContent, flushMessageContent } from './message-renderer.mjs';
import { groundedReply } from './memory/grounding.mjs';
import { clarifySubject, noEvidence } from './memory/fields.mjs';

// A text-only chat has no tool executor. A malformed generation is an
// interrupted attempt, never an answer to copy, cite or send back as history.
export function replyProblem(text, request = '') {
  if (/<\|tool_(?:call|response)(?:_(?:start|end))?\|>/u.test(text) && !request.includes('<|tool_')) {
    return 'The model returned a tool request. No action was taken. Try asking for a plain-text answer.';
  }
  if (!/\b(?:repeat|repetition|times|loop|chant)\b/iu.test(request) && !text.includes('~~~') && !text.includes('```')
      && /(?:^|\s)([\p{L}]{2,40})(?:[ \t]+\1){7}(?=\s|[.!?,]|$)/iu.test(text) && !request.includes(text.trim())) {
    return 'The model got stuck repeating a word. Try a shorter question.';
  }
  return null;
}

// A read-only view of the existing send-time meter, never a token estimator.
export function contextUsageView(state) {
  const phase = state?.phase || 'unmeasured';
  const capacity = state?.capacity, reserve = state?.reserve, budget = state?.usablePromptTokens;
  const validBudget = Number.isSafeInteger(capacity) && Number.isSafeInteger(reserve) && reserve > 0
    && reserve < capacity && budget === capacity - reserve;
  const measured = state?.measurement;
  const known = validBudget && Number.isSafeInteger(measured?.promptTokens) && measured.promptTokens > 0
    && measured.contextTokens === capacity && typeof measured.overflow === 'boolean';
  const labels = { unmeasured: 'Not measured', measuring: 'Checking context', compacting: 'Compacting context',
    ready: state?.compaction ? 'Context compacted' : 'Last prompt', stale: 'Last prompt', error: 'Check failed', cancelled: 'Check stopped' };
  const unchanged = phase === 'error' && ['MANUAL_COMPACTION_NO_SOURCE_CONTEXT', 'MANUAL_COMPACTION_NO_REDUCTION'].includes(state?.errorCode);
  const label = unchanged ? 'Context unchanged' : labels[phase] || 'Not measured';
  const quality = measured?.quality === 'estimate' ? 'Estimated' : measured?.quality === 'fixture' ? 'Fixture measurement, not native tokens' : 'Measured';
  const budgetText = validBudget ? `${budget.toLocaleString('en-US')} prompt tokens; ${reserve.toLocaleString('en-US')} reserved for the reply (${capacity.toLocaleString('en-US')} total).` : 'Context budget unavailable.';
  const count = known ? `${quality}: ${measured.promptTokens.toLocaleString('en-US')} of ${budget.toLocaleString('en-US')} usable prompt tokens.` : 'Prompt occupancy is not measured.';
  const status = phase === 'compacting' ? 'Compacting; the bar still shows the before count, not percentage completion.'
    : phase === 'measuring' ? 'Checking the next prompt; previous counts stay visible until a new measurement is available.'
      : unchanged ? 'Check completed without changing context; prior context and originals kept.'
        : phase === 'error' ? 'Context preparation failed; no successful compacted prompt is claimed.'
        : phase === 'cancelled' ? 'Context preparation stopped; no later result is applied.'
          : 'Last checked prompt; the current draft and subsequent reply are not remeasured.';
  return { phase, label, unchanged, busy: phase === 'measuring' || phase === 'compacting',
    max: validBudget ? budget : null, value: known ? Math.min(measured.promptTokens, budget) : null,
    fraction: known ? Math.min(measured.promptTokens / budget, 1) : null,
    detail: `${count} ${budgetText} System instructions and retrieved text are included, not subtracted again. ${status} The bar endpoint is the prompt limit; compaction selects context and keeps the original transcript.` };
}

export function mountApp(adapter = createRuntimeAdapter(), { controllerOptions, workspace, clearStoredMemory,
  reload = () => location.reload() } = {}) {
  const $ = id => document.getElementById(id);
  const app = $('app');
  const busyPhases = new Set(['checking', 'downloading', 'verifying', 'initializing']);
  const profiles = { memory64: 'Memory64 CPU / WASM', 'memory32-asyncify': 'Memory32 compatibility / Asyncify (may be slower)' };
  const stages = { 'runtime-start': 'Starting the WASM runtime', 'model-read': 'Reading verified model bytes',
    'model-load': 'Loading model tensors', 'context-create': 'Creating the conversation context', warmup: 'Warming up the model', ready: 'Initialization completed' };
  const labels = {
    idle: 'Ready when you are.', checking: 'Checking browser and cache.',
    downloading: 'Downloading model.', verifying: 'Verifying model bytes.',
    initializing: 'Opening model.', ready: 'Ready.', generating: 'Writing a reply.',
    cancelled: 'Stopped. Ready to retry.', error: 'Could not load. Try again below.',
    unsupported: 'This browser cannot run this runtime.',
  };
  let previousPhase = '', messages = [], pendingMessage, latestReport = '';
  let preparingContext = false, preparationController, unsubscribeUsage = () => {};
  let sessionEpoch = 0, resettingMemory = false, viewActive = true;
  function showContextUsage(state) {
    const node = $('context-usage');
    if (!node) return;
    const view = contextUsageView(state);
    node.hidden = false; node.dataset.phase = view.phase;
    node.dataset.unchanged = String(view.unchanged);
    node.dataset.measured = String(view.value !== null);
    node.setAttribute('role', view.value === null ? 'group' : 'meter');
    node.setAttribute('aria-label', 'Prompt context'); node.setAttribute('aria-busy', String(view.busy));
    node.title = view.detail; $('context-detail').textContent = view.detail;
    if (view.value === null) {
      for (const name of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext']) node.removeAttribute(name);
      node.setAttribute('aria-describedby', 'context-detail');
    } else {
      node.removeAttribute('aria-describedby'); node.setAttribute('aria-valuemin', '0');
      node.setAttribute('aria-valuemax', String(view.max)); node.setAttribute('aria-valuenow', String(view.value));
      node.setAttribute('aria-valuetext', view.detail);
    }
    $('context-fill').style.width = view.fraction === null ? '0%' : `${view.fraction * 100}%`;
    if ($('context-state').textContent !== view.label) $('context-announcement').textContent = view.label;
    $('context-state').textContent = view.label;
  }
  function stopContextPreparation() {
    preparationController?.abort();
    workspace?.context?.invalidateUsage?.();
  }
  async function persistWorkspace(epoch = sessionEpoch) {
    if (epoch !== sessionEpoch || resettingMemory) return { stale: true };
    const result = await workspace.persist();
    if (epoch !== sessionEpoch || resettingMemory) return { stale: true };
    if (result.error) { $('chat-error').hidden = false; $('chat-error').textContent = 'Memory changed in this session, but saving failed: ' + result.error; }
    return result;
  }
  const log = $('messages');
  const rawMessages = new WeakMap(), copyInFlight = new WeakSet(), deferredContent = new Set();
  function paintMessage(node, text, streaming = false) {
    rawMessages.set(node, text);
    const content = node.querySelector('.content');
    const result = renderMessageContent(content, text, { markdown: node.classList.contains('assistant'), streaming });
    if (result.deferred) deferredContent.add(content); else deferredContent.delete(content);
    const copy = node.querySelector('.copy-message');
    if (copy) copy.disabled = !text || copyInFlight.has(node);
  }
  function flushSelection() {
    for (const content of deferredContent) {
      if (!content.isConnected || !flushMessageContent(content).deferred) {
        deferredContent.delete(content);
        if (content.isConnected) linkSourceNumbers(content.parentElement);
      }
    }
  }
  document.addEventListener('selectionchange', flushSelection);
  let followTail = true, viewportFrame, documentFrame, loadingScrollY = 0;
  function scrollLatest(force = false) {
    if (force) followTail = true;
    if (followTail) log.scrollTop = log.scrollHeight;
    $('new-messages').hidden = followTail;
  }
  log.addEventListener('scroll', () => {
    followTail = log.scrollHeight - log.scrollTop - log.clientHeight < 64;
    if (followTail) $('new-messages').hidden = true;
  }, { passive: true });
  $('new-messages').addEventListener('click', () => scrollLatest(true));
  // The transcript owns scrolling in chat. Restore the setup reading position
  // when unloading, and never carry its document pan into the fixed chat view.
  function setChatDocument(inChat) {
    if (inChat === document.documentElement.classList.contains('chat-open')) return;
    cancelAnimationFrame(documentFrame);
    if (inChat) {
      loadingScrollY = window.scrollY;
      document.documentElement.classList.add('chat-open');
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    } else {
      document.documentElement.classList.remove('chat-open');
      documentFrame = requestAnimationFrame(() => {
        if (!document.documentElement.classList.contains('chat-open')) window.scrollTo({ left: 0, top: loadingScrollY, behavior: 'instant' });
      });
    }
    $('chat-options').open = false;
  }
  // Resize for the keyboard, not ordinary page pan or browser rubber-banding.
  // Native pinch zoom stays untouched; viewport fixtures are not device proof.
  function fitViewport() {
    cancelAnimationFrame(viewportFrame);
    viewportFrame = requestAnimationFrame(() => {
      const viewport = window.visualViewport;
      if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
      const height = Math.round(viewport?.height || window.innerHeight);
      const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const editing = document.activeElement === $('prompt');
      const keyboard = editing && height < layoutHeight - 80;
      const top = keyboard ? Math.max(0, Math.min(Math.round(viewport?.offsetTop || 0), layoutHeight - height)) : 0;
      if (app.style.getPropertyValue('--app-height') === `${height}px` && app.style.getPropertyValue('--app-top') === `${top}px`) return;
      const wasFollowing = followTail;
      app.style.setProperty('--app-height', `${height}px`);
      app.style.setProperty('--app-top', `${top}px`);
      scrollLatest(wasFollowing);
    });
  }
  window.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('scroll', fitViewport, { passive: true });
  fitViewport();
  const controller = createLoaderController(adapter, render, controllerOptions);
  const reportText = value => value === null || value === undefined ? null : formatRuntimeError(value).slice(0, 240);
  function render(state) {
    const busy = busyPhases.has(state.phase);
    const unsupported = state.phase === 'unsupported';
    const inChat = state.phase === 'ready' || state.phase === 'generating';
    setChatDocument(inChat);
    app.dataset.phase = state.phase;
    if (profiles[state.runtimeProfile]) app.dataset.runtimeProfile = state.runtimeProfile;
    else delete app.dataset.runtimeProfile;
    $('runtime-profile').textContent = profiles[state.runtimeProfile] || 'Automatic WASM runtime selection';
    app.classList.toggle('is-loading', busy);
    $('loading-stage').hidden = inChat;
    $('chat-stage').hidden = !inChat;
    $('chat-options').hidden = false;
    $('download').disabled = busy || unsupported || resettingMemory;
    $('download').hidden = unsupported;
    $('local-file').disabled = busy || unsupported || resettingMemory;
    $('local-file').closest('.file-choice').hidden = unsupported;
    $('unsupported-hint').hidden = !unsupported;
    if (unsupported) $('error').setAttribute('aria-describedby', 'unsupported-hint');
    else $('error').removeAttribute('aria-describedby');
    $('load-progress').hidden = unsupported;
    document.querySelector('.progress-notes').hidden = unsupported;
    document.querySelector('.stages').hidden = unsupported;
    $('cancel').hidden = !busy;
    $('cancel').textContent = state.phase === 'initializing' ? 'Stop initialization' : 'Cancel';
    const hasInit = state.initStage !== null || state.phase === 'initializing';
    $('init-status').hidden = !hasInit || inChat;
    $('init-stage').textContent = stages[state.initStage] || 'Opening the model';
    $('init-timing').textContent = `${Math.floor(state.initElapsedMs / 1000)}s elapsed; last stage ${Math.floor(state.lastProgressAgeMs / 1000)}s ago`;
    $('init-guidance').hidden = state.phase !== 'initializing' || state.initElapsedMs < 30_000;
    const initRecovery = state.phase === 'error' && (hasInit || state.errorCode === 'INIT_WAIT_LIMIT');
    $('recovery-hint').hidden = !initRecovery;
    $('diagnostics').hidden = state.phase === 'idle' || inChat;
    latestReport = JSON.stringify({ kind: 'rag-model-chat-loading', runtimeVersion: RUNTIME.version,
      model: { file: MODEL.file, revision: MODEL.revision, bytes: MODEL.bytes, sha256: MODEL.sha256 },
      runtimeProfile: state.runtimeProfile, phase: state.phase, source: state.source, cachedBytesReported: state.cached,
      lastConfirmedStage: state.initStage, stageDetail: reportText(state.initDetail),
      stageEvents: state.initEvents.map(({ stage, detail, atMs }) => ({ stage, detail: reportText(detail), atMs })),
      initializationElapsedSeconds: Math.floor(state.initElapsedMs / 1000), secondsSinceEngineStage: Math.floor(state.lastProgressAgeMs / 1000),
      errorCode: state.errorCode, errorDetail: reportText(state.error), browser: reportText(navigator.userAgent), pageVisible: !document.hidden,
    }, null, 2);
    if (document.activeElement !== $('diagnostic-report')) $('diagnostic-report').value = latestReport;
    $('send').disabled = resettingMemory || state.phase !== 'ready' || preparingContext || workspace?.context.manualCompactionStatus?.().busy === true;
    $('stop').hidden = state.phase !== 'generating' && !preparingContext;
    $('unload').disabled = state.phase === 'generating';
    $('clear').disabled = resettingMemory;
    $('reset-settings').disabled = resettingMemory;
    $('unload').hidden = !inChat;
    $('download').textContent = ['error', 'cancelled'].includes(state.phase) ? 'Retry cached load' : 'Load model';
    $('error').hidden = !state.error;
    $('error').textContent = state.error || '';
    if (state.phase !== previousPhase) {
      $('load-status').textContent = state.errorCode === 'INIT_WAIT_LIMIT' ? 'Initialization waiting limit reached. Cached bytes can be retried.' : labels[state.phase] || state.phase;
      if (unsupported || initRecovery) $('error').focus();
    }
    $('session-status').textContent = inChat ? (state.phase === 'generating' ? 'Writing' : preparingContext ? 'Preparing context' : 'On device') : busy ? 'Loading' : unsupported ? 'Unavailable' : 'Not loaded';
    if (state.determinate) {
      $('load-progress').value = state.progress;
      $('percent').textContent = `${Math.floor(state.progress * 100)}%`;
      $('byte-status').textContent = `${(state.loaded / 1e6).toFixed(1)} / ${(state.total / 1e6).toFixed(1)} MB · ${state.phase === 'verifying' ? 'integrity' : 'download'}`;
    } else {
      if (busy) $('load-progress').removeAttribute('value'); else $('load-progress').value = 0;
      $('percent').textContent = '';
      $('byte-status').textContent = state.phase === 'initializing' ? 'Initialization · no percentage estimate' : state.cached ? 'Using cached bytes · no model download' : 'One pinned model · SHA-256 checked';
    }
    $('arc').style.strokeDashoffset = state.phase === 'downloading' && state.determinate ? String(855 * (1 - state.progress)) : '855';
    for (const step of document.querySelectorAll('[data-step]')) {
      if (step.dataset.step === state.phase) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current');
    }
    if (state.phase === 'ready' && previousPhase !== 'ready' && previousPhase !== 'generating') {
      if (!$('prompt').value) $('prompt').value = $('draft').value;
      $('runtime-label').textContent = `${MODEL.file} · ${profiles[state.runtimeProfile] || 'Automatic WASM runtime selection'} · ${state.cached ? 'cached bytes' : state.source === 'file' ? 'local file' : 'download verified'} · 2,048-token context`;
      $('chat-heading').focus({ preventScroll: true });
      resizePrompt();
    }
    if (state.phase === 'generating' && pendingMessage && !pendingMessage.hasAttribute('data-checking-source')) {
      const partial = state.text || '';
      const hold = workspace && (replyProblem(partial, messages.at(-1)?.content) || /<\|[^|>]*$/u.test(partial));
      if (!hold) paintMessage(pendingMessage, partial, true);
      scrollLatest();
    }
    if (inChat && previousPhase !== 'ready' && previousPhase !== 'generating') {
      fitViewport();
      requestAnimationFrame(() => scrollLatest(true));
    }
    previousPhase = state.phase;
  }
  function message(role, text, pending = false, turnId) {
    $('chat-empty').hidden = true;
    const node = document.createElement('article');
    node.className = `message ${role}${pending ? ' pending' : ''}`;
    if (turnId) { node.id = 'turn-' + turnId; node.tabIndex = -1; }
    const name = document.createElement('p'); name.className = 'speaker'; name.textContent = role === 'user' ? 'You' : 'LFM2.5';
    const content = document.createElement('div'); content.className = 'content';
    const actions = document.createElement('div'); actions.className = 'message-actions';
    const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'secondary copy-message';
    copy.textContent = 'Copy'; copy.setAttribute('aria-label', role === 'user' ? 'Copy your message' : 'Copy model reply');
    const status = document.createElement('span'); status.className = 'message-copy-status';
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const fallback = document.createElement('div'); fallback.className = 'message-copy-fallback'; fallback.hidden = true;
    const raw = document.createElement('textarea'); raw.readOnly = true; raw.rows = 4; raw.spellcheck = false;
    raw.setAttribute('aria-label', 'Original message text to copy');
    const close = document.createElement('button'); close.type = 'button'; close.className = 'secondary'; close.textContent = 'Close copy text';
    close.addEventListener('click', () => { fallback.hidden = true; copy.focus({ preventScroll: true }); });
    fallback.append(raw, close);
    copy.addEventListener('click', async () => {
      const value = rawMessages.get(node), epoch = sessionEpoch;
      if (!value || !viewActive || copyInFlight.has(node)) return;
      copyInFlight.add(node); copy.disabled = true;
      try {
        if (!navigator.clipboard?.writeText) throw Error('Clipboard unavailable');
        await navigator.clipboard.writeText(value);
        if (viewActive && epoch === sessionEpoch && node.isConnected) { status.textContent = 'Message copied.'; fallback.hidden = true; }
      } catch {
        if (viewActive && epoch === sessionEpoch && node.isConnected) {
          raw.value = value; fallback.hidden = false;
          status.textContent = 'Clipboard unavailable. Select and copy the original text below.';
          raw.focus({ preventScroll: true }); raw.select();
        }
      } finally {
        copyInFlight.delete(node);
        if (viewActive && epoch === sessionEpoch && node.isConnected) copy.disabled = !rawMessages.get(node);
      }
    });
    const completion = document.createElement('p'); completion.className = 'message-completion'; completion.hidden = true;
    completion.setAttribute('role', 'status');
    actions.append(copy, status); node.append(name, content, actions, fallback, completion);
    paintMessage(node, text, pending); log.append(node); scrollLatest(); return node;
  }
  function linkSourceNumbers(node) {
    // Only reuse links from the validated citation ledger. Never interpret
    // arbitrary text generated by the model as a URL or a turn identifier.
    const links = new Map();
    for (const a of node.querySelectorAll('.memory-sources a[data-source-number]')) {
      links.set(a.dataset.sourceNumber, a);
    }
    if (!links.size) return;
    for (const item of node.querySelectorAll('.content li')) {
      const tail = item.lastChild;
      const match = tail?.nodeType === Node.TEXT_NODE && /\[(\d+)\]$/u.exec(tail.data);
      const source = match && links.get(match[1]);
      if (!source) continue;
      const a = document.createElement('a');
      a.href = source.getAttribute('href');
      a.textContent = match[0];
      a.setAttribute('aria-label', 'Go to ' + source.textContent);
      tail.deleteData(match.index, match[0].length);
      item.append(a);
    }
  }
  function answerSources(node, turnId) {
    const references = workspace?.sourcesForAnswer(turnId) || [];
    const text = rawMessages.get(node);
    // An acknowledgment makes no factual claim. Its context is still inspectable.
    if (!references.length || [noEvidence, clarifySubject].includes(text) ||
        /^(?:got it|ok(?:ay)?|noted|understood|acknowledged)[.!]?$/iu.test(text)) return;
    const sources = document.createElement('p'); sources.className = 'memory-sources';
    const labels = { correction: 'Correction', original: 'Original', fact: 'Your message', note: 'Source' };
    const focused = references.filter(s => s.kind === 'extractive' && Object.hasOwn(labels, s.key.split('.')[0]));
    if (!focused.length) sources.append('Sources sent at the time: ');
    // Separate excerpts from one message keep distinct hashes in the ledger
    // but share a single destination in the transcript.
    const destinations = new Set();
    for (const source of focused.length ? focused : references) {
      if (focused.length && destinations.has(source.turnId)) continue;
      destinations.add(source.turnId);
      const link = document.createElement('a'); link.href = '#turn-' + source.turnId;
      const label = source.kind === 'saved-record' ? `${source.recordId} v${source.version}` : source.key;
      if (focused.length) link.dataset.sourceNumber = String(Number(source.turnId.slice(2)));
      link.textContent = focused.length ? labels[source.key.split('.')[0]] + ' · ' + Number(source.turnId.slice(2)) : `${label} · ${source.turnId}`;
      sources.append(link, ' ');
    }
    node.append(sources);
    linkSourceNumbers(node);
  }
  async function load(source, file) {
    try { await controller.load({ source, file }); }
    catch { /* controller exposes the error and keeps chat gated */ }
  }
  $('download').addEventListener('click', () => load('remote'));
  $('local-file').addEventListener('change', () => {
    const file = $('local-file').files?.[0];
    if (file) load('file', file);
    $('local-file').value = '';
  });
  $('cancel').addEventListener('click', () => { stopContextPreparation(); void controller.cancel(); });
  $('diagnostic-report').addEventListener('blur', () => { $('diagnostic-report').value = latestReport; });
  $('copy-report').addEventListener('click', async () => {
    const snapshot = latestReport;
    $('diagnostic-report').value = snapshot;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(snapshot);
      $('copy-status').textContent = 'Report copied.';
    } catch {
      $('diagnostic-report').value = latestReport;
      $('diagnostic-report').focus(); $('diagnostic-report').select();
      $('copy-status').textContent = 'Select and copy the report above.';
    }
  });
  $('effects').addEventListener('change', () => app.classList.toggle('quiet', !$('effects').checked));
  function resizePrompt() {
    const prompt = $('prompt');
    prompt.style.height = '48px';
    prompt.style.height = `${Math.max(48, Math.min(prompt.scrollHeight, parseFloat(getComputedStyle(prompt).maxHeight) || 140))}px`;
  }
  $('prompt').addEventListener('input', resizePrompt);
  $('prompt').addEventListener('focus', fitViewport);
  $('prompt').addEventListener('blur', fitViewport);
  const options = $('chat-options');
  const closeOptions = event => {
    if (!options.open) return;
    if (event.type === 'keydown' && event.key === 'Escape') {
      options.open = false; options.querySelector('summary').focus({ preventScroll: true });
    } else if (event.type === 'pointerdown' && !options.contains(event.target)) options.open = false;
  };
  document.addEventListener('keydown', closeOptions);
  document.addEventListener('pointerdown', closeOptions);
  const visibility = () => app.classList.toggle('is-hidden', document.hidden);
  document.addEventListener('visibilitychange', visibility); visibility();
  $('unload').addEventListener('click', async () => { $('draft').value = $('prompt').value; stopContextPreparation(); await controller.cancel(); });
  $('stop').addEventListener('click', () => { stopContextPreparation(); void controller.cancel(); });
  $('reset-settings').addEventListener('click', async () => {
    if (resettingMemory) return;
    const epoch = sessionEpoch;
    $('effects').checked = true; app.classList.remove('quiet');
    try {
      const result = workspace?.automaticMemory && workspace.automaticMemory.getScope() !== 'all'
        ? await workspace.automaticMemory.setScope('all') : undefined;
      if (epoch !== sessionEpoch) return;
      $('settings-status').textContent = result?.error
        ? 'Settings reset in this session, but saving failed: ' + result.error
        : 'Settings reset. Chat, memories and downloaded models are unchanged.';
    } catch (error) {
      if (epoch === sessionEpoch) $('settings-status').textContent = 'Ambient light reset. The memory filter could not be reset: ' + error.message;
    }
  });
  const confirmation = $('clear-confirmation');
  $('clear').addEventListener('click', () => {
    if (resettingMemory) return;
    options.open = false; $('clear-error').hidden = true;
    confirmation.showModal();
  });
  $('clear-cancel').addEventListener('click', () => confirmation.close());
  confirmation.addEventListener('close', () => {
    if (!resettingMemory) { options.open = true; $('clear').focus({ preventScroll: true }); }
  });
  confirmation.addEventListener('cancel', event => { if (resettingMemory) event.preventDefault(); });
  $('clear-confirm').addEventListener('click', async () => {
    if ($('clear-confirm').disabled) return;
    ++sessionEpoch; resettingMemory = true;
    $('clear-confirm').disabled = true; $('clear-cancel').disabled = true;
    $('clear-error').hidden = true;
    stopContextPreparation(); unsubscribeUsage();
    // Invalidate workspace saves synchronously, before controller cleanup can
    // yield to an old reply, meter, citation or queued persistence continuation.
    const clearing = workspace ? workspace.clear() : Promise.resolve().then(() => clearStoredMemory?.() ?? { cleared: true, durable: false });
    messages = []; pendingMessage = null; preparingContext = false;
    deferredContent.clear();
    $('prompt').value = ''; $('draft').value = ''; $('chat-error').hidden = true;
    for (const node of log.querySelectorAll('.message')) node.remove();
    $('chat-empty').hidden = false; $('context-usage').hidden = true; scrollLatest(true); render(controller.getState());
    const [cleared, stopped] = await Promise.allSettled([clearing, controller.cancel()]);
    const result = cleared.status === 'fulfilled' ? cleared.value : { cleared: false, error: cleared.reason?.message || 'Local storage could not be cleared.' };
    if (!result.cleared) {
      $('clear-error').hidden = false;
      $('clear-error').textContent = 'Clear did not finish. Chat is stopped in this tab. Retry clearing before continuing: ' + result.error;
      $('clear-confirm').disabled = false;
      return;
    }
    if (stopped.status === 'rejected') {
      $('clear-error').hidden = false;
      $('clear-error').textContent = 'Local chat and memory were cleared. Runtime cleanup did not finish; reload this page before continuing. Downloaded models are preserved.';
      return;
    }
    $('settings-status').textContent = 'Chat and memory cleared. Public Space starter facts will be restored. Downloaded models are preserved.';
    reload();
  });
  $('composer').addEventListener('submit', async event => {
    event.preventDefault();
    if (resettingMemory || controller.getState().phase !== 'ready' || preparingContext || workspace?.context.manualCompactionStatus?.().busy === true) return;
    const text = $('prompt').value.trim();
    if (!text) { $('prompt').focus(); return; }
    // Keep this preview bounded; no attachment/context injection or tool execution.
    if (!workspace && (messages.length >= 12 || messages.reduce((sum, item) => sum + item.content.length, text.length) > 6000)) {
      $('chat-error').hidden = false; $('chat-error').textContent = 'This preview has reached its conversation limit. Use Settings, then Clear chat & memory, to start fresh.'; return;
    }
    preparingContext = Boolean(workspace); // Reserve before persistence can yield.
    preparationController = workspace ? new AbortController() : undefined;
    const epoch = sessionEpoch;
    render(controller.getState());
    $('chat-error').hidden = true;
    const userTurn = workspace?.conversation.append({ role: 'user', content: text });
    messages.push({ role: 'user', content: text }); message('user', text, false, userTurn?.id);
    $('prompt').value = ''; $('draft').value = '';
    resizePrompt();
    $('prompt').focus({ preventScroll: true });
    const replyNode = message('assistant', '', true);
    pendingMessage = replyNode;
    try {
      if (workspace) await persistWorkspace(epoch);
      if (epoch !== sessionEpoch) return;
      if (workspace) { $('send').disabled = true; $('session-status').textContent = 'Preparing context'; }
      preparationController?.signal.throwIfAborted();
      const prepared = workspace ? await workspace.prepare({ signal: preparationController.signal }) : null;
      preparationController?.signal.throwIfAborted();
      if (prepared?.grounding) replyNode.setAttribute('data-checking-source', '');
      const generated = await controller.send(prepared?.messages || [{ role: 'system', content: 'You are a concise, helpful assistant. Answer in plain text.' }, ...messages]);
      if (epoch !== sessionEpoch) return;
      const problem = workspace && replyProblem(generated, text);
      if (problem) {
        paintMessage(replyNode, '');
        workspace.context.replyFailed({ requestSha256: prepared.measurement.requestSha256 });
        throw Error(problem);
      }
      const answer = groundedReply(generated, prepared?.grounding);
      paintMessage(replyNode, answer);
      const completion = controller.getState().completion;
      replyNode.dataset.finishReason = completion?.finishReason || 'unknown';
      if (completion?.finishReason === 'length' && completion.maxTokens === 160) {
        const status = replyNode.querySelector('.message-completion'); status.hidden = false;
        status.textContent = 'Reply reached the 160-token limit. You can ask for more.';
      }
      replyNode.classList.remove('pending');
      if (workspace) {
        const accepted = workspace.conversation.append({ role: 'assistant', content: answer });
        replyNode.id = 'turn-' + accepted.id; replyNode.tabIndex = -1;
        await workspace.captureAnswerSources({ answerTurnId: accepted.id, requestSha256: prepared.measurement.requestSha256 });
        if (epoch !== sessionEpoch) return;
        answerSources(replyNode, accepted.id);
        await persistWorkspace(epoch);
      }
      if (epoch !== sessionEpoch) return;
      scrollLatest();
      messages.push({ role: 'assistant', content: answer });
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      replyNode.classList.remove('pending'); replyNode.classList.add('interrupted');
      if (!rawMessages.get(replyNode)) {
        // This UI status is not model output and must not be copied or admitted.
        const status = replyNode.querySelector('.message-completion'); status.hidden = false; status.textContent = 'No completed answer.';
      }
      // Incomplete attempts remain visible, but are not silently sent as accepted history.
      if (workspace) { $('chat-error').hidden = false; $('chat-error').textContent = error.message; await persistWorkspace(epoch); }
      else messages.pop();
    } finally { if (epoch === sessionEpoch) { pendingMessage = null; preparingContext = false; preparationController = undefined; render(controller.getState()); } }
  });
  window.addEventListener('pagehide', () => {
    viewActive = false;
    stopContextPreparation(); unsubscribeUsage();
    void controller.dispose(); document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('selectionchange', flushSelection); deferredContent.clear();
    workspace?.dispose();
    document.removeEventListener('keydown', closeOptions);
    document.removeEventListener('pointerdown', closeOptions);
    window.removeEventListener('resize', fitViewport);
    window.visualViewport?.removeEventListener('resize', fitViewport);
    window.visualViewport?.removeEventListener('scroll', fitViewport);
    cancelAnimationFrame(viewportFrame);
    cancelAnimationFrame(documentFrame);
  }, { once: true });
  if (workspace) {
    if (typeof workspace.context.subscribeUsage === 'function') {
      unsubscribeUsage = workspace.context.subscribeUsage(value => { showContextUsage(value); queueMicrotask(() => render(controller.getState())); });
      showContextUsage(workspace.context.usageSnapshot());
    }
    const turns = workspace.conversation.snapshot().turns;
    messages = turns.map(({ role, content }) => ({ role, content }));
    for (const turn of turns) {
      const node = message(turn.role, turn.content, false, turn.id);
      if (turn.role === 'assistant') answerSources(node, turn.id);
    }
  }
  render(controller.getState());
  return { controller, getMessages: () => structuredClone(messages) };
}
