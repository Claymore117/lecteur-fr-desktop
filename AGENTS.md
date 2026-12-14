# AGENTS.md — Lecteur FR

Guidance for AI coding agents and contributors working on **Lecteur FR**, a classic French novel PDF reader packaged as both a vanilla ES-module PWA and a **Tauri v2** Windows desktop app (WebView2).

---

## 1. Repository Structure

```text
lecteur-fr-pwa/
├── index.html                           # Single-page app shell (top bar, reader viewport, bottom nav, dissect sheet, drawers)
├── app.js                               # Core ES-module logic: PDF.js loader, TextLayer indexing, Gemini API, IndexedDB, UI events
├── styles.css                           # Responsive styling + Light / Sepia / Dark themes + PDF.js TextLayer rules
├── icon.svg                             # Master square 512×512 app icon (source of truth for PWA & Tauri icons)
├── manifest.json                        # PWA web app manifest
├── sw.js                                # PWA service worker (automatically skipped inside Tauri WebView2)
├── package.json                         # Tauri CLI v2 devDependency + npm scripts
├── scripts/
│   ├── build-web.mjs                    # Copies the 6 static web assets into dist/ for Tauri bundling
│   └── smoke-check.mjs                  # Automated frontend & pure-helper verification run in CI
├── src-tauri/
│   ├── Cargo.toml                       # Rust crate manifest (tauri v2)
│   ├── build.rs                         # Tauri build script
│   ├── tauri.conf.json                  # Window config (1100×800), CSP, frontendDist (../dist), MSI + NSIS bundle targets
│   ├── capabilities/default.json        # Tauri v2 capability permissions for the `main` window
│   ├── icons/                           # Generated PNG & Windows .ico icons (synced from icon.svg)
│   └── src/
│       ├── main.rs                      # Windows GUI entrypoint
│       └── lib.rs                       # Tauri app builder
└── .github/workflows/build-desktop.yml  # CI: smoke check + icon sync + Windows .msi/.exe build + artifacts/releases
```

> **Important:** The 6 static web files (`index.html`, `app.js`, `styles.css`, `icon.svg`, `manifest.json`, `sw.js`) live at the repository root so both PWA hosting and Tauri bundling (`npm run build:web` -> `dist/`) stay in sync. If you add a new frontend file (JS, CSS, font, or image), add it to `WEB_ASSETS` in `scripts/build-web.mjs` and `APP_SHELL` in `sw.js`.

---

## 2. Core Features & Invariants (Do Not Break)

### PDF Rendering & Interactive TextLayer (`app.js`, `styles.css`)
- Loads **PDF.js v6** (`pdfjs-dist@6.5.438`) dynamically from `cdn.jsdelivr.net` with `unpkg.com` fallback.
- Renders each page to `#pdf-canvas` (HiDPI-aware) and overlays an aligned `#text-layer` (`pdfjsLib.TextLayer`).
- `buildPageTextIndex(textLayerEl)` maps every rendered `<span>` to character offsets in `state.pageTextFull` so clicking any word extracts its enclosing French sentence plus 1 sentence of before/after context.
- **Keep these DOM IDs intact** (also checked by `scripts/smoke-check.mjs`): `pdf-file-input`, `reader-viewport`, `empty-state`, `pdf-stage`, `pdf-canvas`, `text-layer`, `btn-analyze-selection`, `btn-prev`, `btn-next`, `page-scrubber`, `dissect-sheet`, `settings-drawer`, `notes-drawer`, `input-api-key`, `input-model-id`.

### French Literary Deconstruction (`app.js`)
- **Tap-to-Dissect**: Tapping a span in `#text-layer` opens `#dissect-sheet` (<= 45% viewport height, swipe-to-dismiss supported) and analyzes the sentence.
- **Custom Selection**: Highlighting > 2 chars inside `#text-layer` reveals `#btn-analyze-selection` ("Analyze Selection").
- **Gemini API Contract**: Calls `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` expecting strict JSON with exactly 4 string keys:
  - `meaning`: Natural translation in the user's selected target language (`English` or `Spanish`).
  - `literary_flags`: Literary grammar markers (`passé simple`, `imparfait du subjonctif`, `inversion`, `archaic`, `ne explétif`, or `None`).
  - `modern_spoken`: Modern everyday spoken French equivalent.
  - `syntax_map`: 1-line grammatical skeleton (`Subject -> Core Verb [tense/mood] -> Clause links`).
