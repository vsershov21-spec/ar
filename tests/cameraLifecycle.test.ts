// @vitest-environment jsdom
/**
 * CardTracker вокруг камеры и воркера (ревью 30.11): сторож воркера (AR-03), таймаут метаданных (AR-06), гонка stop
 * и переоткрытия (AR-07), пауза переоткрытия и плашка (AR-08), раннее «нашёл» при hold (AR-09).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardTracker } from '../src/tracker/cardTracker';
import { CardFsm, HOLD_AFTER_MS, type Obs } from '../src/tracker/card/fsm';

class FakeTrack {
  readyState: 'live' | 'ended' = 'live';
  muted = false;
  onended: (() => void) | null = null;
  constructor(readonly kind: 'video' | 'audio', private reg: FakeTrack[]) {
    reg.push(this);
  }
  stop() {
    this.readyState = 'ended';
  }
  get live() {
    return this.readyState === 'live' && this.reg.includes(this);
  }
}

describe('CardTracker: камера и воркер (AR-03/06/08/09)', () => {
  const tracks: FakeTrack[] = [];
  const workers: { terminated: boolean; self: unknown }[] = [];
  let gumImpl: ((c: MediaStreamConstraints) => Promise<unknown>) | null = null;
  let autoMeta = true;
  /** живые слушатели visibilitychange на document (с учётом AbortSignal) */
  let vis = 0;
  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);

  beforeEach(() => {
    tracks.length = 0;
    workers.length = 0;
    gumImpl = null;
    autoMeta = true;
    vis = 0;
    vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type === 'visibilitychange') {
        const sig = typeof opts === 'object' ? opts.signal : undefined;
        if (!sig?.aborted) {
          vis++;
          sig?.addEventListener('abort', () => vis--, { once: true });
        }
      }
      origAdd(type, fn, opts);
    });
    vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
      if (type === 'visibilitychange') vis--;
      origRemove(type, fn, opts);
    });
    const gum = vi.fn(async (c: MediaStreamConstraints) => {
      if (gumImpl) return gumImpl(c);
      const t: FakeTrack[] = [new FakeTrack('video', tracks)];
      if (c.audio) t.push(new FakeTrack('audio', tracks));
      return { getTracks: () => t, getVideoTracks: () => t.filter((x) => x.kind === 'video'), getAudioTracks: () => t.filter((x) => x.kind === 'audio') };
    });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum }, configurable: true });
    vi.stubGlobal('MediaStream', class {
      constructor(private t: FakeTrack[] = []) {}
      getTracks() {
        return this.t;
      }
      getVideoTracks() {
        return this.t.filter((x) => x.kind === 'video');
      }
      getAudioTracks() {
        return this.t.filter((x) => x.kind === 'audio');
      }
    });
    vi.stubGlobal('Worker', class {
      onmessage: unknown = null;
      onerror: unknown = null;
      rec = { terminated: false, self: this as unknown };
      constructor() {
        workers.push(this.rec);
      }
      postMessage() {}
      terminate() {
        this.rec.terminated = true;
      }
    });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    // new URL('./card/worker.ts', import.meta.url): в jsdom база модуля — не URL; адрес воркера здесь не важен
    const RealURL = URL;
    vi.stubGlobal('URL', class extends RealURL {
      constructor(u: string | URL, b?: string | URL) {
        try {
          super(u, b);
        } catch {
          super(String(u), 'http://localhost/');
        }
      }
    });
    // <video>: srcObject → loadedmetadata, play — без настоящего медиа
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      configurable: true,
      get(this: HTMLMediaElement & { _so?: unknown }) {
        return this._so ?? null;
      },
      set(this: HTMLMediaElement & { _so?: unknown }, v: unknown) {
        this._so = v;
        if (autoMeta && v) queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    // 2D-контекст: любые вызовы — пустые (рисование подсказок здесь не проверяем)
    const ctx2d = new Proxy({}, { get: (_t, k) => (k === 'canvas' ? document.createElement('canvas') : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx2d as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  type Priv = {
    busy: boolean;
    sentAt: number;
    workerAnswered: boolean;
    worker: { onerror: ((e: { message: string }) => void) | null; onmessage: ((e: { data: unknown }) => void) | null } | null;
    pumpOnce(): void;
    pump(): void;
    reviveCamera(why: string): Promise<void>;
    notice: { kind: string | null; el: HTMLElement } | null;
    running: boolean;
  };
  const live = () => workers.filter((w) => !w.terminated).length;

  it('AR-03: воркер молчит дольше 1,5 с после ответа — пересоздан, busy снят', async () => {
    const tr = new CardTracker(document.body);
    await tr.start();
    const p = tr as unknown as Priv;
    expect(workers).toHaveLength(1);
    p.workerAnswered = true;
    p.busy = true;
    p.sentAt = performance.now() - 2000;
    p.pumpOnce();
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(live()).toBe(1);
    expect(p.busy).toBe(false);
    tr.stop();
  });

  it('AR-03: воркер упал (onerror) — новый; 4-й раз подряд без ответа — плашка «Обновить», без бесконечных перезапусков', async () => {
    const tr = new CardTracker(document.body);
    await tr.start();
    const p = tr as unknown as Priv;
    for (let i = 0; i < 3; i++) p.worker!.onerror!({ message: 'oom' });
    expect(workers).toHaveLength(4);
    p.worker!.onerror!({ message: 'oom' });
    expect(workers).toHaveLength(4);
    expect(live()).toBe(0);
    expect(p.notice?.kind).toBe('broken');
    tr.stop();
  });

  it('AR-03: исключение в шаге отправки кадра не рвёт цепочку rAF', async () => {
    let raf = 0;
    vi.stubGlobal('requestAnimationFrame', () => ++raf);
    const tr = new CardTracker(document.body);
    await tr.start();
    const p = tr as unknown as Priv;
    p.pumpOnce = () => {
      throw new Error('drawImage');
    };
    const before = raf;
    expect(() => p.pump()).not.toThrow();
    expect(raf).toBe(before + 1);
    tr.stop();
  });

  it('AR-06: метаданные камеры не пришли — отказ camera-timeout, дорожки остановлены', async () => {
    autoMeta = false;
    const keep = CardTracker.CAMERA_META_MS;
    CardTracker.CAMERA_META_MS = 60;
    try {
      const tr = new CardTracker(document.body);
      await expect(tr.startVideo()).rejects.toMatchObject({ name: 'CameraTimeout' });
      expect(tracks.filter((t) => t.readyState === 'live')).toHaveLength(0);
    } finally {
      CardTracker.CAMERA_META_MS = keep;
    }
  });

  it('AR-08: камеру забрали — переоткрытие с паузой 1/2 с, после 3 неудач плашка «Разбудить камеру», нажатие — снова камера', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const tr = new CardTracker(document.body);
    await tr.start();
    const p = tr as unknown as Priv;
    let calls = 0;
    gumImpl = async () => {
      calls++;
      throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
    };
    tracks.forEach((t) => t.stop()); // звонок забрал камеру
    await p.reviveCamera('ended');
    expect(calls).toBe(1);
    await p.reviveCamera('ended'); // через 0 с — рано
    expect(calls).toBe(1);
    now += 1000;
    await p.reviveCamera('ended');
    expect(calls).toBe(2);
    now += 1000;
    await p.reviveCamera('ended'); // пауза уже 2 с
    expect(calls).toBe(2);
    now += 1000;
    await p.reviveCamera('ended');
    expect(calls).toBe(3);
    expect(p.notice?.kind).toBe('camera');
    expect(p.notice?.el.textContent).toMatch(/занята/);
    now += 60_000;
    await p.reviveCamera('ended'); // сдались — сами больше не дёргаем
    expect(calls).toBe(3);
    gumImpl = null;
    await tr.retryCamera(); // жест ребёнка
    expect(tracks.filter((t) => t.kind === 'video' && t.readyState === 'live')).toHaveLength(1);
    expect(p.notice?.kind ?? null).toBeNull();
    tr.stop();
  });

  it('AR-07: stop() во время переоткрытия камеры — новый поток остановлен', async () => {
    const tr = new CardTracker(document.body);
    await tr.start();
    const p = tr as unknown as Priv;
    let release: (() => void) | null = null;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    gumImpl = (c) =>
      new Promise((res) => {
        release = () => {
          gumImpl = null;
          res(real(c));
        };
      });
    const rev = p.reviveCamera('stale');
    for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 0));
    expect(release).not.toBeNull();
    tr.stop(); // «Мой дом»
    release!();
    await rev;
    await new Promise((r) => setTimeout(r, 0));
    expect(tracks.filter((t) => t.readyState === 'live')).toHaveLength(0);
  });
});

