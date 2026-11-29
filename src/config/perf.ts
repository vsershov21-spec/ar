/**
 * Уровни качества под устройство (docs/PERF.md): high / mid / low (+ min — только авторегулятор, «спасательный»).
 *
 * Стартовый уровень — по признакам устройства ДО первого кадра: видеокарта (WEBGL_debug_renderer_info: Mali-G57,
 * PowerVR GE8320, Adreno 610…), память (navigator.deviceMemory), ядра (hardwareConcurrency), UA (Unisoc/Helio).
 * Дальше уровень ведёт регулятор по частоте кадров (src/core/perf.ts AdaptiveQuality): вниз — быстро, вверх —
 * осторожно и не выше «потолка» устройства (слабому телефону — не выше mid).
 *
 * Что меняет уровень — QUALITY_LEVELS в src/core/perf.ts (чёткость рендера, слои меха, пряди-карточки, размытие
 * под кнопками, частицы, частота трекера). high — ровно как было до уровней: iPhone и сильные Android не меняются.
 *
 * ?q=low|mid|high|min — зафиксировать уровень (сравнить на телефоне), ?q=auto — по умолчанию; ?q=0..3 — номер.
 * В MVP и пилоте параметр живёт только со страницы /test (from=test, src/config/edition.ts PARAMS).
 */

export type PerfTier = 'high' | 'mid' | 'low';
/** номер уровня QUALITY_LEVELS: 0 high, 1 mid, 2 low, 3 min */
export const TIER_LEVEL: Record<PerfTier | 'min', number> = { high: 0, mid: 1, low: 2, min: 3 };
export const LEVEL_NAMES = ['high', 'mid', 'low', 'min'] as const;
export type LevelName = (typeof LEVEL_NAMES)[number];

export interface DeviceInfo {
  ua: string;
  /** navigator.hardwareConcurrency (0 — неизвестно) */
  cores: number;
  /** navigator.deviceMemory, ГБ (Chrome округляет: 0.5, 1, 2, 4, 8; Safari — нет) */
  memory: number | null;
  /** UNMASKED_RENDERER_WEBGL (или RENDERER), '' — неизвестно */
  gpu: string;
}

export interface TierDecision {
  tier: PerfTier;
  /** лучший уровень, до которого регулятор может подняться (номер QUALITY_LEVELS) */
  ceiling: number;
  /** почему так (лог, FPS-метр) */
  why: string[];
}

const rank: Record<PerfTier, number> = { high: 0, mid: 1, low: 2 };
const worse = (a: PerfTier, b: PerfTier): PerfTier => (rank[a] >= rank[b] ? a : b);

/**
 * Класс видеокарты по строке рендерера; null — не знаем (ПК, урезанная строка, Firefox).
 * Мобильные: low — однокластерные/старые Mali (T*, G31, G51, G52, G57, G71, G72), PowerVR GE/GM/BXE, Adreno 3xx–5xx и
 * 604–616; mid — Mali G68/G76/G77/G78/G610/G615, Adreno 618–642, PowerVR BXM/DXT; high — остальное (Adreno 650+,
 * 7xx/8xx, Mali G710+, Immortalis, Apple GPU, Xclipse, десктоп).
 */
export function classifyGpu(gpuRaw: string): PerfTier | null {
  const g = gpuRaw || '';
  if (!g.trim()) return null;
  // программная отрисовка (headless-стенды QA): не судим — иначе листы внешнего вида снимались бы на low
  if (/SwiftShader|llvmpipe|softpipe|Software/i.test(g)) return null;
  if (/Apple|Immortalis|Xclipse|NVIDIA|GeForce|Radeon|Intel\(R\)|Intel Iris|Intel UHD|AMD|Apple M\d/i.test(g)) return 'high';
  const mali = /Mali[- ]?(T\d+|G(\d+))/i.exec(g);
  if (mali) {
    if (/^T/i.test(mali[1])) return 'low';
    const n = Number(mali[2]);
    if ([31, 51, 52, 57, 71, 72].includes(n)) return 'low';
    if ([68, 76, 77, 78, 610, 615].includes(n)) return 'mid';
    if (n >= 710) return 'high';
    return n < 68 ? 'low' : 'mid';
  }
  const adreno = /Adreno[^\d]*(\d{3})/i.exec(g);
  if (adreno) {
    const n = Number(adreno[1]);
    if (n < 600) return 'low';
    if (n <= 616) return 'low';
    if (n < 650) return 'mid';
    return 'high';
  }
  if (/PowerVR|IMG/i.test(g)) {
    if (/\bGE\d|\bGM\d|\bGT\d|\bSGX|\bBXE/i.test(g)) return 'low';
    if (/\bBXM|\bDXT|\bCXT/i.test(g)) return 'mid';
    return 'low';
  }
  return null;
}

