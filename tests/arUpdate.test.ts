/**
 * server/ar-update/ar-update.sh (docs/RELEASE.md): main → корень и /lab, ветка release → /mvp.
 * Стенд: локальный «GitHub» (bare-репо), фиктивная сборка (dist/index.html, dist/lab, dist/mvp, models/opt/<sha>),
 * AR_ENV / AR_BASE вместо /etc/ar/ar.env и /srv/ar. Проверяем, что push в main не трогает /mvp, release собирается
 * один раз (кэш), упавший release оставляет прежний /mvp без повторов, ассеты release докладываются в корень.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error — .mjs без типов (серверный скрипт без зависимостей)
import { scriptAllowed } from '../scripts/automation/ar-auto.mjs';

const SCRIPT = path.resolve('server/ar-update/ar-update.sh');
const has = (c: string) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0;

const BUILD = `import fs from 'node:fs'; import { execSync } from 'node:child_process';
const sha = execSync('git rev-parse --short=7 HEAD').toString().trim();
const eds = (process.env.AR_EDITIONS ?? 'mvp,lab,pilot').split(',');
if (fs.existsSync('FAIL')) process.exit(1);
fs.rmSync('dist', { recursive: true, force: true });
const w = (p, t) => { fs.mkdirSync(p.split('/').slice(0, -1).join('/'), { recursive: true }); fs.writeFileSync(p, t); };
if (eds.includes('mvp')) { w('dist/index.html', 'root ' + sha); w('dist/models/opt/cat.' + sha + '.glb', 'm'); }
if (eds.includes('lab')) w('dist/lab/index.html', 'lab ' + sha);
if (eds.includes('pilot')) w('dist/mvp/index.html', 'pilot ' + sha);
`;

describe.skipIf(!has('git') || !has('bash') || !has('npm'))('ar-update: /mvp из ветки release', () => {
  it('main → корень и /lab, release → /mvp; кэш release; упавший release — прежний /mvp', () => {
    const T = fs.mkdtempSync(path.join(os.tmpdir(), 'arup-'));
    const src = path.join(T, 'src'), base = path.join(T, 'base'), remote = path.join(T, 'remote.git');
    fs.mkdirSync(src);
    fs.mkdirSync(base);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: src, stdio: 'pipe' }).toString().trim();
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', private: true, scripts: { build: 'node build.mjs' } }));
    fs.writeFileSync(path.join(src, 'package-lock.json'), JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }));
    fs.writeFileSync(path.join(src, 'build.mjs'), BUILD);
    const commit = (m: string) => (git('add', '-A'), git('commit', '-qm', m), git('rev-parse', '--short=7', 'HEAD'));
    const c1 = commit('c1');
    execFileSync('git', ['clone', '-q', '--bare', src, remote]);
    fs.writeFileSync(path.join(T, 'ar.env'), `REPO_URL=file://${remote}\nBRANCH=main\n`);
    const read = (p: string) => fs.readFileSync(path.join(base, 'current', p), 'utf8');
    const run = () => {
      const r = spawnSync('bash', [SCRIPT], { env: { ...process.env, AR_ENV: path.join(T, 'ar.env'), AR_BASE: base }, encoding: 'utf8' });
      expect(r.status, fs.existsSync(path.join(base, 'update.log')) ? fs.readFileSync(path.join(base, 'update.log'), 'utf8').slice(-1500) : r.stderr).toBe(0);
      return { name: path.basename(fs.readlinkSync(path.join(base, 'current'))), root: read('index.html'), lab: read('lab/index.html'), mvp: read('mvp/index.html') };
    };
    const push = (ref: string) => execFileSync('git', ['push', '-q', remote, ref], { cwd: src, stdio: 'pipe' });
    try {
      // ветки release нет — как раньше: всё из main
      expect(run()).toEqual({ name: c1, root: `root ${c1}`, lab: `lab ${c1}`, mvp: `pilot ${c1}` });
      // release = main
      fs.writeFileSync(path.join(src, 'a'), '1');
      const c2 = commit('c2');
      push('main');
      push('HEAD:refs/heads/release');
      expect(run()).toEqual({ name: `${c2}-r${c2}`, root: `root ${c2}`, lab: `lab ${c2}`, mvp: `pilot ${c2}` });
      // push в main: корень и /lab — новые, /mvp — release (из кэша, без пересборки); модели release — в корне
      fs.writeFileSync(path.join(src, 'a'), '2');
      const c3 = commit('c3');
      push('main');
      expect(run()).toEqual({ name: `${c3}-r${c2}`, root: `root ${c3}`, lab: `lab ${c3}`, mvp: `pilot ${c2}` });
      expect(fs.existsSync(path.join(base, 'current/models/opt', `cat.${c2}.glb`))).toBe(true);
      expect(fs.existsSync(path.join(base, 'current/models/opt', `cat.${c3}.glb`))).toBe(true);
      // ничего не менялось — релиз тот же
      expect(run().name).toBe(`${c3}-r${c2}`);
      // release на коммите, который не собирается: /mvp прежний, повторов нет
      fs.writeFileSync(path.join(src, 'FAIL'), '');
      const bad = commit('bad');
      push('HEAD:refs/heads/release');
      expect(run()).toMatchObject({ name: `${c3}-r${c2}`, mvp: `pilot ${c2}` });
      expect(fs.existsSync(path.join(base, 'release-dist', `${bad}.failed`))).toBe(true);
      expect(run().name).toBe(`${c3}-r${c2}`);
      // починили — новый release на /mvp, main прежний (без пересборки корня)
      fs.rmSync(path.join(src, 'FAIL'));
      const fix = commit('fix');
      push('HEAD:refs/heads/release');
      expect(run()).toEqual({ name: `${c3}-r${fix}`, root: `root ${c3}`, lab: `lab ${c3}`, mvp: `pilot ${fix}` });
      const log = fs.readFileSync(path.join(base, 'update.log'), 'utf8');
      expect(log.match(/сборка release /g)?.length).toBe(3); // c2, bad, fix — c2 второй раз из кэша
      expect(log).toContain(`main ${c3} без изменений`);
    } finally {
      fs.rmSync(T, { recursive: true, force: true });
    }
  }, 60_000);
});

/**
 * Стенд второго поколения (ревью 30.11, OPS-01/02/04/05): фиктивная сборка со снимком ассетов /mvp
 * (dist/mvp/models/anims/meshy/manifest.json из файла MESHY репозитория), фиктивный дымовой тест
 * (scripts/build/release-smoke.mjs: пишет mvp/ar-release.json, NOSMOKE — провал), фиктивная проверка по HTTP
 * (scripts/deploy/http-smoke.sh: HTTPBAD — «/mvp сломан», код 2), FAIL_MAIN — падает только сборка main.
 */
