// @vitest-environment jsdom
/**
 * Жизненный цикл приложения (ARCH-21, ревью 30.11 01_architecture.md / 02_ar_pipeline.md): ребёнок не застревает на
 * пустом, замёрзшем или бесконечном экране, сбои — мягко и с повтором, ошибки с телефонов видны без ПДн.
 *   · ранний тап «Открыть камеру» (ARCH-01) — App.wake ждёт init, жест не теряется, камера ровно один раз;
 *   · модель не пришла → повтор; не пришла совсем → на старте false (экран сбоя), при смене — прежний кот (ARCH-02/08);
 *   · сеть: повторы, «байты не идут», 404 без повторов (net.ts); sfx.json не пришёл — init не падает (ARCH-07);
 *   · транскодер KTX2 не скачался — следующий загрузчик качает заново (AR-05);
 *   · WebGL-контекст потерян / вернулся / не вернулся (ARCH-11); фон — пауза звука, микрофона, камеры (ARCH-10);
 *   · кадр: упавшая секция не останавливает рендер (ARCH-04); app_error — без текста и имени (ARCH-05).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sent: { name: string; props: Record<string, unknown> }[] = [];
vi.mock('../src/analytics', async (orig) => ({
  ...((await orig()) as object),
  track: (name: string, props: Record<string, unknown> = {}) => void sent.push({ name, props }),
}));

// KTX2Loader: первый init (скачать транскодер) падает, следующие — успешны
let ktxMade = 0;
vi.mock('three/examples/jsm/loaders/KTX2Loader.js', () => ({
  KTX2Loader: class {
    n = ++ktxMade;
    disposed = false;
    setWorkerLimit() {
      return this;
    }
    detectSupport() {
      return this;
    }
    init() {
      return this.n === 1 ? Promise.reject(new Error('basis_transcoder.wasm: network')) : Promise.resolve();
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

import { App } from '../src/app';
import { Input } from '../src/input/input';
import { Audio } from '../src/audio/audio';
import { Director } from '../src/director';
import { fetchBytes, fetchJson, NetError } from '../src/core/net';
import { BackgroundPause, FrameGuard, GlWatch, startWatchdog, webglAvailable } from '../src/boot/lifecycle';
import { ErrorReporter, chunkOf, errInfo, fnv1a, installGlobalHandlers, normalizeMessage } from '../src/boot/errors';
import { FATAL_TEXT, fatalShown, resetFatal, showFatal } from '../src/boot/fatal';
import { sanitize } from '../src/analytics';
import { currentKtx2, makeGltfLoader } from '../src/character/gltfLoad';
import { setGlRenderer } from '../src/core/glRenderer';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
function deferred<T = void>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  sent.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ───────────── ARCH-01: ранний тап ─────────────

/** App без конструктора (WebGL): только то, что трогает wake() */
function wakeApp() {
  const boot = deferred();
  boot.promise.catch(() => undefined);
  const app = Object.create(App.prototype) as any;
  Object.assign(app, {
    quick: null, desktopView: false, gestureDone: false, wakeBusy: false, sensorsAsked: null, sensorsAdopted: false, warmArmed: false,
    bootDone: false, bootReady: boot.promise,
    audio: { unlock: vi.fn(), maybeSilentSwitch: false },
    voice: { unlock: vi.fn() },
    engine: { mic: { supported: true, adopt: vi.fn(), markDenied: vi.fn() }, resumeAuto: vi.fn(), asr: {} },
    ui: { setStartBusy: vi.fn(), hideStart: vi.fn(), toast: vi.fn(), error: vi.fn() },
    tracker: { startVideo: vi.fn(async () => undefined), withAudio: false, audioStream: null, start: vi.fn(async () => undefined), onFound: vi.fn(() => () => undefined), isTracking: false },
    director: { dispatch: vi.fn(), log: vi.fn() },
    earlyVideo: null, earlySearch: null, earlyFoundAt: null, orbitView: null,
    resize: vi.fn(),
    micAvailable: () => false,
  });
  return { app, boot };
}

