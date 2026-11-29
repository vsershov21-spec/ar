// Камера (ревью 30.11, AR-06/08/10/11/19/03): вид ошибки getUserMedia → текст, встроенные браузеры, пауза
// переоткрытия, таймаут метаданных, сторож воркера, подсказка «темно», понижение чтения кадра; заставка пилота.
import { describe, expect, it, vi } from 'vitest';
import {
  CAMERA_TEXTS,
  CameraBackoff,
  DarkHint,
  GrabDowngrade,
  WorkerWatch,
  cameraErrorKind,
  cameraErrorText,
  chromeIntentUrl,
  detectInApp,
  waitMetadata,
} from '../src/tracker/camera';
import { QUICK_SCRIPT, quickSplash } from '../src/quick/splash';
import { PRIVACY_POLICY_URL } from '../src/config/consent';

const JSDOM_MOD = 'jsdom';
const { JSDOM } = (await import(/* @vite-ignore */ JSDOM_MOD)) as { JSDOM: new (html: string, o: object) => { window: any } };

const err = (name: string, message = 'x') => Object.assign(new Error(message), { name });

describe('AR-11: вид ошибки камеры → текст', () => {
  it('имя DOMException → вид', () => {
    expect(cameraErrorKind(err('NotAllowedError'))).toBe('denied');
    expect(cameraErrorKind(err('PermissionDeniedError'))).toBe('denied');
    expect(cameraErrorKind(err('NotReadableError'))).toBe('busy');
    expect(cameraErrorKind(err('TrackStartError'))).toBe('busy');
    expect(cameraErrorKind(err('NotFoundError'))).toBe('notfound');
    expect(cameraErrorKind(err('OverconstrainedError'))).toBe('overconstrained');
    expect(cameraErrorKind(err('SecurityError'))).toBe('insecure');
    expect(cameraErrorKind(new Error('no-getusermedia'))).toBe('unsupported');
    expect(cameraErrorKind(err('CameraTimeout', 'camera-timeout 8000 мс'))).toBe('timeout');
    expect(cameraErrorKind({ name: 'Weird' })).toBe('unknown');
    expect(cameraErrorKind(err('NotAllowedError'), false)).toBe('insecure'); // http:// — камера закрыта всегда
  });
  it('тексты разные и понятные: занята — «закрой другое приложение», нет — «на телефоне с камерой»', () => {
    expect(cameraErrorText(err('NotReadableError'), null).body).toMatch(/другое приложение/);
    expect(cameraErrorText(err('NotFoundError'), null).title).toMatch(/Камеры не нашлось/);
    expect(cameraErrorText(err('NotAllowedError'), null).title).toBe(CAMERA_TEXTS.denied.title);
    const all = new Set(Object.values(CAMERA_TEXTS).map((t) => t.body));
    expect(all.size).toBe(Object.keys(CAMERA_TEXTS).length);
  });
  it('встроенный браузер: отказ → «Открой в браузере»; «камера занята» — как есть (браузер тут ни при чём)', () => {
    const t = cameraErrorText(err('NotAllowedError'), 'telegram');
    expect(t.inApp).toBe(true);
    expect(t.title).toBe('Открой в браузере');
    expect(cameraErrorText(err('NotReadableError'), 'vk').inApp).toBe(false);
    expect(cameraErrorText(new Error('no-getusermedia'), 'webview').title).toBe('Открой в браузере');
  });
});

describe('AR-11: встроенные браузеры по UA', () => {
  const UA = {
    tgAndroid: 'Mozilla/5.0 (Linux; Android 13; RMX3710 Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0 Mobile Safari/537.36 Telegram-Android/10.3.2 (Realme RMX3710; Android 13; SDK 33; AVERAGE)',
    vk: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 VKClient/1.0',
    insta: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 307.0.0.34.111',
    fb: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]',
    wv: 'Mozilla/5.0 (Linux; Android 12; SM-A525F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0 Mobile Safari/537.36',
    chrome: 'Mozilla/5.0 (Linux; Android 13; RMX3710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
  };
  it('узнаёт Telegram, VK, Instagram, Facebook, Android WebView; Chrome и Safari — нет', () => {
    expect(detectInApp(UA.tgAndroid)).toBe('telegram');
    expect(detectInApp(UA.safari, { TelegramWebviewProxy: {} })).toBe('telegram');
    expect(detectInApp(UA.vk)).toBe('vk');
    expect(detectInApp(UA.insta)).toBe('instagram');
    expect(detectInApp(UA.fb)).toBe('facebook');
    expect(detectInApp(UA.wv)).toBe('webview');
    expect(detectInApp(UA.chrome)).toBeNull();
    expect(detectInApp(UA.safari)).toBeNull();
  });
  it('Android: ссылка «Открыть в Chrome» (intent) с запасным адресом', () => {
    const u = chromeIntentUrl('https://ar.vershov.com/mvp/?src=tg');
    expect(u).toMatch(/^intent:\/\/ar\.vershov\.com\/mvp\/\?src=tg#Intent;scheme=https;package=com\.android\.chrome;/);
    expect(chromeIntentUrl('http://x.ru/')).toBeNull();
  });
});

describe('AR-08: пауза переоткрытия камеры', () => {
  it('сразу → 1 → 2 → 4 с, после 3 неудач — ждём нажатия; удача — сброс', () => {
    const b = new CameraBackoff();
    expect(b.due(0)).toBe(true);
    expect(b.fail(0)).toBe(false);
    expect(b.due(999)).toBe(false);
    expect(b.due(1000)).toBe(true);
    expect(b.fail(1000)).toBe(false);
    expect(b.due(2999)).toBe(false);
    expect(b.due(3000)).toBe(true);
    expect(b.fail(3000)).toBe(true); // третья неудача — просим ребёнка нажать
    expect(b.due(1e9)).toBe(false);
    b.ok();
    expect(b.due(0)).toBe(true);
  });
});

