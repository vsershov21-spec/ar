/**
 * Онборды в сервисы (feature 'onb.services', docs/scenario/ONBOARDS.md): ребёнок жмёт значок сервиса с «?» в левой
 * колонке меню («Сюрпризы», ui/tomLayout.ts) — кот проводит маленький онборд, панель снизу, кот сдвинут над ней.
 *
 *   Самокат:  ВИТРИНА (продакт 29.11: показать, что есть, — без корзины, «отправить маме» и оплаты). «Ой! Это Самокат,
 *             у них столько вкусняшек!» → «Смотри, сколько тут всего вкусного!» — по одному предмету летят от кота в
 *             плитки витрины (снеки, фрукты, йогурты, соки, мороженое) → самокат в плитку «Привезут быстро» → мягкий
 *             выход «Классно!» / «Ещё посмотрю»; «Открыть Самокат» — только с настоящей ссылкой (SAMOKAT_DEEPLINK,
 *             пока плейсхолдер — кнопки нет).
 *   СберKids: «А это СберKids. Тут живут твои деньги и копилка!» → карточка «Копилка на мечту», в неё летят монетки,
 *             прогресс растёт → экскурс 3 шага (копилка, задания, карта) → «Войти в СберKids» (ui/kidsOffer.ts goKids,
 *             существующий переход config/sberkids.ts с меткой точки ?src).
 *
 * Реплики — голосом кота (director.serviceLine), нет записи — пузырём текстом (config/onboards.ts ONB_EVENTS, ONB_LINES).
 * Аналитика: onb_step { svc, step, n?, kind?, at? } на каждый шаг; без имени ребёнка и текстов (152-ФЗ, docs/ANALYTICS.md).
 * Пока онборд идёт — сцена снаружи режиссёра (app.ts wireOrchestrator: кнопка другого действия закрывает онборд),
 * колонки меню спрятаны (uiContext busy 'onb'), чипы и карточка СберKids — тоже (класс onb-on на корне UI).
 */
import './onboard.css';
import { track } from '../analytics';
import { KIDS_TOUR, KIDS_TOUR_FUN, ONB_EVENTS, ONB_LINES, ONB_MS, PIGGY, SAMOKAT_DEEPLINK, SAMOKAT_FAST, SAMOKAT_SHOW, SAMOKAT_TAP, isPlaceholderUrl, withMark, type SvcId } from '../config/onboards';
import type { PersonaId } from '../persona/types';
import { goKids, openTab } from './kidsOffer';

export interface OnbHost {
  root: HTMLElement;
  persona(): { id: PersonaId; name: string };
  /**
   * реплика кота: event — событие content (голос ElevenLabs, у каждого кота свой текст; нет записи — пузырь текстом кота),
   * text — запасной текст пузыря, ms — сколько его держать; cut — ребёнок нажал кнопку: прежняя реплика онборда
   * обрывается (иначе новая ждёт, пока та договорит)
   */
  say(text: string, ms?: number, event?: string, cut?: boolean): void;
  /** онборд закрыт не своей кнопкой — недоговорённые реплики онборда снять */
  hush?(): void;
  /** клип кота (point_button, celebrate…) */
  clip(name: string): void;
  sound(id: string): void;
  /** экранная точка кота, откуда вылетают продукты и монетки (лапы/грудь), px */
  catPoint(): { x: number; y: number } | null;
  /** ребёнок что-то сделал / онборд идёт — лестница тишины не копится */
  activity(): void;
  /** область над панелью (кот сдвигается туда, как над листом каталога); null — вернуть */
  shift(free: { top: number; bottom: number; left: number; right: number } | null): void;
  /** не открылось окно — лист со ссылкой СберKids (ui.showKids) */
  showSheet(url: string): void;
  /** эмоция лица кота (content/face.json пресет: happy, excited, surprised, proud…) на ms */
  emote?(face: string, ms?: number): void;
  /** искры слоя эффектов в экранной точке (частиц — сколько разрешит бюджет уровня качества, src/core/perf.ts) */
  burst?(x: number, y: number, n: number): void;
  /** слабый телефон (уровень качества mid/low/min — класс perf-noblur): анимаций и искр меньше */
  lite?(): boolean;
  /** метка точки из QR (?src, src/analytics readSrc) */
  src(): string | null;
  log?(s: string): void;
}