describe('ARCH-01: «Открыть камеру» раньше, чем догрузился кот', () => {
  beforeEach(() => vi.useFakeTimers());

  it('жест не теряется (звук, голос, датчики — сразу), кнопка «Кот просыпается…», камера — один раз после init', async () => {
    const ask = vi.spyOn(Input, 'askSensors').mockReturnValue(Promise.resolve(true));
    const { app, boot } = wakeApp();
    // input ещё нет — раньше здесь был TypeError на this.input.requestSensors()
    expect(() => void app.wake()).not.toThrow();
    expect(app.audio.unlock).toHaveBeenCalledTimes(1);
    expect(app.voice.unlock).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1); // синхронно в жесте (iOS спрашивает «Движение и ориентация» только так)
    await flush();
    expect(app.ui.setStartBusy).toHaveBeenCalledWith('Кот просыпается…');
    expect(app.tracker.startVideo).not.toHaveBeenCalled();
    // второй тап, пока ждём, — ничего не делает
    void app.wake();
    expect(ask).toHaveBeenCalledTimes(1);
    // init закончился: Input есть
    const input = { motionGranted: null as boolean | null, adoptSensors: vi.fn((p: Promise<boolean>) => p) };
    app.input = input;
    app.bootDone = true;
    boot.resolve();
    await flush(20);
    expect(app.tracker.startVideo).toHaveBeenCalledTimes(1);
    expect(input.adoptSensors).toHaveBeenCalledTimes(1);
    expect(app.director.dispatch).toHaveBeenCalledWith({ type: 'wake' });
    expect(app.tracker.start).toHaveBeenCalledTimes(1);
    // повтор (после отказа в камере) — только камера: датчики и голос второй раз не трогаем
    await app.wake();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(app.voice.unlock).toHaveBeenCalledTimes(1);
    expect(input.adoptSensors).toHaveBeenCalledTimes(1);
  });

  it('старт не удался — wake не открывает камеру и не бросает (экран сбоя — main.ts)', async () => {
    vi.spyOn(Input, 'askSensors').mockReturnValue(Promise.resolve(false));
    const { app, boot } = wakeApp();
    const p = app.wake();
    boot.reject(new Error('model'));
    await expect(p).resolves.toBeUndefined();
    expect(app.tracker.startVideo).not.toHaveBeenCalled();
  });
});

// ───────────── ARCH-02 / ARCH-08: загрузка кота ─────────────

function charApp(persona = 'kind') {
  const app = Object.create(App.prototype) as any;
  const director = {
    persona: { id: persona },
    state: { phase: 'play', appeared: true },
    log: vi.fn(), setCharacter: vi.fn(), bubble: vi.fn(), on: vi.fn(() => () => undefined),
    setPersona: vi.fn((id: string) => void (director.persona = { id })),
  };
  Object.assign(app, {
    charGen: 0, charFor: '', charLoadedMode: null, character: undefined, charMode: 'sprite',
    director, ui: { toast: vi.fn() }, quality: { current: {}, level: 0, pause: vi.fn() },
    applyQuality: vi.fn(), precompile: vi.fn(), kickDeferred: vi.fn(), reportError: vi.fn(),
  });
  return app;
}
const fakeChar = (load: () => Promise<void>) => ({ load: vi.fn(load), dispose: vi.fn(), object: {} });

