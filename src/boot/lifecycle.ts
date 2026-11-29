/**
 * Жизненный цикл приложения (docs/ARCHITECTURE.md «Старт и сбои»): маленькие независимые части, которые App
 * связывает и которые тестируются без WebGL и браузера (tests/appLifecycle.test.ts).
 *
 *   · Watchdog — сторож старта: init не закончился за N с ВИДИМОГО времени → сбой (ARCH-06); фон не считается;
 *   · FrameGuard — кадр не рвётся из-за одной подсистемы (ARCH-04): ошибка секции → секция молчит 1 с, рендер идёт;
 *     критичная секция падает раз за разом → экран «Разбудить»;
 *   · BackgroundPause — вкладку скрыли: звук на паузу, микрофон и камера выключены (ARCH-10, приватность и батарея);
 *   · GlWatch — потеря WebGL-контекста: пауза, восстановление или экран «Кот уснул» (ARCH-11, AR-04);
 *   · retryAsync — повтор с паузами (загрузка кота, ARCH-02).
 */

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ───────────── сторож старта ─────────────

export interface WatchdogOptions {
  /** сколько видимого времени ждать, мс */
  ms: number;
  /** уже готово — сторож не срабатывает */
  done: () => boolean;
  fire: () => void;
  /** шаг проверки, мс */
  step?: number;
  /** вкладка видна (по умолчанию document.visibilityState) */
  visible?: () => boolean;
  /** идёт живая работа (байты модели приходят) — это время не считается */
  busy?: () => boolean;
}

/**
 * Сторож: считает только время, пока вкладка видна и ничего не грузится (свернули телефон на минуту или модель
 * медленно, но едет по 3G — это не «зависло»).
 * Возвращает отмену.
 */
export function startWatchdog(o: WatchdogOptions): () => void {
  const step = o.step ?? 1000;
  const vis = o.visible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible');
  let seen = 0;
  const t = setInterval(() => {
    if (o.done()) return clearInterval(t);
    if (!vis() || o.busy?.()) return;
    seen += step;
    if (seen >= o.ms) {
      clearInterval(t);
      o.fire();
    }
  }, step);
  return () => clearInterval(t);
}

// ───────────── повтор ─────────────

export async function retryAsync<T>(fn: (attempt: number) => Promise<T>, o: { tries: number; delays?: number[]; onFail?: (attempt: number, e: unknown) => void }): Promise<T> {
  let last: unknown;
  for (let i = 0; i < o.tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e;
      o.onFail?.(i, e);
      if (i < o.tries - 1) await sleep(o.delays?.[Math.min(i, (o.delays?.length ?? 1) - 1)] ?? 1000);
    }
  }
  throw last;
}

// ───────────── кадр ─────────────

export interface FrameGuardOptions {
  /** первая ошибка секции (и каждая новая по тексту) — в лог и аналитику; ErrorReporter сам режет лимит */
  report: (sec: string, e: unknown) => void;
  /** критичная секция падает подряд fatalAfter раз — экран «Разбудить» */
  fatal: (sec: string) => void;
  /** на сколько выключить упавшую секцию, мс */
  muteMs?: number;
  fatalAfter?: number;
  critical?: readonly string[];
}

export class FrameGuard {
  private until = new Map<string, number>();
  private fails = new Map<string, number>();
  private dead = false;
  /** есть секции с ошибками (дешёвая проверка в кадре — ok() зовётся только тогда) */
  any = false;
  constructor(private o: FrameGuardOptions) {}
  /** секцию можно выполнять в этом кадре */
  on(sec: string, now: number): boolean {
    if (!this.any) return true;
    const u = this.until.get(sec);
    return u === undefined || now >= u;
  }
  /** секция отработала без ошибки — счётчик подряд сбрасывается */
  ok(sec: string) {
    if (!this.fails.has(sec)) return;
    this.fails.delete(sec);
    this.until.delete(sec);
    this.any = this.fails.size > 0;
  }
  fail(sec: string, e: unknown, now: number) {
    const n = (this.fails.get(sec) ?? 0) + 1;
    this.fails.set(sec, n);
    this.until.set(sec, now + (this.o.muteMs ?? 1000));
    this.any = true;
    if (n === 1 || n % 10 === 0) {
      try {
        this.o.report(sec, e);
      } catch {
        /* отчёт не должен ронять кадр */
      }
    }
    if (!this.dead && (this.o.critical ?? ['character', 'render']).includes(sec) && n >= (this.o.fatalAfter ?? 5)) {
      this.dead = true;
      this.o.fatal(sec);
    }
  }
  failures(sec: string) {
    return this.fails.get(sec) ?? 0;
  }
}

// ───────────── фон ─────────────

export interface PauseHost {
  /** общий AudioContext (звук, голос, микрофон) */
  ctx: () => AudioContext | null | undefined;
  /** потоки камеры и микрофона, открытые сейчас */
  streams: () => (MediaStream | null | undefined)[];
  /** закрыть микрофон (MicInput.close; «слушаю всегда» откроет его сам при возврате — engine.ts) */
  closeMic?: () => void;
  /**
   * true — дорожки останавливать (Android, ПК: камера и микрофон реально освобождаются, индикатор гаснет; камеру при
   * возврате переоткрывает сторож трекера, микрофон — движок голоса). false — только enabled=false (iOS: второй
   * getUserMedia за микрофоном рвёт видео, а в фоне iOS сама глушит захват).
   */
  stopTracks: boolean;
  log?: (s: string) => void;
}

