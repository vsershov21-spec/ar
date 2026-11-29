#!/usr/bin/env node
// Дымовая проверка сборки пилота /mvp ДО переключения сайта (OPS-05/06, ревью 30.11). Только файлы, без сети и браузера.
//
//   node scripts/build/release-smoke.mjs [--dist dist] [--sha <коммит>] [--require-extra] [--write] [--json]
//
// Проверяет dist/mvp/:
//   · index.html есть, метка <meta name="ar-build" content="<sha> pilot"> (с --sha — тот коммит);
//   · все /mvp/assets/… из HTML и все assets/<имя>-<хэш>.(js|css|wasm) из кода (ленивые чанки, воркеры, wasm) — на месте;
//   · сжатые модели из карты бандла (models/…/opt/<имя>.<хэш>.glb) лежат в снимке пилота (dist/mvp/…; старая
//     сборка без снимка — в корне dist/), карта не пустая (model-opt не упал молча);
//   · озвучка: voice/el/manifest.json — JSON, каждый файл реплики есть; клипы Meshy из манифеста есть; sfx.json → sfx.mp3;
//   · Vosk: models/vosk-ru-small-0.22/model.tar.gz ≥ 40 МБ.
// --require-extra (или AR_REQUIRE_EXTRA=1 — на сервере в /etc/ar/ar.env): нет озвучки (меньше AR_MIN_VOICE реплик,
// по умолчанию 200), нет Vosk или пустая карта сжатых моделей — ОШИБКА (без флага — предупреждение: ноутбук, CI).
// --write — записать dist/mvp/ar-release.json: коммит, хэш кода (index.html + assets/) и хэш ассетов снимка — по нему
// release-check.sh сверяет, что на сайте ровно проверенная сборка. Код выхода 1 — что-то не так (ar-update не
// переключает /mvp и помечает sha .failed).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const VOSK = 'models/vosk-ru-small-0.22/model.tar.gz';
export const VOSK_MIN = 40 * 1024 * 1024;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** обычные файлы (без симлинков окна совместимости) папки → отсортированные относительные пути */
export function listFiles(dir, filter = () => true, rel = '') {
  const out = [];
  let list = [];
  try {
    list = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of list) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, filter, r));
    else if (e.isFile() && filter(r)) out.push(r);
  }
  return out.sort();
}

/** хэш набора файлов: sha256 от «путь sha256(файл)\n» по порядку */
export function treeHash(dir, files) {
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(`${f} ${sha256(fs.readFileSync(path.join(dir, f)))}\n`);
  return h.digest('hex');
}

const IS_CODE = (r) => r === 'index.html' || r.startsWith('assets/');
const IS_META = (r) => r === 'ar-release.json';

