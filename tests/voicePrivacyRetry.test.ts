/**
 * Ревью 30.11:
 *  • OPS-03 — имя ребёнка никогда не уходит на сервер в URL: записи слота name («kind.slot.name.Маша.….mp3») не
 *    запрашиваются, даже если они есть в манифесте; ответы загадок (слот answer) — как раньше.
 *  • MECH-06 — манифест ElevenLabs: один сбой сети не оставляет кота без голоса (повтор 2/5/15 с), а пока его нет —
 *    в mvp/pilot не робот-голос, а пузырь.
 *  • MECH-05 — реплика без записи и без синтеза — пузырь (onStart) на длину реплики, а не тишина.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { VoicePlayer, EL_RETRY_MS } from '../src/voice/voicePlayer';

function fakeAudio() {
  const ctx = {
    get currentTime() {
      return performance.now() / 1000;
    },
    state: 'running',
    sampleRate: 48000,
    baseLatency: 0.01,
    decodeAudioData: () => Promise.resolve({ length: 4800, numberOfChannels: 1, sampleRate: 48000, duration: 0.1, getChannelData: () => new Float32Array(4800) }),
    createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
    createBuffer: (_c: number, len: number, sr: number) => ({ length: len, sampleRate: sr, numberOfChannels: 1, duration: len / sr, getChannelData: () => new Float32Array(len) }),
    createBufferSource() {
      const s = { buffer: null as unknown, onended: null as null | (() => void), connect() {}, disconnect() {}, start: () => setTimeout(() => s.onended?.(), 100), stop() {} };
      return s;
    },
  };
  return { ctx, voiceOut: () => ({}), duck: () => undefined } as never;
}

const MAN = {
  lines: {
    'kind.nice_name.01~a': { kind: 'part', line: 'kind.nice_name.01', part: 'a', f: 'el/kind/kind.nice_name.01~a.x.mp3', d: 1, o: 0, c: 'X0' },
    'kind.nice_name.01~b': { kind: 'part', line: 'kind.nice_name.01', part: 'b', f: 'el/kind/kind.nice_name.01~b.x.mp3', d: 1, o: 0, c: 'X0' },
    'kind.slot.name.Маша': { kind: 'slot', slot: 'name', v: 'Маша', f: 'el/kind/kind.slot.name.Маша.x.mp3', d: 0.5, o: 0, c: 'X0' },
    'kind.riddle_answer.01~a': { kind: 'part', line: 'kind.riddle_answer.01', part: 'a', f: 'el/kind/kind.riddle_answer.01~a.x.mp3', d: 1, o: 0, c: 'X0' },
    'kind.slot.answer.огурец': { kind: 'slot', slot: 'answer', v: 'огурец', f: 'el/kind/kind.slot.answer.ogurec.x.mp3', d: 0.5, o: 0, c: 'X0' },
    'kind.hello.01': { f: 'el/kind/kind.hello.01.x.mp3', d: 1, o: 0, c: 'X0', t: 'Привет!' },
  },
  templates: {
    'kind.nice_name.01': { t: 'Привет, {name}! Красивое имя.', slot: 'name', parts: ['a', 'b'] },
    'kind.riddle_answer.01': { t: 'Ответ — {answer}.', slot: 'answer', parts: ['a'] },
  },
};

type Net = 'ok' | 'fail';
function install(manifest: () => Net) {
  const urls: string[] = [];
  globalThis.fetch = vi.fn(async (u: string) => {
    const url = String(u);
    urls.push(url);
    if (url.endsWith('voice/el/manifest.json')) {
      if (manifest() === 'fail') throw new TypeError('network');
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => MAN } as unknown as Response;
    }
    if (url.endsWith('voice/manifest.json')) return { ok: false, status: 404, headers: { get: () => 'text/html' } } as unknown as Response;
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(1000) } as unknown as Response;
  }) as unknown as typeof fetch;
  return urls;
}

const FAKE: Parameters<typeof vi.useFakeTimers>[0] = { toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] };
const realFetch = globalThis.fetch;
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
});

async function run(p: Promise<unknown>, ms = 6000) {
  let done = false;
  void p.then(() => (done = true));
  for (let t = 0; t < ms && !done; t += 100) await vi.advanceTimersByTimeAsync(100);
  return done;
}

describe('OPS-03: имя не уходит на сервер', () => {
  it('реплика с именем из словаря: ни одного запроса с именем в пути (и в percent-encoding)', async () => {
    vi.useFakeTimers(FAKE);
    const urls = install(() => 'ok');
    const v = new VoicePlayer(fakeAudio());
    await v.load();
    expect(v.hasRecordings).toBe(true);
    const tpl = 'Привет, {name}! Красивое имя.';
    expect(v.elRecorded('kind', 'kind.nice_name.01', tpl, 'Привет, Маша! Красивое имя.')).toBe(false);
    v.preload('kind', tpl, 'kind.nice_name.01');
    await run(v.speak({ persona: 'kind', template: tpl, text: 'Привет, Маша! Красивое имя.', pitch: 1, rate: 1, lineId: 'kind.nice_name.01' }));
    const bad = urls.filter((u) => /маша/i.test(u) || /маша/i.test(decodeURIComponent(u)) || u.includes('slot.name'));
    expect(bad).toEqual([]);
  });
  it('ответ загадки (слот answer) склеивается, как раньше', async () => {
    vi.useFakeTimers(FAKE);
    install(() => 'ok');
    const v = new VoicePlayer(fakeAudio());
    await v.load();
    expect(v.elRecorded('kind', 'kind.riddle_answer.01', 'Ответ — {answer}.', 'Ответ — огурец.')).toBe(true);
  });
});

describe('MECH-06: манифест ElevenLabs — повтор после сбоя', () => {
  it('первый запрос упал — через 2 с повтор, записи есть, синтеза нет', async () => {
    vi.useFakeTimers(FAKE);
    let n = 0;
    install(() => (n++ === 0 ? 'fail' : 'ok'));
    const v = new VoicePlayer(fakeAudio());
    v.expectRecordings = true;
    (globalThis as Record<string, unknown>).speechSynthesis = { speak() {}, cancel() {}, getVoices: () => [] };
    await v.load();
    expect(v.hasRecordings).toBe(false);
    expect(v.synthAllowed).toBe(false); // mvp/pilot: пока манифеста нет — не робот
    let back = 0;
    v.onRecordings = () => back++;
    await vi.advanceTimersByTimeAsync(EL_RETRY_MS[0] + 50);
    expect(v.hasRecordings).toBe(true);
    expect(back).toBe(1);
    expect(v.synthAllowed).toBe(false);
    delete (globalThis as Record<string, unknown>).speechSynthesis;
  });
  it('сеть лежит дольше быстрых повторов — ещё попытка при реплике (не чаще раза в минуту)', async () => {
    vi.useFakeTimers(FAKE);
    let net: Net = 'fail';
    const urls = install(() => net);
    const v = new VoicePlayer(fakeAudio());
    v.expectRecordings = true;
    await v.load();
    for (const ms of EL_RETRY_MS) await vi.advanceTimersByTimeAsync(ms + 50);
    const tries = () => urls.filter((u) => u.endsWith('el/manifest.json')).length;
    expect(tries()).toBe(1 + EL_RETRY_MS.length);
    net = 'ok';
    await vi.advanceTimersByTimeAsync(61_000);
    await run(v.speak({ persona: 'kind', template: 'Привет!', text: 'Привет!', pitch: 1, rate: 1, lineId: 'kind.hello.01' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(tries()).toBe(2 + EL_RETRY_MS.length);
    expect(v.hasRecordings).toBe(true);
  });
  it('lab без манифеста (локально): повторов нет, синтез разрешён', async () => {
    vi.useFakeTimers(FAKE);
    const urls = install(() => 'fail');
    const v = new VoicePlayer(fakeAudio());
    v.expectRecordings = false;
    (globalThis as Record<string, unknown>).speechSynthesis = { speak() {}, cancel() {}, getVoices: () => [] };
    await v.load();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(urls.filter((u) => u.endsWith('el/manifest.json')).length).toBe(1);
    expect(v.synthAllowed).toBe(true);
    delete (globalThis as Record<string, unknown>).speechSynthesis;
  });
});

describe('MECH-05: реплика без записи и без синтеза — пузырь, а не тишина', () => {
  it('onStart зовётся сразу, speak длится примерно длину реплики', async () => {
    vi.useFakeTimers(FAKE);
    install(() => 'ok');
    const v = new VoicePlayer(fakeAudio());
    await v.load();
    const t0 = performance.now();
    let startAt = -1;
    const text = 'Сначала у неё зелёный хвостик, а внутри много семечек. Что это?';
    const done = await run(v.speak({ persona: 'kind', template: text, text, pitch: 1, rate: 1, lineId: 'kind.riddle.r99.q' }, { onStart: () => (startAt = performance.now() - t0) }), 10_000);
    expect(done).toBe(true);
    expect(startAt).toBeGreaterThanOrEqual(0);
    expect(startAt).toBeLessThan(100);
    expect(performance.now() - t0).toBeGreaterThan(3000);
    expect(v.last?.source).toBe('text');
  });
});
