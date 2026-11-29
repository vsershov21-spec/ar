/**
 * Замеры производительности и адаптивное качество.
 *
 * PerfMeter — время участков кадра (performance.now), включается ?perf (или window.__perf.enable()).
 * Отчёт: window.__perf.report() — средние/95-й перцентиль по участкам, fps, отметки старта (marks).
 *
 * Quality — уровни качества high/mid/low/min (docs/PERF.md): стартовый — по устройству (src/config/perf.ts detectTier),
 * дальше регулятор по измеренной частоте кадров: на слабом телефоне снижает pixelRatio, оболочки и пряди меха, размытие
 * под кнопками, частицы и частоту трекера; на сильном ничего не меняет (high = как без уровней).
 * Решение принимается по скользящему окну ~2 с, вниз быстрее, вверх — медленно, с гистерезисом и не выше потолка
 * устройства; уровень, на котором после подъёма снова тормозило, следующий раз ждёт вдвое дольше (без «качелей»).
 * ?q=low|mid|high|min (или 0..3) — зафиксировать уровень (для сравнения на телефоне), ?q=auto — по умолчанию.
 */

import { levelParam, type LevelName } from '../config/perf';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class PerfMeter {
  enabled = false;
  private t0 = 0;
  private cur = '';
  private acc = new Map<string, number[]>();
  private frameAcc: number[] = [];
  private frameStart = 0;
  readonly marks: Record<string, number> = {};

  /**
   * Счётчики работы (всегда включены, стоят копейки): render — кадры рендера, logic — кадры логики,
   * tracker — кадры в детектор, mic — порции звука микрофона, asr — порции звука в распознавание.
   * rates() — частоты, Гц, за последнюю ~1 с (строка энергобюджета в ?debug, стенд scripts/bench/energy.mjs).
   */
  private counts: Record<string, number> = {};
  private rateCounts: Record<string, number> = {};
  private rateT = 0;
  private lastRates: Record<string, number> = {};
  /** накопительные счётчики с открытия страницы */
  readonly totals: Record<string, number> = {};

  count(name: string, n = 1) {
    this.counts[name] = (this.counts[name] ?? 0) + n;
    this.totals[name] = (this.totals[name] ?? 0) + n;
  }

  rates(): Record<string, number> {
    const t = now();
    if (!this.rateT) this.rateT = t;
    if (t - this.rateT >= 1000) {
      const k = 1000 / (t - this.rateT);
      const out: Record<string, number> = {};
      for (const n of new Set([...Object.keys(this.counts), ...Object.keys(this.rateCounts)])) out[n] = +(((this.counts[n] ?? 0) - (this.rateCounts[n] ?? 0)) * k).toFixed(1);
      this.rateCounts = { ...this.counts };
      this.rateT = t;
      this.lastRates = out;
    }
    return this.lastRates;
  }

  mark(name: string) {
    if (!(name in this.marks)) this.marks[name] = Math.round(now());
  }

  beginFrame() {
    if (!this.enabled) return;
    this.frameStart = now();
    this.t0 = this.frameStart;
    this.cur = '';
  }

  /** закрыть предыдущий участок и начать новый */
  section(name: string) {
    if (!this.enabled) return;
    const t = now();
    if (this.cur) this.push(this.cur, t - this.t0);
    this.cur = name;
    this.t0 = t;
  }

  endFrame() {
    if (!this.enabled) return;
    const t = now();
    if (this.cur) this.push(this.cur, t - this.t0);
    this.cur = '';
    this.frameAcc.push(t - this.frameStart);
    if (this.frameAcc.length > 4000) this.frameAcc.splice(0, 2000);
  }

  /** внешний замер (трекер, воркер) */
  add(name: string, ms: number) {
    if (this.enabled) this.push(name, ms);
  }

  private push(name: string, ms: number) {
    let a = this.acc.get(name);
    if (!a) this.acc.set(name, (a = []));
    a.push(ms);
    if (a.length > 4000) a.splice(0, 2000);
  }

  reset() {
    this.acc.clear();
    this.frameAcc = [];
  }

  report() {
    const stat = (a: number[]) => {
      if (!a.length) return { n: 0, avg: 0, p95: 0 };
      const s = [...a].sort((x, y) => x - y);
      return { n: a.length, avg: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3), p95: +s[Math.floor(s.length * 0.95)].toFixed(3) };
    };
    const sections: Record<string, { n: number; avg: number; p95: number }> = {};
    this.acc.forEach((a, k) => (sections[k] = stat(a)));
    return { frameJs: stat(this.frameAcc), sections, marks: { ...this.marks } };
  }
}

