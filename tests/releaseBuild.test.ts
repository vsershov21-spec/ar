// Ревью 30.11 (OPS-01/05/06): снимок ассетов пилота (scripts/build/pilot-assets.mjs), дымовая проверка сборки /mvp
// (scripts/build/release-smoke.mjs), громкий отказ без Vosk/озвучки на сервере (AR_REQUIRE_EXTRA=1).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-expect-error — .mjs без типов
import { pilotAssets } from '../scripts/build/pilot-assets.mjs';
// @ts-expect-error — .mjs без типов
import { smoke, VOSK } from '../scripts/build/release-smoke.mjs';

let tmp: string;
const put = (rel: string, body: string | Buffer = rel) => {
  const f = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
};
const MAIN = `import"./room-AbCdEf12.js";const m={"models/kind_v1.glb":"models/v2/opt/kind_v5.0123456789.glb"};new URL("assets/basis_transcoder-AbCdEf12.wasm",import.meta.url);`;
/** сборка как у npm run build: корень mvp + dist/mvp (pilot) */
function dist({ voice = 250, vosk = 41 * 1024 * 1024 } = {}) {
  put('index.html', '<html>root</html>');
  put('assets/main-ROOT1234.js', 'root');
  put('lab/index.html', 'lab');
  put('mvp/index.html', '<meta charset="utf-8">\n    <meta name="ar-build" content="abc1234 pilot"><script type="module" src="/mvp/assets/main-AbCdEf12.js"></script>');
  put('mvp/assets/main-AbCdEf12.js', MAIN);
  put('mvp/assets/room-AbCdEf12.js', 'room');
  put('mvp/assets/basis_transcoder-AbCdEf12.wasm', 'wasm');
  put('models/v2/opt/kind_v5.0123456789.glb', 'glb');
  put('models/anims/meshy/manifest.json', JSON.stringify({ clips: [{ id: 'hop', file: 'hop.glb' }] }));
  put('models/anims/meshy/hop.glb', 'hop');
  const lines: Record<string, { f: string }> = {};
  for (let i = 0; i < voice; i++) {
    lines[`kind.l${i}`] = { f: `el/kind/kind.l${i}.aaaa.mp3` };
    put(`voice/el/kind/kind.l${i}.aaaa.mp3`, 'mp3');
  }
  put('voice/el/manifest.json', JSON.stringify({ version: 2, lines }));
  if (vosk) {
    fs.mkdirSync(path.dirname(path.join(tmp, VOSK)), { recursive: true });
    fs.writeFileSync(path.join(tmp, VOSK), Buffer.alloc(vosk));
  }
  put('sounds/sfx.json', '{}');
  put('sounds/sfx.mp3', 'sfx');
  put('test/index.html', 'test');
  return tmp;
}

describe('pilot-assets: /mvp несёт свой снимок общих ассетов (OPS-01)', () => {
  beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-'))));
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('всё, кроме страниц и кода других редакций, — в dist/mvp жёсткими ссылками', () => {
    const d = dist({ voice: 3 });
    const r = pilotAssets(d);
    expect(r.dirs.sort()).toEqual(['models', 'sounds', 'voice']);
    for (const f of ['models/v2/opt/kind_v5.0123456789.glb', 'models/anims/meshy/manifest.json', 'voice/el/manifest.json', VOSK, 'sounds/sfx.mp3'])
      expect(fs.statSync(path.join(d, 'mvp', f)).ino, f).toBe(fs.statSync(path.join(d, f)).ino);
    for (const f of ['mvp/lab', 'mvp/test', 'mvp/assets/main-ROOT1234.js']) expect(fs.existsSync(path.join(d, f)), f).toBe(false);
    expect(fs.readFileSync(path.join(d, 'mvp/index.html'), 'utf8')).toContain('pilot');
    // повторный запуск — без ошибок (EEXIST), тот же результат
    expect(pilotAssets(d).files).toBe(r.files);
  });
  it('нет dist/mvp — ничего не делает', () => {
    put('index.html', 'x');
    put('models/a.glb', 'a');
    expect(pilotAssets(tmp).files).toBe(0);
    expect(fs.existsSync(path.join(tmp, 'mvp'))).toBe(false);
  });
});