/** iPhone/iPad (и iPadOS «как Mac») */
export function isIOS(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false;
  return /iP(hone|ad|od)/.test(nav.userAgent) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1);
}

/**
 * Вкладка скрыта / страница уходит (pagehide): AudioContext — suspend, микрофон и камера — выключены.
 * Видна снова: вернуть только то, что выключили сами (enabled=true), и разбудить звук; новых потоков здесь не
 * открываем — камеру переоткрывает сторож трекера, микрофон — движок голоса (по одному пути, без двойных потоков).
 */
export class BackgroundPause {
  paused = false;
  private disabled: MediaStreamTrack[] = [];
  private suspended = false;
  constructor(private h: PauseHost) {}

  hide(why = 'hidden') {
    if (this.paused) return;
    this.paused = true;
    const ctx = this.h.ctx();
    if (ctx && ctx.state === 'running') {
      this.suspended = true;
      void ctx.suspend?.().catch(() => undefined);
    }
    let stopped = 0, off = 0;
    if (this.h.stopTracks) {
      try {
        this.h.closeMic?.();
      } catch {
        /* ignore */
      }
    }
    for (const s of this.h.streams()) {
      for (const t of s?.getTracks() ?? []) {
        if (t.readyState !== 'live') continue;
        if (this.h.stopTracks) {
          t.stop();
          stopped++;
        } else if (t.enabled) {
          t.enabled = false;
          this.disabled.push(t);
          off++;
        }
      }
    }
    this.h.log?.(`фон (${why}): звук на паузе, дорожек остановлено ${stopped}, выключено ${off}`);
  }

  show() {
    if (!this.paused) return;
    this.paused = false;
    for (const t of this.disabled.splice(0)) if (t.readyState === 'live') t.enabled = true;
    const ctx = this.h.ctx();
    if (this.suspended && ctx && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume?.().catch(() => undefined);
    this.suspended = false;
    this.h.log?.('вкладка снова видна: звук и дорожки возвращаются');
  }

  /** visibilitychange + pagehide/pageshow; возвращает отписку */
  bind(doc: Document = document, win: Window = window): () => void {
    const vis = () => (doc.visibilityState === 'hidden' ? this.hide('hidden') : this.show());
    const ph = () => this.hide('pagehide');
    const ps = () => doc.visibilityState !== 'hidden' && this.show();
    doc.addEventListener('visibilitychange', vis);
    win.addEventListener('pagehide', ph);
    win.addEventListener('pageshow', ps);
    return () => {
      doc.removeEventListener('visibilitychange', vis);
      win.removeEventListener('pagehide', ph);
      win.removeEventListener('pageshow', ps);
    };
  }
}

// ───────────── WebGL-контекст ─────────────

export interface GlWatchHost {
  /** контекст потерян: пауза кадра, тост */
  lost: () => void;
  /** вернулся за ms: перекомпилировать, перерисовать */
  restored: (ms: number) => void;
  /** не вернулся за timeoutMs — экран «Кот уснул» */
  giveUp: () => void;
  timeoutMs?: number;
  now?: () => number;
  /** вкладка видна: в фоне браузер контекст не возвращает — ждём возврата, экран «Кот уснул» не показываем */
  visible?: () => boolean;
}

export class GlWatch {
  lostAt: number | null = null;
  private timer = 0 as unknown as ReturnType<typeof setTimeout>;
  constructor(private h: GlWatchHost) {}
  get isLost() {
    return this.lostAt !== null;
  }
  attach(canvas: Pick<HTMLCanvasElement, 'addEventListener' | 'removeEventListener'>): () => void {
    const onLost = (e: Event) => {
      // без preventDefault браузер не вернёт контекст никогда (three делает это тоже — здесь на случай порядка слушателей)
      e.preventDefault();
      this.onLost();
    };
    const onRestored = () => this.onRestored();
    canvas.addEventListener('webglcontextlost', onLost as EventListener, false);
    canvas.addEventListener('webglcontextrestored', onRestored as EventListener, false);
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost as EventListener, false);
      canvas.removeEventListener('webglcontextrestored', onRestored as EventListener, false);
    };
  }
  private now() {
    return (this.h.now ?? (() => performance.now()))();
  }
  onLost() {
    if (this.lostAt !== null) return;
    this.lostAt = this.now();
    this.h.lost();
    this.arm();
  }
  private arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.lostAt === null) return;
      if (this.h.visible && !this.h.visible()) return this.arm();
      this.h.giveUp();
    }, this.h.timeoutMs ?? 4000);
  }
  onRestored() {
    if (this.lostAt === null) return;
    const ms = this.now() - this.lostAt;
    this.lostAt = null;
    clearTimeout(this.timer);
    this.h.restored(ms);
  }
}

/** WebGL вообще есть (до конструктора App: иначе исключение из three летит мимо экрана сбоя — ARCH-03) */
export function webglAvailable(doc: Document = document): boolean {
  try {
    const c = doc.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    // отдать контекст сразу: на iOS лимит живых контекстов маленький
    (gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null)?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}