const BUILD2 = `import fs from 'node:fs'; import { execSync } from 'node:child_process';
const sha = execSync('git rev-parse --short=7 HEAD').toString().trim();
const eds = (process.env.AR_EDITIONS ?? 'mvp,lab,pilot').split(',');
if (!process.env.AR_EDITIONS && fs.existsSync('FAIL_MAIN')) process.exit(1);
fs.rmSync('dist', { recursive: true, force: true });
const w = (p, t) => { fs.mkdirSync(p.split('/').slice(0, -1).join('/'), { recursive: true }); fs.writeFileSync(p, t); };
const meshy = fs.readFileSync('MESHY', 'utf8');
if (eds.includes('mvp')) { w('dist/index.html', 'root ' + sha); w('dist/models/anims/meshy/manifest.json', meshy); }
if (eds.includes('lab')) w('dist/lab/index.html', 'lab ' + sha);
if (eds.includes('pilot')) { w('dist/mvp/index.html', 'pilot ' + sha); w('dist/mvp/models/anims/meshy/manifest.json', meshy); }
`;
const SMOKE = `import fs from 'node:fs'; const a = process.argv; const d = a[a.indexOf('--dist') + 1];
if (fs.existsSync('NOSMOKE')) { console.log('smoke: провал'); process.exit(1); }
fs.writeFileSync(d + '/mvp/ar-release.json', JSON.stringify({ selfContained: true }));
`;
const HTTP = `#!/bin/bash
[ -f "$CUR/../../repo/HTTPBAD" ] && { echo "http: /mvp плохо"; exit 2; }
echo "http: ok"
`;

