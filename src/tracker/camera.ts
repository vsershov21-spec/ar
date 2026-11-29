/**
 * Камера без DOM-логики трекера: что за ошибка getUserMedia и что сказать ребёнку/взрослому, встроенные браузеры
 * (Telegram, VK, Instagram/Facebook, приложение Сбера, Android WebView), пауза переоткрытия камеры, таймаут
 * метаданных, сторож воркера. Чистые функции — тесты tests/camera.test.ts; заставка пилота (src/quick/splash.ts)
 * встраивает те же таблицы (CAMERA_ERROR_NAMES, CAMERA_TEXTS, IN_APP_RULES) в свой ES5-скрипт.
 */

export type CameraErrorKind = 'denied' | 'busy' | 'notfound' | 'overconstrained' | 'insecure' | 'unsupported' | 'timeout' | 'unknown';

/** имя ошибки getUserMedia (DOMException.name, старые Chrome/Firefox — свои) → вид */
export const CAMERA_ERROR_NAMES: Record<string, CameraErrorKind> = {
  NotAllowedError: 'denied',
  PermissionDeniedError: 'denied',
  NotReadableError: 'busy',
  TrackStartError: 'busy',
  AbortError: 'busy',
  NotFoundError: 'notfound',
  DevicesNotFoundError: 'notfound',
  OverconstrainedError: 'overconstrained',
  ConstraintNotSatisfiedError: 'overconstrained',
  SecurityError: 'insecure',
  CameraTimeout: 'timeout',
};

/** ошибка (Error, DOMException, {name, message} из заставки) → вид */
export function cameraErrorKind(e: unknown, secure = typeof isSecureContext === 'undefined' ? true : isSecureContext): CameraErrorKind {
  if (!secure) return 'insecure';
  const err = e as { name?: string; message?: string } | null;
  const msg = String(err?.message ?? '');
  if (msg.includes('no-getusermedia')) return 'unsupported';
  if (msg.includes('camera-timeout')) return 'timeout';
  return CAMERA_ERROR_NAMES[err?.name ?? ''] ?? 'unknown';
}

export interface CameraText {
  /** заголовок — для ребёнка */
  title: string;
  /** что сделать — для ребёнка и взрослого рядом */
  body: string;
}

/** тексты экрана «камера не включилась» по виду ошибки */
export const CAMERA_TEXTS: Record<CameraErrorKind | 'inapp', CameraText> = {
  denied: { title: 'Без камеры кот не увидит карту', body: 'Разреши камеру — и попробуем ещё раз. Попроси взрослого помочь.' },
  busy: { title: 'Камера занята', body: 'Камерой сейчас пользуется другое приложение (видеозвонок, камера, сканер). Закрой его и нажми «Попробовать ещё раз».' },
  notfound: { title: 'Камеры не нашлось', body: 'На этом устройстве нет камеры, которая видит карту. Открой кота на телефоне или планшете с камерой сзади.' },
  overconstrained: { title: 'Камера не включилась', body: 'Камера этого телефона не подошла с первого раза. Нажми «Попробовать ещё раз» — попробуем попроще.' },
  insecure: { title: 'Камера закрыта браузером', body: 'Открой кота по ссылке, которая начинается с https://, — тогда камера включится.' },
  unsupported: { title: 'Этот браузер не умеет камеру', body: 'Открой ссылку в Safari или Chrome — там кот увидит карту.' },
  timeout: { title: 'Камера не просыпается', body: 'Камера долго не отвечает. Закрой другие приложения с камерой и нажми «Попробовать ещё раз».' },
  unknown: { title: 'Камера не включилась', body: 'Разреши доступ к камере в настройках браузера и попробуй ещё раз. Попроси взрослого помочь.' },
  inapp: { title: 'Открой в браузере', body: 'Здесь камера не работает. Скопируй ссылку и открой её в Safari или Chrome — там кот увидит карту.' },
};