describe('release-smoke: проверка сборки /mvp до переключения (OPS-05/06)', () => {
  beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'))));
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('полная сборка со снимком — OK, ar-release.json с хэшами кода и ассетов', () => {
    const d = dist();
    pilotAssets(d);
    const r = smoke(d, { sha: 'abc1234', requireExtra: true, write: true });
    expect(r.fails).toEqual([]);
    expect(r.info).toMatchObject({ selfContained: true, models: 1, voice: 250 });
    const rec = JSON.parse(fs.readFileSync(path.join(d, 'mvp/ar-release.json'), 'utf8'));
    expect(rec).toMatchObject({ sha: 'abc1234', edition: 'pilot', selfContained: true, code: r.info.code });
    expect(rec.code).toMatch(/^[0-9a-f]{64}$/);
    // хэш кода не зависит от ar-release.json и ассетов; меняется от кода
    expect(smoke(d).info.code).toBe(rec.code);
    fs.appendFileSync(path.join(d, 'mvp/voice/el/manifest.json'), ' ');
    expect(smoke(d).info.code).toBe(rec.code);
    fs.appendFileSync(path.join(d, 'mvp/assets/room-AbCdEf12.js'), ';');
    expect(smoke(d).info.code).not.toBe(rec.code);
  });
  it('нет чанка из кода, другой коммит, нет модели в снимке — ошибка', () => {
    const d = dist();
    pilotAssets(d);
    fs.rmSync(path.join(d, 'mvp/assets/room-AbCdEf12.js'));
    fs.rmSync(path.join(d, 'mvp/models/v2/opt/kind_v5.0123456789.glb'));
    const r = smoke(d, { sha: 'fff0000' });
    expect(r.ok).toBe(false);
    expect(r.fails.join('\n')).toMatch(/room-AbCdEf12\.js/);
    expect(r.fails.join('\n')).toMatch(/не коммит fff0000/);
    expect(r.fails.join('\n')).toMatch(/kind_v5/);
  });
  it('без Vosk и озвучки: на сервере (--require-extra) — ошибка, на ноутбуке — предупреждение', () => {
    const d = dist({ voice: 3, vosk: 0 });
    pilotAssets(d);
    const strict = smoke(d, { requireExtra: true });
    expect(strict.ok).toBe(false);
    expect(strict.fails.join('\n')).toMatch(/Vosk/);
    expect(strict.fails.join('\n')).toMatch(/озвучка: 3 реплик/);
    const soft = smoke(d);
    expect(soft.ok).toBe(true);
    expect(soft.warns.join('\n')).toMatch(/Vosk/);
  });
  it('озвучка: реплика манифеста без файла, клип Meshy без файла — ошибка', () => {
    const d = dist({ voice: 3 });
    pilotAssets(d);
    fs.rmSync(path.join(d, 'mvp/voice/el/kind/kind.l1.aaaa.mp3'));
    fs.rmSync(path.join(d, 'mvp/models/anims/meshy/hop.glb'));
    const r = smoke(d);
    expect(r.fails.join('\n')).toMatch(/1 реплик без файла/);
    expect(r.fails.join('\n')).toMatch(/Meshy/);
  });
  it('старая сборка без снимка — предупреждение, модели ищутся в корне', () => {
    const d = dist({ voice: 3 });
    const r = smoke(d);
    expect(r.info.selfContained).toBe(false);
    expect(r.ok).toBe(true);
    expect(r.warns.join('\n')).toMatch(/старая схема/);
  });
});