describe('ARCH-02/08: модель кота не пришла', () => {
  beforeEach(() => {
    App.CHAR_RETRY_MS = 1;
  });

  it('первая попытка упала — вторая ставит кота', async () => {
    const app = charApp();
    const a = fakeChar(() => Promise.reject(new NetError('x', 'stall', true)));
    const b = fakeChar(() => Promise.resolve());
    app.makeChar = vi.fn().mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    expect(await app.setCharacterMode('glb')).toBe(true);
    expect(app.character).toBe(b);
    expect(a.dispose).toHaveBeenCalled();
    expect(app.director.setCharacter).toHaveBeenCalledWith(b);
  });

  it('на старте не пришла совсем — false (init → «Кот не проснулся»), невидимого кота нет, событие model_fail', async () => {
    const app = charApp();
    app.makeChar = vi.fn(async () => fakeChar(() => Promise.reject(new NetError('x', 'http_404', false))));
    expect(await app.setCharacterMode('glb')).toBe(false);
    expect(app.character).toBeUndefined();
    expect(app.director.setCharacter).not.toHaveBeenCalled();
    expect(sent.find((e) => e.name === 'model_fail')?.props).toEqual({ persona: 'kind', why: 'http_404', at: 'boot' });
  });

  it('смена кота не удалась — прежний кот на сцене и не освобождён, кот режиссёра откатился, мягкая реплика', async () => {
    const app = charApp('hooligan');
    const old = fakeChar(() => Promise.resolve());
    app.makeChar = vi.fn(async () => old);
    await app.setCharacterMode('glb');
    expect(app.character).toBe(old);
    // ребёнок выбрал Добряка — модель не грузится
    app.director.persona = { id: 'kind' };
    app.makeChar = vi.fn(async () => fakeChar(() => Promise.reject(new NetError('x', 'net', true))));
    expect(await app.setCharacterMode('glb')).toBe(false);
    expect(app.character).toBe(old);
    expect(old.dispose).not.toHaveBeenCalled();
    expect(app.director.setPersona).toHaveBeenCalledWith('hooligan');
    expect(app.director.persona.id).toBe('hooligan');
    expect(app.director.bubble).toHaveBeenCalled();
    expect(String(app.director.bubble.mock.calls[0][0])).toMatch(/попозже/);
    // повторная синхронизация того же кота — без загрузки
    const n = app.makeChar.mock.calls.length;
    expect(await app.setCharacterMode('glb')).toBe(true);
    expect(app.makeChar.mock.calls.length).toBe(n);
  });

  it('новая модель готова — прежняя освобождается только после неё (не раньше)', async () => {
    const app = charApp('hooligan');
    const old = fakeChar(() => Promise.resolve());
    app.makeChar = vi.fn(async () => old);
    await app.setCharacterMode('glb');
    app.director.persona = { id: 'glitter' };
    const gate = deferred();
    const neu = fakeChar(() => gate.promise);
    app.makeChar = vi.fn(async () => neu);
    const p = app.setCharacterMode('glb');
    await flush();
    expect(old.dispose).not.toHaveBeenCalled();
    expect(app.character).toBe(old);
    gate.resolve();
    await p;
    expect(old.dispose).toHaveBeenCalled();
    expect(app.character).toBe(neu);
  });
});

describe('ARCH-08: выбор кота листом (director.swapPersona) — выходит кот той модели, что на сцене', () => {
  beforeEach(() => vi.useFakeTimers());
  function swapDirector() {
    let cur = 'hooligan';
    let ready = '';
    const d = Object.create(Director.prototype) as any;
    const awake = { play: vi.fn(() => 500) };
    Object.defineProperty(d, 'persona', { get: () => ({ id: cur, palette: { fx: [] } }) });
    Object.assign(d, {
      attrGen: 0, personas: { get: () => ({ palette: { fx: [] } }) }, actBusy: () => false, log: vi.fn(),
      setPersona: vi.fn((id: string) => void (cur = id)), playAttr: vi.fn(), character: { play: vi.fn() },
      charReady: (p: string) => ready === p,
      d: { size: () => ({ w: 390, h: 844 }), stage: { headScreen: () => ({ x: 0, y: 0 }), show: vi.fn(), resetPosition: vi.fn() }, fx: { burst: vi.fn() }, audio: { play: vi.fn() }, awake },
    });
    return { d, awake, setReady: (p: string) => (ready = p), rollback: (p: string) => (cur = p) };
  }

  it('модель грузится 12 с — пробуждение не начинается со старой моделью (раньше — через 8 с)', async () => {
    const t = swapDirector();
    const p = (t.d as any).swapPersona('kind');
    await vi.advanceTimersByTimeAsync(9000);
    expect(t.awake.play).not.toHaveBeenCalled();
    t.setReady('kind');
    await vi.advanceTimersByTimeAsync(300);
    await p;
    expect(t.awake.play).toHaveBeenCalledWith('kind', 'short');
  });

  it('модель не пришла — app откатил кота: из карты выходит прежний', async () => {
    const t = swapDirector();
    const p = (t.d as any).swapPersona('kind');
    await vi.advanceTimersByTimeAsync(2000);
    t.rollback('hooligan');
    await vi.advanceTimersByTimeAsync(300);
    await p;
    expect(t.awake.play).toHaveBeenCalledWith('hooligan', 'short');
  });
});

// ───────────── сеть ─────────────

/** ответ с телом-потоком из кусков; chunks = null — поток молчит вечно */
function resp(status: number, chunks: Uint8Array[] | null = [new Uint8Array([1, 2, 3])]) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader() {
        let i = 0;
        return { read: () => (chunks === null ? new Promise(() => undefined) : Promise.resolve(i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined })) };
      },
    },
    json: async () => ({}),
  };
}

