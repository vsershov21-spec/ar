#!/usr/bin/env node
// После attach-extra (шаг npm run build): пилот /mvp несёт СВОЙ снимок общих ассетов (OPS-01 / QA-01, ревью 30.11).
//
// Было: код /mvp — из ветки release, а модели без хэша, озвучка (voice/el/manifest.json и mp3), клипы Meshy
// (models/anims/meshy/manifest.json), card.mind, звуки, видео, персоны и Vosk — из корня сайта, то есть из main и
// текущего /srv/ar-extra. Любой push в main или задача ar-auto меняли то, что видят дети, мимо выпуска.
// Стало: сборка pilot читает ассеты из /mvp/ (VITE_ASSET_BASE='/mvp/', scripts/build/editions.mjs), а этот шаг кладёт
// в dist/mvp/ всё, что лежит в корне dist/ кроме страниц и кода других редакций (index.html, assets/, lab/, mvp/, test/),
// — жёсткими ссылками (место на диске не удваивается; на другой ФС — копией). ar-update берёт dist/mvp/ из кэша
// release-dist/<sha> целиком: что проверили при сборке release, то и отдаётся, пока release не сменится.
//
// Нет dist/mvp (сборка без pilot) — ничего не делает.  node scripts/build/pilot-assets.mjs [--dist <dist>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** верхний уровень dist/, который НЕ общий ассет: страницы и код редакций */
export const NOT_SHARED = new Set(['index.html', 'assets', 'lab', 'mvp', 'test']);

function link(src, dst) {
  try {
    fs.linkSync(src, dst);
  } catch (e) {
    if (e.code === 'EEXIST') {
      fs.rmSync(dst, { force: true });
      return link(src, dst);
    }
    fs.copyFileSync(src, dst);
  }
}

/** dist → dist/mvp: { files, bytes, dirs: [верхний уровень] } */
export function pilotAssets(dist, { log = () => {} } = {}) {
  const out = path.join(dist, 'mvp');
  if (!fs.existsSync(path.join(out, 'index.html'))) return { files: 0, bytes: 0, dirs: [] };
  let files = 0, bytes = 0;
  const dirs = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dist, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const r = path.join(rel, e.name);
      const s = path.join(dist, r), d = path.join(out, r);
      if (e.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        walk(r);
      } else if (e.isFile()) {
        link(s, d);
        files++;
        bytes += fs.statSync(s).size;
      } else if (e.isSymbolicLink()) {
        // окно совместимости keep-assets (симлинки на пул) — не снимок; их ставит keep-assets для /mvp сам
        log(`pilot-assets: симлинк ${r} пропущен`);
      }
    }
  };
  for (const e of fs.readdirSync(dist, { withFileTypes: true })) {
    if (e.name.startsWith('.') || NOT_SHARED.has(e.name)) continue;
    if (e.isDirectory()) {
      fs.mkdirSync(path.join(out, e.name), { recursive: true });
      walk(e.name);
      dirs.push(e.name);
    } else if (e.isFile() && !e.name.endsWith('.html')) {
      link(path.join(dist, e.name), path.join(out, e.name));
      files++;
      bytes += fs.statSync(path.join(dist, e.name)).size;
      dirs.push(e.name);
    }
  }
  return { files, bytes, dirs };
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const a = process.argv.slice(2);
  const dist = path.resolve(a.includes('--dist') ? a[a.indexOf('--dist') + 1] : path.join(root, 'dist'));
  const r = pilotAssets(dist, { log: console.warn });
  if (!r.dirs.length && !fs.existsSync(path.join(dist, 'mvp/index.html'))) console.log('pilot-assets: нет dist/mvp — пропуск');
  else console.log(`pilot-assets: /mvp — свой снимок ассетов: ${r.files} файлов, ${(r.bytes / 1048576).toFixed(1)} МБ (${r.dirs.join(', ')})`);
}