function stand() {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'arup2-'));
  const src = path.join(T, 'src'), base = path.join(T, 'base'), remote = path.join(T, 'remote.git');
  fs.mkdirSync(src);
  fs.mkdirSync(base);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: src, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', private: true, scripts: { build: 'node build.mjs' } }));
  fs.writeFileSync(path.join(src, 'package-lock.json'), JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }));
  fs.writeFileSync(path.join(src, 'build.mjs'), BUILD2);
  fs.writeFileSync(path.join(src, 'MESHY'), 'v1');
  fs.mkdirSync(path.join(src, 'scripts/build'), { recursive: true });
  fs.mkdirSync(path.join(src, 'scripts/deploy'), { recursive: true });
  fs.writeFileSync(path.join(src, 'scripts/build/release-smoke.mjs'), SMOKE);
  fs.writeFileSync(path.join(src, 'scripts/deploy/http-smoke.sh'), HTTP);
  const commit = (m: string) => (git('add', '-A'), git('commit', '-qm', m), git('rev-parse', '--short=7', 'HEAD'));
  const c1 = commit('c1');
  execFileSync('git', ['clone', '-q', '--bare', src, remote]);
  fs.writeFileSync(path.join(T, 'ar.env'), `REPO_URL=file://${remote}\nBRANCH=main\nAR_SMOKE_URL=http://example.invalid\n`);
  const env = { ...process.env, AR_ENV: path.join(T, 'ar.env'), AR_BASE: base, AR_MIN_FREE_KB: '1' };
  const logTail = () => (fs.existsSync(path.join(base, 'update.log')) ? fs.readFileSync(path.join(base, 'update.log'), 'utf8').slice(-2000) : '');
  const read = (p: string) => fs.readFileSync(path.join(base, 'current', p), 'utf8');
  const run = (extra: Record<string, string> = {}, code = 0) => {
    const r = spawnSync('bash', [SCRIPT], { env: { ...env, ...extra }, encoding: 'utf8' });
    expect(r.status, logTail() || r.stderr).toBe(code);
    return state();
  };
  const state = () => ({
    name: path.basename(fs.readlinkSync(path.join(base, 'current'))),
    root: read('index.html'),
    mvp: read('mvp/index.html'),
    meshyRoot: read('models/anims/meshy/manifest.json'),
    meshyMvp: read('mvp/models/anims/meshy/manifest.json'),
  });
  const push = (ref: string) => execFileSync('git', ['push', '-q', '-f', remote, ref], { cwd: src, stdio: 'pipe' });
  const count = (re: RegExp) => (fs.readFileSync(path.join(base, 'update.log'), 'utf8').match(re) ?? []).length;
  return { T, src, base, git, commit, push, run, state, count, env, c1, done: () => fs.rmSync(T, { recursive: true, force: true }) };
}