/** иконки витрины Самоката (24×24): снеки, фрукты, йогурты, соки, мороженое, «привезут быстро» */
export const SHOW_SVG: Record<string, string> = {
  snacks: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#d9a05b"/><circle cx="9" cy="9.5" r="1.3" fill="#5a3315"/><circle cx="14.6" cy="10.4" r="1.1" fill="#5a3315"/><circle cx="11" cy="14.6" r="1.2" fill="#5a3315"/><circle cx="15.2" cy="15" r=".9" fill="#5a3315"/></svg>',
  fruit: '<svg viewBox="0 0 24 24"><path d="M12 7.5c-1.6-1.2-5.5-1.4-6.5 2.4-.9 3.6 1.4 9.4 4.2 9.6 1 .1 1.5-.5 2.3-.5s1.3.6 2.3.5c2.8-.2 5.1-6 4.2-9.6-1-3.8-4.9-3.6-6.5-2.4z" fill="#ff4d4d"/><path d="M12 7.5c.1-1.8.8-3.2 2.2-4" stroke="#6b3b12" stroke-width="1.6" fill="none" stroke-linecap="round"/><path d="M13 5.6c1.6-1.4 3.4-1.2 4.2-.6-.9 1.4-2.6 1.9-4.2.6z" fill="#3fbf4a"/></svg>',
  yogurt: '<svg viewBox="0 0 24 24"><path d="M6.5 8h11l-1.3 11.2a1.6 1.6 0 0 1-1.6 1.3H9.4a1.6 1.6 0 0 1-1.6-1.3z" fill="#fff"/><path d="M6.5 8h11l-.5 4.2H7z" fill="#ff7fb3"/><rect x="5.5" y="5.5" width="13" height="3" rx="1.2" fill="#c9d6e3"/><circle cx="12" cy="15.8" r="1.8" fill="#ffb8d5"/></svg>',
  juice: '<svg viewBox="0 0 24 24"><path d="M7.5 8.5 10 5.5h4l2.5 3V20a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1z" fill="#ffa53a"/><path d="M7.5 11h9v6.5h-9z" fill="#fff4dc"/><circle cx="12" cy="14.2" r="2" fill="#ff7a1a"/><path d="M13.5 5.5 15 2.5" stroke="#4aa3ff" stroke-width="1.6" stroke-linecap="round"/></svg>',
  icecream: '<svg viewBox="0 0 24 24"><path d="M8.2 11.5h7.6L12.6 21a.6.6 0 0 1-1.2 0z" fill="#e8a65a"/><path d="M9.4 13.4l4.6 3M14.6 13.4l-4.4 3.4" stroke="#c07a2c" stroke-width=".9"/><circle cx="9.6" cy="9.6" r="3.2" fill="#ff9fc2"/><circle cx="14.4" cy="9.6" r="3.2" fill="#fff3c4"/><circle cx="12" cy="6.4" r="3.3" fill="#9be2c4"/><circle cx="12.6" cy="4.8" r=".9" fill="#ff4d4d"/></svg>',
  fast: '<svg viewBox="0 0 24 24"><path d="M5 16.5h7.6l3-8.5H18" fill="none" stroke="#ff335f" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="17" r="2.2" fill="#14201a"/><circle cx="17.5" cy="17" r="2.2" fill="#14201a"/><path d="M1.5 10h4M2.5 13h3" stroke="#ffb3c4" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
/** монеток копилки в полёте одновременно не больше (спам тапами, MECH-12) */
export const PIG_COINS_MAX = 2;
const COIN_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#ffc83a"/><circle cx="12" cy="12" r="6.6" fill="#ffd966" stroke="#e0a400" stroke-width="1.2"/><path d="M10 9h3a1.8 1.8 0 0 1 0 3.6h-3V9zm0 3.6v3M9 14.2h3.6" stroke="#b07a00" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>';
const TOUR_SVG: Record<string, string> = {
  piggy: '<svg viewBox="0 0 48 48"><ellipse cx="24" cy="27" rx="15" ry="11.5" fill="#ff9fc2"/><circle cx="35.5" cy="26" r="4.6" fill="#ffb6d0"/><circle cx="34.5" cy="25.6" r=".9" fill="#7a2e4a"/><circle cx="36.8" cy="25.6" r=".9" fill="#7a2e4a"/><circle cx="29" cy="21" r="1.4" fill="#4a1d2e"/><path d="M14 17.5l2.5-5 3.5 4.5" fill="#ff9fc2"/><rect x="20" y="15" width="8" height="2.2" rx="1.1" fill="#7a2e4a"/><path d="M15 37v3.5M31 37v3.5" stroke="#ff8ab3" stroke-width="3.2" stroke-linecap="round"/></svg>',
  tasks: '<svg viewBox="0 0 48 48"><rect x="10" y="7" width="28" height="34" rx="5" fill="#fff" stroke="#21a038" stroke-width="2.4"/><path d="M16 17l3 3 5-6M16 28l3 3 5-6" stroke="#21a038" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M27 18h6M27 29h6" stroke="#9bd5a8" stroke-width="2.6" stroke-linecap="round"/><path d="M33 4l1.6 3.4 3.6.4-2.7 2.5.8 3.6L33 12l-3.3 1.9.8-3.6-2.7-2.5 3.6-.4z" fill="#ffc83a"/></svg>',
  card: '<svg viewBox="0 0 48 48"><rect x="5" y="12" width="38" height="24" rx="4.5" fill="#21a038"/><rect x="5" y="12" width="38" height="24" rx="4.5" fill="url(#g)" opacity=".5"/><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#2bd36a"/><stop offset="1" stop-color="#0b5c63"/></linearGradient></defs><rect x="10" y="20" width="8" height="6" rx="1.5" fill="#f7e6a6"/><path d="M10 31h12" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".8"/><circle cx="36" cy="18.5" r="2.8" fill="none" stroke="#fff" stroke-width="1.8"/></svg>',
};
const KIDS_LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#21a038"/><path d="M7 12.5l3.2 3.2L17.5 8.4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SAMOKAT_LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#ff335f"/><path d="M7 16.5h6.2l2.4-8h2" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.5" cy="16.5" r="1.6" fill="#fff"/><circle cx="16" cy="16.5" r="1.6" fill="#fff"/></svg>';

/** реакции кота на плитки витрины (клип тела content/animations.json, эмоция лица content/face.json); пусто — только лицо */
const SHOW_REACT: { clip?: string; face?: string }[] = [
  { face: 'happy' },
  { clip: 'tail_wag', face: 'smile_big' },
  { face: 'surprised' },
  { clip: 'laugh', face: 'laugh' },
  { clip: 'jump', face: 'excited' },
];
/** реакции на нажатую плитку в финале витрины */
const TAP_REACT: { clip: string; face: string }[] = [
  { clip: 'laugh', face: 'laugh' },
  { clip: 'tail_wag', face: 'happy' },
  { clip: 'jump', face: 'excited' },
  { clip: 'proud', face: 'smile_big' },
];

export type OnbStage = 'show' | 'end' | 'piggy' | 'tour' | 'go';

export class ServiceOnboard {
  readonly el: HTMLDivElement;
  private panel: HTMLDivElement;
  private fly: HTMLDivElement;
  private timers: number[] = [];
  private svcNow: SvcId | null = null;
  private stageNow: OnbStage | null = null;
  /** сколько плиток витрины Самоката уже показано */
  private count = 0;
  private tourAt = 0;
  private piggyPct = 0;
  /** монеток копилки в полёте (pigTap) */
  private coinsFlying = 0;
  private coins = 0;
  /** пока онборд открыт — лестница тишины кота не копится («Ты тут?» поверх онборда) */
  private keep = 0;
  /**
   * Финал (end — «Классно!», go — «Войти в СберKids») ждёт ребёнка без срока (ARCH-12): «активность» каждые 1,5 с
   * не давала телефону задремать (энергобюджет, рендер и трекер на полной частоте). Теперь в финале активность —
   * только первые KEEP_FINAL_MS, а без касаний IDLE_CLOSE_MS онборд закрывается сам.
   */
  static KEEP_FINAL_MS = 15_000;
  static IDLE_CLOSE_MS = 45_000;
  private keepStop = 0;
  private idle = 0;
  private final() {
    return this.stageNow === 'end' || this.stageNow === 'go';
  }
  private armIdle() {
    clearTimeout(this.idle);
    this.idle = window.setTimeout(() => this.close('idle'), ServiceOnboard.IDLE_CLOSE_MS);
  }
  /** шаги этого онборда (снимки, тесты): метки в порядке */
  readonly steps: string[] = [];

  constructor(private h: OnbHost) {
    const el = document.createElement('div');
    el.className = 'onb hidden';
    el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="onb-fly" aria-hidden="true"></div><div class="onb-panel"></div>';
    h.root.appendChild(el);
    this.el = el;
    this.fly = el.querySelector('.onb-fly') as HTMLDivElement;
    this.panel = el.querySelector('.onb-panel') as HTMLDivElement;
    this.panel.addEventListener('click', (e) => {
      const k = (e.target as HTMLElement).closest('[data-k]')?.getAttribute('data-k');
      if (k) this.press(k);
    });
  }

  get active(): SvcId | null {
    return this.svcNow;
  }
  get stage(): OnbStage | null {
    return this.stageNow;
  }
  /** плиток витрины показано (Самокат; «Привезут быстро» — последняя) */
  get shown(): number {
    return this.count;
  }
  /** наполнение копилки, % (СберKids) */
  get piggy(): number {
    return this.piggyPct;
  }

  /** ребёнок нажал значок сервиса (svc:samokat / svc:kids) */
  open(svc: SvcId) {
    if (this.svcNow) this.close('restart');
    this.svcNow = svc;
    this.steps.length = 0;
    this.count = 0;
    this.tourAt = 0;
    this.piggyPct = 0;
    this.coinsFlying = 0;
    this.el.className = `onb onb-${svc}`;
    this.el.setAttribute('aria-label', svc === 'samokat' ? 'Самокат' : 'СберKids');
    this.h.root.classList.add('onb-on');
    clearInterval(this.keep);
    this.keep = window.setInterval(() => this.h.activity(), 1500);
    this.step('open');
    if (svc === 'samokat') this.samokat();
    else this.kids();
  }

  /** закрыть (×, «Не сейчас», другое действие кота, смена кота); reason — для лога и шага close */
  close(reason = 'close') {
    const svc = this.svcNow;
    if (!svc) return;
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    clearInterval(this.keep);
    clearTimeout(this.keepStop);
    clearTimeout(this.idle);
    if (reason !== 'done') this.step('close', { at: this.stageNow ?? 'open' });
    this.svcNow = null;
    this.stageNow = null;
    this.el.classList.add('hidden');
    this.fly.innerHTML = '';
    this.h.root.classList.remove('onb-on');
    this.h.shift(null);
    // «Не сейчас» / «Готово» / «Войти» — прощальная реплика договаривает; закрыли иначе (команда коту, ×) — тишина
    if (reason !== 'later' && reason !== 'done') this.h.hush?.();
    this.h.log?.(`онборд ${svc}: закрыт (${reason})`);
  }

  dispose() {
    this.close('dispose');
    this.el.remove();
  }

  // ───────────── Самокат: витрина ─────────────
  /** плитки витрины; tap — плитки-кнопки (финал: нажми — кот расскажет) */
  private tilesHtml(lit: number, tap = false) {
    const all = [...SAMOKAT_SHOW, SAMOKAT_FAST];
    const tag = tap ? 'button' : 'span';
    return `<div class="onb-show${tap ? ' tap' : ''}">${all
      .map((t, i) => `<${tag}${tap ? ` type="button" data-k="tile:${t.id}" aria-label="${t.label}"` : ''} class="onb-tile${t.id === SAMOKAT_FAST.id ? ' fast' : ''}${i < lit ? ' on' : ''}" data-s="${t.id}"><i>${i < lit ? SHOW_SVG[t.id] ?? '' : ''}</i><b>${t.label}</b></${tag}>`)
      .join('')}</div>`;
  }

  private samokat() {
    const L = ONB_LINES.samokat, E = ONB_EVENTS.samokat;
    this.setStage('show', `
      <div class="onb-head">${SAMOKAT_LOGO}<b>Что есть в Самокате</b><button type="button" class="onb-x" data-k="close" aria-label="Закрыть">×</button></div>
      ${this.tilesHtml(0)}`);
    this.say(L.hello, ONB_MS.hello + 400, E.hello);
    this.h.clip('surprised');
    this.h.emote?.('excited', 2200);
    this.step('hello');
    this.later(ONB_MS.hello, () => {
      this.say(L.show, SAMOKAT_SHOW.length * ONB_MS.snack + ONB_MS.fly + 900, E.show);
      this.h.clip('point_button');
      this.h.emote?.('happy', 3000);
      this.step('show');
      SAMOKAT_SHOW.forEach((t, i) => this.later(i * ONB_MS.snack, () => this.showTile(t.id, i)));
    });
  }

  /** предмет летит от кота в свою плитку, плитка загорается; после последней — «Привезут быстро» */
  private showTile(id: string, i: number) {
    const to = this.panel.querySelector(`.onb-tile[data-s="${id}"]`) as HTMLElement | null;
    this.flyTo(SHOW_SVG[id] ?? '', to, 'onb-snack', () => {
      this.count++;
      this.lightTile(to, id);
      this.sparkle(to, 6);
      this.h.sound('pop_soft');
      // кот живо реагирует на каждую находку (не на каждую — клип: ритм с паузами, не реклама)
      const react = SHOW_REACT[i];
      if (react?.clip) this.h.clip(react.clip);
      if (react?.face) this.h.emote?.(react.face, 1400);
      this.step('item', { n: i + 1 });
      // все плитки показаны — самокат «привезут быстро» (по прилёту последней, а не по часам: телефон мог притормозить)
      if (this.count === SAMOKAT_SHOW.length) this.later(ONB_MS.toSheet * 0.6, () => this.samokatFast());
    });
  }

  private lightTile(to: HTMLElement | null, id: string) {
    if (!to) return;
    to.classList.add('on');
    const ico = to.querySelector('i');
    if (ico) ico.innerHTML = SHOW_SVG[id] ?? '';
    this.squash(to);
  }

  private samokatFast() {
    const L = ONB_LINES.samokat, E = ONB_EVENTS.samokat;
    const to = this.panel.querySelector(`.onb-tile[data-s="${SAMOKAT_FAST.id}"]`) as HTMLElement | null;
    this.say(L.fast, ONB_MS.fast + 600, E.fast);
    this.h.clip('surprised');
    this.h.emote?.('surprised', 900);
    // «вжух»: самокат проносится через экран со следами скорости и тормозит в своей плитке
    this.whoosh(to, () => {
      this.count++;
      this.lightTile(to, SAMOKAT_FAST.id);
      this.sparkle(to, 10);
      this.h.sound('chime_soft');
      this.h.clip('jump');
      this.h.emote?.('happy', 2000);
      this.step('fast');
      this.later(ONB_MS.fast, () => this.samokatEnd());
    });
  }

  /** мягкий выход: «Классно!» / «Ещё посмотрю»; «Открыть Самокат» — только с настоящей ссылкой (не плейсхолдером) */
  private samokatEnd() {
    const app = !isPlaceholderUrl(SAMOKAT_DEEPLINK);
    this.setStage('end', `
      <div class="onb-head">${SAMOKAT_LOGO}<b>Что есть в Самокате</b><button type="button" class="onb-x" data-k="close" aria-label="Закрыть">×</button></div>
      ${this.tilesHtml(SAMOKAT_SHOW.length + 1, true)}
      <p class="onb-hint">Нажми на картинку — я расскажу!</p>
      <div class="onb-row">
        <button type="button" class="onb-btn" data-k="wow">Классно!</button>
        <button type="button" class="onb-btn soft" data-k="later">Ещё посмотрю</button>
      </div>
      ${app ? '<button type="button" class="onb-btn ghost" data-k="open_app">Открыть Самокат</button>' : ''}`);
    this.step('end');
    this.h.clip('wave');
  }

  /** финал витрины: ребёнок нажал плитку — плитка пляшет, искры, кот отвечает короткой репликой (без покупок) */
  private samokatTap(id: string) {
    const all = [...SAMOKAT_SHOW, SAMOKAT_FAST];
    const i = all.findIndex((t) => t.id === id);
    if (i < 0) return;
    const el = this.panel.querySelector(`.onb-tile[data-s="${id}"]`) as HTMLElement | null;
    this.wiggle(el);
    this.sparkle(el, 8);
    this.h.sound(i % 2 ? 'boing' : 'pop_soft');
    const r = TAP_REACT[i % TAP_REACT.length];
    this.h.clip(r.clip);
    this.h.emote?.(r.face, 1600);
    const line = SAMOKAT_TAP[id];
    if (line) this.h.say(line, 2600, undefined, true);
    this.step('tap', { n: i + 1 });
  }

  /** «Открыть Самокат» (есть настоящая ссылка): витрина Самоката с меткой точки, без корзины и оплаты */
  private samokatOpen() {
    if (isPlaceholderUrl(SAMOKAT_DEEPLINK)) return;
    const url = withMark(SAMOKAT_DEEPLINK, 'onb', this.h.src());
    if (/^https:/i.test(url)) {
      if (!openTab(url)) location.href = url;
    } else location.href = url;
    this.step('open_app', { kind: 'deeplink' });
    this.close('done');
  }

  // ───────────── СберKids ─────────────
  private kids() {
    const L = ONB_LINES.kids, E = ONB_EVENTS.kids;
    this.setStage('piggy', `
      <div class="onb-head">${KIDS_LOGO}<b>СберKids</b><button type="button" class="onb-x" data-k="close" aria-label="Закрыть">×</button></div>
      <div class="onb-piggy"><span class="onb-pig">${TOUR_SVG.piggy}</span>
        <span class="onb-goal"><b>Копилка на мечту</b><span class="onb-bar"><i style="width:${PIGGY.from}%"></i></span><em class="onb-pct">${PIGGY.from}%</em></span></div>
      <p class="onb-cap">Монетки летят в копилку…</p>`);
    this.piggyPct = PIGGY.from;
    this.say(L.hello, ONB_MS.hello + 400, E.hello);
    this.h.clip('point_button');
    this.h.emote?.('happy', 2400);
    this.step('hello');
    this.later(ONB_MS.hello * 0.6, () => {
      this.step('piggy');
      this.coins = 0;
      for (let i = 0; i < PIGGY.coins; i++) this.later(i * ONB_MS.coin, () => this.throwCoin(i));
      this.later(ONB_MS.hello * 0.4 + 200, () => this.say(L.piggy, 2600, E.piggy));
    });
  }

  private throwCoin(i: number) {
    const to = this.panel.querySelector('.onb-pig') as HTMLElement | null;
    this.flyTo(COIN_SVG, to, 'onb-coin', () => {
      this.piggyPct = Math.round(PIGGY.from + ((PIGGY.to - PIGGY.from) * (i + 1)) / PIGGY.coins);
      const bar = this.panel.querySelector('.onb-bar i') as HTMLElement | null;
      if (bar) bar.style.width = `${this.piggyPct}%`;
      const pct = this.panel.querySelector('.onb-pct');
      if (pct) pct.textContent = `${this.piggyPct}%`;
      this.squash(to);
      this.sparkle(to, 4);
      this.h.sound('shimmer');
      if (i === PIGGY.coins - 1) this.h.emote?.('excited', 1600);
      this.step('coin', { n: i + 1 });
      // все монетки в копилке — экскурс
      if (++this.coins === PIGGY.coins) this.later(ONB_MS.toSheet, () => this.tour(0));
    });
  }

  /** экскурс: шаг k (0…2) — карточка «что можно в СберKids», «Дальше»; после последнего — «Войти в СберKids» */
  private tour(k: number) {
    this.clearTimers();
    if (k >= KIDS_TOUR.length) return this.kidsGo();
    this.tourAt = k;
    const t = KIDS_TOUR[k];
    this.setStage('tour', `
      <div class="onb-head">${KIDS_LOGO}<b>Что есть в СберKids</b><button type="button" class="onb-x" data-k="close" aria-label="Закрыть">×</button></div>
      <div class="onb-tour" data-t="${t.id}"><button type="button" class="onb-tico" data-k="tico" aria-label="${t.title}">${TOUR_SVG[t.icon] ?? ''}</button><span><b>${t.title}</b><small>${t.text}</small></span></div>
      <p class="onb-hint">${k === 0 ? 'Нажми на картинку!' : '&nbsp;'}</p>
      <div class="onb-dots">${KIDS_TOUR.map((_, i) => `<i class="${i === k ? 'on' : ''}"></i>`).join('')}</div>
      <button type="button" class="onb-btn" data-k="next">${k === KIDS_TOUR.length - 1 ? 'Понятно!' : 'Дальше'}</button>`);
    this.say(ONB_LINES.kids.tour[k] ?? '', ONB_MS.tourAuto, ONB_EVENTS.kids.tour[k]);
    const fun = KIDS_TOUR_FUN[k];
    this.h.clip(fun?.clip ?? 'point_button');
    if (fun?.face) this.h.emote?.(fun.face, 2000);
    this.later(380, () => this.sparkle(this.panel.querySelector('.onb-tico') as HTMLElement | null, 5));
    this.step('tour', { n: k + 1 });
    // ребёнок не нажал «Дальше» — листаем сами
    this.later(ONB_MS.tourAuto, () => this.tour(k + 1));
  }

  private kidsGo() {
    this.setStage('go', `
      <div class="onb-head">${KIDS_LOGO}<b>СберKids</b><button type="button" class="onb-x" data-k="close" aria-label="Закрыть">×</button></div>
      <div class="onb-piggy sm"><button type="button" class="onb-pig" data-k="pig" aria-label="Монетка в копилку">${TOUR_SVG.piggy}</button><span class="onb-goal"><b>Копилка на мечту</b><span class="onb-bar"><i style="width:${this.piggyPct}%"></i></span><em class="onb-pct">${this.piggyPct}%</em></span></div>
      <button type="button" class="onb-btn kids" data-k="kids_go">${KIDS_LOGO}<span>Войти в СберKids</span></button>
      <button type="button" class="onb-btn ghost" data-k="later">Потом</button>`);
    this.say(ONB_LINES.kids.go, 6000, ONB_EVENTS.kids.go);
    this.h.clip('wave');
    this.h.sound('chime_soft');
    this.step('go_offer');
  }

  /** экскурс: ребёнок нажал картинку шага — она прыгает, искры, кот смеётся; шаг сам не листается, пока смотрят */
  private tourTap() {
    const el = this.panel.querySelector('.onb-tico') as HTMLElement | null;
    this.wiggle(el);
    this.sparkle(el, 8);
    this.h.sound('pop_soft');
    this.h.clip('laugh');
    this.h.emote?.('laugh', 1400);
    this.step('tap', { n: this.tourAt + 1 });
    // дали посмотреть — автолистание откладываем
    this.clearTimers();
    const k = this.tourAt;
    this.later(ONB_MS.tourAuto, () => this.tour(k + 1));
  }

  /** финал СберKids: ребёнок кормит копилку — монетка от кота, +5 % (до 100 %), «дзынь» */
  private pigTap() {
    const to = this.panel.querySelector('.onb-pig') as HTMLElement | null;
    // спам по копилке (MECH-12): в полёте не больше PIG_COINS_MAX монеток; копилка полна (с учётом летящих) — только «качнуть»
    if (this.piggyPct + this.coinsFlying * 5 >= 100 || this.coinsFlying >= PIG_COINS_MAX) {
      this.wiggle(to);
      return;
    }
    this.coinsFlying++;
    this.flyTo(COIN_SVG, to, 'onb-coin', () => {
      this.coinsFlying = Math.max(0, this.coinsFlying - 1);
      const was = this.piggyPct;
      this.piggyPct = Math.min(100, this.piggyPct + 5);
      const bar = this.panel.querySelector('.onb-bar i') as HTMLElement | null;
      if (bar) bar.style.width = `${this.piggyPct}%`;
      const pct = this.panel.querySelector('.onb-pct');
      if (pct) pct.textContent = `${this.piggyPct}%`;
      this.squash(to);
      this.sparkle(to, this.piggyPct >= 100 ? 12 : 5);
      this.h.sound(this.piggyPct >= 100 ? 'confetti' : 'shimmer');
      // салют — один раз, на ту монетку, что заполнила копилку
      if (this.piggyPct >= 100 && was < 100) {
        this.h.clip('celebrate');
        this.h.emote?.('excited', 2000);
      }
      this.step('pig', { n: this.piggyPct });
    });
  }

  // ───────────── кнопки ─────────────
  /** идёт обработка нажатия ребёнка: реплика шага обрывает прежнюю (say → cut) */
  private pressing = false;
  private press(k: string) {
    this.pressing = true;
    try {
      this.pressNow(k);
    } finally {
      this.pressing = false;
    }
  }
  private pressNow(k: string) {
    this.h.activity();
    const svc = this.svcNow;
    if (!svc) return;
    if (this.final()) this.armIdle();
    if (k === 'close') return this.close('close');
    if (k === 'later') {
      this.step('later');
      this.say(svc === 'samokat' ? ONB_LINES.samokat.later : ONB_LINES.kids.later, 2600, svc === 'samokat' ? ONB_EVENTS.samokat.later : ONB_EVENTS.kids.later);
      return this.close('later');
    }
    if (k === 'wow') {
      this.say(ONB_LINES.samokat.wow, 3000, ONB_EVENTS.samokat.wow);
      this.h.clip('celebrate');
      this.step('done');
      return this.close('done');
    }
    if (k === 'open_app') return this.samokatOpen();
    if (k.startsWith('tile:')) return this.samokatTap(k.slice(5));
    if (k === 'tico') return this.tourTap();
    if (k === 'pig') return this.pigTap();
    if (k === 'next') return this.tour(this.tourAt + 1);
    if (k === 'kids_go') {
      // существующий переход в СберKids (config/sberkids.ts) с меткой точки ?src: sberkids_click kind deeplink_onb|web_onb
      const src = this.h.src();
      const kind = goKids('onb', (url) => this.h.showSheet(url), (url) => withMark(url, 'onb', src));
      this.step('go', { kind });
      this.later(400, () => this.close('done'));
    }
  }

  // ───────────── общее ─────────────
  private step(step: string, extra: { n?: number; kind?: string; at?: string } = {}) {
    const svc = this.svcNow;
    if (!svc) return;
    this.steps.push(step);
    track('onb_step', { svc, step, ...extra });
    this.h.activity();
    this.h.log?.(`онборд ${svc}: ${step}${extra.n ? ' ' + extra.n : ''}${extra.kind ? ' ' + extra.kind : ''}`);
  }

  private say(text: string, ms: number, event?: string) {
    if (text) this.h.say(text, ms, event, this.pressing);
  }

  private setStage(stage: OnbStage, html: string) {
    this.stageNow = stage;
    this.el.dataset.stage = stage;
    this.panel.innerHTML = html;
    if (this.final()) {
      clearTimeout(this.keepStop);
      this.keepStop = window.setTimeout(() => clearInterval(this.keep), ServiceOnboard.KEEP_FINAL_MS);
      this.armIdle();
    }
    // кот — над панелью (как над листом каталога), когда панель встала
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f: () => void) => window.setTimeout(f, 16);
    raf(() => {
      if (!this.svcNow) return;
      const rr = this.h.root.getBoundingClientRect(), pr = this.panel.getBoundingClientRect();
      if (pr.height > 0) this.h.shift({ top: 0, bottom: pr.top - rr.top, left: 0, right: rr.width });
    });
  }

  private later(ms: number, f: () => void) {
    const t = window.setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== t);
      if (this.svcNow) f();
    }, ms);
    this.timers.push(t);
  }
  private clearTimers() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    this.coinsFlying = 0; // таймеры «долетела» сняты — их монетки уже не долетят
  }

  // ───────────── анимации (дёшево: только transform/opacity через Web Animations, без blur; на слабых — меньше) ─────────────
  private get lite(): boolean {
    if (this.h.lite?.()) return true;
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /** «приземление» с растяжением-сжатием (squash-and-stretch) */
  private squash(el: HTMLElement | null) {
    if (!el || typeof el.animate !== 'function') return;
    el.animate(
      [
        { transform: 'scale(1,1)' },
        { transform: 'scale(1.22,.78)', offset: 0.25 },
        { transform: 'scale(.9,1.12)', offset: 0.55 },
        { transform: 'scale(1.04,.97)', offset: 0.8 },
        { transform: 'scale(1,1)' },
      ],
      { duration: this.lite ? 260 : 420, easing: 'ease-out' },
    );
  }

  /** покачивание (нажали) */
  private wiggle(el: HTMLElement | null) {
    if (!el || typeof el.animate !== 'function') return;
    el.animate(
      [
        { transform: 'rotate(0) scale(1)' },
        { transform: 'rotate(-9deg) scale(1.1)', offset: 0.2 },
        { transform: 'rotate(8deg) scale(1.12)', offset: 0.45 },
        { transform: 'rotate(-4deg) scale(1.05)', offset: 0.7 },
        { transform: 'rotate(0) scale(1)' },
      ],
      { duration: 480, easing: 'ease-out' },
    );
  }

  /** искры-звёздочки из элемента (DOM, n — на сильном телефоне; на слабом — вдвое меньше, при reduced motion — нет) */
  private sparkle(el: HTMLElement | null, n: number) {
    if (!el || !this.svcNow) return;
    const rr = this.h.root.getBoundingClientRect(), er = el.getBoundingClientRect();
    if (!er.width) return;
    const cx = er.left - rr.left + er.width / 2, cy = er.top - rr.top + er.height / 2;
    const lite = this.lite;
    const count = lite ? Math.floor(n / 2) : n;
    if (count <= 0 || typeof document.createElement('i').animate !== 'function') return;
    const colors = ['#ffc83a', '#ff7fb3', '#7bdcff', '#9be2c4', '#fff'];
    for (let i = 0; i < count; i++) {
      const sp = document.createElement('i');
      sp.className = 'onb-spark';
      sp.style.left = `${Math.round(cx)}px`;
      sp.style.top = `${Math.round(cy)}px`;
      sp.style.background = colors[i % colors.length];
      this.fly.appendChild(sp);
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const d = 34 + Math.random() * 30;
      const an = sp.animate(
        [
          { transform: 'translate(-50%,-50%) scale(.2) rotate(0deg)', opacity: 1 },
          { transform: `translate(calc(-50% + ${Math.round(Math.cos(a) * d)}px),calc(-50% + ${Math.round(Math.sin(a) * d)}px)) scale(1) rotate(120deg)`, opacity: 1, offset: 0.6 },
          { transform: `translate(calc(-50% + ${Math.round(Math.cos(a) * d * 1.25)}px),calc(-50% + ${Math.round(Math.sin(a) * d * 1.25 + 10)}px)) scale(.3) rotate(200deg)`, opacity: 0 },
        ],
        { duration: 620 + Math.random() * 200, easing: 'cubic-bezier(.2,.8,.3,1)' },
      );
      an.onfinish = () => sp.remove();
    }
    // искры и в 3D-слое эффектов у кота — по бюджету уровня качества (fxLayer)
    if (!lite && this.h.burst) {
      const c = this.h.catPoint();
      if (c && Math.random() < 0.5) this.h.burst(c.x, c.y, 8);
    }
  }

  /** самокат проносится по экрану слева со следами скорости и тормозит в плитке; done — по таймеру онборда */
  private whoosh(to: HTMLElement | null, done: () => void) {
    const rr = this.h.root.getBoundingClientRect();
    const tr = to?.getBoundingClientRect();
    const end = tr && tr.width ? { x: tr.left - rr.left + tr.width / 2, y: tr.top - rr.top + tr.height / 2 } : { x: rr.width - 60, y: rr.height - 140 };
    const it = document.createElement('i');
    it.className = 'onb-item onb-scoot';
    it.innerHTML = `${SHOW_SVG[SAMOKAT_FAST.id] ?? ''}<b class="onb-speed" aria-hidden="true"></b>`;
    it.style.left = `${Math.round(end.x)}px`;
    it.style.top = `${Math.round(end.y)}px`;
    this.fly.appendChild(it);
    this.h.sound('whoosh_big');
    const ms = this.lite ? 700 : 1100;
    const fromX = -end.x - 80, upY = -Math.min(220, end.y * 0.45);
    if (typeof it.animate === 'function') {
      const a = it.animate(
        [
          { transform: `translate(-50%,-50%) translate(${fromX}px,${upY}px) scale(1.6) skewX(-18deg)`, opacity: 1 },
          { transform: `translate(-50%,-50%) translate(${Math.round(rr.width * 0.15)}px,${Math.round(upY * 0.6)}px) scale(1.5) skewX(-14deg)`, opacity: 1, offset: 0.45 },
          { transform: `translate(-50%,-50%) translate(${Math.round(rr.width * 0.08)}px,${Math.round(upY * 0.2)}px) scale(1.25) skewX(10deg)`, opacity: 1, offset: 0.75 },
          { transform: 'translate(-50%,-50%) translate(0px,0px) scale(.6) skewX(0deg)', opacity: 1 },
        ],
        { duration: ms, easing: 'cubic-bezier(.25,.8,.35,1)', fill: 'forwards' },
      );
      a.onfinish = () => it.remove();
    }
    this.later(ms, () => {
      it.remove();
      done();
    });
  }

  /** предмет вылетает от кота и дугой падает в цель (плитка витрины, копилка); done — когда долетел */
  private flyTo(svg: string, to: HTMLElement | null, cls: string, done: () => void) {
    const rr = this.h.root.getBoundingClientRect();
    const from = this.h.catPoint() ?? { x: rr.width / 2, y: rr.height * 0.35 };
    const tr = to?.getBoundingClientRect();
    const end = tr && tr.width ? { x: tr.left - rr.left + tr.width / 2, y: tr.top - rr.top + tr.height / 2 } : { x: rr.width / 2, y: rr.height - 120 };
    const it = document.createElement('i');
    it.className = `onb-item ${cls}`;
    it.innerHTML = svg;
    it.style.left = `${Math.round(from.x)}px`;
    it.style.top = `${Math.round(from.y)}px`;
    this.fly.appendChild(it);
    const dx = end.x - from.x, dy = end.y - from.y;
    // дуга: вверх и в сторону, потом вниз в цель; чуть вращается
    const side = Math.random() < 0.5 ? -1 : 1;
    const peak = Math.min(-60, dy * -0.25 - 70);
    // «долетел» — по таймеру онборда (шаги и счётчик не зависят от того, как браузер крутит анимации);
    // анимация — только вид, сама убирает предмет
    this.later(ONB_MS.fly, () => {
      it.remove();
      done();
    });
    if (typeof it.animate === 'function') {
      const a = it.animate(
        [
          { transform: 'translate(-50%,-50%) translate(0px,0px) scale(.3) rotate(0deg)', opacity: 0 },
          { transform: `translate(-50%,-50%) translate(${dx * 0.3 + side * 40}px,${peak}px) scale(1.15) rotate(${side * 25}deg)`, opacity: 1, offset: 0.4 },
          { transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) scale(.55) rotate(${side * 60}deg)`, opacity: 1 },
        ],
        { duration: ONB_MS.fly, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'forwards' },
      );
      a.onfinish = () => it.remove();
    }
  }
}