describe('net: повторы и дедлайны (ARCH-02/06, AR-02)', () => {
  it('обрыв, потом успех — байты со второй попытки (мимо HTTP-кэша)', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(resp(200));
    vi.stubGlobal('fetch', f);
    const b = await fetchBytes('models/kind.glb', { backoffMs: [1] });
    expect(new Uint8Array(b)).toEqual(new Uint8Array([1, 2, 3]));
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1][1].cache).toBe('reload');
  });
  it('байты не идут — «stall» после всех попыток; 404 — сразу, без повторов', async () => {
    const f = vi.fn(async () => resp(200, null));
    vi.stubGlobal('fetch', f);
    await expect(fetchBytes('m.glb', { stallMs: 20, backoffMs: [1, 1] })).rejects.toMatchObject({ why: 'stall' });
    expect(f).toHaveBeenCalledTimes(3);
    const g = vi.fn(async () => resp(404));
    vi.stubGlobal('fetch', g);
    await expect(fetchBytes('m.glb', { backoffMs: [1] })).rejects.toMatchObject({ why: 'http_404' });
    expect(g).toHaveBeenCalledTimes(1);
  });
  it('fetchJson: ответа нет — отказ по таймауту, а не вечное ожидание', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    await expect(fetchJson('voice/el/manifest.json', {}, 20)).rejects.toMatchObject({ why: 'timeout' });
  });
});

describe('ARCH-07: звуки эффектов не пришли — старт идёт дальше', () => {
  it('404 / HTML вместо JSON / без ответа — load не бросает, звука нет', async () => {
    const a = new Audio();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    await expect(a.load('sounds/sfx.json')).resolves.toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError('Unexpected token <')) })));
    await expect(a.load('sounds/sfx.json')).resolves.toBe(false);
    expect(a.has('pop_appear')).toBe(false);
  });
});

describe('AR-05: транскодер KTX2 не скачался — следующий загрузчик качает заново', () => {
  it('отказ init → общий KTX2Loader выброшен, новый makeGltfLoader создаёт новый', async () => {
    setGlRenderer({} as never);
    makeGltfLoader();
    const first = currentKtx2() as unknown as { n: number; disposed: boolean };
    expect(first.n).toBe(1);
    await flush();
    expect(currentKtx2()).toBeNull();
    expect(first.disposed).toBe(true);
    makeGltfLoader();
    expect((currentKtx2() as unknown as { n: number }).n).toBe(2);
  });
});

// ───────────── WebGL ─────────────

describe('ARCH-03: WebGL нет', () => {
  afterEach(() => resetFatal());
  it('webglAvailable: getContext → null — false; экран «Этот телефон пока не умеет…» поверх всего', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(webglAvailable()).toBe(false);
    showFatal('webgl', { reload: vi.fn() });
    const el = document.querySelector('.boot-fatal') as HTMLElement;
    expect(el.textContent).toContain(FATAL_TEXT.webgl.title);
    expect(fatalShown()).toBe('webgl');
  });
  it('экран сбоя снимает лоадер и не дублируется; кнопка — повтор + boot_retry', () => {
    const l = document.createElement('div');
    l.id = 'boot-loader';
    document.body.append(l);
    const reload = vi.fn();
    showFatal('init', { reload });
    showFatal('init', { reload });
    expect(document.getElementById('boot-loader')).toBeNull();
    expect(document.querySelectorAll('.boot-fatal')).toHaveLength(1);
    (document.querySelector('[data-a="fatal-reload"]') as HTMLElement).click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sent.some((e) => e.name === 'boot_retry')).toBe(true);
  });
});