/** встроенный браузер приложения: кто и как он узнаётся по UA (первое совпадение) */
export type InAppKind = 'telegram' | 'vk' | 'instagram' | 'facebook' | 'sber' | 'webview';
export const IN_APP_RULES: [InAppKind, string][] = [
  ['telegram', 'Telegram'],
  ['vk', 'VKClient|com\\.vkontakte|VKAndroidApp|vk\\.com/app'],
  ['instagram', 'Instagram'],
  ['facebook', 'FBAN|FBAV|FB_IAB|FBIOS'],
  // приложение СберБанк Онлайн / СберKids (гипотеза по UA — сверить на устройстве)
  ['sber', 'SberbankOnline|SBOL|SberKids|Sberbank'],
  // Android WebView (любое приложение): «; wv)» в UA
  ['webview', '; wv\\)'],
];

/** UA (и признаки окна) → встроенный браузер или null */
export function detectInApp(ua: string, win?: { TelegramWebviewProxy?: unknown; TelegramWebview?: unknown } | null): InAppKind | null {
  if (win && (win.TelegramWebviewProxy || win.TelegramWebview)) return 'telegram';
  for (const [k, re] of IN_APP_RULES) if (new RegExp(re, 'i').test(ua)) return k;
  return null;
}

/** что показать при ошибке камеры: во встроенном браузере (кроме «запретили» — там помогает разрешение) — «Открой в браузере» */
export function cameraErrorText(e: unknown, inApp: InAppKind | null = currentInApp()): CameraText & { kind: CameraErrorKind; inApp: boolean } {
  const kind = cameraErrorKind(e);
  const useInApp = !!inApp && kind !== 'busy' && kind !== 'notfound';
  return { ...(useInApp ? CAMERA_TEXTS.inapp : CAMERA_TEXTS[kind]), kind, inApp: useInApp };
}

export function currentInApp(): InAppKind | null {
  if (typeof navigator === 'undefined') return null;
  return detectInApp(navigator.userAgent, typeof window !== 'undefined' ? (window as never) : null);
}

