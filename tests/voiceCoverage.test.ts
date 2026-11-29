/**
 * scripts/voice/coverage.mjs (ревью 30.11, MECH-05): покрытие реплик живой озвучкой. Манифест — только на сервере,
 * поэтому здесь он собирается из пакета заданий voice-src/el_batch_all.jsonl (как будто озвучено всё) и урезается.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-expect-error — .mjs без типов
import { coverage, dialogEvents } from '../scripts/voice/coverage.mjs';

const root = path.resolve(__dirname, '..');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const personas = Object.fromEntries(['hooligan', 'kind', 'glitter'].map((p) => [p, read(`content/personas/${p}.json`)]));
const dialogs = read('content/dialogs.json');

function manifestAll(drop: (id: string) => boolean = () => false) {
  const lines: Record<string, { t?: string; kind?: string }> = {};
  for (const l of fs.readFileSync(path.join(root, 'voice-src/el_batch_all.jsonl'), 'utf8').trim().split('\n')) {
    const j = JSON.parse(l);
    if (!drop(j.id)) lines[j.id] = { t: j.t, kind: j.kind };
  }
  return { lines };
}

describe('voice:coverage', () => {
  it('всё озвучено — ошибок нет', () => {
    const r = coverage({ personas, dialogs, manifest: manifestAll() });
    expect(r.errors).toEqual([]);
    expect(r.personas.kind.riddles.q).toBe(r.personas.kind.riddles.total);
  });
  it('шаг диалога без записи у одного кота — ошибка; ждущий озвучки — не ошибка, но в списке', () => {
    const m = manifestAll((id) => id.startsWith('kind.riddle_right.') || /\.hurt\.\d+$/.test(id));
    const r = coverage({ personas, dialogs, manifest: m, pending: new Set(['hurt']) });
    expect(r.errors).toEqual(['kind.riddle_right: шаг диалога без записи (покажется пузырём без голоса)']);
    expect(r.pending).toEqual(['hooligan.hurt', 'kind.hurt', 'glitter.hurt']);
  });
  it('реакция без записи — не ошибка (молчит по решению продакта); вопросы загадок — счётчик', () => {
    const m = manifestAll((id) => id.startsWith('glitter.tap_cat_tail.') || /^glitter\.riddle\.r0[12]\.q$/.test(id));
    const r = coverage({ personas, dialogs, manifest: m });
    expect(r.errors).toEqual([]);
    expect(r.personas.glitter.missing).toContain('tap_cat_tail');
    expect(r.personas.glitter.riddles.missingQ).toEqual(['r01', 'r02']);
  });
  it('шаги диалогов включают поддержку и загадку', () => {
    const ev = dialogEvents(dialogs);
    for (const e of ['sad', 'scared', 'hurt', 'lost', 'riddle_answer', 'ask_name']) expect(ev.has(e)).toBe(true);
  });
  const serverHas = ['/srv/ar-extra/voice-el/manifest.json', '/var/lib/vershov-commander/ar/voice-el/manifest.json', 'public/voice/el/manifest.json', 'dist/voice/el/manifest.json'].some((f) => fs.existsSync(path.resolve(root, f)));
  it.skipIf(serverHas)('без манифеста (ноутбук, CI) — пропуск с кодом 0; --require — код 2', () => {
    const env = { ...process.env, VOICE_EL_DIR: '/nonexistent' };
    const out = execFileSync('node', ['scripts/voice/coverage.mjs'], { cwd: root, env, encoding: 'utf8' });
    expect(out).toMatch(/пропущено/);
    let code = 0;
    try {
      execFileSync('node', ['scripts/voice/coverage.mjs', '--require'], { cwd: root, env, encoding: 'utf8' });
    } catch (e) {
      code = (e as { status: number }).status;
    }
    expect(code).toBe(2);
  });
});