describe('AR-06: метаданные камеры с таймаутом', () => {
  it('loadedmetadata не пришёл — отказ camera-timeout', async () => {
    vi.useFakeTimers();
    const v = { readyState: 0, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as HTMLVideoElement;
    const p = waitMetadata(v, () => undefined, 8000);
    const r = expect(p).rejects.toMatchObject({ name: 'CameraTimeout' });
    vi.advanceTimersByTime(8001);
    await r;
    vi.useRealTimers();
  });
  it('событие пропущено, но readyState ≥ 1 — готово без ожидания', async () => {
    const v = { readyState: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as HTMLVideoElement;
    await expect(waitMetadata(v, () => undefined, 8000)).resolves.toBeUndefined();
  });
});

describe('AR-03: сторож воркера', () => {
  it('молчит дольше 1,5 с после ответов (до первого ответа — 15 с) → перезапуск; не больше 3 подряд', () => {
    const w = new WorkerWatch();
    expect(w.stuck(true, 0, 1400)).toBe(false);
    expect(w.stuck(true, 0, 1600)).toBe(true);
    expect(w.stuck(false, 0, 1e6)).toBe(false);
    expect(w.stuck(true, 0, 5000, false)).toBe(false); // модуль воркера ещё качается
    expect(w.stuck(true, 0, 15_001, false)).toBe(true);
    expect([w.restart(), w.restart(), w.restart(), w.restart()]).toEqual([true, true, true, false]);
    expect(w.broken).toBe(true);
    w.alive();
    expect(w.restart()).toBe(true);
  });
});

describe('AR-10: «темно» до посадки', () => {
  it('темно дольше 2 с — да; светло дольше 1 с — нет; на границе не мигает', () => {
    const d = new DarkHint();
    expect(d.sample(25, 0)).toBe(false);
    expect(d.sample(25, 1900)).toBe(false);
    expect(d.sample(25, 2000)).toBe(true);
    expect(d.sample(50, 2500)).toBe(true); // 50 — между порогами: держим
    expect(d.sample(60, 3000)).toBe(true);
    expect(d.sample(60, 4000)).toBe(false);
    expect(d.sample(38, 4100)).toBe(false);
    expect(d.sample(45, 4200)).toBe(false); // прерывание — счёт заново
    expect(d.sample(38, 4300)).toBe(false);
    expect(d.sample(38, 6300)).toBe(true);
    expect(d.sample(null, 9000)).toBe(true); // нет данных — как было
  });
});

describe('AR-19: чтение кадра понижается только после 3 отказов подряд', () => {
  it('один no-frame — путь прежний; три подряд — понижение; удачный ответ — счёт заново', () => {
    const g = new GrabDowngrade();
    expect(g.noFrame()).toBe(false);
    g.ok();
    expect(g.noFrame()).toBe(false);
    expect(g.noFrame()).toBe(false);
    expect(g.noFrame()).toBe(true);
  });
});

describe('AR-11: заставка пилота — текст по ошибке и встроенный браузер', () => {
  function mount(ua: string, name: string) {
    const dom = new JSDOM(`<!doctype html><body>${quickSplash({ consent: 'notice', policyUrl: PRIVACY_POLICY_URL })}</body>`, { runScripts: 'outside-only', url: 'https://ar.vershov.com/mvp/' });
    const w = dom.window;
    Object.defineProperty(w.navigator, 'userAgent', { value: ua, configurable: true });
    Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => Promise.reject(Object.assign(new Error('x'), { name })) } });
    w.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
    w.eval(QUICK_SCRIPT);
    const q = (s: string) => w.document.querySelector(s) as HTMLElement;
    return { w, q, Q: w.__quick };
  }
  const chrome = 'Mozilla/5.0 (Linux; Android 13; RMX3710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  it('камера занята (NotReadableError) — «Камера занята», без инструкций про разрешение', async () => {
    const { q, Q } = mount(chrome, 'NotReadableError');
    q('.q-cta').click();
    await Q.cam;
    await new Promise((r) => setTimeout(r, 5));
    expect(q('.q-denied h2').textContent).toBe(CAMERA_TEXTS.busy.title);
    expect(q('.q-hows').classList.contains('hidden')).toBe(true);
    expect(q('.q-copy').classList.contains('hidden')).toBe(true);
  });
  it('Telegram (Android WebView): отказ → «Открой в браузере» и «Скопировать ссылку»', async () => {
    const { q, Q } = mount('Mozilla/5.0 (Linux; Android 13; RMX3710; wv) AppleWebKit/537.36 Chrome/119.0 Mobile Safari/537.36 Telegram-Android/10.3.2', 'NotAllowedError');
    q('.q-cta').click();
    await Q.cam;
    await new Promise((r) => setTimeout(r, 5));
    expect(q('.q-denied h2').textContent).toBe('Открой в браузере');
    expect(q('.q-copy').classList.contains('hidden')).toBe(false);
    expect(Q.camKind).toBe('inapp');
  });
  it('обычный отказ в Chrome — прежний экран с инструкциями', async () => {
    const { q, Q } = mount(chrome, 'NotAllowedError');
    q('.q-cta').click();
    await Q.cam;
    await new Promise((r) => setTimeout(r, 5));
    expect(q('.q-denied h2').textContent).toBe(CAMERA_TEXTS.denied.title);
    expect(q('.q-hows').classList.contains('hidden')).toBe(false);
  });
});