describe.skipIf(!has('git') || !has('bash') || !has('npm') || !has('flock'))('ar-update: /mvp изолирован, откат, красный main (OPS-01/02/04/05)', () => {
  it('OPS-01: push в main меняет ассеты корня, /mvp держит свой снимок из release', () => {
    const S = stand();
    try {
      S.push('main');
      S.push('HEAD:refs/heads/release');
      expect(S.run()).toMatchObject({ name: `${S.c1}-r${S.c1}`, meshyRoot: 'v1', meshyMvp: 'v1' });
      fs.writeFileSync(path.join(S.src, 'MESHY'), 'v2-main');
      const c2 = S.commit('meshy v2');
      S.push('main');
      // ассеты корня — из main, /mvp — снимок release (клипы Meshy не поменялись мимо выпуска)
      expect(S.run()).toEqual({ name: `${c2}-r${S.c1}`, root: `root ${c2}`, mvp: `pilot ${S.c1}`, meshyRoot: 'v2-main', meshyMvp: 'v1' });
      expect(fs.existsSync(path.join(S.base, 'current/mvp/ar-release.json'))).toBe(true);
      const st = JSON.parse(fs.readFileSync(path.join(S.base, 'current/ar-status.json'), 'utf8'));
      expect(st).toMatchObject({ name: `${c2}-r${S.c1}`, main: c2, release: S.c1, hold: '' });
      expect(st.cache).toContain(S.c1);
    } finally {
      S.done();
    }
  }, 90_000);

  it('OPS-05: дымовой тест release не прошёл — /mvp прежний, sha .failed; HTTP-проверка не прошла — симлинк назад', () => {
    const S = stand();
    try {
      S.push('main');
      S.push('HEAD:refs/heads/release');
      S.run();
      fs.writeFileSync(path.join(S.src, 'NOSMOKE'), '');
      const bad = S.commit('no smoke');
      S.push('HEAD:refs/heads/release');
      expect(S.run()).toMatchObject({ name: `${S.c1}-r${S.c1}`, mvp: `pilot ${S.c1}` });
      expect(fs.existsSync(path.join(S.base, 'release-dist', `${bad}.failed`))).toBe(true);
      expect(fs.existsSync(path.join(S.base, 'release-dist', bad, '.ok'))).toBe(false);
      // HTTP после переключения сломан → назад на прежний релиз, release .failed
      fs.rmSync(path.join(S.src, 'NOSMOKE'));
      const ok2 = S.commit('ok2');
      S.push('HEAD:refs/heads/release');
      fs.writeFileSync(path.join(S.base, 'repo/HTTPBAD'), '');
      S.run({}, 1);
      expect(S.state().name).toBe(`${S.c1}-r${S.c1}`);
      expect(fs.existsSync(path.join(S.base, 'release-dist', `${ok2}.failed`))).toBe(true);
      fs.rmSync(path.join(S.base, 'repo/HTTPBAD'));
      expect(S.run().name).toBe(`${S.c1}-r${S.c1}`); // .failed — без повторов
    } finally {
      S.done();
    }
  }, 90_000);

  it('OPS-04: красный main не блокирует /mvp и не пересобирается каждые 2 мин', () => {
    const S = stand();
    try {
      S.push('main');
      S.push('HEAD:refs/heads/release');
      S.run();
      fs.writeFileSync(path.join(S.src, 'FAIL_MAIN'), '');
      const red = S.commit('red main');
      S.push('main');
      S.push('HEAD:refs/heads/release'); // тот же коммит: сборка release (AR_EDITIONS) проходит
      expect(S.run()).toMatchObject({ name: `${S.c1}-r${red}`, root: `root ${S.c1}`, mvp: `pilot ${red}` });
      expect(fs.existsSync(path.join(S.base, `main-${red}.failed`))).toBe(true);
      const n = S.count(/сборка main /g);
      expect(S.run().name).toBe(`${S.c1}-r${red}`);
      expect(S.count(/сборка main /g)).toBe(n); // повтора сборки main нет
      fs.rmSync(path.join(S.src, 'FAIL_MAIN'));
      const green = S.commit('green');
      S.push('main');
      expect(S.run()).toMatchObject({ name: `${green}-r${red}`, root: `root ${green}` });
    } finally {
      S.done();
    }
  }, 90_000);

  it('OPS-02: HOLD замораживает; HOLD mvp=<sha> и ar-rollback prev — /mvp на прошлую сборку из кэша без пересборки', () => {
    const S = stand();
    try {
      S.push('main');
      S.push('HEAD:refs/heads/release');
      S.run();
      fs.writeFileSync(path.join(S.src, 'a'), '2');
      const c2 = S.commit('c2');
      S.push('main');
      S.push('HEAD:refs/heads/release');
      expect(S.run().name).toBe(`${c2}-r${c2}`);
      // пустой HOLD: ничего не меняется три тика подряд, хотя main новый
      fs.writeFileSync(path.join(S.base, 'HOLD'), '');
      fs.writeFileSync(path.join(S.src, 'a'), '3');
      const c3 = S.commit('c3');
      S.push('main');
      for (let i = 0; i < 3; i++) expect(S.run().name).toBe(`${c2}-r${c2}`);
      // откат одной командой на сервере: prev = прошлая сборка из кэша (c1), без пересборки корня и release
      const builds = S.count(/сборка release /g);
      fs.rmSync(path.join(S.base, 'HOLD'));
      const r = spawnSync('bash', [path.resolve('server/ar-update/ar-rollback.sh'), 'prev'], { env: { ...S.env, AR_UPDATE: SCRIPT }, encoding: 'utf8' });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/ИТОГ: OK/);
      expect(S.state()).toMatchObject({ name: `${c2}-r${S.c1}`, mvp: `pilot ${S.c1}`, root: `root ${c2}` });
      expect(S.count(/сборка release /g)).toBe(builds);
      expect(fs.readFileSync(path.join(S.base, 'HOLD'), 'utf8').trim()).toBe(`mvp=${S.c1}`);
      // таймер: main обновляется, /mvp держится на c1
      expect(S.run()).toMatchObject({ name: `${c3}-r${S.c1}`, root: `root ${c3}`, mvp: `pilot ${S.c1}` });
      expect(JSON.parse(fs.readFileSync(path.join(S.base, 'current/ar-status.json'), 'utf8')).hold).toBe(`mvp=${S.c1}`);
      // HOLD снят — снова голова release
      fs.rmSync(path.join(S.base, 'HOLD'));
      expect(S.run()).toMatchObject({ name: `${c3}-r${c2}`, mvp: `pilot ${c2}` });
    } finally {
      S.done();
    }
  }, 120_000);
});