/** бюджетные платформы по UA (Chrome урезает модель, но иногда она есть; WebView — почти всегда) */
const LOW_SOC_UA = /Unisoc|Spreadtrum|\bSC98\d\d|\bT6[01]\d\b|\bT7[0-6]\d\d?\b|Helio [AGP][2-7]\d|\bMT67\d\d|\bMT65\d\d/i;

export function isAppleMobile(ua: string, touch = 0): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
}

/**
 * Стартовый уровень по признакам устройства. Правила (худшее из):
 *  - видеокарта: classifyGpu;
 *  - память: ≤ 2 ГБ → low, ≤ 4 ГБ на Android → mid (4 ГБ бюджетник с сильной GPU не бывает: такие — low по GPU);
 *  - ядра: ≤ 4 → mid, ≤ 2 → low;
 *  - UA бюджетной платформы (Unisoc, Helio A/G/P) → low.
 * iPhone/iPad — high всегда (Apple GPU; Safari не даёт ни памяти, ни честной видеокарты): их ведёт только регулятор.
 * ПК без телефонного UA — только по видеокарте (неизвестная — high). Неизвестная видеокарта на Android — mid, если по памяти и ядрам не хуже.
 * Потолок регулятора: сильный — high; mid — high (вверх — только после долгой ровной частоты); low — mid.
 */
export function detectTier(d: DeviceInfo, touch = 0): TierDecision {
  const why: string[] = [];
  const ua = d.ua || '';
  if (isAppleMobile(ua, touch)) return { tier: 'high', ceiling: 0, why: ['apple'] };
  const android = /Android/i.test(ua);
  const mobile = android || /Mobile/i.test(ua);
  let tier: PerfTier = 'high';
  const gpu = classifyGpu(d.gpu);
  if (gpu) {
    tier = worse(tier, gpu);
    why.push(`gpu:${gpu}`);
  } else if (mobile) {
    tier = worse(tier, 'mid');
    why.push('gpu:?');
  }
  // ПК (и headless-стенды без телефонного UA): только по видеокарте
  if (!mobile) return { tier, ceiling: tier === 'low' ? TIER_LEVEL.mid : TIER_LEVEL.high, why: why.length ? why : ['desktop'] };
  if (d.memory !== null && d.memory > 0) {
    if (d.memory <= 2) tier = worse(tier, 'low');
    else if (d.memory <= 4) tier = worse(tier, 'mid');
    why.push(`mem:${d.memory}`);
  }
  if (d.cores > 0) {
    if (d.cores <= 2) tier = worse(tier, 'low');
    else if (d.cores <= 4) tier = worse(tier, 'mid');
    why.push(`cores:${d.cores}`);
  }
  if (LOW_SOC_UA.test(ua)) {
    tier = worse(tier, 'low');
    why.push('soc:low');
  }
  const ceiling = tier === 'low' ? TIER_LEVEL.mid : TIER_LEVEL.high;
  return { tier, ceiling, why };
}

/**
 * ?q=… → номер уровня (фиксированный) или null (авто). low|mid|high|min, l|m|h, 0..3.
 */
export function levelParam(v: string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const s = v.trim().toLowerCase();
  if (!s || s === 'auto') return null;
  const named: Record<string, number> = { high: 0, h: 0, mid: 1, m: 1, low: 2, l: 2, min: 3 };
  if (s in named) return named[s];
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(LEVEL_NAMES.length - 1, Math.round(n)));
}

/** строка видеокарты из готового контекста WebGL (без лишнего холста); '' — браузер не говорит */
export function gpuString(gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined): string {
  if (!gl) return '';
  try {
    // Firefox/Safari отдают сразу RENDERER; Chrome — через расширение
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return typeof r === 'string' ? r : '';
  } catch {
    return '';
  }
}

/** признаки этого устройства (браузер) */
export function readDeviceInfo(gl?: WebGLRenderingContext | WebGL2RenderingContext | null): DeviceInfo {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as Navigator & { deviceMemory?: number };
  return {
    ua: nav.userAgent ?? '',
    cores: nav.hardwareConcurrency ?? 0,
    memory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    gpu: gpuString(gl),
  };
}