describe('ARCH-11: потеря WebGL-контекста', () => {
  beforeEach(() => vi.useFakeTimers());
  const mk = (vis = () => true) => {
    const h = { lost: vi.fn(), restored: vi.fn(), giveUp: vi.fn(), timeoutMs: 5000, visible: vis, now: () => Date.now() };
    const w = new GlWatch(h);
    const canvas = document.createElement('canvas');
    w.attach(canvas);
    return { h, w, canvas };
  };
  it('lost → preventDefault и пауза; restored до таймаута — восстановление, экрана нет', () => {
    const { h, w, canvas } = mk();
    const ev = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(w.isLost).toBe(true);
    expect(h.lost).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(w.isLost).toBe(false);
    expect(h.restored).toHaveBeenCalledWith(2000);
    vi.advanceTimersByTime(10_000);
    expect(h.giveUp).not.toHaveBeenCalled();
  });
  it('не вернулся за 5 с видимого времени — экран «Кот уснул»; в фоне — ждём возврата', () => {
    let visible = false;
    const { h, canvas } = mk(() => visible);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    vi.advanceTimersByTime(30_000);
    expect(h.giveUp).not.toHaveBeenCalled();
    visible = true;
    vi.advanceTimersByTime(5000);
    expect(h.giveUp).toHaveBeenCalledTimes(1);
  });
  it('App.frame при потерянном контексте — ни логики, ни рендера', () => {
    const app = Object.create(App.prototype) as any;
    const due = vi.fn(() => true);
    Object.assign(app, { glWatch: { isLost: true }, energy: { due } });
    (app as any).frame();
    expect(due).not.toHaveBeenCalled();
  });
});

// ───────────── кадр ─────────────

describe('ARCH-04: секция кадра бросает — остальное идёт', () => {
  it('упавшая секция молчит 1 с, потом снова; отчёт — раз; критичная 5 раз подряд — экран «Разбудить»', () => {
    const report = vi.fn(), fatal = vi.fn();
    const g = new FrameGuard({ report, fatal });
    let t = 0;
    const renders: number[] = [];
    // имитация кадра: director бросает всегда, рендер — после
    const frame = (failChar = false) => {
      try {
        if (g.on('director', t)) {
          throw new Error('boom');
        }
      } catch (e) {
        g.fail('director', e, t);
      }
      try {
        if (g.on('character', t)) {
          if (failChar) throw new Error('char');
          if (g.any) g.ok('character');
        }
      } catch (e) {
        g.fail('character', e, t);
      }
      renders.push(t);
    };
    for (; t < 3000; t += 100) frame();
    expect(renders).toHaveLength(30); // рендер каждый кадр
    expect(g.failures('director')).toBe(3); // 0 с, 1 с, 2 с — между ними секция молчит
    expect(report).toHaveBeenCalledTimes(1);
    expect(fatal).not.toHaveBeenCalled();
    for (let k = 0; k < 5; k++, t += 1100) frame(true);
    expect(fatal).toHaveBeenCalledWith('character');
  });
});

// ───────────── фон ─────────────

class FakeTrack {
  readyState: 'live' | 'ended' = 'live';
  enabled = true;
  constructor(readonly kind: 'video' | 'audio') {}
  stop() {
    this.readyState = 'ended';
  }
}
const stream = (...t: FakeTrack[]) => ({ getTracks: () => t }) as unknown as MediaStream;
const ctxFake = () => {
  const c = { state: 'running', suspend: vi.fn(async () => void (c.state = 'suspended')), resume: vi.fn(async () => void (c.state = 'running')) };
  return c;
};

