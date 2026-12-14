import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  extractSentenceFromPageText,
  hashSentence,
  normalizeSentence,
  parseGeminiJson,
  splitIntoSentences
} from '../app.js';

const root = process.cwd();

// 1. Verify required web & Tauri files exist
const requiredFiles = [
  'index.html',
  'app.js',
  'styles.css',
  'icon.svg',
  'manifest.json',
  'sw.js',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src-tauri/capabilities/default.json'
];

for (const rel of requiredFiles) {
  assert.ok(existsSync(resolve(root, rel)), `Missing required file: ${rel}`);
}

// 2. Verify key DOM IDs referenced by app.js exist in index.html
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const requiredIds = [
  'pdf-file-input',
  'reader-viewport',
  'empty-state',
  'pdf-stage',
  'pdf-canvas',
  'text-layer',
  'btn-analyze-selection',
  'btn-prev',
  'btn-next',
  'page-scrubber',
  'dissect-sheet',
  'settings-drawer',
  'notes-drawer',
  'input-api-key',
  'input-model-id'
];

for (const id of requiredIds) {
  assert.ok(
    html.includes(`id="${id}"`),
    `index.html is missing required element id="${id}"`
  );
}

// 3. Verify pure French sentence deconstruction helpers
assert.equal(
  normalizeSentence('  « Il   vint  »\n'),
  '" il vint "'
);

const h1 = await hashSentence('Il vint à Paris.', 'English');
const h2 = await hashSentence('  il   vint à paris. ', 'English');
const h3 = await hashSentence('Il vint à Paris.', 'Spanish');
assert.equal(h1, h2, 'Normalized sentence hashes must match');
assert.notEqual(h1, h3, 'Different target languages must produce distinct hashes');

const samplePage = 'Il vint à Paris. Elle eût voulu partir ! Quel silence…';
const sentences = splitIntoSentences(samplePage);
assert.equal(sentences.length, 3, 'Should split 3 French sentences');

const extracted = extractSentenceFromPageText(samplePage, 20);
assert.equal(extracted.sentence, 'Elle eût voulu partir !');
assert.ok(extracted.context.includes('Il vint à Paris.'));
assert.ok(extracted.context.includes('Quel silence…'));

const parsed = parseGeminiJson(
  '```json\n{"meaning":"He came to Paris.","literary_flags":"passé simple (vint)","modern_spoken":"Il est venu à Paris.","syntax_map":"Il -> vint [passé simple] -> à Paris"}\n```'
);
assert.equal(parsed.meaning, 'He came to Paris.');
assert.equal(parsed.literary_flags, 'passé simple (vint)');
assert.equal(parsed.modern_spoken, 'Il est venu à Paris.');
assert.ok(parsed.syntax_map.includes('passé simple'));

// 4. Verify tauri.conf.json is valid JSON
const tauriConf = JSON.parse(
  readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8')
);
assert.equal(tauriConf.build.frontendDist, '../dist');
assert.ok(Array.isArray(tauriConf.app.windows) && tauriConf.app.windows.length > 0);

console.log('Smoke check passed: all assets, DOM hooks, French helpers, and Tauri config verified.');