/** → { ok, fails: string[], warns: string[], info } */
export function smoke(dist, { sha = '', requireExtra = false, minVoice = 200, write = false } = {}) {
  const fails = [], warns = [], info = {};
  const P = path.join(dist, 'mvp');
  const fail = (m) => fails.push(m);
  const soft = (m) => (requireExtra ? fails : warns).push(m);
  const has = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (!has(path.join(P, 'index.html'))) return { ok: false, fails: ['нет mvp/index.html'], warns, info };
  const html = fs.readFileSync(path.join(P, 'index.html'), 'utf8');
  const mark = /<meta name="ar-build" content="([^"]*)"/.exec(html)?.[1] ?? '';
  info.mark = mark;
  if (!/ pilot$/.test(mark)) fail(`метка ar-build «${mark}» — не редакция pilot`);
  if (sha && !(mark.startsWith(sha.slice(0, 7)) || sha.startsWith(mark.split(' ')[0]))) fail(`метка ar-build «${mark}» — не коммит ${sha.slice(0, 7)}`);
  const refs = [...html.matchAll(/(?:src|href)="(\/mvp\/assets\/[^"]+)"/g)].map((m) => m[1].slice('/mvp/'.length));
  if (!refs.length) fail('в index.html нет /mvp/assets/…');
  for (const r of refs) if (!has(path.join(P, r))) fail(`index.html → нет ${r}`);

  const own = listFiles(P);
  const js = own.filter((f) => f.startsWith('assets/') && f.endsWith('.js'));
  const code = js.map((f) => fs.readFileSync(path.join(P, f), 'utf8')).join('\n');
  // ленивые чанки, воркеры, wasm, css: «assets/<имя>-<хэш>.<ext>» (preload, new URL) и «./<имя>-<хэш>.js» (import())
  const chunks = [...new Set([...code.matchAll(/(?:assets\/|["'`]\.\/)([\w.-]+-[\w-]{8}\.(?:js|css|wasm))\b/g)].map((m) => 'assets/' + m[1]))];
  const lost = chunks.filter((c) => !has(path.join(P, c)));
  if (lost.length) fail(`чанков из кода нет в mvp/assets: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ` (+${lost.length - 5})` : ''}`);
  info.chunks = chunks.length;
  const wasm = own.filter((f) => f.startsWith('assets/') && f.endsWith('.wasm'));
  if (!wasm.length) fail('нет ни одного .wasm в mvp/assets (транскодер текстур)');

  // снимок ассетов (OPS-01): есть mvp/models — пилот читает ассеты из /mvp/
  const self = fs.existsSync(path.join(P, 'models'));
  info.selfContained = self;
  const A = self ? P : dist;
  if (!self) warns.push('старая схема: ассеты /mvp — из корня сайта (нет mvp/models): /mvp зависит от main');
  const opt = [...new Set([...code.matchAll(/models\/(?:[\w-]+\/)*opt\/[\w.-]+\.glb/g)].map((m) => m[0]))];
  info.models = opt.length;
  if (!opt.length) soft('в коде нет сжатых моделей (models/…/opt/*.glb) — model-opt не отработал, модели несжатые');
  const noOpt = opt.filter((p) => !has(path.join(A, p)));
  if (noOpt.length) fail(`сжатых моделей нет в ${self ? 'mvp/' : 'корне'}: ${noOpt.slice(0, 5).join(', ')}${noOpt.length > 5 ? ` (+${noOpt.length - 5})` : ''}`);

  // озвучка
  const vm = path.join(A, 'voice/el/manifest.json');
  let voice = 0;
  if (has(vm)) {
    try {
      const m = JSON.parse(fs.readFileSync(vm, 'utf8'));
      const lines = Object.values(m.lines ?? {});
      voice = lines.length;
      const miss = lines.filter((e) => typeof e?.f !== 'string' || !has(path.join(A, 'voice', e.f)));
      if (miss.length) fail(`озвучка: в манифесте ${miss.length} реплик без файла`);
      // OPS-03: имя ребёнка не озвучивается — слот имени в манифесте значит, что его адрес (с именем) запросят
      const names = Object.keys(m.lines ?? {}).filter((id) => /\.slot\.name\./.test(id)).length;
      if (names) fail(`озвучка: в манифесте ${names} слотов имени ребёнка (адрес файла содержит имя) — pull-server-voice их не публикует`);
    } catch (e) {
      fail(`voice/el/manifest.json не JSON (${e.message})`);
    }
  }
  info.voice = voice;
  if (voice < minVoice) soft(`озвучка: ${voice} реплик (нужно ≥ ${minVoice}) — дети услышат синтез браузера`);
  // Vosk
  let vosk = 0;
  try {
    vosk = fs.statSync(path.join(A, VOSK)).size;
  } catch {
    vosk = 0;
  }
  info.vosk = vosk;
  if (vosk < VOSK_MIN) soft(`Vosk: ${VOSK} ${vosk ? (vosk / 1048576).toFixed(1) + ' МБ' : 'нет'} (нужно ≥ 40 МБ) — голос ребёнка не распознается`);
  // клипы Meshy
  const mm = path.join(A, 'models/anims/meshy/manifest.json');
  if (has(mm)) {
    try {
      const clips = JSON.parse(fs.readFileSync(mm, 'utf8')).clips ?? [];
      const miss = clips.filter((c) => !has(path.join(A, 'models/anims/meshy', typeof c?.file === 'string' ? c.file : `${c?.id}.glb`)));
      info.meshy = clips.length;
      if (miss.length) fail(`клипы Meshy: ${miss.length} из манифеста без файла`);
    } catch (e) {
      fail(`models/anims/meshy/manifest.json не JSON (${e.message})`);
    }
  }
  // звуки
  if (has(path.join(A, 'sounds/sfx.json')) && !has(path.join(A, 'sounds/sfx.mp3'))) fail('sounds/sfx.json без sfx.mp3');

  const codeFiles = own.filter((f) => IS_CODE(f));
  const assetFiles = own.filter((f) => !IS_CODE(f) && !IS_META(f));
  info.code = treeHash(P, codeFiles);
  info.assets = self ? treeHash(P, assetFiles) : null;
  info.files = own.length;
  if (write && !fails.length) {
    const rec = { sha: mark.split(' ')[0], edition: 'pilot', selfContained: self, code: info.code, assets: info.assets, files: own.length, voice, vosk, models: opt.length, at: new Date().toISOString() };
    const tmp = path.join(P, '.ar-release.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 1) + '\n');
    fs.renameSync(tmp, path.join(P, 'ar-release.json'));
  }
  return { ok: !fails.length, fails, warns, info };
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
  const val = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);
  const dist = path.resolve(val('--dist') ?? path.join(root, 'dist'));
  const r = smoke(dist, {
    sha: val('--sha') ?? '',
    requireExtra: a.includes('--require-extra') || process.env.AR_REQUIRE_EXTRA === '1',
    minVoice: Number(process.env.AR_MIN_VOICE) > 0 ? Number(process.env.AR_MIN_VOICE) : 200,
    write: a.includes('--write'),
  });
  if (a.includes('--json')) console.log(JSON.stringify(r));
  else {
    const i = r.info;
    console.log(`release-smoke: ${dist}/mvp «${i.mark ?? '?'}» — снимок ассетов: ${i.selfContained ? 'свой' : 'НЕТ (из корня)'}, чанков ${i.chunks ?? 0}, моделей ${i.models ?? 0}, озвучка ${i.voice ?? 0}, Vosk ${((i.vosk ?? 0) / 1048576).toFixed(1)} МБ`);
    if (i.code) console.log(`release-smoke: код ${i.code.slice(0, 16)}  ассеты ${(i.assets ?? '—').slice(0, 16)}  файлов ${i.files}`);
    for (const w of r.warns) console.log(`  ! ${w}`);
    for (const f of r.fails) console.log(`  ✗ ${f}`);
    console.log(r.ok ? 'release-smoke: OK' : `release-smoke: ОШИБКИ (${r.fails.length}) — /mvp не переключать`);
  }
  process.exit(r.ok ? 0 : 1);
}