export const perf = new PerfMeter();

export interface QualityLevel {
  /** имя уровня (src/config/perf.ts): high | mid | low | min */
  name: LevelName;
  /** потолок pixelRatio 3D-слоя и холста эффектов (не выше «телефонного» 1,5 / ПК 2 — src/core/energy.ts) */
  dprCap: number;
  /** доля оболочек меха (1 — все) */
  fur: number;
  /** пряди-карточки меха (щёки, макушка, хвост): прозрачные, со смешиванием — дорогая перерисовка */
  cards: boolean;
  /** максимум кадров трекера в секунду (0 — без ограничения: по кадрам камеры) */
  trackerHz: number;
  /** размытие фона под кнопками и пузырями (backdrop-filter над живым 3D пересчитывается каждый кадр) */
  blur: boolean;
  /** потолок числа частиц эффектов (доля от 900; слой эффектов ещё и сам снижает по своему бюджету) */
  fx: number;
}

/**
 * 0 high — как без уровней (iPhone, сильные Android: ничего не меняется); дальше — дешевле.
 * Замеры и что видно глазами — docs/PERF.md.
 */
export const QUALITY_LEVELS: QualityLevel[] = [
  { name: 'high', dprCap: 2, fur: 1, cards: true, trackerHz: 0, blur: true, fx: 1 },
  { name: 'mid', dprCap: 1.25, fur: 0.67, cards: true, trackerHz: 24, blur: false, fx: 0.75 },
  { name: 'low', dprCap: 1, fur: 0.5, cards: true, trackerHz: 20, blur: false, fx: 0.5 },
  { name: 'min', dprCap: 1, fur: 0.34, cards: false, trackerHz: 15, blur: false, fx: 0.35 },
];

export interface QualityOptions {
  /** стартовый уровень (по устройству, src/config/perf.ts detectTier) */
  start?: number;
  /** лучший уровень, до которого регулятор поднимается сам (слабому телефону — не выше mid) */
  ceiling?: number;
}

/** вверх — после стольких секунд ровной частоты; уровень, с которого уже падали после подъёма, — вдвое дольше (до 160 с) */
const UP_HOLD = 10;
const UP_HOLD_MAX = 160;
/** вниз: доля реальной частоты от потолка энергобюджета (normal/calm 30/20 к/с и boost/без потолка 60) */
export const DOWN_NORMAL = 0.8;
export const DOWN_BOOST = 0.67;
/** настолько медленно — вниз сразу, без второго окна */
export const DOWN_SEVERE = 0.5;
/** вверх: окно не хуже этой доли потолка */
export const UP_RATIO = 0.92;

export class AdaptiveQuality {
  level = 0;
  /** уровень зафиксирован (?q=low|mid|high|min|0..3) */
  readonly fixed: boolean;
  /** лучший уровень для авто-подъёма */
  readonly ceiling: number;
  onChange: (lvl: QualityLevel, i: number, why: string) => void = () => {};
  private win: number[] = [];
  private winT = 0;
  private goodT = 0;
  private cooldown = 0;
  /** не судить первые секунды (компиляция шейдеров, загрузка) */
  private warmup = 3;
  /** прежняя цель «к/с при 60» (50): FPS-метр и отладка; решения — доли от потолка (DOWN_*, UP_RATIO) */
  readonly target: number;
  /** сколько ждать ровной частоты перед подъёмом НА уровень i (растёт, если после подъёма снова тормозило) */
  private hold: number[] = QUALITY_LEVELS.map(() => UP_HOLD);
  /** куда и когда (с от старта регулятора) поднимались последний раз */
  private upTo = -1;
  private upAt = -1e9;
  private clock = 0;
  /** последняя оценка частоты окна (FPS-метр), к/с — приведённая к 60 при потолке энергобюджета */
  lastFps = 0;

  constructor(param: string | null, target = 50, opts: QualityOptions = {}) {
    this.target = target;
    const n = levelParam(param);
    this.fixed = n !== null;
    const top = QUALITY_LEVELS.length - 1;
    const clamp = (i: number) => Math.max(0, Math.min(top, Math.round(i)));
    this.ceiling = clamp(opts.ceiling ?? 0);
    if (n !== null) this.level = clamp(n);
    else this.level = clamp(Math.max(opts.start ?? 0, 0));
  }

  get current(): QualityLevel {
    return QUALITY_LEVELS[this.level];
  }

  get name(): LevelName {
    return QUALITY_LEVELS[this.level].name;
  }

  /** сброс окна (вкладка вернулась, сменилась модель) */
  pause(sec = 1.5) {
    this.win = [];
    this.winT = 0;
    this.winCap = -1;
    this.winMixed = false;
    this.badRun = 0;
    this.warmup = Math.max(this.warmup, sec);
  }