describe('AR_REQUIRE_EXTRA=1: сборка на сервере падает громко (OPS-06)', () => {
  beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extra-'))));
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const run = (script: string, env: Record<string, string>) => spawnSync('node', [path.resolve(script)], { env: { ...process.env, ...env }, encoding: 'utf8' });

  it('pull-server-voice: нет папки озвучки — exit 1 только с AR_REQUIRE_EXTRA', () => {
    const none = path.join(tmp, 'нет');
    // без /srv/ar-extra на этой машине: проверяем только явную папку
    if (fs.existsSync('/srv/ar-extra/voice-el/manifest.json')) return;
    expect(run('scripts/voice/pull-server-voice.mjs', { VOICE_EL_DIR: none, AR_REQUIRE_EXTRA: '1' }).status).toBe(1);
    expect(run('scripts/voice/pull-server-voice.mjs', { VOICE_EL_DIR: none, AR_REQUIRE_EXTRA: '' }).status).toBe(0);
  });
  it('attach-extra: нечитаемый файл — exit 1 с AR_REQUIRE_EXTRA, без неё — как раньше', () => {
    if (process.getuid?.() === 0) {
      // root читает всё — нечитаемость не воспроизвести; проверяем «нет папки»
      if (fs.existsSync('/srv/ar-extra') || fs.existsSync('/var/lib/vershov-commander/ar/public-extra')) return;
      expect(run('scripts/voice/attach-extra.mjs', { AR_EXTRA_PUBLIC: path.join(tmp, 'нет'), AR_REQUIRE_EXTRA: '1' }).status).toBe(1);
      expect(run('scripts/voice/attach-extra.mjs', { AR_EXTRA_PUBLIC: path.join(tmp, 'нет'), AR_REQUIRE_EXTRA: '' }).status).toBe(0);
      return;
    }
    const src = path.join(tmp, 'extra'), out = path.join(tmp, 'dist');
    fs.mkdirSync(path.join(src, 'models'), { recursive: true });
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(src, 'models/secret.glb'), 'x');
    fs.chmodSync(path.join(src, 'models/secret.glb'), 0o000);
    expect(run('scripts/voice/attach-extra.mjs', { AR_EXTRA_PUBLIC: src, AR_DIST: out, AR_REQUIRE_EXTRA: '1' }).status).toBe(1);
    expect(run('scripts/voice/attach-extra.mjs', { AR_EXTRA_PUBLIC: src, AR_DIST: out, AR_REQUIRE_EXTRA: '' }).status).toBe(0);
  });
});

describe('OPS-03: слоты имени ребёнка не публикуются', () => {
  beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'names-'))));
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  it('pull-server-voice выбрасывает kind.slot.name.*, release-smoke падает, если слот всё же в манифесте', () => {
    const src = path.join(tmp, 'voice-el');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.mp3'), 'mp3a');
    fs.writeFileSync(path.join(src, 'b.mp3'), 'mp3b');
    fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ lines: { 'kind.hello': { f: 'a.mp3', persona: 'kind' }, 'kind.slot.name.Маша': { f: 'b.mp3', persona: 'kind', kind: 'slot', slot: 'name' } } }));
    const work = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(work, 'scripts/voice'), { recursive: true });
    fs.copyFileSync(path.resolve('scripts/voice/pull-server-voice.mjs'), path.join(work, 'scripts/voice/pull-server-voice.mjs'));
    const r = spawnSync('node', [path.join(work, 'scripts/voice/pull-server-voice.mjs')], { env: { ...process.env, VOICE_EL_DIR: src }, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const man = JSON.parse(fs.readFileSync(path.join(work, 'public/voice/el/manifest.json'), 'utf8'));
    expect(Object.keys(man.lines)).toEqual(['kind.hello']);
    expect(JSON.stringify(man) + fs.readdirSync(path.join(work, 'public/voice/el/kind')).join()).not.toMatch(/Маша|slot\.name/);
    // сборка, в которую слот всё-таки попал — не выкатывается
    tmp = path.join(tmp, 'dist');
    fs.mkdirSync(tmp);
    const d = dist({ voice: 3 });
    const vm = path.join(d, 'voice/el/manifest.json');
    const m = JSON.parse(fs.readFileSync(vm, 'utf8'));
    m.lines['kind.slot.name.Маша'] = { f: 'el/kind/kind.l0.aaaa.mp3' };
    fs.writeFileSync(vm, JSON.stringify(m));
    pilotAssets(d);
    expect(smoke(d).fails.join('\n')).toMatch(/слотов имени/);
    tmp = path.dirname(tmp);
  });
});
