#!/usr/bin/env node
// Стенд уровней качества (docs/PERF.md): headless Chrome + SwiftShader как прокси бюджетного Android
// (realme Note 80: 360×800 CSS, DPR 2, UA Android). Мерит, сколько кадров в секунду приложение успевает
// отрисовать при каждом ?q=… — с выключенным энергобюджетом (?energy=0), чтобы мерить запас, а не потолок 30/20 к/с.
//
//   npx vite build --outDir /tmp/dist && (cd /tmp/dist && python3 -m http.server 4176 &)
//   node scripts/bench/tiers.mjs --url=http://localhost:4176/ --q=off,high,mid,low --scene=ar,home --throttle=4
//
//   --q=off,high,mid,low,min,auto  уровни (off — без параметра q: как сборка без уровней или авто)
//   --scene=ar,home   ar — кот на карте (трекер-заглушка), home — комната «Гостиная» (?flow=home)
//   --gl=llvmpipe     программный GPU: llvmpipe (Mesa, EGL) | swiftshader
//   --throttle=4      замедление CPU (CDP), --secs=8 — длительность замера, --runs=1 — повторов на точку
//   --extra=&models=v5 — добавить к адресу
//   --mode=sweep --rounds=4 --n=5 — уровни по кругу в одной странице (надёжнее на шумной машине; см. sweep())
// Вывод: таблица и JSON в --out. Главная колонка — «кадр 3D, мс (sync)»: медиана синхронного render + readPixels
// (работа видеокарты на кадр без шума rAF; CPU без замедления). к/с — сколько кадров приложение успело за --secs
// под замедлением CPU (на 2-ядерной песочнице с программной видеокартой шумно — смотреть порядок, не десятые).
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const arg = (k, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};
const base = arg('url', 'http://localhost:4176/');
const qs = arg('q', 'off,high,mid,low').split(',');
const scenes = arg('scene', 'ar,home').split(',');
const throttle = Number(arg('throttle', '4'));
const secs = Number(arg('secs', '8'));
const runs = Number(arg('runs', '1'));
const extra = arg('extra', '');
const out = arg('out', '');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Linux; Android 15; RMX5000) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: true,
  protocolTimeout: 300000,
  // --gl=llvmpipe (по умолчанию, Mesa через EGL — в разы быстрее SwiftShader на морфах) | swiftshader
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-gl=angle', arg('gl', 'llvmpipe') === 'swiftshader' ? '--use-angle=swiftshader' : '--use-angle=gl-egl', '--enable-unsafe-swiftshader', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--lang=ru-RU', '--ignore-gpu-blocklist'],
});

async function run(q, scene) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setUserAgent(UA);
  await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await page.createCDPSession();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sp = new URLSearchParams('tracker=debug&energy=0&noanalytics');
  if (scene === 'home') sp.set('flow', 'home');
  if (q !== 'off') sp.set('q', q);
  const url = `${base}?${sp}${extra}`;
  if (process.env.BENCH_LOG) console.error('→', url);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  // быстрый вход: «Узнать, кто там»
  try {
    await page.waitForSelector('#quick .q-cta', { timeout: 20000, visible: true });
    await wait(300);
    await page.tap('#quick .q-cta');
  } catch {
    /* без заставки */
  }
  const ok = await page
    .waitForFunction((sc) => {
      const a = window.__app;
      return !!a?.character?.object && (sc === 'home' ? !!a.home?.active : a.stage?.root?.visible);
    }, { timeout: 180000, polling: 250 }, scene)
    .then(() => true, () => false);
  await wait(4000); // посадка, компиляция шейдеров
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await wait(1000);
  await page.evaluate(() => {
    const a = window.__app;
    window.__b = { f0: a.renderer.info.render.frame, t0: performance.now(), dts: [], last: performance.now() };
    const prev = a.onFrame;
    a.onFrame = (dt) => {
      const t = performance.now();
      window.__b.dts.push(t - window.__b.last);
      window.__b.last = t;
      prev(dt);
    };
  });
  await wait(secs * 1000);
  // кадр 3D-слоя синхронно: render + чтение 1 пикселя (ждёт видеокарту) — время работы GPU на этот кадр без шума rAF.
  // Медиана из N; на программной видеокарте это и вершины (скиннинг, морфы, оболочки меха), и заливка (pixelRatio, перерисовка)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const gpu = await page.evaluate((n) => {
    const a = window.__app;
    const r = a.renderer, gl = r.getContext();
    const px = new Uint8Array(4);
    const ms = [];
    for (let i = 0; i < n + 2; i++) {
      const t = performance.now();
      r.render(a.scene, a.stage.camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (i >= 2) ms.push(performance.now() - t);
    }
    ms.sort((x, y) => x - y);
    return +ms[Math.floor(ms.length / 2)].toFixed(1);
  }, Number(arg('n', '9')));
  const r = await page.evaluate(() => {
    const a = window.__app;
    const b = window.__b;
    const T = (performance.now() - b.t0) / 1000;
    const d = b.dts.slice(1).sort((x, y) => x - y);
    const info = a.renderer.info;
    const gl = a.renderer.getContext();
    return {
      fps: +((info.render.frame - b.f0) / T).toFixed(1),
      p50: +(d[Math.floor(d.length / 2)] ?? 0).toFixed(1),
      p95: +(d[Math.floor(d.length * 0.95)] ?? 0).toFixed(1),
      pr: +a.renderer.getPixelRatio().toFixed(2),
      buf: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
      calls: info.render.calls,
      tris: info.render.triangles,
      level: a.quality?.level,
      tier: a.quality?.tierName ?? null,
      blur: document.documentElement.classList.contains('perf-noblur') ? 'off' : 'on',
    };
  });
  r.gpuMs = gpu;
  r.ok = ok;
  r.errors = errors.slice(0, 3);
  await ctx.close();
  return r;
}

