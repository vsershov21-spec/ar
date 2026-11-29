import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { classifyGpu, detectTier, levelParam, TIER_LEVEL, type DeviceInfo } from '../src/config/perf';
import { AdaptiveQuality, QUALITY_LEVELS } from '../src/core/perf';
import { buildFurShells, setFurQuality } from '../src/character/furShell';
import { fpsLine, fpsMeterWanted } from '../src/debug/fpsMeter';

const ANDROID = 'Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const dev = (o: Partial<DeviceInfo>): DeviceInfo => ({ ua: ANDROID, cores: 8, memory: 8, gpu: '', ...o });

describe('видеокарта → класс', () => {
  it('бюджетные Mali, PowerVR, старые Adreno — low', () => {
    for (const g of ['Mali-G57 MC1', 'ANGLE (ARM, Mali-G57 MP1, OpenGL ES 3.2)', 'Mali-G52 MC2', 'Mali-G31 MP2', 'Mali-G51', 'Mali-T830', 'Mali-G72 MP3', 'PowerVR Rogue GE8320', 'PowerVR Rogue GE8322', 'Adreno (TM) 506', 'Adreno (TM) 610', 'Adreno (TM) 612'])
      expect(classifyGpu(g), g).toBe('low');
  });
  it('средние — mid, сильные и Apple — high', () => {
    for (const g of ['Mali-G68 MC4', 'Mali-G76 MC4', 'Mali-G610 MC6', 'Adreno (TM) 618', 'Adreno (TM) 642L', 'PowerVR B-Series BXM-8-256']) expect(classifyGpu(g), g).toBe('mid');
    for (const g of ['Adreno (TM) 660', 'Adreno (TM) 740', 'Mali-G710 MC10', 'Immortalis-G715', 'Apple GPU', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)', 'Samsung Xclipse 920']) expect(classifyGpu(g), g).toBe('high');
  });
  it('неизвестно и программная отрисовка (стенды QA) — не судим', () => {
    expect(classifyGpu('')).toBeNull();
    expect(classifyGpu('WebKit WebGL')).toBeNull();
    expect(classifyGpu('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')).toBeNull();
    expect(classifyGpu('ANGLE (Mesa, llvmpipe (LLVM 20.1.2 256 bits), OpenGL ES 3.2)')).toBeNull();
  });
});

describe('стартовый уровень по устройству', () => {
  it('realme Note 80 (Unisoc T7250, Mali-G57 MP1, 4 ГБ, 8 ядер) — low, потолок mid', () => {
    const t = detectTier(dev({ gpu: 'Mali-G57 MP1', memory: 4, cores: 8 }));
    expect(t.tier).toBe('low');
    expect(t.ceiling).toBe(TIER_LEVEL.mid);
  });
  it('iPhone — всегда high (Safari не говорит ни памяти, ни видеокарты)', () => {
    expect(detectTier({ ua: IPHONE, cores: 4, memory: null, gpu: 'Apple GPU' })).toMatchObject({ tier: 'high', ceiling: 0 });
    expect(detectTier({ ua: IPHONE, cores: 2, memory: null, gpu: '' })).toMatchObject({ tier: 'high' });
    // iPadOS притворяется Mac'ом
    expect(detectTier({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', cores: 8, memory: null, gpu: 'Apple GPU' }, 5).tier).toBe('high');
  });
  it('сильный Android — high; 4 ГБ или неизвестная видеокарта — mid; 2 ГБ или Unisoc в UA — low', () => {
    expect(detectTier(dev({ gpu: 'Adreno (TM) 740', memory: 8 })).tier).toBe('high');
    expect(detectTier(dev({ gpu: 'Adreno (TM) 740', memory: 4 })).tier).toBe('mid');
    expect(detectTier(dev({ gpu: '', memory: 8 })).tier).toBe('mid');
    expect(detectTier(dev({ gpu: 'Adreno (TM) 660', memory: 2 })).tier).toBe('low');
    expect(detectTier(dev({ gpu: 'Adreno (TM) 660', cores: 4 })).tier).toBe('mid');
    expect(detectTier(dev({ ua: ANDROID.replace('K)', 'Unisoc T7250)'), gpu: '', memory: 8 })).tier).toBe('low');
  });
  it('ПК и headless-стенды без телефонного UA — по видеокарте, неизвестная — high', () => {
    expect(detectTier({ ua: DESKTOP, cores: 2, memory: 2, gpu: 'ANGLE (Mesa, llvmpipe (LLVM 20.1.2 256 bits), OpenGL ES 3.2)' }).tier).toBe('high');
    expect(detectTier({ ua: DESKTOP, cores: 8, memory: 8, gpu: 'Mali-G57' }).tier).toBe('low');
  });
});

describe('?q=…', () => {
  it('имена, буквы, номера, auto', () => {
    expect(levelParam('low')).toBe(2);
    expect(levelParam('MID')).toBe(1);
    expect(levelParam('high')).toBe(0);
    expect(levelParam('min')).toBe(3);
    expect(levelParam('l')).toBe(2);
    expect(levelParam('2')).toBe(2);
    expect(levelParam('9')).toBe(3);
    expect(levelParam('auto')).toBeNull();
    expect(levelParam(null)).toBeNull();
    expect(levelParam('')).toBeNull();
    expect(levelParam('чепуха')).toBeNull();
  });
  it('фиксирует уровень и регулятор его не трогает', () => {
    const q = new AdaptiveQuality('low', 50, { start: 0 });
    expect(q.fixed).toBe(true);
    expect(q.name).toBe('low');
    for (let i = 0; i < 60 * 20; i++) q.tick(1 / 60);
    expect(q.level).toBe(2);
  });
});

/** n секунд кадров с частотой fps (под потолком энергобюджета cap) */
const run = (q: AdaptiveQuality, fps: number, sec: number, cap = 0) => {
  for (let t = 0; t < sec; t += 1 / fps) q.tick(1 / fps, cap);
};

describe('регулятор уровней', () => {
  it('стартует с уровня устройства и вверх не выше потолка (слабый телефон — не выше mid)', () => {
    const q = new AdaptiveQuality(null, 50, { start: TIER_LEVEL.low, ceiling: TIER_LEVEL.mid });
    expect(q.name).toBe('low');
    run(q, 30, 120, 30); // ровные 30 под потолком 30 — «хорошо»
    expect(q.name).toBe('mid');
  });
  it('под потолком 30 реально 18 к/с — шагает вниз до min, на 30 — стоит', () => {
    const q = new AdaptiveQuality(null, 50, { start: TIER_LEVEL.low, ceiling: TIER_LEVEL.mid });
    run(q, 18, 20, 30);
    expect(q.name).toBe('min');
    const q2 = new AdaptiveQuality(null, 50, { start: TIER_LEVEL.mid });
    run(q2, 30, 40, 30);
    expect(q2.level).toBeLessThanOrEqual(TIER_LEVEL.mid);
  });
  it('без «качелей»: уровень, где после подъёма снова тормозило, ждёт подъёма вдвое дольше', () => {
    const q = new AdaptiveQuality(null, 50, { start: TIER_LEVEL.low, ceiling: 0 });
    const ups: number[] = [];
    let t = 0;
    q.onChange = (_l, i) => {
      if (i === TIER_LEVEL.mid) ups.push(t);
    };
    // на low — ровно, на mid — тормозит: каждый подъём на mid заканчивается падением
    const step = (sec: number) => {
      for (let k = 0; k < sec * 30; k++) {
        t += 1 / 30;
        q.tick(q.level <= TIER_LEVEL.mid ? 1 / 18 : 1 / 30, 30);
      }
    };
    step(200);
    expect(ups.length).toBeGreaterThanOrEqual(2);
    const gaps = ups.slice(1).map((x, i) => x - ups[i]);
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThan(gaps[i - 1]);
    // за 200 с — не больше 5 подъёмов (ожидание 10 → 20 → 40 → 80 с)
    expect(ups.length).toBeLessThanOrEqual(5);
  });
  it('уровни: high — как без уровней; дальше каждый не дороже предыдущего', () => {
    expect(QUALITY_LEVELS.map((l) => l.name)).toEqual(['high', 'mid', 'low', 'min']);
    for (let i = 1; i < QUALITY_LEVELS.length; i++) {
      const a = QUALITY_LEVELS[i - 1], b = QUALITY_LEVELS[i];
      expect(b.dprCap).toBeLessThanOrEqual(a.dprCap);
      expect(b.fur).toBeLessThanOrEqual(a.fur);
      expect(b.fx).toBeLessThanOrEqual(a.fx);
      expect(Number(b.cards)).toBeLessThanOrEqual(Number(a.cards));
      expect(Number(b.blur)).toBeLessThanOrEqual(Number(a.blur));
    }
  });
});

describe('мех по уровню: пряди-карточки', () => {
  it('min прячет карточки, low их оставляет', () => {
    const g = new THREE.Group();
    const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const n = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const bone = new THREE.Bone();
    const cards = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
    cards.name = 'BD_FurCards';
    cards.add(bone);
    cards.bind(new THREE.Skeleton([bone]));
    g.add(cards);
    buildFurShells(g);
    setFurQuality(g, QUALITY_LEVELS[2].fur, QUALITY_LEVELS[2].cards);
    expect(cards.visible).toBe(true);
    setFurQuality(g, QUALITY_LEVELS[3].fur, QUALITY_LEVELS[3].cards);
    expect(cards.visible).toBe(false);
    setFurQuality(g, 1, true);
    expect(cards.visible).toBe(true);
  });
});

describe('FPS-метр', () => {
  it('виден со страницы /test и в lab с ?hud, иначе — нет', () => {
    expect(fpsMeterWanted('?from=test', '', false)).toBe(true);
    expect(fpsMeterWanted('', 'https://ar.vershov.com/mvp/test/', false)).toBe(true);
    expect(fpsMeterWanted('?hud', '', true)).toBe(true);
    expect(fpsMeterWanted('?hud', '', false)).toBe(false);
    expect(fpsMeterWanted('', '', true)).toBe(false);
  });
  it('строка: частота, уровень, pixelRatio, энергобюджет', () => {
    const line = fpsLine({ fps: 27.4, quality: { name: 'low', fixed: false }, renderer: { getPixelRatio: () => 1 }, energy: { out: { mode: 'normal', renderFps: 30 } } });
    expect(line).toBe('27 к/с · low авто · pr 1.00 · 30 normal');
  });
});
