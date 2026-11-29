/**
 * Маленький FPS-метр (docs/PERF.md): кадры в секунду, уровень качества, pixelRatio, режим энергобюджета.
 * Виден только со страницы /test (from=test) — в любой редакции — и в lab с ?hud. Детям не показывается.
 * Не ловит касания (pointer-events: none), обновляется 2 раза в секунду (одна строка текста — копейки).
 *
 *   «27 к/с · low авто · pr 1.00 · 30 normal»
 *     27 к/с  — кадров работы приложения в секунду (логика + рендер; энергобюджет сам держит 30/20/12 в покое)
 *     low авто — уровень качества и кто его выбрал (авто — регулятор, ?q — зафиксирован)
 *     pr      — pixelRatio 3D-слоя
 *     30 normal — потолок энергобюджета и его режим (boost 60 / normal 30 / calm 20 / doze 12)
 */
import { fromTestPage, IS_LAB } from '../config/edition';

export interface FpsSource {
  readonly fps: number;
  readonly quality: { readonly name: string; readonly fixed: boolean };
  readonly renderer: { getPixelRatio(): number };
  readonly energy: { readonly out: { mode: string; renderFps: number } };
}

export function fpsMeterWanted(search: string, referrer = '', lab = IS_LAB): boolean {
  if (fromTestPage(search, referrer)) return true;
  return lab && new URLSearchParams(search).has('hud');
}

export function fpsLine(s: FpsSource): string {
  const e = s.energy.out;
  return `${Math.round(s.fps)} к/с · ${s.quality.name} ${s.quality.fixed ? '?q' : 'авто'} · pr ${s.renderer.getPixelRatio().toFixed(2)} · ${e.renderFps || '∞'} ${e.mode}`;
}

export function mountFpsMeter(src: FpsSource, parent: HTMLElement = document.body): () => void {
  const el = document.createElement('div');
  el.className = 'fps-meter';
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: '50%',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 2px)',
    transform: 'translateX(-50%)',
    zIndex: '9999',
    pointerEvents: 'none',
    font: '600 10px/1.2 ui-monospace, Menlo, monospace',
    color: '#fff',
    background: 'rgba(0,0,0,.45)',
    padding: '1px 6px',
    borderRadius: '6px',
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>);
  parent.appendChild(el);
  const t = setInterval(() => {
    el.textContent = fpsLine(src);
  }, 500);
  return () => {
    clearInterval(t);
    el.remove();
  };
}