  /** окно, в котором энергобюджет менял потолок (boost ↔ normal): частоту окна сравниваем с потолком каждого кадра */
  private winCap = -1;
  private winMixed = false;
  /** плохих окон подряд (гистерезис вниз: одно окно — случайность, два подряд — тормозит) */
  private badRun = 0;
  /** шаг вниз в boost: пока потолок boost не ушёл, второй шаг по boost не делаем (касание не роняет до min) */
  private boostDrop = false;
  /**
   * dt — реальный интервал между кадрами, с; capFps — потолок энергобюджета на этом кадре (0 — без потолка = 60).
   * Судим долю от потолка (AR-14, docs/PERF.md п. 2): медиана реальной частоты окна / потолок окна.
   *   · normal/calm (потолок < 60): вниз, если < 0,8 потолка (30 → < 24 к/с) два окна подряд;
   *   · boost/без потолка (60): вниз, если < 0,67 (≈ 40 к/с) два окна подряд и не дальше одной ступени за boost;
   *   · очень медленно (< 0,5 потолка) — сразу, без второго окна;
   *   · окно, в котором потолок менялся (касание 1,2 с → boost), не судим: короткий boost — не повод.
   */
  tick(dt: number, capFps = 0) {
    if (this.fixed) return;
    const cap = capFps > 0 && capFps < 60 ? capFps : 60;
    if (this.warmup > 0) {
      this.warmup -= dt;
      return;
    }
    if (dt > 2) return; // пауза (свёрнуто, отладчик) — не кадр; скрытие вкладки сбрасывает окно само (pause)
    this.clock += dt;
    if (this.winCap < 0) this.winCap = cap;
    else if (cap !== this.winCap) this.winMixed = true;
    if (cap < 60) this.boostDrop = false;
    this.win.push(dt);
    this.winT += dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.winT < 2) return;
    const s = [...this.win].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    const fps = 1 / med;
    const winCap = this.winCap;
    const mixed = this.winMixed;
    // FPS-метр — «как при 60» (как раньше: 30 к/с под потолком 30 → 60)
    this.lastFps = (fps * 60) / winCap;
    this.win = [];
    this.winT = 0;
    this.winCap = -1;
    this.winMixed = false;
    if (mixed) return; // потолок менялся посреди окна — частота смешанная, не судим (ни вниз, ни вверх)
    if (this.cooldown > 0) return;
    const ratio = fps / winCap;
    const boost = winCap >= 60;
    // экран 30 Гц / энергосбережение iOS (rAF 30) без потолка — это не «тормозит»: снижать качество бессмысленно
    const capped30 = boost && fps > 28 && fps < 32.5 && s[Math.floor(s.length * 0.1)] > 1 / 34;
    const bad = !capped30 && ratio < (boost ? DOWN_BOOST : DOWN_NORMAL);
    this.badRun = bad ? this.badRun + 1 : 0;
    const severe = bad && ratio < DOWN_SEVERE;
    const top = QUALITY_LEVELS.length - 1;
    if (bad && (severe || this.badRun >= 2) && this.level < top && !(boost && this.boostDrop && !severe)) {
      // упали вскоре (≤ 30 с) после подъёма на этот уровень — в следующий раз подниматься на него дольше
      if (this.level === this.upTo && this.clock - this.upAt < 30) this.hold[this.level] = Math.min(UP_HOLD_MAX, this.hold[this.level] * 2);
      this.set(this.level + 1, `${fps.toFixed(0)} к/с при потолке ${winCap}`);
      if (boost) this.boostDrop = true;
      this.badRun = 0;
      this.goodT = 0;
      this.cooldown = 2;
    } else if (ratio > UP_RATIO) {
      // вверх — только после ровной хорошей частоты (10 с; на уровень, где уже тормозило, — дольше) и не выше потолка
      this.goodT += 2;
      const up = this.level - 1;
      if (up >= this.ceiling && this.goodT >= this.hold[up]) {
        this.set(up, `${fps.toFixed(0)} к/с при потолке ${winCap} ровно ${this.goodT} с`);
        this.upTo = up;
        this.upAt = this.clock;
        this.goodT = 0;
        this.cooldown = 4;
      }
    } else this.goodT = 0;
  }

  set(i: number, why = 'вручную') {
    i = Math.max(0, Math.min(QUALITY_LEVELS.length - 1, i));
    if (i === this.level) return;
    this.level = i;
    this.onChange(QUALITY_LEVELS[i], i, why);
  }
}
