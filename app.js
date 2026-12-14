const PDFJS_VERSION = '6.5.438';

const LS_KEYS = {
  apiKey: 'lecteur_fr_gemini_api_key',
  modelId: 'lecteur_fr_gemini_model',
  targetLang: 'lecteur_fr_target_lang',
  theme: 'lecteur_fr_theme'
};

const DEFAULTS = {
  modelId: 'gemini-3.5-flash-lite',
  targetLang: 'English',
  theme: 'sepia',
  zoom: 1.0
};

const DB_NAME = 'lecteur_fr_db';
const DB_VERSION = 1;

// ---------- Pure Helpers (exported for automated verification) ----------

export function normalizeSentence(text) {
  return String(text || '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D\u00AB\u00BB]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export async function hashSentence(sentence, targetLang = 'English') {
  const norm = `${String(targetLang).toLowerCase()}:${normalizeSentence(sentence)}`;
  if (globalThis.crypto && globalThis.crypto.subtle && globalThis.TextEncoder) {
    const data = new TextEncoder().encode(norm);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic FNV-1a fallback for non-secure contexts
  let h1 = 0x811c9dc5;
  for (let i = 0; i < norm.length; i += 1) {
    h1 ^= norm.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fnv_${(h1 >>> 0).toString(16)}`;
}

export function splitIntoSentences(pageText) {
  const cleaned = String(pageText || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const sentences = [];
  const regex = /[^.!?…]+(?:[.!?…]+["»”')]*|$)/g;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const raw = match[0].trim();
    if (raw) {
      sentences.push({
        text: raw,
        start: match.index,
        end: match.index + match[0].length
      });
    }
  }
  return sentences;
}

export function extractSentenceFromPageText(pageText, charOffset) {
  const sentences = splitIntoSentences(pageText);
  if (sentences.length === 0) {
    return { sentence: '', context: '' };
  }
  let idx = sentences.findIndex((s) => charOffset >= s.start && charOffset <= s.end);
  if (idx === -1) {
    idx = 0;
  }
  const prev = idx > 0 ? sentences[idx - 1].text : '';
  const curr = sentences[idx].text;
  const next = idx < sentences.length - 1 ? sentences[idx + 1].text : '';
  const context = [prev, curr, next].filter(Boolean).join(' ');
  return { sentence: curr, context };
}

export function parseGeminiJson(rawText) {
  let text = String(rawText || '').trim();
  if (!text) {
    throw new Error('Empty response from Gemini API.');
  }

  // Strip markdown code fences (```json ... ``` or ``` ... ```)
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Fallback: extract outermost JSON object if surrounded by prose
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('Could not parse JSON from Gemini response.');
    }
    parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Gemini response JSON must be an object.');
  }

  const normalizeField = (val, fallback = '') => {
    if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean).join(', ') || fallback;
    if (val === null || val === undefined) return fallback;
    return String(val).trim() || fallback;
  };

  return {
    meaning: normalizeField(parsed.meaning, 'No translation provided.'),
    literary_flags: normalizeField(parsed.literary_flags, 'None'),
    modern_spoken: normalizeField(parsed.modern_spoken, '—'),
    syntax_map: normalizeField(parsed.syntax_map, '—')
  };
}

// ---------- IndexedDB Layer ----------

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('books')) {
        db.createObjectStore('books', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('analyses')) {
        const store = db.createObjectStore('analyses', { keyPath: 'hash' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAllAnalyses() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('analyses', 'readonly');
    const req = tx.objectStore('analyses').getAll();
    req.onsuccess = () => {
      const rows = req.result || [];
      rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

// ---------- PDF.js Loader (v6.x jsDelivr ESM + unpkg fallback) ----------

async function loadPdfJs() {
  const supportsModernBuild =
    typeof Map.prototype.getOrInsertComputed === 'function' &&
    typeof Math.sumPrecise === 'function';
  const subPath = supportsModernBuild ? 'build' : 'legacy/build';

  const cdns = [
    `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/${subPath}`,
    `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/${subPath}`
  ];

  let lastErr;
  for (const base of cdns) {
    try {
      const mod = await import(`${base}/pdf.min.mjs`);
      mod.GlobalWorkerOptions.workerSrc = `${base}/pdf.worker.min.mjs`;
      return mod;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Unable to load PDF.js v${PDFJS_VERSION}: ${lastErr?.message || 'Network error'}`);
}

// ---------- App State & Initialization ----------

const state = {
  pdfjsLib: null,
  pdfDoc: null,
  bookName: '',
  bookData: null,
  currentPage: 1,
  numPages: 0,
  zoom: DEFAULTS.zoom,
  theme: DEFAULTS.theme,
  targetLang: DEFAULTS.targetLang,
  modelId: DEFAULTS.modelId,
  pageTextFull: '',
  spanOffsets: [],
  renderTask: null,
  activeFilter: 'all',
  notesCache: []
};

function getEl(id) {
  return document.getElementById(id);
}

function applyTheme(theme) {
  const valid = ['light', 'sepia', 'dark'].includes(theme) ? theme : DEFAULTS.theme;
  state.theme = valid;
  document.documentElement.setAttribute('data-theme', valid);
  localStorage.setItem(LS_KEYS.theme, valid);
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.theme === valid);
  });
}

