import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const distDir = resolve(root, 'dist');

const WEB_ASSETS = [
  'index.html',
  'app.js',
  'styles.css',
  'icon.svg',
  'manifest.json',
  'sw.js'
];

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

for (const asset of WEB_ASSETS) {
  const src = resolve(root, asset);
  if (!existsSync(src)) {
    throw new Error(`Missing required web asset: ${asset}`);
  }
  cpSync(src, resolve(distDir, asset));
}

console.log(`Bundled ${WEB_ASSETS.length} web assets into dist/`);