- **Pure Exported Helpers** in `app.js` (keep exported for `scripts/smoke-check.mjs`):
  - `normalizeSentence(text)`
  - `hashSentence(sentence, targetLang)`
  - `splitIntoSentences(pageText)`
  - `extractSentenceFromPageText(pageText, charOffset)`
  - `parseGeminiJson(rawText)`

### Offline Persistence (`localStorage` & `IndexedDB`)
- **`localStorage` keys** (preserve exact names to avoid wiping user settings):
  - `lecteur_fr_gemini_api_key`
  - `lecteur_fr_gemini_model` (default: `gemini-3.5-flash-lite`)
  - `lecteur_fr_target_lang` (default: `English`)
  - `lecteur_fr_theme` (`light`, `sepia`, `dark`; default: `sepia`)
- **`IndexedDB` database**: `lecteur_fr_db` (v1) with two object stores:
  - `books` (`keyPath: 'id'`, stores `'current'` PDF `ArrayBuffer`, `name`, `currentPage`, `zoom`, `theme`)
  - `analyses` (`keyPath: 'hash'`, indexed by `createdAt`; caches every dissected sentence for instant offline lookup and powers the **Saved Notes** drawer, tense filter chips, and JSON export)
- **Tauri WebView2 Persistence**: Preserved automatically under `%APPDATA%\com.lecteurfr.desktop\EBWebView` as long as `identifier` in `src-tauri/tauri.conf.json` remains `"com.lecteurfr.desktop"`.

### Desktop Security / CSP (`src-tauri/tauri.conf.json`)
- The CSP in `src-tauri/tauri.conf.json` explicitly allows:
  - `https://cdn.jsdelivr.net` and `https://unpkg.com` (PDF.js ESM modules, workers, and fonts)
  - `https://generativelanguage.googleapis.com` (Gemini API requests)
  - `blob:` and `data:` (PDF.js workers, canvas, and JSON note exports)
  - `'unsafe-inline'` in `style-src` (required by PDF.js `TextLayer` span positioning)
- Never remove these directives without verifying PDF loading and Gemini dissection inside Tauri WebView2.
- Service Worker registration in `app.js` is guarded by `!window.__TAURI_INTERNALS__` so it runs in web browsers without interfering with Tauri's bundled asset protocol.

---

## 3. Commands & Automated Builds

### Local Development & Verification
```bash
# Install Tauri CLI
npm install

# Run frontend & pure-helper smoke checks
npm run smoke

# Bundle static web assets into dist/
npm run build:web

# Regenerate src-tauri/icons/* from icon.svg
npm run icons

# Launch the Tauri desktop app in dev mode (requires Rust + Node)
npm run tauri:dev

# Build Windows .msi and .exe installers locally
npm run tauri:build
```

### Quick Web Preview (No Node/Rust Required)
```bash
py -m http.server 8080
# Then open http://localhost:8080
```

### CI/CD (GitHub Actions)
- **Every push to `main`** runs `.github/workflows/build-desktop.yml` on `windows-latest`:
  1. Runs `npm run smoke`
  2. Syncs icons from `icon.svg` via `npm run icons`
  3. Builds `.msi` (WiX) and `-setup.exe` (NSIS) installers via `tauri-apps/tauri-action@v0`
  4. Uploads both installers as the `lecteur-fr-windows-installers` GitHub Artifact
- **Every version tag push (`v*`, e.g., `v0.1.0`)** also creates a GitHub Release and attaches the `.msi` and `.exe` installers automatically.
  - Remember to bump `"version"` in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` before tagging a release.
