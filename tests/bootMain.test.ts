// @vitest-environment jsdom
/**
 * Старт приложения (src/main.ts, ARCH-03/07, ARCH-05): конструктор App бросает (WebGL не создался) — экран «Этот
 * телефон пока не умеет показывать кота», а не пустая страница или вечное «Будим…»; init упал (MVP без заставки) —
 * детский экран «Кот не проснулся» с повтором вместо сырого тоста с текстом ошибки. Событие boot_fail уходит.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sent: { name: string; props: Record<string, unknown> }[] = [];
const mode = { ctor: 'ok' as 'ok' | 'webgl', init: 'ok' as 'ok' | 'fail' };

vi.mock('../src/analytics', () => ({
  bootAnalytics: () => undefined,
  track: (name: string, props: Record<string, unknown> = {}) => void sent.push({ name, props }),
}));
vi.mock('../src/progress', () => ({ bootProgress: () => undefined, trackSession: () => undefined }));
vi.mock('../src/debug/catApi', () => ({ installCatApi: () => undefined }));
vi.mock('../src/app', () => ({
  readParams: () => ({ debug: false, tracker: 'card', character: 'glb', asr: null, mic: 'auto' }),
  App: class {
    desktopView = false;
    director = { state: { phase: 'start' }, persona: { id: 'kind' } };
    constructor() {
      if (mode.ctor === 'webgl') throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
    }
    init() {
      return mode.init === 'fail' ? Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0')) : Promise.resolve();
    }
  },
}));

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('main: старт не удался', () => {
  beforeEach(() => {
    vi.resetModules();
    sent.length = 0;
    document.body.innerHTML = '<div id="app"></div><div id="boot-loader">Кот просыпается…</div>';
  });

  it('WebGL не создался — понятный экран, лоадер снят, boot_fail{why: webgl}', async () => {
    mode.ctor = 'webgl';
    await import('../src/main');
    await settle();
    const el = document.querySelector('.boot-fatal');
    expect(el?.textContent).toContain('Этот телефон пока не умеет показывать кота');
    expect(document.getElementById('boot-loader')).toBeNull();
    expect(sent.find((e) => e.name === 'boot_fail')?.props.why).toBe('webgl');
    expect(sent.find((e) => e.name === 'app_error')?.props).toMatchObject({ k: 'boot', w: 'webgl' });
    expect(JSON.stringify(sent)).not.toContain('Error creating');
  });

  it('init упал (MVP) — «Кот не проснулся» с кнопкой, без сырого текста ошибки', async () => {
    mode.ctor = 'ok';
    mode.init = 'fail';
    await import('../src/main');
    await settle();
    const el = document.querySelector('.boot-fatal');
    expect(el?.textContent).toContain('Кот не проснулся');
    expect(el?.querySelector('button')?.textContent).toBe('Попробовать ещё');
    expect(document.body.textContent).not.toContain('Unexpected token');
    expect(document.querySelector('.toast')).toBeNull();
    expect(sent.find((e) => e.name === 'boot_fail')?.props.why).toBe('init');
  });

  it('init успел — экрана сбоя нет', async () => {
    mode.ctor = 'ok';
    mode.init = 'ok';
    await import('../src/main');
    await settle();
    expect(document.querySelector('.boot-fatal')).toBeNull();
    expect(sent.some((e) => e.name === 'boot_fail')).toBe(false);
  });
});