function loadSettingsFromLocalStorage() {
  const apiKey = localStorage.getItem(LS_KEYS.apiKey) || '';
  const modelId = localStorage.getItem(LS_KEYS.modelId) || DEFAULTS.modelId;
  const targetLang = localStorage.getItem(LS_KEYS.targetLang) || DEFAULTS.targetLang;
  const theme = localStorage.getItem(LS_KEYS.theme) || DEFAULTS.theme;

  state.modelId = modelId;
  state.targetLang = targetLang;
  applyTheme(theme);

  const keyInput = getEl('input-api-key');
  const modelInput = getEl('input-model-id');
  if (keyInput) keyInput.value = apiKey;
  if (modelInput) modelInput.value = modelId;

  document.querySelectorAll('.model-preset').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.model === modelId);
  });
  document.querySelectorAll('.seg-btn[data-lang]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === targetLang);
  });
}

async function persistBookState() {
  if (!state.bookData) return;
  try {
    await idbPut('books', {
      id: 'current',
      name: state.bookName,
      data: state.bookData,
      currentPage: state.currentPage,
      zoom: state.zoom,
      theme: state.theme,
      updatedAt: Date.now()
    });
  } catch (err) {
    console.warn('Could not persist book state:', err);
  }
}

function updateNavControls() {
  const hasBook = Boolean(state.pdfDoc);
  getEl('btn-prev').disabled = !hasBook || state.currentPage <= 1;
  getEl('btn-next').disabled = !hasBook || state.currentPage >= state.numPages;
  getEl('btn-zoom-out').disabled = !hasBook || state.zoom <= 0.6;
  getEl('btn-zoom-in').disabled = !hasBook || state.zoom >= 2.5;

  const scrubber = getEl('page-scrubber');
  scrubber.disabled = !hasBook;
  scrubber.max = String(Math.max(1, state.numPages));
  scrubber.value = String(state.currentPage);

  getEl('page-indicator').textContent = hasBook
    ? `Page ${state.currentPage} / ${state.numPages}`
    : 'Page 0 / 0';
  getEl('zoom-label').textContent = `${Math.round(state.zoom * 100)}%`;
  getEl('book-title').textContent = state.bookName || 'No book loaded';
}