/** Android: ссылка, открывающая эту страницу в Chrome (intent://); iOS такой нет — только «Скопировать ссылку» */
export function chromeIntentUrl(href: string): string | null {
  try {
    const u = new URL(href);
    if (u.protocol !== 'https:') return null;
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`;
  } catch {
    return null;
  }
}

/** скопировать ссылку (clipboard API или старый execCommand) */
export async function copyLink(href: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(href);
      return true;
    }
  } catch {
    /* старый путь */
  }
  try {
    const t = document.createElement('textarea');
    t.value = href;
    t.setAttribute('readonly', '');
    Object.assign(t.style, { position: 'fixed', opacity: '0' });
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Пауза между попытками переоткрыть камеру (AR-08): 1 → 2 → 4 → 8 с; после `failsToAsk` неудач подряд — просим
 * ребёнка нажать (getUserMedia из жеста), сами больше не дёргаем. Удачное открытие — сброс.
 */
export class CameraBackoff {
  fails = 0;
  nextAt = 0;
  constructor(
    readonly steps = [1000, 2000, 4000, 8000],
    readonly failsToAsk = 3,
  ) {}
  /** можно пробовать сейчас (первая попытка — сразу) */
  due(now: number) {
    return !this.gaveUp && now >= this.nextAt;
  }
  get gaveUp() {
    return this.fails >= this.failsToAsk;
  }
  fail(now: number) {
    this.fails++;
    this.nextAt = now + this.steps[Math.min(this.steps.length - 1, this.fails - 1)];
    return this.gaveUp;
  }
  ok() {
    this.fails = 0;
    this.nextAt = 0;
  }
}

/** ошибка «камера не прислала метаданные вовремя» */
export function cameraTimeoutError(ms: number) {
  return Object.assign(new Error(`camera-timeout ${ms} мс`), { name: 'CameraTimeout' });
}

/**
 * Дождаться метаданных видео (AR-06): loadedmetadata, или readyState ≥ 1 (событие могло пройти раньше подписки), но
 * не дольше ms — иначе ошибка camera-timeout (экран «Камера не просыпается», а не вечное «Включаю камеру…»).
 */
export function waitMetadata(video: HTMLVideoElement, attach: () => void, ms: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      video.removeEventListener('loadedmetadata', onMeta);
      if (err) reject(err);
      else resolve();
    };
    const onMeta = () => finish();
    video.addEventListener('loadedmetadata', onMeta);
    const timer = setTimeout(() => finish(cameraTimeoutError(ms)), ms);
    const poll = setInterval(() => video.readyState >= 1 && finish(), 250);
    try {
      attach();
    } catch (e) {
      finish(e as Error);
      return;
    }
    if (video.readyState >= 1) finish();
  });
}

/**
 * Сторож воркера трекера (AR-03): кадр ушёл, а ответа нет дольше stuckMs (воркер упал по памяти, повис) — пора
 * пересоздать. Перезапусков подряд без единого ответа — не больше maxRestarts (дальше — «сломан», зовём на помощь).
 */
export class WorkerWatch {
  restarts = 0;
  constructor(
    readonly stuckMs = 1500,
    readonly maxRestarts = 3,
    /** до первого ответа воркера: модуль воркера ещё может качаться по медленной сети */
    readonly firstMs = 15000,
  ) {}
  stuck(busy: boolean, sentAt: number, now: number, answered = true) {
    return busy && now - sentAt > (answered ? this.stuckMs : this.firstMs);
  }
  /** можно ли ещё перезапускать */
  restart() {
    this.restarts++;
    return this.restarts <= this.maxRestarts;
  }
  /** воркер ответил — он жив */
  alive() {
    this.restarts = 0;
  }
  get broken() {
    return this.restarts > this.maxRestarts;
  }
}

/**
 * Темно до посадки (AR-10): яркость кадра (luma воркера 0..255) ниже darkOn дольше onMs — «Темновато»; снимаем,
 * когда выше darkOff дольше offMs (гистерезис: подсказка не мигает на границе).
 */
export class DarkHint {
  dark = false;
  private since = -1;
  constructor(
    readonly darkOn = 40,
    readonly darkOff = 55,
    readonly onMs = 2000,
    readonly offMs = 1000,
  ) {}
  sample(luma: number | null, now: number): boolean {
    if (luma === null || !Number.isFinite(luma)) return this.dark;
    const toward = this.dark ? luma > this.darkOff : luma < this.darkOn;
    if (!toward) {
      this.since = -1;
      return this.dark;
    }
    if (this.since < 0) this.since = now;
    if (now - this.since >= (this.dark ? this.offMs : this.onMs)) {
      this.dark = !this.dark;
      this.since = -1;
    }
    return this.dark;
  }
  reset() {
    this.dark = false;
    this.since = -1;
  }
}

/**
 * Чтение кадра в воркере (AR-19): один ответ «no-frame» (поворот экрана, пропорции разошлись) не понижает путь навсегда —
 * только `need` подряд; после смены размера видео — снова лучший путь.
 */
export class GrabDowngrade {
  private run = 0;
  constructor(readonly need = 3) {}
  /** ответ no-frame: true — пора понижать */
  noFrame() {
    this.run++;
    if (this.run < this.need) return false;
    this.run = 0;
    return true;
  }
  ok() {
    this.run = 0;
  }
}

/**
 * Экран «камера не включилась» с текстом по виду ошибки (AR-11): `error` — UI.error (полноэкранная ошибка с кнопкой
 * «Попробовать снова»); во встроенном браузере — ещё «Скопировать ссылку» и (Android) «Открыть в Chrome».
 */
export function showCameraError(root: HTMLElement, e: unknown, error: (title: string, text: string) => void, inApp: InAppKind | null = currentInApp()) {
  const t = cameraErrorText(e, inApp);
  error(t.title, t.body);
  if (!t.inApp) return t;
  const box = root.querySelector('.screen.err .screen-actions');
  if (!box) return t;
  const href = typeof location !== 'undefined' ? location.href : '';
  const copy = document.createElement('button');
  copy.className = 'btn btn-block';
  copy.dataset.a = 'copy-link';
  copy.textContent = 'Скопировать ссылку';
  copy.addEventListener('click', (ev) => {
    ev.stopPropagation();
    void copyLink(href).then((ok) => (copy.textContent = ok ? 'Ссылка скопирована — вставь её в Safari или Chrome' : href));
  });
  box.prepend(copy);
  const intent = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent) ? chromeIntentUrl(href) : null;
  if (intent) {
    const a = document.createElement('a');
    a.className = 'btn btn-primary btn-block';
    a.href = intent;
    a.textContent = 'Открыть в Chrome';
    box.prepend(a);
  }
  return t;
}