describe('AR-09: карта найдена до режиссёра, сейчас hold', () => {
  it('search → candidate → locked → hold → locked: «found» только у первой посадки, а якорь валиден и в hold', () => {
    const f = new CardFsm(true);
    const good = (t: number): Obs => ({ t, found: true, mode: 'detect', err: 1, jitter: 0.01, size: 0.5, inFrame: 1, glare: 0, still: true, kind: 'sber' });
    for (let t = 0; t <= 700; t += 66) f.observe(good(t));
    expect(f.state).toBe('locked');
    f.tick(700 + HOLD_AFTER_MS + 50);
    expect(f.state).toBe('hold');
    // в этот момент приложение будит кота (wake): события found уже не будет — App.wake смотрит anchorValid
    expect(f.anchored).toBe(true);
    f.observe(good(1200));
    expect(f.state).toBe('locked');
    expect(f.log.map((e) => e.to)).toEqual(['candidate', 'locked', 'hold', 'locked']);
  });
  it('CardTracker.anchorValid = FSM «кот на экране» (locked/hold/relocalize)', () => {
    const tr = new CardTracker(document.body);
    const fsm = tr.session.fsm;
    expect(tr.anchorValid).toBe(false);
    fsm.state = 'hold';
    expect(tr.anchorValid).toBe(true);
    expect(tr.isTracking).toBe(false);
  });
});
