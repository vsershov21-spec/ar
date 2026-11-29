/**
 * Экран «кот не проснулся» без зависимостей от UI (ARCH-03/06/07): работает и до `new UI` (MVP: контент или озвучка не
 * пришли), и когда UI уже есть. Поверх всего, в т. ч. заставки быстрого входа. Тексты — детские, без вины: что
 * случилось простыми словами и одна кнопка. Кнопка перезагружает страницу (память кота — на сервере и в localStorage).
 * Статичный лоадер «Кот просыпается…» из index.html (#boot-loader) снимается здесь же.
 */
import { track } from '../analytics';

export type FatalKind = 'webgl' | 'init' | 'gl_lost' | 'frame';

export const FATAL_TEXT: Record<FatalKind, { title: string; text: string; action: string }> = {
  webgl: {
    title: 'Этот телефон пока не умеет показывать кота',
    text: 'Открой ссылку в Chrome или Safari. Если не получится — попроси взрослого открыть её на другом телефоне.',
    action: 'Попробовать ещё раз',
  },
  init: {
    title: 'Кот не проснулся',
    text: 'Не получилось загрузить игру. Проверь интернет и попробуй ещё раз.',
    action: 'Попробовать ещё',
  },
  gl_lost: {
    title: 'Кот уснул',
    text: 'Картинка потерялась — так бывает, когда телефон устал. Нажми, и кот проснётся.',
    action: 'Разбудить',
  },
  frame: {
    title: 'Кот задумался',
    text: 'Что-то пошло не так. Нажми, и кот вернётся.',
    action: 'Разбудить кота',
  },
};

const ICO =
  '<svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 20c0-4 3-6 7-6s7 2 7 6"/><path d="M7 9l-1-5 4 3h4l4-3-1 5"/><path d="M9.5 11.5h.01M14.5 11.5h.01"/></svg>';

/** статичный лоадер index.html — убрать (UI на экране или экран сбоя) */
export function hideBootLoader(doc: Document = document) {
  doc.getElementById('boot-loader')?.remove();
}

let shown: FatalKind | null = null;
/** какой экран сбоя сейчас показан (тесты, сторож) */
export function fatalShown(): FatalKind | null {
  return shown;
}

/**
 * Полноэкранный экран сбоя. reload — действие кнопки (по умолчанию перезагрузка); повторный вызов — не дублирует экран
 * (кроме более «сильного»: webgl важнее прочих — объяснение, почему не работает).
 */
export function showFatal(kind: FatalKind, o: { doc?: Document; reload?: () => void } = {}) {
  const doc = o.doc ?? document;
  hideBootLoader(doc);
  if (shown && !(kind === 'webgl' && shown !== 'webgl')) return;
  doc.querySelector('.boot-fatal')?.remove();
  shown = kind;
  const t = FATAL_TEXT[kind];
  const el = doc.createElement('div');
  el.className = 'screen err boot-fatal';
  el.setAttribute('role', 'alertdialog');
  el.setAttribute('aria-modal', 'true');
  // своё позиционирование: экран может появиться до стилей приложения и поверх заставки быстрого входа
  el.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;' +
    'background:linear-gradient(170deg,#0b3a3f 0%,#08292d 55%,#052a30 100%);color:#fff;font-family:system-ui,-apple-system,sans-serif;text-align:center';
  el.innerHTML =
    `<div class="screen-body" style="display:flex;flex-direction:column;align-items:center;gap:16px;max-width:400px">` +
    `<div class="err-ico" style="width:88px;height:88px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.12)">${ICO}</div>` +
    `<div class="screen-text"><h1 style="margin:0 0 8px;font-size:26px;line-height:1.15"></h1><p style="margin:0;opacity:.85;font-size:17px;line-height:1.45"></p></div>` +
    `<button type="button" class="btn btn-primary btn-block" data-a="fatal-reload" style="min-height:56px;width:100%;border:0;border-radius:999px;background:#21a038;color:#fff;font-size:18px;font-weight:700"></button></div>`;
  el.querySelector('h1')!.textContent = t.title;
  el.querySelector('p')!.textContent = t.text;
  const b = el.querySelector('button')!;
  b.textContent = t.action;
  b.addEventListener('click', () => {
    track('boot_retry', { ms: typeof performance !== 'undefined' ? performance.now() : 0 });
    (o.reload ?? (() => location.reload()))();
  });
  doc.body.appendChild(el);
  try {
    b.focus();
  } catch {
    /* ignore */
  }
}

/** для тестов */
export function resetFatal(doc: Document = document) {
  shown = null;
  doc.querySelector('.boot-fatal')?.remove();
}