/**
 * --mode=sweep: одна страница на сцену, уровни переключаются в ней же (app.quality.set) по кругу --rounds раз —
 * шум песочницы (2 ядра, программная видеокарта) делится поровну между уровнями. Медиана синхронного кадра 3D.
 */
async function sweep(scene) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setUserAgent(UA);
  await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const sp = new URLSearchParams('tracker=debug&energy=0&noanalytics&q=high');
  if (scene === 'home') sp.set('flow', 'home');
  await page.goto(`${base}?${sp}${extra}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  try {
    await page.waitForSelector('#quick .q-cta', { timeout: 20000, visible: true });
    await wait(300);
    await page.tap('#quick .q-cta');
  } catch {
    /* без заставки */
  }
  await page.waitForFunction((sc) => {
    const a = window.__app;
    return !!a?.character?.object && (sc === 'home' ? !!a.home?.active : a.stage?.root?.visible);
  }, { timeout: 180000, polling: 250 }, scene);
  await wait(5000);
  const levels = qs.map((q) => ({ high: 0, mid: 1, low: 2, min: 3 })[q] ?? Number(q));
  const res = {};
  for (let round = 0; round < Number(arg('rounds', '4')); round++)
    for (const i of levels) {
      await page.evaluate((i) => window.__app.quality.set(i, 'стенд'), i);
      await wait(800);
      const r = await page.evaluate((n) => {
        const a = window.__app, r = a.renderer, gl = r.getContext(), px = new Uint8Array(4), ms = [];
        for (let k = 0; k < n + 1; k++) {
          const t = performance.now();
          r.render(a.scene, a.stage.camera);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          if (k) ms.push(performance.now() - t);
        }
        const info = r.info.render;
        return { ms, pr: r.getPixelRatio(), calls: info.calls, tris: info.triangles, name: a.quality.name };
      }, Number(arg('n', '5')));
      (res[r.name] ??= { ms: [], pr: r.pr, calls: r.calls, tris: r.tris }).ms.push(...r.ms);
    }
  await ctx.close();
  return Object.entries(res).map(([q, v]) => {
    const s = [...v.ms].sort((a, b) => a - b);
    return { scene, q, gpuMs: +s[s.length >> 1].toFixed(0), n: s.length, pr: v.pr, calls: v.calls, tris: v.tris };
  });
}

const rows = [];
if (arg('mode', '') === 'sweep') {
  for (const scene of scenes) {
    const r = await sweep(scene);
    for (const x of r) console.log(JSON.stringify(x));
    rows.push(...r);
  }
  await browser.close();
  const hi = (sc) => rows.find((r) => r.scene === sc && r.q === 'high')?.gpuMs;
  console.log('\n| сцена | уровень | кадр 3D, мс (медиана) | к high | pixelRatio | вызовов | треуг. |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.scene} | ${r.q} | ${r.gpuMs} | ${hi(r.scene) ? '×' + (r.gpuMs / hi(r.scene)).toFixed(2) : '—'} | ${r.pr} | ${r.calls} | ${r.tris} |`);
  if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
  process.exit(0);
}
for (const scene of scenes)
  for (const q of qs)
    for (let i = 0; i < runs; i++) {
      const r = await run(q, scene);
      rows.push({ scene, q, ...r });
      console.log(JSON.stringify({ scene, q, ...r }));
    }
await browser.close();
console.log('\n| сцена | q | кадр 3D, мс (sync) | к/с (rAF, CPU×' + throttle + ') | мс p95 | pixelRatio | буфер | вызовов | треуг. |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.scene} | ${r.q} | ${r.gpuMs} | ${r.fps} | ${r.p95} | ${r.pr} | ${r.buf} | ${r.calls} | ${r.tris} |`);
if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