describe('ветка release: что может запустить ar-auto', () => {
  it('установка и проверка — в белом списке; сам ar-update.sh, выпуск и откат (push release) — нет', () => {
    expect(scriptAllowed('scripts/deploy/release-setup.sh')).toBe(true);
    expect(scriptAllowed('scripts/deploy/release-check.sh')).toBe(true);
    expect(scriptAllowed('server/ar-update/ar-update.sh')).toBe(false);
    expect(scriptAllowed('scripts/release/promote-release.sh')).toBe(false);
    expect(scriptAllowed('scripts/release/rollback-release.sh')).toBe(false);
    expect(scriptAllowed('server/ar-update/ar-rollback.sh')).toBe(false);
  });
  it('rollback-release: force только с lease на текущую голову release, только выпущенные коммиты из main', () => {
    const s = fs.readFileSync(path.resolve('scripts/release/rollback-release.sh'), 'utf8');
    const pushes = s.split('\n').filter((l) => /git push/.test(l) && !/echo/.test(l));
    for (const l of pushes) if (/force/.test(l)) expect(l).toMatch(/--force-with-lease="refs\/heads\/\$RB:\$CUR"/);
    expect(s).toMatch(/merge-base --is-ancestor "\$FULL" origin\/main/);
    expect(s).toMatch(/не выпускался/);
  });
  it('promote-release: только fast-forward (без --force), полные проверки до push', () => {
    const s = fs.readFileSync(path.resolve('scripts/release/promote-release.sh'), 'utf8');
    expect(s).not.toMatch(/push[^\n]*(--force|-f\b)/);
    expect(s).toMatch(/merge-base --is-ancestor "\$SHA" origin\/main/);
    for (const c of ['npx tsc --noEmit', 'npx vitest run --no-file-parallelism', 'npm run build', 'npm run e2e:pilot']) expect(s).toContain(c);
    expect(s.indexOf('npm run e2e:pilot')).toBeLessThan(s.indexOf('git push origin'));
  });
});