async function renderCurrentPage() {
  if (!state.pdfDoc) return;

  if (state.renderTask) {
    try {
      state.renderTask.cancel();
    } catch {
      // ignore cancellation errors
    }
    state.renderTask = null;
  }

  const page = await state.pdfDoc.getPage(state.currentPage);
  const viewportEl = getEl('reader-viewport');
  const availableWidth = Math.max(280, viewportEl.clientWidth - 16);
  const baseViewport = page.getViewport({ scale: 1 });
  const fitScale = availableWidth / baseViewport.width;
  const effectiveScale = fitScale * state.zoom;
  const viewport = page.getViewport({ scale: effectiveScale });

  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const canvas = getEl('pdf-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });

  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const container = getEl('page-container');
  container.style.width = `${Math.floor(viewport.width)}px`;
  container.style.height = `${Math.floor(viewport.height)}px`;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const renderTask = page.render({ canvasContext: ctx, viewport });
  state.renderTask = renderTask;

  try {
    await renderTask.promise;
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') return;
    throw err;
  }

  // Render aligned interactive TextLayer
  const textLayerEl = getEl('text-layer');
  textLayerEl.innerHTML = '';
  textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));

  const textContent = await page.getTextContent();
  const textLayer = new state.pdfjsLib.TextLayer({
    textContentSource: textContent,
    container: textLayerEl,
    viewport
  });
  await textLayer.render();

  // Index spans for accurate tap-to-sentence extraction
  buildPageTextIndex(textLayerEl);
  updateNavControls();
}

function buildPageTextIndex(textLayerEl) {
  const spans = Array.from(textLayerEl.querySelectorAll('span'));
  let full = '';
  const offsets = [];
  for (const span of spans) {
    const txt = span.textContent || '';
    if (!txt) continue;
    const start = full.length;
    full += txt;
    const end = full.length;
    offsets.push({ span, start, end });
    if (!txt.endsWith(' ')) {
      full += ' ';
    }
  }
  state.pageTextFull = full;
  state.spanOffsets = offsets;
}

async function openPdfBuffer(arrayBuffer, fileName, restorePage = 1) {
  if (!state.pdfjsLib) {
    state.pdfjsLib = await loadPdfJs();
  }
  const copy = arrayBuffer.slice(0);
  const loadingTask = state.pdfjsLib.getDocument({ data: new Uint8Array(copy) });
  state.pdfDoc = await loadingTask.promise;
  state.bookName = fileName;
  state.bookData = arrayBuffer;
  state.numPages = state.pdfDoc.numPages;
  state.currentPage = Math.min(Math.max(1, restorePage), state.numPages);

  getEl('empty-state').hidden = true;
  getEl('pdf-stage').hidden = false;

  await persistBookState();
  await renderCurrentPage();
}

// ---------- Tap-to-Dissect & Gemini API ----------

function showBottomSheet(sentence) {
  const sheet = getEl('dissect-sheet');
  getEl('sheet-sentence').textContent = sentence;
  getEl('sheet-cache-badge').hidden = true;
  getEl('sheet-model-badge').textContent = state.modelId;
  getEl('sheet-loading').hidden = false;
  getEl('sheet-error').hidden = true;
  getEl('sheet-result').hidden = true;
  sheet.style.transform = 'translateY(0)';
  sheet.hidden = false;
}

function closeBottomSheet() {
  getEl('dissect-sheet').hidden = true;
  getEl('btn-analyze-selection').hidden = true;
}

function renderDissectionResult(result, fromCache) {
  getEl('sheet-loading').hidden = true;
  getEl('sheet-error').hidden = true;
  getEl('sheet-cache-badge').hidden = !fromCache;
  getEl('meaning-lang-label').textContent = `Meaning (${result.targetLang || state.targetLang})`;
  getEl('res-meaning').textContent = result.meaning;

  const flagsWrap = getEl('res-flags');
  flagsWrap.innerHTML = '';
  const flags = String(result.literary_flags || 'None')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (flags.length === 0 || (flags.length === 1 && flags[0].toLowerCase() === 'none')) {
    const pill = document.createElement('span');
    pill.className = 'flag-pill neutral';
    pill.textContent = 'None';
    flagsWrap.appendChild(pill);
  } else {
    for (const flag of flags) {
      const pill = document.createElement('span');
      pill.className = 'flag-pill';
      pill.textContent = flag;
      flagsWrap.appendChild(pill);
    }
  }

  getEl('res-spoken').textContent = result.modern_spoken;
  getEl('res-syntax').textContent = result.syntax_map;
  getEl('sheet-result').hidden = false;
}