describe('ARCH-10: вкладку скрыли — микрофон, камера и звук на паузе', () => {
  it('Android/ПК: дорожки остановлены, микрофон закрыт, звук на паузе; видна — звук снова, новых потоков не открываем', async () => {
    const v = new FakeTrack('video'), m = new FakeTrack('audio');
    const ctx = ctxFake();
    const closeMic = vi.fn();
    const bp = new BackgroundPause({ ctx: () => ctx as never, streams: () => [stream(v), stream(m), null], closeMic, stopTracks: true });
    const off = bp.bind(document, window);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide')); // второй раз — без двойной паузы
    await flush();
    expect(v.readyState).toBe('ended');
    expect(m.readyState).toBe('ended');
    expect(closeMic).toHaveBeenCalledTimes(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    await flush();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    off();
  });
  it('iOS: дорожки только выключаются (enabled) и включаются обратно; завершённые системой — не трогаем', () => {
    const v = new FakeTrack('video'), m = new FakeTrack('audio');
    const ctx = ctxFake();
    const closeMic = vi.fn();
    const bp = new BackgroundPause({ ctx: () => ctx as never, streams: () => [stream(v, m)], closeMic, stopTracks: false });
    bp.hide();
    expect(v.enabled).toBe(false);
    expect(m.enabled).toBe(false);
    expect(v.readyState).toBe('live');
    expect(closeMic).not.toHaveBeenCalled();
    m.stop(); // iOS сама закрыла микрофон в фоне
    bp.show();
    expect(v.enabled).toBe(true);
    expect(m.enabled).toBe(false);
  });
});

// ───────────── сторож старта ─────────────

describe('ARCH-06: сторож старта', () => {
  beforeEach(() => vi.useFakeTimers());
  it('считает только видимое время без живой загрузки', () => {
    let vis = true, busy = false, done = false;
    const fire = vi.fn();
    startWatchdog({ ms: 5000, done: () => done, fire, visible: () => vis, busy: () => busy });
    vi.advanceTimersByTime(3000);
    vis = false;
    vi.advanceTimersByTime(60_000); // свернули телефон
    vis = true;
    busy = true;
    vi.advanceTimersByTime(60_000); // модель едет по 3G
    expect(fire).not.toHaveBeenCalled();
    busy = false;
    vi.advanceTimersByTime(2000);
    expect(fire).toHaveBeenCalledTimes(1);
  });
  it('init успел — сторож молчит', () => {
    let done = false;
    const fire = vi.fn();
    startWatchdog({ ms: 2000, done: () => done, fire, visible: () => true });
    vi.advanceTimersByTime(1000);
    done = true;
    vi.advanceTimersByTime(10_000);
    expect(fire).not.toHaveBeenCalled();
  });
});

// ───────────── ошибки без ПДн ─────────────

describe('ARCH-05: app_error — хэш шаблона, без текста и имени (152-ФЗ)', () => {
  it('нормализация: имя, числа, строки, адреса — вон; хэш одного бага одинаков у разных детей', () => {
    const a = normalizeMessage('TypeError: Cannot read "Ксюша" of undefined at 12:40 https://ar.vershov.com/mvp/?src=lipetsk39');
    const b = normalizeMessage('TypeError: Cannot read "Маша" of undefined at 3:7 https://ar.vershov.com/mvp/');
    expect(a).toBe(b);
    expect(a).not.toMatch(/[а-яё]|\d|lipetsk|vershov/i);
    expect(normalizeMessage('Привет, Ксюша')).not.toMatch(/[а-яё]/i);
    expect(fnv1a('abc')).toMatch(/^[0-9a-f]{8}$/);
    expect(chunkOf('http://localhost:3000/assets/furShell-Bx12aZ.js')).toBe('furshell');
    expect(chunkOf('https://evil.example/x.js')).toBe('ext');
  });
  it('≤ 5 за сессию, дубль — один раз; свойства проходят белый список аналитики', () => {
    const out: Record<string, string | number>[] = [];
    const r = new ErrorReporter({ send: (_n, p) => void out.push(p), ctx: () => ({ ph: 'play', p: 'kind' }) });
    const e = new Error('Ксюша сказала «привет»');
    expect(r.report(errInfo('error', e))).toBe(true);
    expect(r.report(errInfo('error', new Error('Маша сказала «пока»')))).toBe(false); // тот же шаблон
    for (let i = 0; i < 10; i++) r.report(errInfo('frame', new Error(`x${'y'.repeat(i)}`), 'director'));
    expect(out).toHaveLength(5);
    const s = JSON.stringify(out);
    expect(s).not.toMatch(/[а-яё]/i);
    expect(out[0]).toMatchObject({ k: 'error', ph: 'play', p: 'kind' });
    const clean = sanitize('app_error', { ...out[0], msg: 'Ксюша' })!;
    expect(clean.props).toEqual(out[0]);
    expect(sanitize('gl_lost', { restored: 1, ms: 120.4, ph: 'play' })!.props).toEqual({ restored: 1, ms: 120, ph: 'play' });
    expect(sanitize('boot_fail', { why: 'init_timeout' })!.props).toEqual({ why: 'init_timeout' });
  });
  it('глобальные обработчики: исключение и необработанный промис → app_error', () => {
    const out: Record<string, string | number>[] = [];
    const r = new ErrorReporter({ send: (_n, p) => void out.push(p) });
    const off = installGlobalHandlers(window, r);
    window.dispatchEvent(new ErrorEvent('error', { message: 'Uncaught TypeError: x is not a function', filename: 'http://localhost:3000/assets/main-abc.js', lineno: 10, colno: 5 }));
    const ev = new Event('unhandledrejection') as Event & { reason?: unknown };
    ev.reason = new Error('load failed');
    window.dispatchEvent(ev);
    off();
    expect(out.map((o) => o.k)).toEqual(['error', 'rejection']);
    expect(out[0]).toMatchObject({ f: 'main', ln: 10, col: 5 });
  });
});
