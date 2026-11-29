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
  private readonly target: number;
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
    this.warmup = Math.max(this.warmup, sec);
  }

  private capped = false;
  /**
   * dt — реальный интервал между кадрами, с; capFps — частота, которую сейчас просит энергобюджет (0 — без потолка).
   * При потолке 30/20 к/с интервал приводим к «как при 60» (dt · cap / 60): медленно — относительно потолка,
   * иначе бюджет и адаптация подстёгивали бы друг друга (кадров меньше → «тормозит» → хуже картинка).
   */
  tick(dt: number, capFps = 0) {
    if (this.fixed) return;
    const norm = capFps > 0 && capFps < 60 ? capFps / 60 : 1;
    if (norm < 1) this.capped = true;
    if (this.warmup > 0) {
      this.warmup -= dt;
      return;
    }
    if (dt > 2) return; // пауза (свёрнуто, отладчик) — не кадр; скрытие вкладки сбрасывает окно само (pause)
    this.clock += dt;
    this.win.push(dt * norm);
    this.winT += dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.winT < 2) return;
    const s = [...this.win].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    const fps = 1 / med;
    this.lastFps = fps;
    this.win = [];
    this.winT = 0;
    const wasCapped = this.capped;
    this.capped = false;
    if (this.cooldown > 0) return;
    // экран 30 Гц / энергосбережение iOS (rAF 30) — это не «тормозит»: снижать качество бессмысленно
    const target = this.target;
    const capped30 = !wasCapped && fps > 28 && fps < 32.5 && s[Math.floor(s.length * 0.1)] > 1 / 34;
    if (fps < target * 0.8 && !capped30 && this.level < QUALITY_LEVELS.length - 1) {
      // упали вскоре (≤ 30 с) после подъёма на этот уровень — в следующий раз подниматься на него дольше
      if (this.level === this.upTo && this.clock - this.upAt < 30) this.hold[this.level] = Math.min(UP_HOLD_MAX, this.hold[this.level] * 2);
      this.set(this.level + 1, `${fps.toFixed(0)} к/с`);
      this.goodT = 0;
      this.cooldown = 2;
    } else if (fps > target * 1.1) {
      // вверх — только после ровной хорошей частоты (10 с; на уровень, где уже тормозило, — дольше) и не выше потолка
      this.goodT += 2;
      const up = this.level - 1;
      if (up >= this.ceiling && this.goodT >= this.hold[up]) {
        this.set(up, `${fps.toFixed(0)} к/с ровно ${this.goodT} с`);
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