function showSheetError(message, showSettingsBtn = false) {
  getEl('sheet-loading').hidden = true;
  getEl('sheet-result').hidden = true;
  getEl('sheet-error-msg').textContent = message;
  getEl('btn-open-settings-from-error').hidden = !showSettingsBtn;
  getEl('sheet-error').hidden = false;
}

async function analyzeSentence(sentence, context) {
  const cleanSentence = String(sentence || '').trim();
  if (!cleanSentence) return;

  showBottomSheet(cleanSentence);
  const hash = await hashSentence(cleanSentence, state.targetLang);

  // Instant offline cache check
  const cached = await idbGet('analyses', hash);
  if (cached) {
    renderDissectionResult(cached, true);
    return;
  }

  const apiKey = (localStorage.getItem(LS_KEYS.apiKey) || '').trim();
  if (!apiKey) {
    showSheetError('Add your Gemini API key in Settings to dissect new sentences.', true);
    return;
  }

  const model = (state.modelId || DEFAULTS.modelId).trim();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = [
    `Analyze this French literary sentence for a learner (target translation language: ${state.targetLang}).`,
    `Sentence: "${cleanSentence}"`,
    `Surrounding context: "${context || cleanSentence}"`,
    `Return ONLY a strict JSON object with exactly these 4 string keys:`,
    `- "meaning": concise natural ${state.targetLang} translation`,
    `- "literary_flags": identify passé simple, imparfait du subjonctif, literary inversions, archaic vocabulary, or ne explétif (or "None" if standard)`,
    `- "modern_spoken": how a native speaker in France would actually say the same idea aloud today`,
    `- "syntax_map": a 1-line grammatical skeleton (Subject -> Core Verb [tense/mood] -> Clause links)`
  ].join('\n');

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2
        }
      })
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Gemini API error (${response.status}): ${errBody.slice(0, 140) || response.statusText}`);
    }

    const payload = await response.json();
    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = parseGeminiJson(rawText);

    const record = {
      hash,
      sentence: cleanSentence,
      context: context || cleanSentence,
      page: state.currentPage,
      bookName: state.bookName,
      model,
      targetLang: state.targetLang,
      ...parsed,
      createdAt: Date.now()
    };

    await idbPut('analyses', record);
    renderDissectionResult(record, false);
    await refreshNotesBadge();
  } catch (err) {
    showSheetError(err.message || 'Failed to analyze sentence.');
  }
}

// ---------- Saved Notes Drawer ----------

async function refreshNotesBadge() {
  state.notesCache = await idbGetAllAnalyses();
  const badge = getEl('notes-badge');
  if (state.notesCache.length > 0) {
    badge.textContent = String(state.notesCache.length);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function renderNotesList() {
  const listEl = getEl('notes-list');
  listEl.innerHTML = '';

  const filter = state.activeFilter;
  const filtered = state.notesCache.filter((item) => {
    if (filter === 'all') return true;
    return String(item.literary_flags || '').toLowerCase().includes(filter);
  });

  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-notes';
    empty.textContent = state.notesCache.length === 0
      ? 'No dissected sentences saved yet. Tap any sentence while reading!'
      : 'No saved sentences match this tense filter.';
    listEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'note-card';

    const top = document.createElement('div');
    top.className = 'note-card-top';
    top.textContent = `Page ${item.page || '?'} • ${item.literary_flags || 'None'}`;

    const sent = document.createElement('p');
    sent.className = 'note-sentence';
    sent.textContent = item.sentence;

    const meaning = document.createElement('p');
    meaning.className = 'note-meaning';
    meaning.textContent = item.meaning;

    const actions = document.createElement('div');
    actions.className = 'note-actions';

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'secondary-btn small-btn';
    viewBtn.textContent = 'View';
    viewBtn.addEventListener('click', () => {
      closeDrawers();
      showBottomSheet(item.sentence);
      renderDissectionResult(item, true);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'secondary-btn small-btn';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      await idbDelete('analyses', item.hash);
      await refreshNotesBadge();
      renderNotesList();
    });

    actions.append(viewBtn, delBtn);
    card.append(top, sent, meaning, actions);
    listEl.appendChild(card);
  }
}

function exportNotesJson() {
  const blob = new Blob([JSON.stringify(state.notesCache, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'lecteur-fr-notes.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------- Drawers & Gestures ----------

function openDrawer(drawerId) {
  closeDrawers();
  getEl('drawer-backdrop').hidden = false;
  getEl(drawerId).hidden = false;
}

function closeDrawers() {
  getEl('drawer-backdrop').hidden = true;
  getEl('settings-drawer').hidden = true;
  getEl('notes-drawer').hidden = true;
}

function setupSwipeToDismiss() {
  const handle = getEl('sheet-drag-handle');
  const sheet = getEl('dissect-sheet');
  let startY = 0;
  let deltaY = 0;

  handle.addEventListener('touchstart', (e) => {
    startY = e.touches[0].clientY;
    deltaY = 0;
    sheet.style.transition = 'none';
  }, { passive: true });

  handle.addEventListener('touchmove', (e) => {
    deltaY = Math.max(0, e.touches[0].clientY - startY);
    sheet.style.transform = `translateY(${deltaY}px)`;
  }, { passive: true });

  handle.addEventListener('touchend', () => {
    sheet.style.transition = 'transform 0.22s ease';
    if (deltaY > 64) {
      closeBottomSheet();
    } else {
      sheet.style.transform = 'translateY(0)';
    }
  });
}

// ---------- Event Wiring ----------

function wireEvents() {
  getEl('pdf-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      await openPdfBuffer(buffer, file.name, 1);
    } catch (err) {
      showBottomSheet(file.name);
      showSheetError(`Could not open PDF: ${err.message}`);
    }
    e.target.value = '';
  });

  getEl('btn-prev').addEventListener('click', async () => {
    if (!state.pdfDoc || state.currentPage <= 1) return;
    state.currentPage -= 1;
    await persistBookState();
    await renderCurrentPage();
  });

  getEl('btn-next').addEventListener('click', async () => {
    if (!state.pdfDoc || state.currentPage >= state.numPages) return;
    state.currentPage += 1;
    await persistBookState();
    await renderCurrentPage();
  });

  getEl('page-scrubber').addEventListener('change', async (e) => {
    if (!state.pdfDoc) return;
    state.currentPage = Number(e.target.value) || 1;
    await persistBookState();
    await renderCurrentPage();
  });

  getEl('btn-zoom-in').addEventListener('click', async () => {
    state.zoom = Math.min(2.5, Math.round((state.zoom + 0.15) * 100) / 100);
    await persistBookState();
    await renderCurrentPage();
  });

  getEl('btn-zoom-out').addEventListener('click', async () => {
    state.zoom = Math.max(0.6, Math.round((state.zoom - 0.15) * 100) / 100);
    await persistBookState();
    await renderCurrentPage();
  });

  // Tap on a sentence in TextLayer
  getEl('text-layer').addEventListener('click', (e) => {
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 2) {
      return; // User is selecting text; floating pill handles it
    }
    const targetSpan = e.target.closest('span');
    if (!targetSpan) return;

    targetSpan.classList.add('tapped-flash');
    setTimeout(() => targetSpan.classList.remove('tapped-flash'), 450);

    const entry = state.spanOffsets.find((item) => item.span === targetSpan);
    if (!entry) return;
    const { sentence, context } = extractSentenceFromPageText(state.pageTextFull, entry.start);
    if (sentence) {
      // Keep tapped text visible above the 45% bottom sheet
      const rect = targetSpan.getBoundingClientRect();
      if (rect.bottom > window.innerHeight * 0.52) {
        getEl('reader-viewport').scrollBy({ top: rect.bottom - window.innerHeight * 0.45, behavior: 'smooth' });
      }
      analyzeSentence(sentence, context);
    }
  });

  // Selection -> floating Analyze pill
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    const pill = getEl('btn-analyze-selection');
    const anchor = sel?.anchorNode?.parentElement;
    if (text.length > 2 && anchor && anchor.closest('#text-layer')) {
      pill.hidden = false;
    } else {
      pill.hidden = true;
    }
  });

  getEl('btn-analyze-selection').addEventListener('click', () => {
    const sel = window.getSelection();
    const selected = sel ? sel.toString().trim() : '';
    if (!selected) return;
    const idx = state.pageTextFull.indexOf(selected);
    const { context } = idx >= 0
      ? extractSentenceFromPageText(state.pageTextFull, idx)
      : { context: selected };
    getEl('btn-analyze-selection').hidden = true;
    analyzeSentence(selected, context);
  });

  getEl('btn-close-sheet').addEventListener('click', closeBottomSheet);
  getEl('btn-open-settings-from-error').addEventListener('click', () => {
    closeBottomSheet();
    openDrawer('settings-drawer');
  });

  // Settings Drawer
  getEl('btn-settings').addEventListener('click', () => openDrawer('settings-drawer'));
  getEl('btn-close-settings').addEventListener('click', closeDrawers);
  getEl('drawer-backdrop').addEventListener('click', closeDrawers);

  getEl('btn-toggle-key').addEventListener('click', () => {
    const inp = getEl('input-api-key');
    const isHidden = inp.type === 'password';
    inp.type = isHidden ? 'text' : 'password';
    getEl('btn-toggle-key').textContent = isHidden ? 'Hide' : 'Show';
  });

  getEl('input-api-key').addEventListener('input', (e) => {
    localStorage.setItem(LS_KEYS.apiKey, e.target.value.trim());
    getEl('settings-status').textContent = 'API key saved locally.';
  });

  getEl('input-model-id').addEventListener('input', (e) => {
    const val = e.target.value.trim() || DEFAULTS.modelId;
    state.modelId = val;
    localStorage.setItem(LS_KEYS.modelId, val);
    document.querySelectorAll('.model-preset').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.model === val);
    });
  });

  document.querySelectorAll('.model-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const model = btn.dataset.model;
      state.modelId = model;
      getEl('input-model-id').value = model;
      localStorage.setItem(LS_KEYS.modelId, model);
      document.querySelectorAll('.model-preset').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.querySelectorAll('.seg-btn[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.targetLang = btn.dataset.lang;
      localStorage.setItem(LS_KEYS.targetLang, state.targetLang);
      document.querySelectorAll('.seg-btn[data-lang]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      applyTheme(btn.dataset.theme);
      await persistBookState();
    });
  });

  // Saved Notes Drawer
  getEl('btn-notes').addEventListener('click', async () => {
    await refreshNotesBadge();
    renderNotesList();
    openDrawer('notes-drawer');
  });
  getEl('btn-close-notes').addEventListener('click', closeDrawers);
  getEl('btn-export-notes').addEventListener('click', exportNotesJson);

  getEl('notes-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('.chip-btn');
    if (!btn) return;
    state.activeFilter = btn.dataset.filter || 'all';
    document.querySelectorAll('#notes-filters .chip-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderNotesList();
  });

  setupSwipeToDismiss();
}

async function init() {
  if (typeof document === 'undefined') return;
  loadSettingsFromLocalStorage();
  wireEvents();
  await refreshNotesBadge();

  if ('serviceWorker' in navigator && !window.__TAURI_INTERNALS__) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Restore last PDF & reading state offline
  try {
    const savedBook = await idbGet('books', 'current');
    if (savedBook && savedBook.data) {
      state.zoom = savedBook.zoom || DEFAULTS.zoom;
      if (savedBook.theme) applyTheme(savedBook.theme);
      await openPdfBuffer(savedBook.data, savedBook.name || 'Saved Book.pdf', savedBook.currentPage || 1);
    }
  } catch (err) {
    console.warn('Could not restore saved book:', err);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', init);
}
