/** Сборка приложения: выбирает реализации модулей по параметрам URL и связывает их. */
import * as THREE from 'three';
import { ASSETS, loadStage } from './config';
import { asset } from './core/util';
import type { Tracker } from './tracker/types';
import { DebugTracker } from './tracker/debugTracker';
import { MindARTracker } from './tracker/mindarTracker';
import { Stage } from './stage';
import type { Character, TouchZone } from './character/types';
import type { InteractionKind } from './scenario/machine';
import { SpriteCharacter } from './character/spriteCharacter';
import { RigCat } from './character/rigCat';
import { isClip } from './character/types';
import { FxLayer } from './fx/fxLayer';
import { AwakeController } from './awake';
import { Audio } from './audio/audio';
import { VoicePlayer } from './voice/voicePlayer';
import { VoiceEngine } from './voice/engine';
import { loadContent } from './persona/content';
import { Input } from './input/input';
import { UI, posterUrl } from './ui/ui';
import { buildCatalog, catalogEnv, routeItem, type CatalogItem } from './ui/actionCatalog';
import { Suggester, VOICE_GATED, type Chip } from './scenario/suggest';
import { actionEvents, isActionId } from './scenario/actions';
import { turn } from './voice/turn';
import { Director, type ActionId } from './director';
import { HomeMode, prepareHomeFlow, type HomeHost } from './home/homeMode';
import { NAMES, normalize, matchIntent } from './voice/intents';
import { personaMeta } from './character/personaMeta';
import { CardMonitor, LumaSampler, cardScreenFrac, type CardEvent } from './tracker/cardMonitor';
import { perf, AdaptiveQuality, type QualityLevel } from './core/perf';
import { TIER_LEVEL, detectTier, readDeviceInfo, type TierDecision } from './config/perf';
import { fpsMeterWanted, mountFpsMeter } from './debug/fpsMeter';
import './ui/perf.css';
import { prefetchModel, prefetchSettled, warmModel } from './core/modelUrl';
import { variantGlb } from './character/modelVariant';
import { loadMemory } from './scenario/memory';
import { progressReady } from './progress';
import { PERSONA_IDS } from './persona/types';
import { setGlRenderer } from './core/glRenderer';
import { EnergyBudget, defaultPixelRatio, fxNeedsBoost, isMobileDevice } from './core/energy';
import { isPersonaId } from './persona/types';
import { prepareFlowMemory, runFlow } from './debug/flows';
import { feature } from './config/edition';
import { HintsController } from './ui/hints';
import { KidsOffer } from './ui/kidsOffer';
import { ServiceOnboard } from './ui/serviceOnboard';
import { SVC_ITEMS, type SvcId } from './config/onboards';
import { readSrc } from './analytics';
import { FogBoard } from './ui/fogBoard';
import { CardSearch, SEARCH_LINES } from './ui/cardSearch';
import type { CardSearchEvent } from './tracker/card/overlay';
import { QUICK_SEARCH_LINES, hintCaption, quickEntry } from './quick/entry';
import { BackgroundPause, FrameGuard, GlWatch, isIOS, retryAsync } from './boot/lifecycle';
import { errInfo, type ErrorInfo } from './boot/errors';
import { hideBootLoader, showFatal } from './boot/fatal';
import { withTimeout } from './core/net';
import { showCameraError } from './tracker/camera';

/** кот выглядывает из нижней плашки поиска карты */
const PEEK: Record<string, string> = { hooligan: 'video/sprites/hooligan/turn_front.webp', kind: 'video/sprites/kind/turn_front.webp', glitter: 'video/sprites/glitter/pose_wave.webp' };
import { APPEAR_ATTR, SwitchCooldown, cooldownMs, cutRedirect, fxAllowed, waitLabel } from './config/pilot';
import { wireSwitchCooldown } from './scenario/switchGate';
import { track } from './analytics';
import { startCardPaint, type CardPaint } from './card/paint';
import { paintBlocked } from './card/paintPlan';
import type { TomUiCtx } from './ui/tomMenu';
import { NO_LIN, NO_SHIFT, fitShift, shiftClipMatrix, shiftLin, shiftPoint, stepLin, unshiftPoint, type ShiftLin, type ViewShift } from './ui/catalogGroups';
import { ZONES } from './home/zones';
import { OrbitPointers, OrbitView, bindOrbitKeys, bindOrbitWheel, isDesktopView, isTouchDevice, noCardCameraOff, showOrbitHint, type ViewPose } from './input/orbit';

export type CharacterMode = 'sprite' | 'rig' | 'glb';
export type TrackerKind = 'card' | 'mindar' | 'debug' | '8thwall' | 'webxr' | 'nocard';

export interface AppParams {
  debug: boolean;
  tracker: TrackerKind;
  character: CharacterMode;
  asr: string | null;
  /** ?mic=auto — «слушаю сам» (по умолчанию push-to-talk) */
  mic: string | null;
}

export function readParams(search = location.search): AppParams {
  const q = new URLSearchParams(search);
  const debug = q.has('debug');
  // ?nocard — кот на столе без карты (камера фоном, ?nocard=off — без камеры): страница тестовых флоу /test
  // ?desktop — псевдоним ?nocard=off для Mac/ПК: кот на фирменном фоне, вращение мышью (src/input/orbit.ts)
  const t = (q.get('tracker') as TrackerKind) || (q.has('nocard') || q.has('desktop') ? 'nocard' : debug ? 'debug' : 'card');
  // ?char=hooligan|kind|glitter — выбор кота (3D); ?char=sprite|rig|glb — режим персонажа, как раньше
  const cq = q.get('char');
  const c = (cq && isPersonaId(cq) ? 'glb' : (cq as CharacterMode)) || 'glb';
  // микрофон: по умолчанию «слушаю всегда»; ?mic=ptt — по кнопке; выбор ребёнка/родителя запоминается
  let savedMic: string | null = null;
  try {
    savedMic = localStorage.getItem('ar.micMode');
  } catch {
    /* приватный режим */
  }
  // десктоп-просмотр: микрофон только по кнопке (браузер не спрашивает доступ при запуске)
  const mic = q.get('mic') || (isDesktopView(search) ? 'ptt' : savedMic || 'auto');
  return { debug, tracker: t, character: ['sprite', 'rig', 'glb'].includes(c) ? c : 'sprite', asr: q.get('asr'), mic };
}

/** GLB-режим грузится лениво: GLTFLoader (и Draco, если модель сжата) не попадают в основной бандл */
export async function makeCharacter(mode: CharacterMode, personaId = ''): Promise<Character> {
  if (mode === 'rig') return new RigCat();
  if (mode === 'glb') {
    const { GlbCharacter } = await import('./character/glbCharacter');
    const custom = new URLSearchParams(location.search).get('glb');
    const own = variantGlb((ASSETS.glbByPersona as Record<string, string>)[personaId] ?? ASSETS.glb);
    return new GlbCharacter(custom && /^[\w./-]+\.glb$/.test(custom) ? custom : own, ASSETS.glbAnims);
  }
  return new SpriteCharacter(ASSETS.spriteManifest);
}

/** зона → клип тычка (если у характера нет реакции на эту зону) */
const POKE_CLIP: Record<string, string> = {
  tap_cat_head: 'poke_head', tap_cat_cheek: 'poke_cheek', tap_cat_belly: 'poke_belly', tap_cat_paw: 'poke_paw', tap_cat_tail: 'poke_tail',
  poke_combo: 'offended', poke_hard: 'flinch', stroke: 'purr_stroke', stroke_long: 'hug_screen',
};
const POKE_FACE: Record<string, string> = { tap_cat_cheek: 'squished', poke_hard: 'offended', poke_combo: 'annoyed', stroke: 'purr', stroke_long: 'purr' };

export class App {
  readonly root: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  tracker!: Tracker;
  stage!: Stage;
  fx!: FxLayer;
  audio = new Audio();
  voice!: VoicePlayer;
  /** голосовой вход: микрофон, Vosk, повтор, громкость (src/voice/engine.ts) */
  engine!: VoiceEngine;
  input!: Input;
  ui!: UI;
  director!: Director;
  character!: Character;
  /** сцена пробуждения кота из карты (src/awake); feature('awake') выкл. или ?awake=0 — старое появление */
  awake: AwakeController | null = null;
  /** раскраска карты (src/card/paint.ts); feature('card.paint') выкл. — null */
  paint: CardPaint | null = null;
  /** подсказки «нажми сюда» (feature 'ui.hints', ui/hints.ts) */
  hints: HintsController | null = null;
  /** карточка «Войти в СберKids» (feature 'sberkids.offer', ui/kidsOffer.ts) */
  kidsOffer: KidsOffer | null = null;
  /** запотевшее стекло на весь экран (feature 'glass.fogDraw', ui/fogBoard.ts) */
  fogBoard: FogBoard | null = null;
  /** онборды в сервисы: Самокат, СберKids (feature 'onb.services', ui/serviceOnboard.ts) */
  onb: ServiceOnboard | null = null;
  /** когда ребёнок последний раз нажимал микрофон (подсказка загрузки распознавания — только после нажатия) */
  private micPressedAt = -1e9;
  /** детский поиск карты (feature 'intro.search', ui/cardSearch.ts) */
  cardSearch: CardSearch | null = null;
  /** быстрый вход (feature 'intro.quick', src/quick): заставка в index.html вместо онбординга; null — онбординг как был */
  readonly quick = quickEntry();
  private clock = new THREE.Clock();
  private elapsed = 0;
  fps = 0;
  private frames = 0;
  private fpsT = 0;
  onFrame: (dt: number) => void = () => {};
  /** «Мир кота» без камеры: комната-хаб, зоны, портал (src/home) */
  home!: HomeMode;
  /**
   * Уровни качества (docs/PERF.md): стартовый — по устройству (src/config/perf.ts detectTier: видеокарта, память,
   * ядра), дальше — регулятор по частоте кадров (src/core/perf.ts). ?q=low|mid|high|min — зафиксировать (lab и /test).
   */
  readonly quality: AdaptiveQuality;
  /** решение по устройству: уровень, потолок регулятора, признаки */
  readonly tier: TierDecision;
  /** строка видеокарты (WEBGL_debug_renderer_info) — в лог и FPS-метр */
  readonly gpu: string;
  /** энергобюджет (src/core/energy.ts): частота рендера и трекера по тому, что происходит; ?fps=N, ?energy=0|1 */
  readonly energy = makeEnergy();
  /** pixelRatio без адаптации: телефон 1,5…2 по экрану, ?dpr=N — вручную */
  private basePr() {
    const q = Number(new URLSearchParams(location.search).get('dpr'));
    if (q > 0) return Math.min(q, window.devicePixelRatio || 1);
    return defaultPixelRatio(this.root.clientWidth || innerWidth, this.root.clientHeight || innerHeight, window.devicePixelRatio || 1, isMobileDevice());
  }

  constructor(root: HTMLElement, readonly params: AppParams) {
    this.root = root;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: params.debug });
    // уровень качества — до первого кадра: видеокарта из контекста этого же рендерера (без лишнего холста)
    const dev = readDeviceInfo(this.renderer.getContext());
    this.gpu = dev.gpu;
    this.tier = detectTier(dev, navigator.maxTouchPoints ?? 0);
    // стенды QA/e2e (scripts/qa/page-prelude.js): уровень зафиксирован (__qaQuality, по умолчанию high) — регулятор по
    // частоте кадров на программной отрисовке и под ускорением времени (__qaSetK) снижал качество от загрузки машины
    const qaQ = (window as Window & { __qaQuality?: string }).__qaQuality;
    this.quality = new AdaptiveQuality(new URLSearchParams(location.search).get('q') ?? (qaQ && qaQ !== 'auto' ? qaQ : null), 50, { start: TIER_LEVEL[this.tier.tier], ceiling: this.tier.ceiling });
    this.renderer.setPixelRatio(Math.min(this.basePr(), this.quality.current.dprCap));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.className = 'gl';
    setGlRenderer(this.renderer);
    // WebXR рисует кадры сессии сам — пропускать их нельзя
    if (params.tracker === 'webxr') this.energy.enabled = false;
    this.glWatch.attach(this.renderer.domElement);
  }

  /** ошибки кадра, старта, загрузки → аналитика без текста (main.ts подставляет ErrorReporter, src/boot/errors.ts) */
  reportError: (e: ErrorInfo) => void = () => {};

  /**
   * Готовность init (ARCH-01): «Открыть камеру» в MVP видна сразу, а кот ещё грузится — wake() ждёт этот промис
   * (кнопка «Кот просыпается…»), а не падает на this.input. Отклоняется, если старт не удался (экран сбоя — main.ts).
   */
  private bootResolve: () => void = () => {};
  private bootReject: (e: unknown) => void = () => {};
  readonly bootReady: Promise<void> = new Promise<void>((res, rej) => {
    this.bootResolve = res;
    this.bootReject = rej;
  });
  bootDone = false;

  /**
   * Потеря WebGL-контекста (ARCH-11, AR-04; iOS при нехватке памяти и после долгого фона): кадр на паузе, тост; вернулся —
   * качество и шейдеры заново; не вернулся за 5 с видимого времени — экран «Кот уснул» → перезагрузка (память кота
   * на сервере и в localStorage).
   */
  readonly glWatch = new GlWatch({
    lost: () => {
      console.warn('[gl] контекст WebGL потерян');
      track('gl_lost', { restored: 0, sec: performance.now() / 1000, ph: this.director?.state.phase });
      this.director?.log('WebGL: контекст потерян — кадр на паузе');
      this.ui?.toast('Кот переодевается… секундочку', 3000);
    },
    restored: (ms) => {
      track('gl_lost', { restored: 1, ms, sec: performance.now() / 1000, ph: this.director?.state.phase });
      this.director?.log(`WebGL: контекст вернулся за ${Math.round(ms)} мс`);
      this.blankDrawn = false;
      this.applyQuality(this.quality.current, this.quality.level);
      if (this.stage && this.tracker) {
        try {
          void this.renderer.compileAsync(this.scene, this.tracker.camera).catch(() => undefined);
        } catch {
          /* скомпилирует первый кадр */
        }
      }
    },
    giveUp: () => showFatal('gl_lost'),
    timeoutMs: 5000,
    visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
  });

  /**
   * Кадр не рвётся из-за одной подсистемы (ARCH-04): упавшая секция молчит 1 с, рендер идёт; кот или рендер падают
   * 5 раз подряд — экран «Кот задумался» с перезагрузкой. Ошибка — в аналитику (без текста), не чаще раза на секцию.
   */
  private guard = new FrameGuard({
    report: (sec, e) => {
      console.error(`[frame] ${sec}:`, e);
      this.reportError(errInfo('frame', e, sec));
    },
    fatal: (sec) => {
      console.error(`[frame] ${sec} падает раз за разом — экран «Разбудить»`);
      showFatal('frame');
    },
  });
  /** вкладку скрыли — звук, микрофон и камера на паузе (ARCH-10) */
  bgPause: BackgroundPause | null = null;

  async init() {
    try {
      await this.initSteps();
    } catch (e) {
      this.bootReject(e);
      this.bootReady.catch(() => undefined);
      throw e;
    }
  }

  private async initSteps() {
    const p = this.params;
    // быстрый вход: модель кота и движения — первыми, сразу со старта (раньше — после контента и озвучки);
    // ребёнок за это время читает заставку и даёт разрешения
    if (this.quick) this.prefetchCat('high');
    prepareHomeFlow(); // ?flow=home — без знакомства, до режиссёра (src/home)
    this.quality.onChange = (lvl, i, why) => this.applyQuality(lvl, i, why);
    console.info(`[perf] уровень ${this.quality.name}${this.quality.fixed ? ' (?q)' : ''}: устройство ${this.tier.tier} [${this.tier.why.join(' ')}], потолок ${this.tier.ceiling}, gpu «${this.gpu || '?'}»`);
    // FPS-метр: только со страницы /test (from=test) и в lab с ?hud
    if (fpsMeterWanted(location.search, document.referrer)) mountFpsMeter(this);
    document.addEventListener('visibilitychange', () => this.quality.pause());
    // энергобюджет: поворот телефона (гироскоп; на iOS — после разрешения «Движение и ориентация»)
    window.addEventListener('devicemotion', (e) => {
      const r = e.rotationRate;
      if (r && r.alpha != null) this.energy.gyroSample(Math.hypot(r.alpha ?? 0, r.beta ?? 0, r.gamma ?? 0), performance.now());
    });
    if (p.debug) {
      const bg = document.createElement('div');
      bg.className = 'debug-bg';
      this.root.appendChild(bg);
    }
    this.root.appendChild(this.renderer.domElement);
    this.tracker = await this.makeTracker(p.tracker);
    // быстрый вход: нажали «Узнать, кто там» — камера сразу, пока догружаются кот и сценарий
    this.quick?.preWake(() => this.preWakeCamera());
    this.tracker.attachRenderer?.(this.renderer);
    this.scene.add(this.tracker.anchor);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.2));
    const dir = new THREE.DirectionalLight(0xffffff, 1.6);
    dir.position.set(0.5, 1, 1);
    this.scene.add(dir);

    this.stage = new Stage(this.scene, this.tracker, loadStage());
    this.stage.constrainToCard = !this.tracker.capabilities.worldTracking;
    this.fx = new FxLayer(this.root);
    this.fx.attachScene(this.renderer.domElement);
    this.applyQuality(this.quality.current, this.quality.level, 'старт');
    this.voice = new VoicePlayer(this.audio);
    this.engine = new VoiceEngine(this.audio, this.voice, { asr: p.asr, mode: p.mic, grammar: new URLSearchParams(location.search).get('grammar') !== '0' });
    // быстрый старт: онбординг ждёт только контент и манифест озвучки; звуки эффектов (~0,3 МБ) догружаются
    // за ним (до «Открыть камеру» их не играем), модель — сразу как онбординг на экране
    // Быстрый вход: звуки эффектов — после байтов кота (модель и стартовые движения первыми делят полосу с кодом и
    // трекером; до посадки эффекты не звучат); сценарий их не ждёт
    // Audio.load не бросает (ARCH-07): нет звуков эффектов — играем без них
    const sfx = (this.quick ? prefetchSettled().then(() => this.audio.load(ASSETS.sfx)) : this.audio.load(ASSETS.sfx)).catch(() => false);
    // манифест озвучки — не дольше 8 с (ARCH-06): нет — пузыри без голоса; придёт позже — голос появится сам
    const voiceReady = withTimeout(this.voice.load(ASSETS.voice), 8000, 'voice_manifest').catch((e) => console.warn('[voice] манифест озвучки не успел — пока без голоса', e));
    const [content] = await Promise.all([loadContent(), voiceReady]);

    const catEnv = catalogEnv(content.intents, content.dialogs.triggers);
    this.ui = new UI(this.root, {
      onWake: () => void this.wake(),
      onMicDown: () => {
        this.micPressedAt = performance.now();
        clearInterval(this.tapTimer);
        this.engine.pttDown();
      },
      onMicUp: () => this.engine.pttUp(),
      onMicTap: () => this.tapListen(),
      onSuggest: (c) => {
        this.kidsOffer?.noteAction();
        this.runChip(c);
      },
      onReanchor: () => this.reanchor(),
      onMicMode: (m) => {
        this.engine.setMode(m);
        if (m === 'auto') this.engine.resumeAuto();
        this.ui.setMicMode(m);
        this.ui.toast(m === 'auto' ? 'Кот слушает всё время — просто говори' : 'Держи кнопку и говори', 2200);
      },
      onChip: (t) => {
        this.input.activity();
        this.engine.handleText(t, 'chip');
      },
      // имя из поля ввода: как голосом — кот произносит и запоминает только имя из словаря
      onName: (n) => {
        const known = NAMES.get(normalize(n));
        this.director.dispatch({ type: 'name', name: known ?? n.trim(), known: !!known });
      },
      onAction: (id) => {
        this.input.activity();
        this.suggest.note(id);
        this.director.action(id as ActionId);
      },
      // каталог «Что умеет кот»: только то, что работает у текущего характера; тап — как кнопка или как сказанная фраза
      // новые мини-игры — только когда их начало озвучено (иначе игра идёт молча: director.hasVoiced('rps_start'))
      catalog: () => (this.director ? { who: this.director.persona.name, sections: this.withHome(this.voicedOnly(buildCatalog(this.director.persona, catEnv))) } : null),
      onCatalogPick: (item) => this.runCatalogItem(item),
      // лист каталога открыт — кот уезжает в область над ним (ui/catalogGroups.ts fitShift), закрыт — обратно
      onCatalogLayout: (free) => this.setShiftArea(free),
      extraItems: () => this.extraItems(),
      // меню «как у Тома» (ui/tomMenu.ts): комната дома, сон, раскраска, сцены — колонки прячутся на время сцен
      uiContext: () => this.uiContext(),
      onSkipName: () => this.director.dispatch({ type: 'skip_name' }),
      onShakeButton: () => this.input.simulateShake(),
      onKids: () => {
        track('sberkids_click', { kind: 'open' });
        this.ui.showKids(true, ASSETS.sberKidsUrl);
      },
      onMute: (m) => {
        this.audio.setMuted(m);
        this.voice.muted = m;
        if (m) this.voice.cancel();
      },
    }, { micSupported: this.engine.asr.supported, posterUrl: posterUrl() });
    perf.mark('ui');
    hideBootLoader(); // онбординг на экране — статичный лоадер index.html не нужен
    // быстрый вход: онбординг UI не показываем — экран один, заставка (src/quick/splash.ts)
    if (this.quick) this.ui.root.querySelector('.start')?.classList.add('hidden');
    // модель выбранного характера и библиотека движений: качаются, пока ребёнок листает онбординг
    // (код 3D-персонажа — параллельно, а не после звуков и режиссёра)
    this.prefetchCat('high');
    this.ui.setMicMode(this.engine.mode);
    if (this.desktopView) this.ui.setWakeLabel('Позвать кота'); // без камеры: кнопка не обещает камеру
    if (typeof (this.tracker as unknown as { reanchor?: unknown }).reanchor === 'function') this.tracker.onFound(() => this.ui.showReanchor(true));
    this.catEnv = catEnv;

    // пузырь реплик держится над котом / сбоку от головы, не закрывая морду
    // (с учётом сдвига кота из-под листа каталога)
    this.ui.catRect = () => {
      const r = this.rawCatRect();
      const v = this.shift;
      if (!r || v === NO_SHIFT) return r;
      const t = shiftPoint(v, r.cx, r.top), b = shiftPoint(v, r.cx, r.bottom), hd = shiftPoint(v, r.cx, r.headY);
      return { top: t.y, bottom: b.y, cx: t.x, headY: hd.y, half: r.half * v.s };
    };
    this.bindVoice();

    await progressReady(); // память с сервера (≤ 1,5 с от старта страницы; обычно уже готова к этому моменту)
    prepareFlowMemory(); // ?flow=… — без знакомства, сразу игра (src/debug/flows.ts)
    // редакция (config/edition.ts): пробуждение в MVP; выключатель — feature('awake') / ?awake=0 (OFF_SWITCH)
    if (feature('awake') && new URLSearchParams(location.search).get('awake') !== '0') {
      this.awake = new AwakeController({
        anchor: this.tracker.anchor, aspect: this.tracker.aspect, stage: this.stage, character: () => this.character ?? null, audio: this.audio,
        root: this.root, camera: this.tracker.camera, renderer: this.renderer, log: (s) => this.director?.log(s), persona: () => this.director.persona.id,
      });
      // быстрый вход: звуки пробуждения — сразу за байтами кота (сцена может начаться, как только кот готов: карту
      // ищем параллельно), а не после его разбора
      if (this.quick) void prefetchSettled().then(() => this.awake?.sounds.load());
      // свечение, искры и «Ого!» при находке карты — теперь в сцене пробуждения
      const ov = (this.tracker as unknown as { overlay?: { quiet: boolean } }).overlay;
      if (ov) ov.quiet = true;
    }
    this.director = new Director({
      awake: this.awake ?? undefined,
      tracker: this.tracker, stage: this.stage, fx: this.fx, audio: this.audio, voice: this.voice, ui: this.ui,
      content, glCanvas: this.renderer.domElement, size: () => ({ w: this.root.clientWidth, h: this.root.clientHeight }),
      // окно ответа: кот спросил — микрофон слушает сам ms (mode 'echo' — повтор: запись без распознавания)
      listen: (ms, mode) => this.engine.listenFor(ms, mode),
      stopListen: () => this.engine.stopListen(),
      expect: (ms, mode) => this.engine.expect(mode, ms),
      voiceIn: () => this.engine.voiceIn(),
      whenAsrReady: (ms) => this.engine.whenAsrReady(ms),
    });
    this.applyEdition();
    // модель не пришла и после повторов (ARCH-02) — старт не удался: экран «Кот не проснулся» (main.ts), а не невидимый
    // кот с голосом
    if (!(await this.setCharacterMode(p.character))) throw Object.assign(new Error('модель кота не загрузилась'), { bootWhy: 'model' });
    this.awake?.warm(this.scene); // шейдеры и текстуры сцены пробуждения — заранее (без рывка на «ПУФ»)
    if (!this.quick) await sfx;
    perf.mark('char');
    this.wireFx();
    // озвучка: манифест текущего характера и первые реплики сценария — заранее
    this.voice.preloadEvents(this.director.persona.id, ['point_camera', 'meet_card', 'meet_congrats', 'ask_name', 'nice_name', 'no_name', 'meet_self', 'meet_skills', 'welcome_back']);
    // фоновая докачка всех вариантов реплик — после посадки кота (+1,5 с), не во время поиска карты и «ПУФ» (iPhone 22.11)
    this.voice.holdBackground(true);
    const bgOpen = () => setTimeout(() => this.voice.holdBackground(false), 1500);
    const offBg = this.director.on('phase', (ph) => ph !== 'start' && ph !== 'scanning' && ph !== 'appear' && (offBg(), bgOpen()));
    setTimeout(() => this.voice.holdBackground(false), 45_000);

    this.input = new Input(this.fx.canvas, {
      zoneAt: (x, y, coarse) => this.zoneAt(x, y, coarse),
      tryPeel: (x, y) => this.fx.beginPeel(x, y),
      fxDown: (x, y) => this.fx.pointerDown(x, y),
      fxMove: (x, y, px, py) => this.fx.pointerMove(x, y, px, py),
      fxUp: (x, y) => this.fx.pointerUp(x, y),
      isChoiceSticker: (x, y) => !!this.fx.stickerAt(x, y)?.choice,
    });
    this.bindInput();
    this.setupOrbit();
    this.home = new HomeMode({
      root: this.root, scene: this.scene, renderer: this.renderer, tracker: this.tracker as unknown as HomeHost['tracker'], stage: this.stage,
      director: this.director as unknown as HomeHost['director'], character: () => this.character, ui: this.ui, audio: this.audio,
      energy: this.energy, suggest: () => this.kickSuggest(), fx: this.fx,
    });
    // кот спит в кровати (src/home/bedFlow.ts): касания — к кровати (бормочет, ворочается), а не «А? Я не спал!»
    // раскраска карты: касания по коту, пока он рисует, — съедены (кисть не бросает)
    this.director.touchGate = (k, c) => !!this.paint?.onTouch() || this.home.onTouch(k, c);
    this.wireUx();
    this.home.runFlow(new URLSearchParams(location.search));
    // чипы кота и подсказка (scenario/suggest.ts): по событиям режиссёра (фаза, лог = любое событие сценария),
    // пока идёт игра — ещё и шагом 330 мс (пороги тишины). В дрёме, вне игры и в скрытой вкладке опрос стоит
    this.director.on('log', () => this.kickSuggest());
    this.director.on('phase', (ph) => {
      if (ph === 'play' || ph === 'free') this.ui.setPlaying();
      this.kickSuggest();
    });
    document.addEventListener('visibilitychange', () => this.kickSuggest());
    this.kickSuggest();
    this.bindBackground();
    this.bindResize();
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
    runFlow(this);
    // готово: ранний тап (MVP) дождался — wake идёт дальше; быстрый вход будит сразу (без лишнего ожидания)
    this.bootDone = true;
    this.bootResolve();
    // быстрый вход: нажатие на заставке (раньше или сейчас) → wake
    this.quick?.ready({ wake: () => void this.wake(), log: (s) => this.director.log(s) });
  }

  /** модель кота (по памяти/адресу) и библиотека движений — в загрузку заранее; повторный вызов ничего не качает */
  private prefetchCat(priority: 'high' | 'low') {
    if (this.params.character !== 'glb' || new URLSearchParams(location.search).get('glb')) return;
    const sp = new URLSearchParams(location.search), qc = sp.get('cat') ?? sp.get('char');
    const own = (ASSETS.glbByPersona as Record<string, string>)[(isPersonaId(qc) ? qc : loadMemory().persona) ?? PERSONA_IDS[0]];
    if (own) prefetchModel(variantGlb(own), priority);
    prefetchModel(ASSETS.glbAnims, priority);
    void import('./character/glbCharacter').catch(() => undefined);
    // транскодер текстур KTX2 — параллельно с моделью (иначе он ждёт конца её загрузки)
    void import('./character/gltfLoad').then((m) => m.warmTranscoder()).catch(() => undefined);
  }

  /** слой эффектов: звук, точки кота, лог, характер (палитра, fxTuning, наклейки из content/src/*.meta.json) */
  private wireFx() {
    const fx = this.fx;
    fx.onSound = (id, v) => this.audio.play(id, v ?? 1);
    fx.onLog = (m) => this.director.log(m);
    fx.anchorFn = (n) => {
      const a = this.stage.anchorScreen(n, this.root.clientWidth, this.root.clientHeight);
      const v = this.shift;
      if (v === NO_SHIFT) return a;
      const p = shiftPoint(v, a.x, a.y);
      return { ...a, x: p.x, y: p.y, s: a.s * v.s };
    };
    // голос: уровень микрофона для echo_wave; «ушки» у кнопки, пока кот слушает; волна у уха в режиме повтора
    fx.levelFn = () => (this.engine?.mic.isOpen ? this.engine.mic.level : 0);
    let listening = false, echo = false;
    this.engine?.on('state', (st) => {
      if (st.listening !== listening) {
        listening = st.listening;
        // «ушки» у кнопки — CSS (ui.setEars), а не эффект на полноэкранном холсте: тот перерисовывался бы каждый кадр,
        // пока кот слушает (в режиме «слушаю всегда» — почти всё время)
        this.ui.setEars(listening);
      }
      const e = st.echo !== 'off';
      if (e !== echo) {
        echo = e;
        if (echo) fx.play('echo_wave');
        else fx.stop('echo_wave');
      }
    });
    fx.glassCatHook = (ms) => {
      const poster = this.character.posterImage();
      if (poster) {
        this.stage.hideFor(ms);
        return poster;
      }
      if (!this.stage.atGlass) {
        this.stage.setMode('glass');
        setTimeout(() => {
          if (this.tracker.isTracking || this.tracker.capabilities.worldTracking) this.stage.setMode('card');
        }, ms);
      }
      return null;
    };
    // все наклейки отклеили пальцем: праздник; если экран был заклеен для смены образа — как встряска
    fx.onAllStickersGone = () => {
      const switching = this.director.state.phase === 'switching';
      this.director.interaction('stickers_all_gone' as InteractionKind);
      if (switching) this.director.interaction('shake');
    };
    fx.onStickerSeries = () => {
      if (!this.stage.walking) this.character.play('sticker_slap');
    };
  }
  private lastPersona = '';
  /** смена характера (её делает director) → графика: эффекты и скин */
  private syncPersona() {
    const p = this.director.persona;
    if (p.id === this.lastPersona) return;
    const changed = !!this.lastPersona;
    this.lastPersona = p.id;
    // в 3D у каждого характера своя модель: подменяем, движения общие (anims_v1.glb)
    if (changed && this.charMode === 'glb' && !new URLSearchParams(location.search).get('glb'))
      void this.setCharacterMode('glb').catch((e) => {
        console.error('[character] смена кота', e);
        this.reportError(errInfo('rejection', e, 'cat_switch'));
      });
    const meta = personaMeta(p.id);
    this.fx.setPersona({ palette: p.palette ?? meta.palette, fxTuning: meta.fxTuning, stickers: p.stickers?.length ? p.stickers : meta.stickers });
  }

  /** голосовой вход ↔ интерфейс и режиссёр (только события) */
  private bindVoice() {
    const e = this.engine;
    let lastState = '';
    e.on('interim', (t) => this.ui.micHintText(t));
    e.on('state', (s) => {
      // индикатор на кнопке: слушаю / думаю / не слышу (без текста в пузыре — только сама кнопка)
      this.ui.micStatus(s.status);
      const k = `${s.asrState}|${s.listening}|${Math.round(s.modelProgress * 20)}|${s.echo}`;
      if (k === lastState) return;
      lastState = k;
      this.ui.setListening(s.asrState === 'listening');
      // 99 % — архив скачан, дальше Vosk распаковывает его в своём воркере (на iPhone — десятки секунд): «99 %» висело
      // всё это время поверх поиска карты (запись 18.11). Процент — только пока качаем, распаковка — молча
      // запись 20.11: «Загружаю распознавание… N%» висело минуту над чипами, пока ребёнок играл кнопками. Теперь текст —
      // только если ребёнок нажал микрофон (≤ 10 с назад), иначе — тихое кольцо загрузки на самой кнопке микрофона
      if (s.asrState === 'loading') {
        const asked = performance.now() - this.micPressedAt < 10_000;
        this.ui.micLoading(s.modelProgress < 0.99 ? s.modelProgress : null);
        if (asked) this.ui.micHintText(s.modelProgress < 0.99 ? `Кот учится слушать… ${Math.round(s.modelProgress * 100)}%` : '');
      } else this.ui.micLoading(null);
      if (s.asrState === 'loading') {
        /* см. выше */
      } else if (s.asrState === 'listening') this.ui.micHintText(s.echo !== 'off' ? 'Говори — повторю!' : 'Слушаю…');
      else if (s.asrState === 'error')
        // нет модели / нет микрофона — один тост (событие asr_down / mic_denied ниже), подсказка не мигает на каждой фразе
        this.ui.micHintText(s.micDenied || /no-model/.test(s.lastEvent) ? '' : 'Не расслышал, попробуй ещё', 'info');
      else if (s.echo === 'waiting') this.ui.micHintText('Говори — повторю!');
      if (s.asrState === 'idle' && !s.listening && s.echo === 'off') this.ui.micLevel(0);
    });
    // уровень микрофона на кнопке — в frame() (micLevelTick): ≤ 10 раз в секунду и только при заметном изменении;
    // раньше — отдельный requestAnimationFrame-цикл, крутившийся 60 раз в секунду всегда, даже в дрёме
    e.on('state', (s) => {
      this.voiceBusy = s.catSpeaking || s.listening;
      if (s.listening) this.energy.activity(performance.now(), false);
    });
    e.on('text', ({ text, source }) => {
      this.energy.activity(performance.now());
      if (source === 'asr') this.ui.micHintText(`«${text}»`);
      this.input?.activity();
      // дома: «спать», «просыпайся», да/нет на «вздремнём?» — кровати (src/home/bedFlow.ts); «грустно/страшно» — режиссёру
      const safety = /^(sad|scared)$/.test(matchIntent(text).intent);
      if (this.home?.onText(text, safety)) return;
      this.director.text(text);
    });
    e.on('event', ({ id, data }) => {
      this.director.log(`🎙 ${id}${data ? ' ' + JSON.stringify(data) : ''}`);
      // голос недоступен — сказать один раз за сессию (движок шлёт каждое событие однажды)
      if (id === 'asr_down') this.ui.toast('Голос пока не работает — жми кнопки', 5000);
      if (id === 'mic_denied') this.ui.toast('Нет доступа к микрофону — жми кнопки', 5000);
      if (id === 'asr_down') track('mic_issue', { reason: 'asr_down', ctx: this.audio.ctx?.state });
      // ребёнок заговорил, а кот ещё не умеет слушать (модель качается / распаковывается) — одна подсказка над кнопкой
      if (id === 'asr_wait' && this.director.state.appeared) {
        const p = Number(data?.progress ?? 0);
        this.ui.micHintText(p > 0.02 && p < 0.99 ? `Кот ещё учится слушать… ${Math.round(p * 100)}% Пока жми кнопки` : 'Кот ещё учится слушать — пока жми кнопки');
      }
      if (id === 'mic_health') this.onMicHealth(String(data?.health ?? ''), data ?? {});
      // громкость без распознавания → реакции кота (events.json: loud, whisper, clap)
      if ((id === 'loud' || id === 'whisper' || id === 'clap') && this.director.state.appeared) this.director.interaction(id);
    });
    e.on('clip', ({ name }) => {
      if (isClip(name) && !this.stage.walking) this.character.play(name);
    });
    e.echoPreset = () => {
      const v = this.director.persona.voice;
      return { echoPitchSemitones: v.echoPitchSemitones ?? 5, echoRate: v.echoRate ?? 1 };
    };
  }

  /**
   * Микрофон открыт, а звук не идёт (MicInput.health): в аналитику — причина (раз за сессию на причину); ребёнку —
   * подсказка «кот тебя не слышит», если так держится 3 с и кот уже на карте: не чаще раза в минуту, не больше 2 за сессию.
   * Касание будит звук на iPhone (Audio: pointerdown → resume) — потому и «нажми на кота».
   */
  private micIssues = new Set<string>();
  private micDeafTimer = 0;
  private micDeafHints = 0;
  private micDeafAt = -1e9;
  private onMicHealth(h: string, data: Record<string, unknown>) {
    clearTimeout(this.micDeafTimer);
    if (h === 'ok' || h === 'closed') return;
    const reason = h === 'silent' ? `silent_${data.why ?? 'x'}` : h === 'ctx' ? `ctx_${data.state ?? 'x'}` : h;
    if (!this.micIssues.has(reason)) {
      this.micIssues.add(reason);
      track('mic_issue', { reason, ctx: data.ctx, node: data.node, ms: data.upMs, sr: data.sr });
    }
    this.micDeafTimer = window.setTimeout(() => {
      const now = performance.now();
      if (this.engine.mic.health === 'ok' || !this.director.state.appeared) return;
      if (this.micDeafHints >= 2 || now - this.micDeafAt < 60_000) return;
      this.micDeafHints++;
      this.micDeafAt = now;
      this.ui.micHintText('Кот тебя не слышит — нажми на кота или на микрофон', 'warn');
    }, 3000);
  }

  // ───────────── чипы кота, каталог, микрофон «я говорю» ─────────────
  /** что кот предлагает (до двух чипов) и подсказка в пузыре */
  readonly suggest = new Suggester((id) => this.ui?.tried.mark(id));
  private catEnv: ReturnType<typeof catalogEnv> | null = null;
  private availCache: { persona: string; map: Map<string, { label: string; icon: string }> } | null = null;
  private available() {
    const p = this.director.persona;
    if (this.availCache?.persona !== p.id) {
      const map = new Map<string, { label: string; icon: string }>();
      if (this.catEnv) for (const s of buildCatalog(p, this.catEnv)) for (const it of s.items) if ('action' in it.run) map.set(it.id, { label: it.label, icon: it.icon });
      this.availCache = { persona: p.id, map };
    }
    return this.availCache.map;
  }
  /**
   * Прогрев озвучки (iPhone 20.11: «озвучка запаздывает» — запись качалась и декодировалась после нажатия): все варианты
   * реплик действий кота — сжатыми в кэш при смене кота, реплики двух чипов, которые кот сейчас предлагает, — сразу
   * декодированными. Лимиты памяти — VoicePlayer (декодированные 12 МБ LRU, сжатые 6 МБ).
   */
  private warmKey = '';
  private warmPersona = '';
  private warmVoice(chips: Chip[]) {
    const v = this.voice as typeof this.voice & { warmEvents?: (p: string, ev: string[], o?: { fetch?: number; decode?: number }) => void };
    if (!v.warmEvents) return;
    const pid = this.director.persona.id;
    if (this.warmPersona !== pid) {
      this.warmPersona = pid;
      const evs = new Set<string>(['hello_new', 'invite', 'yes', 'no', 'tap_cat', 'tap_screen', 'double_tap', 'swipe']);
      for (const id of this.available().keys()) if (isActionId(id)) actionEvents(id).forEach((e) => evs.add(e));
      v.warmEvents(pid, ['hello_new', 'invite'], { fetch: 6, decode: 1 });
      v.warmEvents(pid, [...evs], { fetch: 6, decode: 0 });
    }
    const acts = chips.flatMap((c) => ('action' in c.run && isActionId(c.run.action) ? actionEvents(c.run.action) : []));
    const key = `${pid}:${acts.join(',')}`;
    if (key === this.warmKey || !acts.length) return;
    this.warmKey = key;
    v.warmEvents(pid, acts, { fetch: 6, decode: 6 });
  }
  private voiced(ev: string) {
    const d = this.director as unknown as { hasVoiced?: (e: string) => boolean };
    return d.hasVoiced ? d.hasVoiced(ev) : true;
  }
  private voicedOnly(secs: ReturnType<typeof buildCatalog>) {
    return secs
      .map((s) => ({ ...s, items: s.items.filter((it) => !('action' in it.run) || !VOICE_GATED[it.run.action] || this.voiced(VOICE_GATED[it.run.action])) }))
      .filter((s) => s.items.length);
  }
  private sugTimer = 0;
  private sugKick = false;
  /** пересчитать чипы как можно скорее (события режиссёра идут пачками — один пересчёт на пачку) */
  private kickSuggest() {
    if (this.sugKick) return;
    this.sugKick = true;
    clearTimeout(this.sugTimer);
    this.sugTimer = window.setTimeout(() => this.suggestLoop(), 0);
  }
  private suggestLoop() {
    this.sugKick = false;
    clearTimeout(this.sugTimer);
    this.sugTimer = 0;
    if (document.hidden) return; // вкладку вернули — visibilitychange
    const d = this.director;
    this.suggestTick();
    const playing = d.state.phase === 'play' || d.state.phase === 'free';
    // дрёма: чип «Разбуди меня» не меняется, пока кот не проснётся (пробуждение — событие режиссёра);
    // вне игры чипов нет (вход в игру — событие phase)
    if (d.dozing || !playing) return;
    this.sugTimer = window.setTimeout(() => this.suggestLoop(), 330);
  }
  /** подсказка этой тишины уже показана (голосом или пальцем) */
  private hintOn = false;
  private suggestTick() {
    const d = this.director;
    if (!d || !this.ui) return;
    const st = d.state, now = performance.now();
    const dlg = st.dialog;
    const node = dlg ? d.cfg.dialogs.dialogs[dlg.id]?.nodes[dlg.node] : undefined;
    // варианты ответа мини-игры (если режиссёр их знает: угадай эмоцию, камень-ножницы-бумага, повтори движение)
    const gc = (d as unknown as { gameChoices?: () => { game: string; options: { id: string; label: string }[] } | null }).gameChoices?.() ?? null;
    const r = this.suggest.update({
      now, phase: st.phase, appeared: st.appeared, game: gc ? { id: gc.game, options: gc.options } : null,
      dialog: dlg ? { id: dlg.id, node: dlg.node, listening: !!dlg.listening, expect: Object.keys(node?.on ?? {}) } : null,
      paused: st.paused, dozing: d.dozing, speaking: d.queue.busy || this.voice.speaking,
      quietMs: d.ladder.quietFor(now), visits: st.visits, available: this.available(), tried: (id) => this.ui.tried.has(id),
      voiced: (ev) => this.voiced(ev),
    });
    const chips = this.home ? this.home.chips(r.chips) : r.chips;
    this.warmVoice(chips);
    // раскраска карты: чипы предложения «Раскрась! / Не сейчас»; пока кот рисует или открыт лист цветов — без чипов
    this.ui.setSuggestions(this.paint ? this.paint.chips(chips) : chips);
    // подсказка — один раз на тишину и без немого пузыря: в первые визиты кот говорит её озвученной репликой
    // («Погладь меня пальцем или нажми кнопку внизу», событие help) — чипы подпрыгивают; голоса нет
    // (или визит не первый, кот и так предлагает занятия лестницей тишины) — палец стучит по чипу
    const want = !!r.hint && !this.ui.isCatalogOpen;
    if (want && !this.hintOn) {
      this.hintOn = true;
      const voiced = r.hintFirst && d.sayHint();
      this.ui.nudge(voiced ? 'soft' : 'finger', r.hint!);
      d.log(`подсказка: ${voiced ? 'голосом (help)' : 'палец на чипе'} — ${r.hint}`);
    } else if (!want && this.hintOn) {
      this.hintOn = false;
      this.ui.nudge(null);
    }
  }
  /** чип кота: действие — как кнопка каталога, фраза — как сказанная голосом */
  runChip(c: Chip) {
    this.input.activity();
    if (c.id.startsWith('home:')) return void this.home.act(c.id);
    if (c.id.startsWith('paint:')) return void this.paint?.act(c.id);
    if ('action' in c.run) {
      this.suggest.note(c.run.action);
      this.director.action(c.run.action);
    } else this.engine.handleText(c.run.say, 'chip');
  }
  /**
   * Срез редакции (config/edition.ts → config/pilot.ts) и воронка (src/analytics): точки входа одним местом.
   * pilot.catalog — команда вырезанного действия голосом → «Давай лучше …» пузырём с голосом (pilot_cut) + чипы замены;
   * pilot.switchCooldown — смена кота не чаще раза в 3 мин («Чуть позже!»); pilot.fx — белый список эффектов.
   */
  readonly switchCooldown = new SwitchCooldown(cooldownMs(typeof location !== 'undefined' ? location.search : ''));
  private applyEdition() {
    const d = this.director;
    // пузыри среза и «Чуть позже» — через режиссёра: одинаковый не чаще раза в 8 с (оркестратор, запись 20.11)
    const bubble = (text: string) => d.bubble(text, 3500);
    const laterGate = feature('pilot.switchCooldown') ? wireSwitchCooldown(d, this.switchCooldown, () => performance.now(), () => this.syncSwitchWait()) : null;
    if (laterGate) window.setInterval(() => this.syncSwitchWait(), 1000);
    this.wireOrchestrator();
    if (feature('pilot.catalog') || feature('pilot.switchCooldown'))
      d.intentGate = (h) => {
        if (laterGate?.(h.type, !!h.button)) return true;
        if (!feature('pilot.catalog')) return false;
        const av = this.available();
        const r = cutRedirect(d.persona.id, h.type, (id) => av.get(id)?.label);
        if (!r) return false;
        d.log(`«${h.type}» — нет в наборе пилота (${r.cut}) → ${r.chips.join(', ')}`);
        // фирменное первым чипом — запись pilot_cut: пузырь вместе с голосом (без записи — немой, как раньше)
        if (r.event) d.voicedBubble(r.event, r.text);
        else bubble(r.text);
        this.suggest.prefer(r.chips, performance.now());
        this.kickSuggest();
        return true;
      };
    if (feature('pilot.fx')) d.fxGate = (pid, fx) => fxAllowed(pid, fx);
    // фирменный предмет при появлении кота (из карты и после выбора листом): скейт / какао / зеркальце
    if (feature('cat.attrs')) d.appearAttr = (p) => APPEAR_ATTR[p] ?? null;
    // воронка: игры, имя (только факт), смена кота, карта найдена / потеряна, СберKids
    d.on('game', (g) => track(g.start ? 'game_start' : 'game_end', { id: g.id }));
    d.on('named', () => track('named', {}, true));
    let firstPersona = true;
    d.on('persona', (id) => {
      if (!firstPersona) track('cat_switch', { to: id });
      firstPersona = false;
    });
    let lost = 0;
    this.tracker.onFound(() => track('card_landed', { ms: performance.now() }, true));
    this.tracker.onLost(() => track('card_lost', { count: ++lost }));
    // раскраска карты (src/card/paint.ts): предложение кота, лист цветов, рисунок на карте, память
    if (feature('card.paint'))
      this.paint = startCardPaint({
        root: this.root, tracker: this.tracker, stage: this.stage, director: d, ui: this.ui, audio: this.audio,
        character: () => this.character ?? null, home: () => this.home ?? null, awakeActive: () => !!this.awake?.active,
        kickSuggest: () => this.kickSuggest(), log: (s) => d.log(s),
      });
  }

  /**
   * Кулдаун смены кота виден на кнопке: «Другой кот» (каталог, колонка, чип) — приглушена, с таймером «2:41» до
   * доступности (запись 21.11: «при второй смене кота не открывался выбор» — кнопка молчала 3 мин).
   */
  private syncSwitchWait() {
    const ms = this.switchCooldown.wait(performance.now());
    this.ui.setActionWait('other', ms > 0 ? waitLabel(ms) : null, ms > 0 ? `Другой кот будет через ${waitLabel(ms)}` : null);
  }

  /**
   * Оркестратор режиссёра (scenario/orchestrator.ts): сцены снаружи — пробуждение, переход в дом и обратно, раскраска,
   * сон в кровати. Пока они идут, кнопки ждут в очереди; раскраску и сон кнопка мягко заканчивает (дорисовать сразу /
   * разбудить), переходы и пробуждение — дожидаемся. Реплика нового кота — когда его модель уже на сцене.
   */
  private wireOrchestrator() {
    const d = this.director;
    d.orch.external = () => {
      if (this.awake?.active) return { id: 'awake', interruptible: false };
      const h = this.home;
      if (h && (h.phase === 'to_home' || h.phase === 'to_ar' || h.moving)) return { id: 'home', interruptible: false };
      if (this.paint?.painting) return { id: 'paint', interruptible: true };
      if (this.onb?.active) return { id: 'onb', interruptible: true };
      if (h?.bed && (h.bed.state === 'asleep' || h.bed.state === 'tucking')) return { id: 'bed', interruptible: true };
      return null;
    };
    d.orch.interrupt = (sc) => {
      if (sc.id === 'paint') return this.paint?.finishNow('кнопка другого действия'), true;
      if (sc.id === 'onb') return this.onb?.close('action'), true;
      if (sc.id === 'bed') return !!this.home?.act('home:wake');
      return false;
    };
    d.charReady = (p) => this.charMode !== 'glb' || !!new URLSearchParams(location.search).get('glb') || this.charFor === p;
  }
  /** для какого кота загружена текущая модель (смена кота грузит новую — реплика ждёт её) */
  private charFor = '';

  /** «Мой дом» (на карте) / «На карту» (дома) — первым пунктом раздела «Игры» */
  private withHome(secs: ReturnType<typeof buildCatalog>): ReturnType<typeof buildCatalog> {
    const it = feature('home') ? this.home?.catalogItem() : null; // редакция: config/edition.ts
    if (!it) return secs;
    const item: CatalogItem = { ...it, run: { ui: 'home' } };
    const g = secs.find((s) => s.id === 'games');
    if (g) return secs.map((s) => (s === g ? { ...s, items: [item, ...s.items] } : s));
    return [...secs, { id: 'games' as const, title: 'Игры', icon: 'quest', items: [item] }];
  }
  /** кот на экране без сдвига (px) */
  rawCatRect() {
    if (!this.stage?.root.visible) return null;
    const w = this.root.clientWidth, h = this.root.clientHeight;
    const top = this.stage.headScreen(w, h, 1.02), feet = this.stage.headScreen(w, h, 0), head = this.stage.anchorScreen('head', w, h);
    return { top: top.y, bottom: feet.y, cx: head.x, headY: head.y, half: Math.max(40, Math.abs(feet.y - top.y) * 0.32) };
  }
  /** сдвиг кота из-под листа каталога (transform холста) и тот, по которому сейчас попадаем касанием (на время анимации — старый) */
  shift: ViewShift = NO_SHIFT;
  private hitShift: ViewShift = NO_SHIFT;
  /** сдвиг кота в проекции: цель и текущий (переход ~0,3 с) */
  private shiftTo: ShiftLin = { ...NO_LIN };
  private shiftCur: ShiftLin = { ...NO_LIN };
  private shiftM = new THREE.Matrix4();
  private projSave = new THREE.Matrix4();
  private projInvSave = new THREE.Matrix4();
  /** кадр 3D со сдвигом кота над листом/панелью: проекция камеры умножается слева на сдвиг экрана, потом — обратно */
  private renderShifted(dt: number) {
    const cam = this.stage.camera as THREE.Camera & { projectionMatrix: THREE.Matrix4; projectionMatrixInverse: THREE.Matrix4 };
    stepLin(this.shiftCur, this.shiftTo, dt);
    const l = this.shiftCur;
    if (Math.abs(l.a - 1) < 1e-4 && Math.abs(l.bx) < 0.05 && Math.abs(l.by) < 0.05) {
      this.renderer.render(this.scene, cam);
      return;
    }
    this.projSave.copy(cam.projectionMatrix);
    this.projInvSave.copy(cam.projectionMatrixInverse);
    this.shiftM.fromArray(shiftClipMatrix(l, this.root.clientWidth || innerWidth, this.root.clientHeight || innerHeight));
    cam.projectionMatrix.premultiply(this.shiftM);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    try {
      this.renderer.render(this.scene, cam);
    } finally {
      cam.projectionMatrix.copy(this.projSave);
      cam.projectionMatrixInverse.copy(this.projInvSave);
    }
  }
  private hitShiftTimer = 0;
  private shiftArea: { top: number; bottom: number; left: number; right: number } | null = null;
  private shiftT = 0;
  setShiftArea(free: { top: number; bottom: number; left: number; right: number } | null) {
    this.shiftArea = free;
    this.applyShift();
  }
  private catBox = new THREE.Box3();
  private catCorner = new THREE.Vector3();
  /**
   * Экранная рамка кота без сдвига (px): проекция габаритов модели — для листа каталога. Кот целиком (уши, лапы),
   * а не приближение по голове (rawCatRect): при виде сверху кот шире, чем 0,64 высоты.
   */
  catScreenBox(): { top: number; bottom: number; cx: number; half: number } | null {
    const obj = this.character?.object;
    if (!obj || !this.stage?.root.visible) return this.rawCatRect();
    obj.updateMatrixWorld(true);
    const w = this.root.clientWidth, h = this.root.clientHeight;
    let l = Infinity, r = -Infinity, t = Infinity, btm = -Infinity, n = 0;
    const add = (v: THREE.Vector3) => {
      const c = v.project(this.stage.camera);
      const x = ((c.x + 1) / 2) * w, y = ((1 - c.y) / 2) * h;
      if (!Number.isFinite(x + y)) return;
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      btm = Math.max(btm, y);
      n++;
    };
    // кости скелета (поза сейчас, дёшево); без скелета — габариты модели
    obj.traverse((o) => {
      if ((o as THREE.Bone).isBone) add(o.getWorldPosition(this.catCorner));
    });
    if (n < 4) {
      const b = this.catBox.setFromObject(obj);
      if (b.isEmpty()) return this.rawCatRect();
      for (let i = 0; i < 8; i++) add(this.catCorner.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
    }
    if (!n) return this.rawCatRect();
    // кости — внутри тела: запас на мех, уши и кепку (голова — сверху)
    const bh = Math.max(1, btm - t), bw = Math.max(1, r - l);
    const padX = Math.max(bw * 0.18, bh * 0.12);
    return { top: t - bh * 0.22, bottom: btm + bh * 0.04, cx: (l + r) / 2, half: bw / 2 + padX };
  }
  private applyShift() {
    // кот — не крупнее, чем был (никакого приближения), целиком в области над листом; дома — только сдвиг
    const v = this.shiftArea ? fitShift(this.catScreenBox(), this.shiftArea, 8, !this.home?.inRoom) : NO_SHIFT;
    const same = (a: ViewShift, b: ViewShift) => Math.abs(a.dx - b.dx) < 2 && Math.abs(a.dy - b.dy) < 2 && Math.abs(a.s - b.s) < 0.01;
    if (same(v, this.shift) && (v === NO_SHIFT) === (this.shift === NO_SHIFT)) return;
    const prev = this.shift;
    this.shift = v;
    const c = this.renderer.domElement;
    // сдвиг — в проекции камеры (frame → renderShifted), плавно; холст на месте и целиком (CSS-сдвиг открывал край холста)
    this.shiftTo = shiftLin(v);
    c.classList.toggle('shifted', v !== NO_SHIFT);
    if (v === NO_SHIFT) {
      // кот плавно возвращается: касание первые 0,35 с ещё попадает по нему там, где он виден
      c.classList.add('unshifting');
      clearTimeout(this.hitShiftTimer);
      this.hitShift = prev;
      this.hitShiftTimer = window.setTimeout(() => {
        this.hitShift = NO_SHIFT;
        c.classList.remove('unshifting');
      }, 350);
    } else this.hitShift = v;
    this.director?.log(v === NO_SHIFT ? 'каталог: кот на месте' : `каталог: кот сдвинут (${Math.round(v.dx)}, ${Math.round(v.dy)}) ×${v.s.toFixed(2)}`);
  }
  /** пункты листа/панели сверх каталога: комнаты дома (когда кот дома), «Сдёрнуть наклейки» (десктоп — вместо встряски) */
  extraItems(): { item: CatalogItem; section: string }[] {
    const out: { item: CatalogItem; section: string }[] = [];
    if (this.home?.phase === 'home')
      for (const z of ZONES) if (z.id !== this.home.zone) out.push({ item: { id: `zone:${z.id}`, label: z.title, icon: z.icon, run: { ui: 'zone' } }, section: 'world' });
    if (this.desktopView) out.push({ item: { id: 'ui:unstick', label: 'Сдёрнуть наклейки', icon: 'sticker', run: { ui: 'unstick' } }, section: 'magic' });
    // «Раскрасить карту» / «Стереть рисунок» — вкладка «Образ» (вне карты кот попросит её показать)
    if (this.paint) for (const it of this.paint.catalogItems()) out.push({ item: it, section: 'magic' });
    // онборды в сервисы — значки «Самокат?» / «СберKids?» в левой колонке меню (ui/catalogGroups.ts groupOf svc:*)
    if (this.onb) for (const s of SVC_ITEMS) out.push({ item: { id: s.id, label: s.label, icon: s.icon, run: { ui: 'onb' } }, section: 'svc' });
    return out;
  }
  /** для меню «как у Тома» (feature ui.tomLayout): где кот и чем занят */
  /**
   * UX пилота 20.11 (docs/EDITIONS.md: intro.tour, ui.hints, glass.fogDraw, sberkids.offer): подсказки «нажми сюда»,
   * карточка СберKids и запотевшее стекло. Всё — по флагам редакции; без флагов ничего не создаётся.
   */
  private wireUx() {
    const d = this.director;
    const playing = () => ['play', 'free'].includes(d.state.phase) && !!d.state.appeared;
    const homeOn = () => this.home?.phase === 'home';
    const busy = () => {
      const c = this.uiContext();
      return !!c.busy || !!d.state.dialog || !!this.fogBoard?.on || !!this.ui.tom?.popOpen || this.ui.sheetOpen || !!this.awake?.active || !!this.onb?.active;
    };
    if (feature('ui.hints'))
      this.hints = new HintsController({
        root: this.ui.root, playing, busy, home: homeOn, log: (s) => d.log(s),
        face: () => {
          const r = this.ui.catRect();
          return r ? { l: r.cx - r.half * 0.75, r: r.cx + r.half * 0.75, t: r.top, b: r.headY + (r.bottom - r.headY) * 0.2 } : null;
        },
        // быстрый вход: экраны «что можно делать» прежнего тура — подписями к кнопкам прямо в игре
        caption: this.quick ? (b) => hintCaption(b) : undefined,
        // микрофон запрещён или распознавание недоступно — палец на микрофон не зовём
        skip: (b) => b.matches('.mic') && !(this.engine.voiceIn().mic && this.engine.voiceIn().asr),
      });
    if (feature('sberkids.offer'))
      this.kidsOffer = new KidsOffer({
        root: this.ui.root, playing, home: homeOn, busy, log: (s) => d.log(s),
        showSheet: (url) => this.ui.showKids(true, url),
      });
    if (feature('glass.fogDraw')) this.wireFogBoard();
    if (feature('intro.search')) this.wireCardSearch();
    if (feature('onb.services')) this.wireOnboards();
  }

  /**
   * Онборды в сервисы (ui/serviceOnboard.ts, docs/scenario/ONBOARDS.md): кот проводит ребёнка по Самокату и СберKids.
   * Реплики — голосом кота (события onb_*, director.serviceLine; нет записи — пузырём), кот сдвигается над панелью
   * (как над листом каталога).
   */
  private wireOnboards() {
    const d = this.director;
    let store: Storage | null = null;
    try {
      store = localStorage;
    } catch {
      store = null;
    }
    d.sceneQuiet = () => !!this.onb?.active;
    this.onb = new ServiceOnboard({
      root: this.ui.root,
      persona: () => ({ id: d.persona.id, name: d.persona.name }),
      say: (t, ms, ev, cut) => void (ev ? d.serviceLine(ev, t, ms, { cut }) : d.bubble(t, ms)),
      hush: () => void d.hushLines('onb_'),
      clip: (c) => d.character?.play(c as Parameters<Character['play']>[0]),
      sound: (id) => this.audio.play(id),
      catPoint: () => {
        const r = this.ui.catRect();
        return r ? { x: r.cx, y: r.headY + (r.bottom - r.headY) * 0.45 } : null;
      },
      // онборд идёт — ребёнок занят: лестница тишины кота («Ты тут?», дрёма) и подсказка-пузырь ждут
      activity: () => {
        this.input.activity();
        d.ladder.reset(performance.now());
      },
      shift: (free) => this.setShiftArea(free),
      showSheet: (url) => this.ui.showKids(true, url),
      emote: (face, ms) => (d.character as Character & { setEmotion?: (n: string, w?: number, ms?: number) => void })?.setEmotion?.(face, 1, ms ?? 1500),
      burst: (x, y, n) => this.fx.burst(x, y, d.persona.palette?.fx, n),
      // уровень качества ниже high (ui/perf.css perf-noblur) — анимаций онборда меньше
      lite: () => document.documentElement.classList.contains('perf-noblur'),
      src: () => readSrc(location.search, store),
      log: (s) => d.log(s),
    });
  }
  /** значок сервиса в меню: кот занят сценой, которую не прервать (пробуждение, переход домой) — подсказка */
  private openOnboard(svc: SvcId) {
    if (!this.onb) return;
    const ext = this.director.orch.external?.();
    if (ext && !ext.interruptible) return void this.ui.toast('Подожди чуть-чуть — я сейчас', 1800);
    if (this.paint?.painting) this.paint.finishNow('онборд сервиса');
    this.hints?.stop();
    // диалог/мини-игра кота кончаются, кот просыпается и кладёт предмет — рассказ онборда не перебивается (MECH-09)
    this.director.enterScene(`onb:${svc}`);
    this.onb.open(svc);
  }

  /**
   * Детский поиск карты (ui/cardSearch.ts): тот же поток состояний FSM, что получает оверлей трекера, — через его
   * публичное событие onSearch (tracker/card/overlay.ts CardSearchEvent: guide / candidate / track / lost, с флагами
   * catPlaced и catOnScreen). Свои кольцо, пунктир, подписи и «Это не карта» оверлей не рисует (externalSearch);
   * прилипание контура и «нашёл» остаются у оверлея и сцены пробуждения. Нет события (другой трекер) — поиск как раньше.
   */
  private wireCardSearch() {
    type Ov = { onSearch: ((e: CardSearchEvent) => void) | null; externalSearch: boolean };
    const ov = (this.tracker as unknown as { overlay?: Ov }).overlay;
    // нет оверлея карты с событием поиска (другой трекер) — поиск выглядит как раньше
    if (!ov || !('onSearch' in ov)) return;
    const cs = new CardSearch({ container: this.root, sound: (id, v) => this.audio.play(id, v ?? 1) });
    this.cardSearch = cs;
    // события оверлея (overlay.ts onSearch) — без обёртки методов: переименование не ломает слой молча.
    // «Это не карта», пока кот уже на экране (после «Мой дом»/«Пересадить»), оверлей не присылает вовсе.
    let locked = false;
    ov.externalSearch = true;
    ov.onSearch = (e) => {
      if (e.type === 'guide') cs.guide(e.state, e.progress, e.hint, e.catPlaced);
      else if (e.type === 'candidate') cs.candidate(e.quad, e.kind, e.catPlaced);
      else if (e.type === 'track') {
        // track приходит каждый кадр, пока карта захвачена: «нашёл!» — только на переходе в захват
        if (!locked) cs.found(e.silent || e.catPlaced);
        locked = true;
      } else {
        locked = false;
        cs.lost();
      }
    };
    // нижняя плашка, пока карты нет: кот выглядывает и «принюхивается», фразы меняются
    const scan = this.ui.root.querySelector('.scan') as HTMLElement | null;
    const em = scan?.querySelector('span');
    if (scan && em) {
      // без статичной рамки по центру («прицел» спорил с настоящей картой): плашка снизу, лапки — по самой карте
      scan.classList.add('kid', 'free');
      if (this.quick) scan.classList.add('quick');
      // быстрый вход: кота до пробуждения не показываем — в плашке только глаза из темноты
      em.innerHTML = this.quick
        ? '<i class="scan-eyes" aria-hidden="true"><b></b><b></b></i><em></em>'
        : `<img class="scan-peek" alt="" src="${asset(PEEK[this.director.persona.id] ?? PEEK.kind)}"><em></em>`;
      const txt = em.querySelector('em') as HTMLElement;
      const lines = this.quick ? QUICK_SEARCH_LINES : SEARCH_LINES;
      let i = 0;
      txt.textContent = lines[0];
      window.setInterval(() => {
        if (scan.classList.contains('hidden') || scan.style.visibility === 'hidden') return;
        i = (i + 1) % lines.length;
        txt.classList.remove('swap');
        void txt.offsetWidth;
        txt.classList.add('swap');
        txt.textContent = lines[i];
      }, 4000);
      this.director.on('persona', (id) => {
        const img = em.querySelector('img');
        if (img) img.src = asset(PEEK[id] ?? PEEK.kind);
      });
    }
  }

  /** кот дышит на стекло: «К стеклу» (glass_cat), «Подыши» (steam) — после них туман на весь экран, рисуем пальцем */
  private wireFogBoard() {
    const fb = new FogBoard(this.root);
    this.fogBoard = fb;
    const d = this.director;
    fb.onSqueak = () => this.audio.play('glass_squeak', 0.35);
    // ушли домой / сменился режим — туман убираем без реакции
    window.setInterval(() => {
      if (fb.on && (this.home?.active || !d.state.appeared)) {
        fb.cancel();
        this.ui.root.classList.remove('fog-on');
      }
    }, 500);
    fb.onStroke = (p) => d.glassMoment('fog', p);
    fb.onDone = (r) => {
      this.ui.root.classList.remove('fog-on');
      this.input.activity();
      d.log(`стекло: туман ушёл (${r.byButton ? 'кнопка' : 'сам'}), нарисовано ${r.drawn} px, штрихов ${r.strokes}`);
      // кот отвечает на рисунок (озвученная реплика «сюрприз» — «Ух ты, вот это сюрприз!», «Ого! Ещё!»)
      if (r.drawn > 80) d.speakEvent('surprise', { force: true });
    };
    // точка интеграции: FxLayer.play — «дыхнуть» на стекло (glass_cat, steam) запускает туман чуть позже, как будто кот
    // надышал на весь экран; эффекты слоя не меняются (src/fx — общий)
    const fx = this.fx as FxLayer & { play: (id: string, a?: unknown) => unknown };
    const play = fx.play.bind(fx);
    fx.play = (id: string, a?: unknown) => {
      const h = play(id as never, a as never);
      if ((id === 'glass_cat' || id === 'steam') && !fb.on && !this.home?.active && d.state.appeared) {
        const at = id === 'glass_cat' ? 1700 : 900;
        window.setTimeout(() => {
          if (this.home?.active || fb.on) return;
          const m = this.stage.anchorScreen('mouth', this.root.clientWidth, this.root.clientHeight);
          this.startFog(id === 'glass_cat' ? { x: this.root.clientWidth / 2, y: this.root.clientHeight * 0.42 } : m);
        }, at);
      }
      return h;
    };
  }
  private startFog(p: { x: number; y: number }) {
    if (!this.fogBoard) return;
    this.hints?.stop();
    this.ui.root.classList.add('fog-on');
    this.fogBoard.start(p);
    this.director.log('стекло: запотело на весь экран — рисуй пальцем (ui/fogBoard.ts)');
  }

  uiContext(): TomUiCtx {
    const home = this.home, d = this.director;
    const zone = home?.phase === 'home' ? home.zone : null;
    const sleeping = !!d?.dozing || home?.bed?.state === 'asleep';
    const busy: TomUiCtx['busy'] = this.awake?.active ? 'awake' : this.paint?.painting || this.paint?.sheetOpen ? 'paint' : this.onb?.active ? 'onb'
      : home && (home.phase === 'to_home' || home.phase === 'to_ar' || home.moving) ? 'cutscene' : sleeping ? 'sleep' : null;
    return { home: zone, sleeping, paintBlocked: this.paint ? paintBlocked(this.paint.where()) !== null : true, busy };
  }
  runCatalogItem(item: CatalogItem) {
    this.input.activity();
    this.kidsOffer?.noteAction();
    if (item.id.startsWith('home:')) return void this.home.act(item.id);
    if ('action' in item.run) this.suggest.note(item.run.action);
    routeItem(item, {
      action: (id) => this.director.action(id),
      say: (t) => this.engine.handleText(t, 'chip'),
      ui: (id) => {
        if (id === 'reanchor') this.reanchor();
        else if (id === 'home') void this.home.act(item.id);
        else if (id === 'unstick') this.input.simulateShake();
        else if (id === 'zone') this.home.go(item.id.slice(5) as (typeof ZONES)[number]['id']);
        else if (id === 'paint') this.paint?.request('catalog');
        else if (id === 'paint_erase') this.paint?.erase();
        else if (id === 'onb') this.openOnboard(item.id.slice(4) as SvcId);
        else {
          const m = this.engine.mode === 'auto' ? 'ptt' : 'auto';
          this.engine.setMode(m);
          if (m === 'auto') this.engine.resumeAuto();
          this.ui.setMicMode(m);
          this.ui.toast(m === 'auto' ? 'Кот слушает всё время — просто говори' : 'Держи микрофон и говори', 2200);
        }
      },
    });
  }
  /**
   * «Слушаю всегда» + короткое нажатие микрофона = «я говорю»: распознавание уже идёт (pttDown на нажатии, кот перебит),
   * останавливаем его не на отпускании, а когда фраза кончилась (VAD), или через 6 с тишины.
   */
  private reanchor() {
    const t = this.tracker as unknown as { reanchor?: () => void };
    t.reanchor?.();
    this.ui.toast('Наведи камеру на другую карту и подержи телефон ровно — пересажу кота', 3000);
  }
  private tapTimer = 0;
  private tapListen() {
    clearInterval(this.tapTimer);
    const t0 = performance.now();
    let spoke = false;
    this.tapTimer = window.setInterval(() => {
      const t = turn.get(), dt = performance.now() - t0;
      if (t.userSpeaking) spoke = true;
      if ((spoke && !t.userSpeaking) || (!spoke && dt > 6000) || dt > 15000) {
        clearInterval(this.tapTimer);
        this.engine.pttUp();
      }
    }, 120);
  }

  private async makeTracker(kind: TrackerKind): Promise<Tracker> {
    if (kind === 'debug') return new DebugTracker(asset(ASSETS.cardImage));
    if (kind === 'nocard') {
      const { NoCardTracker } = await import('./tracker/noCardTracker');
      return new NoCardTracker(asset(ASSETS.cardImage), this.root, !noCardCameraOff(location.search));
    }
    if (kind === '8thwall') {
      const { EighthWallTracker } = await import('./tracker/eighthWallTracker');
      const c = document.createElement('canvas');
      c.className = 'camera-video';
      c.style.inset = '0';
      this.root.prepend(c);
      return new EighthWallTracker(c, ASSETS.eighthWallTarget);
    }
    if (kind === 'webxr') {
      const { WebXRTracker } = await import('./tracker/webxrTracker');
      const t = new WebXRTracker(this.root);
      this.scene.add(t.reticle);
      return t;
    }
    if (kind === 'mindar') return new MindARTracker(this.root, asset(ASSETS.target));
    // по умолчанию — любая банковская карта (без маркера); рамка прилипает к карте, когда она найдена
    const { CardTracker } = await import('./tracker/cardTracker');
    document.querySelector('.scan')?.classList.add('free');
    const scanText = document.querySelector('.scan span');
    if (scanText) scanText.textContent = 'Наведи камеру на банковскую карту';
    return new CardTracker(this.root);
  }

  private charMode: CharacterMode = 'sprite';
  /** режим, в котором загружен текущий персонаж (повторный запрос того же кота — без загрузки) */
  private charLoadedMode: CharacterMode | null = null;
  /** номер последнего запроса модели: поздняя загрузка прошлого кота не подменяет нового (запись 26.11) */
  private charGen = 0;
  /** попыток загрузки персонажа (у сети внутри — свои повторы, modelUrl/net.ts; здесь — разбор, транскодер, чанк) */
  static CHAR_TRIES = 2;
  static CHAR_RETRY_MS = 1500;
  /** фабрика персонажа (тесты жизненного цикла подменяют) */
  makeChar: (mode: CharacterMode, personaId: string) => Promise<Character> = makeCharacter;
  /**
   * Персонаж для текущего кота режиссёра. true — кот на сцене. Модель не пришла и после повторов (ARCH-02, MECH-08):
   * на старте — false (init → экран «Кот не проснулся»); при смене кота — прежний кот остаётся (его модель не
   * освобождаем, пока новая не готова), кот режиссёра откатывается к нему, ребёнку — мягкая реплика (ARCH-08: голос и
   * модель одного кота).
   */
  async setCharacterMode(mode: CharacterMode): Promise<boolean> {
    this.charMode = mode;
    const gen = ++this.charGen;
    const pid = this.director.persona.id;
    // уже этот кот (откат после неудачной смены, повторная синхронизация) — грузить нечего
    if (this.character && this.charFor === pid && this.charLoadedMode === mode) return true;
    const prev = this.character ?? null;
    const prevFor = this.charFor;
    // смена кота дольше 3 с (медленная сеть): ребёнок видит, что кот в пути, а не пустую карту
    const slow = prev ? window.setTimeout(() => gen === this.charGen && this.ui?.toast('Кот уже бежит к тебе — ещё чуть-чуть…', 3000), 3000) : 0;
    let why = 'parse';
    let ch: Character | null = null;
    try {
      ch = await retryAsync(
        async (i) => {
          if (gen !== this.charGen) throw Object.assign(new Error('stale'), { stale: true });
          const c = await this.makeChar(mode, pid);
          try {
            await c.load();
          } catch (e) {
            try {
              c.dispose();
            } catch {
              /* недогруженный персонаж */
            }
            throw e;
          }
          if (i > 0) this.director.log(`модель ${pid}: загрузилась с попытки ${i + 1}`);
          return c;
        },
        {
          tries: App.CHAR_TRIES,
          delays: [App.CHAR_RETRY_MS],
          onFail: (i, e) => {
            why = (e as { why?: string } | null)?.why ?? 'parse';
            if (!(e as { stale?: boolean } | null)?.stale) console.warn(`[character] ${pid}: попытка ${i + 1} не удалась`, e);
          },
        },
      );
    } catch (e) {
      ch = null;
      if (!(e as { stale?: boolean } | null)?.stale) this.reportError(errInfo('boot', e, 'model'));
    } finally {
      clearTimeout(slow);
    }
    // пока модель грузилась, ребёнок выбрал другого кота (его модель уже пришла из кэша или ещё грузится):
    // эта загрузка устарела — модель на сцене не трогаем. Раньше побеждала та, что пришла последней, и
    // голос/пузырь были нового кота, а модель — прошлого
    if (gen !== this.charGen) {
      ch?.dispose();
      this.director.log(`модель ${pid} пришла поздно (кот уже ${this.director.persona.id}) — не ставим`);
      return false;
    }
    if (!ch) {
      this.onCharFail(pid, prev, prevFor, why);
      return false;
    }
    prev?.dispose();
    this.character = ch;
    this.charFor = pid;
    this.charLoadedMode = mode;
    this.director.setCharacter(ch);
    this.applyQuality(this.quality.current, this.quality.level);
    this.quality.pause();
    this.precompile();
    this.kickDeferred(ch);
    return true;
  }

  /** модель кота не загрузилась: аналитика; при смене — откат к прежнему коту (он на сцене) и мягкая реплика */
  private onCharFail(pid: string, prev: Character | null, prevFor: string, why: string) {
    track('model_fail', { persona: pid, why, at: prev ? 'switch' : 'boot' });
    console.error(`[character] модель ${pid} не загрузилась (${why})${prev ? ` — остаётся ${prevFor}` : ''}`);
    if (!prev || !prevFor) return;
    const d = this.director;
    d.log(`модель ${pid} не загрузилась (${why}) — остаётся ${prevFor}`);
    // кот режиссёра снова прежний: голос, пузыри и предмет — того, кто на сцене (syncPersona не грузит: модель уже его)
    // (выход прежнего кота из карты после отката — director.swapPersona)
    d.setPersona(prevFor);
    d.bubble('Ой, кот застрял в дороге — давай позовём его попозже', 3500);
  }

  /**
   * Остальные движения и клипы Meshy (GlbCharacter.loadDeferred) — после посадки: когда пробуждение кончилось и
   * сценарий пошёл дальше (+1,5 с), а не во время поиска карты и «ПУФ» — там полоса и процессор нужны коту и трекеру.
   * Кот уже на карте (смена образа) — сразу; карты так и нет — через 30 с. Клип, которого ещё нет, догрузка берёт сама.
   */
  private kickDeferred(ch: Character) {
    const load = (ch as Character & { loadDeferred?: () => Promise<void> }).loadDeferred;
    if (typeof load !== 'function') return;
    let done = false;
    const timers: number[] = [];
    // кота сменили до посадки — подписка и таймеры прежнего не живут дальше (ARCH-15)
    const finish = () => {
      done = true;
      off();
      timers.forEach((t) => clearTimeout(t));
    };
    const go = (ms: number) =>
      timers.push(
        window.setTimeout(() => {
          if (done) return;
          if (this.character !== ch) return finish();
          finish();
          void load.call(ch).catch((e: unknown) => console.warn('[character] догрузка движений', e));
        }, ms),
      );
    const landed = (ph: string) => ph !== 'start' && ph !== 'scanning' && ph !== 'appear';
    const off = this.director.on('phase', (ph) => {
      if (this.character !== ch) return finish();
      if (landed(ph)) go(1500);
    });
    if (landed(this.director.state.phase)) go(0);
    go(30_000);
  }

  /**
   * Шейдеры кота — заранее, пока ребёнок на онбординге (KHR_parallel_shader_compile — без блокировки):
   * иначе первый кадр с котом ждёт компиляции 0,1–0,5 с на телефоне. Кот на сцене ещё скрыт — показываем
   * его только на время вызова (компиляция обходит видимые объекты).
   */
  private precompile() {
    const root = this.stage.root;
    if (root.visible) return;
    root.visible = true;
    try {
      void this.renderer.compileAsync(this.scene, this.tracker.camera).catch(() => undefined);
    } catch {
      /* старый браузер — скомпилирует при первом кадре, как раньше */
    } finally {
      root.visible = false;
    }
  }

  /**
   * Уровень качества (src/core/perf.ts QUALITY_LEVELS, docs/PERF.md): чёткость 3D и холста эффектов, слои и пряди меха,
   * размытие под кнопками (класс perf-noblur, ui/perf.css), частицы, частота трекера. high — как без уровней.
   */
  private applyQuality(lvl: QualityLevel, i: number, why = '') {
    const pr = Math.min(this.basePr(), lvl.dprCap);
    let resize = false;
    if (Math.abs(this.renderer.getPixelRatio() - pr) > 1e-3) {
      this.renderer.setPixelRatio(pr);
      resize = true;
    }
    if (this.fx) {
      this.fx.lodMax = lvl.fx;
      if (this.fx.dprCap !== lvl.dprCap) {
        this.fx.dprCap = lvl.dprCap;
        resize = true;
      }
    }
    if (resize && this.tracker) this.resize();
    void import('./character/furShell')
      .then((m) => {
        m.setFurPxScale(this.basePr() / pr);
        if (this.character) m.setFurQuality(this.character.object, lvl.fur, lvl.cards);
      })
      .catch((e) => console.warn('[fur] модуль меха не загрузился', e));
    this.qualityTrackerHz = lvl.trackerHz; // вместе с энергобюджетом — в frame()
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('perf-noblur', !lvl.blur);
      document.documentElement.dataset.perf = lvl.name;
    }
    if (why && why !== 'старт' && (i > 0 || this.loggedQ)) {
      this.loggedQ = true;
      const msg = `качество: ${lvl.name} (${why}; pixelRatio ${pr.toFixed(2)}, мех ×${lvl.fur}${lvl.cards ? '' : ' без прядей'}, размытие ${lvl.blur ? 'да' : 'нет'}, трекер ${lvl.trackerHz || '—'} Гц)`;
      this.director?.log(msg);
      console.info('[perf] ' + msg);
    }
  }
  private loggedQ = false;
  private qualityTrackerHz = 0;
  private voiceBusy = false;
  /** холст уже очищен кадром без кота — следующие пустые кадры не рисуем */
  private blankDrawn = false;
  private lastView: unknown = null;
  private lastViewQuad: { x: number; y: number }[] | null = null;
  private lastViewT = 0;
  private lostAt = -1e9;
  private wasTracking = false;
  private lastClip = 'idle';
  private clipSince = 0;
  private dozing = false;
  private furMode = '';

  /**
   * Энергобюджет кадра: что сейчас происходит → частота рендера, потолок трекера.
   * Кадры сверх частоты пропускаются целиком (логика тоже): шаг анимаций — реальное время между кадрами.
   */
  private energyTick(now: number) {
    const tr = this.tracker as unknown as { view?: { quad: { x: number; y: number }[] } | null; isLocked?: boolean; stats?: { mode: string }; maxHz?: number; detectEvery?: number };
    // скорость карты на экране — по новым углам от трекера
    const v = tr.view;
    // дома камеры нет: карта «не едет», трекер не в беде
    if (this.home?.active) this.energy.quadSample(0);
    else if (v && v !== this.lastView) {
      if (this.lastViewQuad && now > this.lastViewT) {
        const q = v.quad, p = this.lastViewQuad;
        const diag = Math.max(1, Math.hypot(q[0].x - q[2].x, q[0].y - q[2].y));
        let d = 0;
        for (let k = 0; k < 4; k++) d = Math.max(d, Math.hypot(q[k].x - p[k].x, q[k].y - p[k].y));
        this.energy.quadSample(d / diag / ((now - this.lastViewT) / 1000));
      }
      this.lastView = v;
      this.lastViewQuad = v.quad.map((p) => ({ x: p.x, y: p.y }));
      this.lastViewT = now;
    }
    if (this.wasTracking && !this.tracker.isTracking) this.lostAt = now;
    this.wasTracking = this.tracker.isTracking;
    const ch = this.character;
    const clip = ch?.currentClip ?? 'idle';
    if (clip !== this.lastClip) {
      this.lastClip = clip;
      this.clipSince = now;
    }
    // реакция (не idle-вариант и не сон) — первые 4 с клипа; длинные петли (танец, сон) дальше идут на обычной частоте
    const reacting = !/^idle|sleep/.test(clip) && now - this.clipSince < 4000;
    const fxLive = this.fx.parts.list.length > 0 || this.fx.hasLive(fxNeedsBoost);
    const action = reacting || this.stage.walking || fxLive || this.fx.isPeeling || !!this.input?.touch.isStroking || !!this.awake?.active || !!this.paint?.busy;
    const out = this.energy.update({
      now,
      catVisible: this.stage.root.visible,
      action,
      talking: this.voiceBusy,
      locked: !!tr.isLocked && this.tracker.isTracking,
      trouble: !this.home?.active && ((!this.tracker.isTracking && now - this.lostAt < 3000) || tr.stats?.mode === 'plane'),
    });
    // мех: в «спокойном» и «дрёме» меньше слоёв оболочек, в дрёме не колышется (src/character/furShell.ts)
    if (out.mode !== this.furMode) {
      this.furMode = out.mode;
      void import('./character/furShell').then((m) => m.setFurEnergy(out.mode)).catch(() => undefined);
    }
    if ((out.mode === 'doze') !== this.dozing) {
      this.dozing = out.mode === 'doze';
      this.director?.log(this.dozing ? 'энергия: кот дремлет (60 с без касаний, речи и движения) — минимальные частоты' : 'энергия: проснулся');
    }
    if ('maxHz' in tr) {
      const q = this.qualityTrackerHz, e = out.trackerHz;
      tr.maxHz = q && e ? Math.min(q, e) : q || e;
      tr.detectEvery = out.detectEvery;
    }
  }

  /** модели других характеров — в HTTP-кэш, когда кот уже на экране и сеть свободна (смена образа без ожидания) */
  private warmed = false;
  private warmOthers() {
    if (this.warmed || this.charMode !== 'glb' || (navigator as any).connection?.saveData) return;
    this.warmed = true;
    const cur = this.director.persona.id;
    const run = () => {
      for (const [id, url] of Object.entries(ASSETS.glbByPersona as Record<string, string>)) if (id !== cur) warmModel(variantGlb(url));
    };
    const ric = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => void) | undefined;
    setTimeout(() => (ric ? ric(run, { timeout: 5000 }) : run()), 20000);
  }

  /**
   * Зона кота под пальцем (head, cheek, belly, paw, tail, body) или null — мимо кота.
   * Точная зона (касание, долгое нажатие) — луч по сетке скинованной модели: 15–20 мс на телефоне (≈ 80 мс в headless
   * при CPU×4) — раньше так проверялось и КАЖДОЕ движение пальца при поглаживании (60–120 раз в секунду: главный поток
   * занят целиком, кадры рвутся, телефон греется). coarse — только «на коте ли палец»: габаритный бокс, микросекунды.
   * Точный ответ для той же точки (касание сразу после нажатия) — из кэша (≤ 4 px, ≤ 400 мс).
   */
  zoneAt(x: number, y: number, coarse = false): TouchZone | null {
    if (!this.stage.root.visible) return null;
    const now = performance.now();
    const c = this.zoneCache;
    if (!coarse && c && now - c.t < 400 && Math.abs(c.x - x) <= 4 && Math.abs(c.y - y) <= 4) return c.zone;
    const ray = this.ray;
    const w = this.root.clientWidth, h = this.root.clientHeight;
    // кот сдвинут из-под листа каталога — точка касания обратно в «несдвинутый» экран
    if (this.hitShift !== NO_SHIFT) ({ x, y } = unshiftPoint(this.hitShift, x, y));
    ray.setFromCamera(this.rayPt.set((x / w) * 2 - 1, -(y / h) * 2 + 1), this.stage.camera);
    this.stage.root.updateMatrixWorld(true);
    if (coarse) return (this.character.hitCoarse?.(ray) ?? this.character.hitTest(ray)) ? 'body' : null;
    if (!this.character.hitZone) return this.character.hitTest(ray) ? 'body' : null;
    const zone = this.character.hitZone(ray);
    this.zoneCache = { x, y, t: now, zone };
    return zone;
  }
  /** точка экрана (px) внутри найденной карты (углы — CardTracker.view.quad); нет карты — false */
  private onCardQuad(x: number, y: number): boolean {
    const q = (this.tracker as unknown as { view?: { quad?: { x: number; y: number }[] } | null }).view?.quad;
    if (!q || q.length !== 4 || !this.tracker.isTracking) return false;
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const a = q[i], b = q[j];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  private ray = new THREE.Raycaster();
  private rayPt = new THREE.Vector2();
  private zoneCache: { x: number; y: number; t: number; zone: TouchZone | null } | null = null;

  /**
   * Событие касания кота → режиссёр. Если у характера нет реакции на это событие (старые persona-файлы),
   * — ближайшая общая реакция + клип/лицо из таблицы, чтобы тычки по зонам были видны всегда.
   */
  private touchCat(event: string, p: { x?: number; y?: number } = {}, fallback = 'tap_cat') {
    this.kidsOffer?.noteAction();
    const d = this.director;
    const has = !!d.persona.reactions?.[event];
    d.interaction((has ? event : fallback) as InteractionKind, p);
    // кот спит в кровати: касание уже обработала кровать (бормочет), клип тычка на спящем не нужен
    if (this.home?.catInBed) return;
    if (!has) {
      if (POKE_CLIP[event] && !this.stage.walking) this.character.play(POKE_CLIP[event], { loop: event === 'stroke' });
      if (POKE_FACE[event]) this.character.face(POKE_FACE[event], event === 'stroke' ? 0 : 2000);
    }
  }
  private purrT = 0;
  /** карта далеко/близко, темно → события режиссёру (card_far, card_close, low_light) */
  readonly cardMonitor = new CardMonitor((e) => this.cardEvent(e));
  private luma = new LumaSampler();
  private lumaT = 0;
  cardEvent(e: CardEvent) {
    this.director.log(`камера: ${e}`);
    this.director.interaction(e as unknown as InteractionKind);
  }

  private bindInput() {
    const i = this.input, d = this.director;
    i.on('activity', () => this.energy.activity(performance.now()));
    i.on('tap_cat', (p) => this.touchCat(p.event, p));
    // палец на коте (жест ещё не распознан): кот сразу замечает — взгляд на палец, брови вверх (character notice)
    i.on('touch_down', (p) => {
      if (this.stage.walking || this.home?.catInBed || this.director.dozing) return;
      const h = this.stage.anchorScreen('head', this.root.clientWidth, this.root.clientHeight);
      (this.character as Character & { notice?: (t: { dx: number; dy: number }) => void }).notice?.({ dx: (p.x - h.x) / h.s, dy: (p.y - h.y) / h.s });
    });
    i.on('poke_combo', (p) => {
      this.suggest.upset(performance.now());
      this.touchCat('poke_combo', p);
    });
    i.on('poke_hard', (p) => {
      this.suggest.upset(performance.now());
      this.touchCat('poke_hard', p);
    });
    i.on('stroke', (p) => {
      this.purrT = 1.7; // первое «мрр» — звук реакции stroke
      this.touchCat('stroke', p);
    });
    i.on('stroke_long', (p) => this.touchCat('stroke_long', p));
    i.on('stroke_end', () => {
      // перестали гладить: мурчание и прищур уходят
      if (/purr_stroke|hug_screen/.test(this.character.currentClip)) this.character.play('idle');
      this.character.face('neutral');
    });
    i.on('double_tap', (p) => {
      if (d.persona.reactions?.double_tap) d.interaction('double_tap' as InteractionKind, p);
      else (d as unknown as { signature(): void }).signature();
    });
    i.on('tap_screen', (p) => {
      d.interaction('tap_screen', p);
      // лапа тянется к точке стука (если кот не пошёл по карте)
      if (!this.stage.walking) {
        const h = this.stage.anchorScreen('head', this.root.clientWidth, this.root.clientHeight);
        this.character.reach?.({ dx: (p.x - h.x) / h.s, dy: (p.y - h.y) / h.s });
      }
    });
    // долгое нажатие на кота / карту: меню «Пересадить на другую карту» (эффект «к стеклу» — в каталоге, «Чудеса»);
    // трекер не умеет пересаживать — как раньше, эффект на стекле
    // стекло пальцем (feature glass.gestures, у всех котов): долгое нажатие мимо кота — стекло запотевает и по нему
    // рисуем пальцем (steam_draw: туман забирает касания, пока не растает); свайп — царапины по стеклу (claws)
    const glass = () => feature('glass.gestures') && d.state.appeared && !this.home?.active && !d.state.dialog;
    i.on('longpress', (p) => {
      // меню «Пересадить» — только на коте или на карте; мимо них — запотевшее стекло (иначе с трекером карты меню
      // перехватывало любое долгое нажатие и туман пальцем не включался никогда — E2E 22.11)
      if (d.state.appeared && !this.home?.active && (p.onCat || this.onCardQuad(p.x, p.y)) && this.ui.pressMenu(p.x, p.y)) return;
      if (glass() && !p.onCat && this.fogBoard) {
        // туман на весь экран, рисуем пальцем (feature glass.fogDraw, ui/fogBoard.ts)
        d.activity();
        this.startFog(p);
        d.glassMoment('fog', p);
        this.audio.play('breath', 0.7);
        return;
      }
      if (glass() && !p.onCat) {
        d.activity();
        this.fx.play('steam_draw');
        d.glassMoment('fog', p);
        this.audio.play('breath', 0.7);
        d.log('стекло: запотело — рисуй пальцем (steam_draw)');
        return;
      }
      d.interaction('longpress', p);
    });
    i.on('swipe', (s) => {
      // дома: влево/вправо — соседняя комната (кот перебегает), не рисунок на стекле
      if (this.home?.onSwipe(s.dir)) return;
      if (glass()) {
        // царапины ребёнка, а кот отвечает своим клипом и репликой на свайп — без своего эффекта поверх
        this.fx.claws(s.path[0], { x: s.x, y: s.y });
        d.glassMoment('claws', s);
        this.audio.play('claws_glass', 0.8);
        d.muteFx(400);
      }
      d.interaction('swipe', { x: s.x, y: s.y, from: s.path[0], path: s.path });
    });
    i.on('shake', () => {
      if (d.state.phase !== 'switching') this.suggest.upset(performance.now());
      d.interaction('shake');
    });
    i.on('spam', () => d.interaction('spam'));
    i.on('silence', () => d.dispatch({ type: 'silence' }));
    i.on('activity', () => d.activity());
    i.on('sticker_tap', (p) => d.chooseSticker(p.x, p.y));
    i.on('drag', (p) => this.fx.wipeFog(p.x, p.y, p.px, p.py));
    i.on('peel_move', (p) => this.fx.dragPeel(p.x, p.y));
    i.on('peel_end', (v) => {
      if (this.fx.endPeel(v.vx, v.vy)) {
        this.audio.play('sticker_peel');
        d.interaction('sticker_peel');
      }
    });
  }

  /** десктоп-просмотр: без камеры и карты на Mac/ПК — не ждём датчиков и камеры, микрофон по кнопке */
  readonly desktopView = isDesktopView(location.search);
  private orbitView: OrbitView | null = null;
  private hideOrbitHint: (() => void) | null = null;

  /**
   * Кот без карты (?nocard, ?desktop): площадку можно вращать — мышь (тянуть ≥ 6 px), колесо/щипок, двойной клик,
   * клавиши; на телефоне — двумя пальцами (src/input/orbit.ts). Повёрнутая площадка — кот не разворачивается к зрителю.
   */
  private setupOrbit() {
    if (this.params.tracker !== 'nocard' || !('spin' in this.tracker)) return;
    const follow = this.stage.cfg.yawFollow;
    const view = new OrbitView(this.tracker as unknown as ViewPose, (v) => {
      this.stage.cfg.yawFollow = v.spun ? false : follow;
      this.hideOrbitHint?.();
    });
    this.orbitView = view;
    const ptr = new OrbitPointers(view);
    this.input.orbit = ptr;
    bindOrbitWheel(this.fx.canvas, view, () => this.input.activity());
    bindOrbitKeys(view, () => this.input.activity());
    (window as unknown as { __orbit?: OrbitView }).__orbit = view;
  }

  /**
   * Быстрый вход: камера до готовности приложения (только видео трекера; поиск, сценарий и микрофон — в wake()).
   * Отказ — экран заставки «Без камеры кот не увидит карту»; wake() потом пробует камеру заново.
   */
  private earlyVideo: Promise<void> | null = null;
  /** быстрый вход: поиск карты, начатый до готовности приложения (preWakeCamera) */
  private earlySearch: Promise<boolean> | null = null;
  /** когда ранний поиск нашёл карту (воронка card_landed — подписка приложения могла появиться позже находки) */
  private earlyFoundAt: number | null = null;
  private preWakeCamera() {
    const tv = this.tracker as unknown as { startVideo?: () => Promise<void>; withAudio?: boolean };
    if (this.earlyVideo || typeof tv.startVideo !== 'function') return;
    if ('withAudio' in tv) tv.withAudio = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia; // = MicInput.supported
    const p = tv.startVideo();
    this.earlyVideo = p;
    p.then(
      () => {
        this.quick?.search();
        // поиск карты — сразу, параллельно с загрузкой кота (воркер трекера, не главный поток); wake() его подхватит
        if (!this.earlySearch) this.tracker.onFound(() => (this.earlyFoundAt ??= performance.now()));
        this.earlySearch ??= this.tracker.start().then(
          () => true,
          (e) => {
            console.warn('[tracker] ранний поиск', e);
            return false;
          },
        );
      },
      () => {
        this.earlyVideo = null; // wake() откроет камеру заново (поток заставки с ошибкой — она уже показала экран отказа)
        if (this.quick) this.quick.earlyFailed = true;
      },
    );
  }

  /**
   * Микрофон есть (OPT-01): поддержан, не запрещён и уже открыт либо пришёл живой дорожкой в общем запросе с камерой.
   * Иначе модель распознавания не прогреваем.
   */
  private micAvailable(): boolean {
    const m = this.engine.mic;
    if (!m.supported || m.denied) return false;
    const s = (this.tracker as unknown as { audioStream?: MediaStream | null }).audioStream;
    return m.isOpen || !!s?.getAudioTracks().some((t) => t.readyState === 'live');
  }

  /**
   * «Разбудить кота»: всё, что требует жеста в iOS (звук, голос, датчики), — синхронно в начале обработчика и только
   * в первый раз; не зависит от того, догрузился ли кот (ARCH-01: в MVP кнопку можно нажать раньше конца init — тогда
   * кнопка «Кот просыпается…» ждёт готовности, и камера открывается ровно один раз). Повтор («Попробовать ещё раз»
   * после отказа в камере) — только камера.
   */
  private gestureDone = false;
  private wakeBusy = false;
  private sensorsAsked: Promise<boolean> | null = null;
  private sensorsAdopted = false;
  private warmArmed = false;
  async wake() {
    // двойное нажатие, пока камера открывается / кот догружается, — второй раз не будим
    if (this.wakeBusy) return;
    this.wakeBusy = true;
    try {
      await this.wakeSteps();
    } finally {
      this.wakeBusy = false;
    }
  }
  private async wakeSteps() {
    const quick = this.quick;
    const desk = this.desktopView;
    const first = !this.gestureDone;
    this.gestureDone = true;
    track('onboarding_done', {}, true);
    // аудиосессия iOS — один раз и сразу «с микрофоном», если он будет: потом её никто не переключает
    this.audio.unlock(this.engine.mic.supported);
    if (first) {
      this.voice.unlock();
      // датчики — в жесте, даже если Input ещё не создан (кот грузится): ответ отдаём ему потом
      this.sensorsAsked = desk ? null : Input.askSensors();
      if (!desk && this.audio.maybeSilentSwitch) setTimeout(() => this.ui.toast('Не слышно кота? Проверь переключатель «Без звука» сбоку iPhone и громкость.', 5000), 2500);
    }
    // кот ещё грузится (MVP: «Открыть камеру» раньше конца init) — ждём; старт не удался — экран сбоя покажет main.ts
    if (!this.bootDone) {
      if (quick) quick.busy(true);
      else this.ui.setStartBusy('Кот просыпается…');
      try {
        await this.bootReady;
      } catch {
        return;
      }
    }
    // «слушаю всегда»: микрофон — ПОСЛЕ камеры (два getUserMedia одновременно на iOS рвут видео)
    let micAsked = false;
    const openMic = () => {
      if (micAsked) return;
      micAsked = true;
      this.engine.resumeAuto();
    };
    // офлайн-распознавание (~45 МБ + 2.4 МБ движок) — заранее, чтобы первое «нажми и скажи» не ждало;
    // не на «экономии трафика»
    // Не во время поиска карты: распаковка модели (воркер Vosk, WASM) на iPhone забирала процессор у трекера —
    // посадка шла медленнее. Начинаем через 1,5 с после посадки кота (или через 25 с, если карты так и нет).
    // Только при доступном микрофоне (OPT-01): запретили или его нет — модель не качаем (ни HEAD, ни GET), голос
    // выключен, кнопки работают; первая команда голосом (если микрофон дадут позже) загрузит её сама.
    const warm = !this.warmArmed && !(navigator as any).connection?.saveData;
    let warmEarly = false;
    if (warm) {
      this.warmArmed = true;
      // скачивание (health-проверка + архив в HTTP-кэш) — как только известно, что микрофон есть (общий запрос с камерой):
      // пока ищем карту, модель уже едет по сети; распаковка в воркере (тяжёлая для процессора) — после посадки.
      // Быстрый вход: и скачивание — после посадки (45 МБ на медленной сети отнимали полосу у модели кота, озвучки
      // и пробуждения — кот на карте позже); первое «скажи» подождёт, кнопки работают сразу
      warmEarly = !quick;
      let started = false;
      const go = () => {
        if (started) return;
        started = true;
        off();
        if (!this.micAvailable()) return this.director.log('распознавание: микрофона нет — модель не качаем');
        // prefetch и preload делят одну загрузку архива (VoskAsr.fetchArchive)
        void this.engine.asr.prefetch?.();
        void this.engine.asr.preload?.();
      };
      const off = this.tracker.onFound(() => setTimeout(go, quick ? 4000 : 1500));
      setTimeout(go, quick ? 40_000 : 25_000);
    }
    // десктоп-просмотр: датчиков нет — не спрашиваем; микрофон — только по кнопке
    let sensors: Promise<boolean | null>;
    if (desk) {
      micAsked = true;
      this.input.motionGranted = false;
      sensors = Promise.resolve(false);
    } else if (this.sensorsAsked && !this.sensorsAdopted) {
      this.sensorsAdopted = true;
      sensors = this.input.adoptSensors(this.sensorsAsked);
    } else sensors = Promise.resolve(this.input.motionGranted);
    if (quick) quick.busy(true);
    else this.ui.setStartBusy(desk ? 'Зову кота…' : 'Включаю камеру…');
    try {
      const tv = this.tracker as unknown as { startVideo?: () => Promise<void>; withAudio?: boolean; audioStream?: MediaStream | null };
      // iOS: камера и микрофон одним запросом — второй getUserMedia за микрофоном рвёт видео
      if ('withAudio' in tv) tv.withAudio = this.engine.mic.supported;
      // быстрый вход: камера могла уже пойти до готовности приложения (preWakeCamera)
      const early = this.earlyVideo;
      this.earlyVideo = null;
      if (early) await early;
      else if (typeof tv.startVideo === 'function') await tv.startVideo();
      track('camera_granted', { ms: performance.now() }, true);
      if (tv.withAudio) track(tv.audioStream ? 'mic_granted' : 'mic_denied', { ms: performance.now() }, true);
      this.engine.mic.adopt(tv.audioStream ?? null);
      // микрофон запретили в общем запросе с камерой — сказать сразу (тост) и не звать говорить
      const micErr = (this.tracker as unknown as { micError?: string | null }).micError;
      if (tv.withAudio && !tv.audioStream && micErr) this.engine.mic.markDenied(micErr);
      if (warmEarly && this.micAvailable()) void this.engine.asr.prefetch?.();
      openMic();
      void sensors.then((ok) => {
        this.director.log(`датчики: ${desk ? 'десктоп-просмотр' : ok ? 'да' : 'нет'}`);
        if (desk) return;
        // без гироскопа кот, когда карты не видно, «едет» вместе с телефоном — скажем, как включить
        if (!ok && (window as any).DeviceOrientationEvent?.requestPermission)
          setTimeout(() => this.ui.toast('Чтобы кот стоял на месте, когда карта вне кадра, разреши «Движение и ориентация»: закрой вкладку, открой снова и нажми «Разрешить»', 7000), 6000);
      });
      this.ui.hideStart();
      quick?.hide();
      this.director.dispatch({ type: 'wake' });
      // подсказка про мышь — один раз и только без касаний (телефон, iPad)
      if (this.orbitView && !isTouchDevice()) setTimeout(() => (this.hideOrbitHint = showOrbitHint(this.root)), 1500);
      track('card_search_start', { ms: performance.now() }, true);
      // быстрый вход: поиск уже идёт с заставки — карта могла найтись, пока грузился кот (событие было до «wake»)
      const search = this.earlySearch;
      this.earlySearch = null;
      if (search && (await search)) {
        if (this.earlyFoundAt !== null) track('card_landed', { ms: this.earlyFoundAt }, true);
        // AR-09: карта найдена до режиссёра, а сейчас FSM в hold/relocalize (рука закрыла) — hold → locked события «found»
        // не даёт: без этого кот не появлялся, пока карту не уберут больше чем на 6 с
        if (this.tracker.isTracking || this.tracker.anchorValid) this.director.dispatch({ type: 'card_found' });
      } else await this.tracker.start();
      openMic();
      this.resize();
    } catch (e) {
      console.error(e);
      if (quick) {
        // быстрый вход: понятный экран «Без камеры кот не увидит карту» + как включить + «Попробовать ещё раз»
        // отказ в потоке заставки она уже записала сама (src/quick/splash.ts)
        if (!(e as { early?: boolean } | null)?.early) track('camera_denied', { ms: performance.now() });
        quick.denied(e);
        return;
      }
      openMic();
      this.ui.hideStart();
      showCameraError(this.root, e, (t, b) => this.ui.error(t, b)); // текст по виду ошибки, встроенный браузер (AR-11)
    }
  }

  resize() {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    this.lastSize = `${w}x${h}`;
    this.home?.resize(w, h);
    this.renderer.setSize(w, h, false);
    this.tracker.resize(w, h);
    this.fx.resize(w, h);
    this.awake?.resize(w, h);
    this.paint?.resize(w, h);
  }

  private lvlT = 0;
  private lvlV = -1;
  /** уровень микрофона → кольцо кнопки: ≤ 10 Гц и только при изменении (стиль кнопки — перерисовка) */
  private micLevelTick(now: number) {
    const mic = this.engine?.mic;
    if (!mic?.isOpen) {
      if (this.lvlV > 0) this.ui.micLevel((this.lvlV = 0));
      return;
    }
    if (now - this.lvlT < 100) return;
    this.lvlT = now;
    // шаг 0,1 (кольцо 1,8 px) и 10 Гц: каждое новое значение — пересчёт стиля и перерисовка тени кнопки
    const v = Math.round(mic.level * 10) / 10;
    if (v !== this.lvlV) this.ui.micLevel((this.lvlV = v));
  }

  /**
   * Кадр. rAF приходит 60 (120) раз в секунду, но работа — только в кадрах, которые разрешил энергобюджет:
   * сначала дешёвая проверка due() по прошлому решению, и лишь потом пересчёт режима (energyTick) — пропущенный
   * кадр стоит одно сравнение. Касание/речь сбрасывают ожидание (energy.activity), реакция не ждёт кадра дрёмы.
   */
  private frame() {
    const now = performance.now();
    // WebGL-контекст потерян (glWatch): ни логики, ни рендера — до восстановления или экрана «Кот уснул»
    if (this.glWatch.isLost) return;
    if (!this.energy.due(now)) return;
    // секции изолированы (ARCH-04): упавшая молчит 1 с (FrameGuard), остальные и рендер идут — кот не застывает
    const g = this.guard;
    let sec = 'energy';
    perf.count('logic');
    perf.beginFrame();
    let dt = 0;
    try {
      if (g.on(sec, now)) {
        this.energyTick(now);
        if (g.any) g.ok(sec);
      }
      sec = 'clock';
      perf.section('tracker');
      // (часы и счётчики кадров — без своей секции: ошибки тут быть не может, а пропуск сломал бы dt)
      const raw = this.clock.getDelta();
      dt = Math.min(this.energy.maxDt, raw);
      this.quality.tick(raw, this.energy.out.renderFps);
      this.elapsed += dt;
      this.frames++;
      this.fpsT += raw; // реальное время: dt обрезан energy.maxDt — при тормозах app.fps (debug, perf) завышал частоту
      if (this.fpsT >= 0.5) {
        this.fps = this.frames / this.fpsT;
        this.frames = 0;
        this.fpsT = 0;
      }
      // дома трекер и камера стоят (src/home): ни кадров камеры, ни освещённости карты
      const atHome = this.home?.inRoom ?? false;
      sec = 'tracker';
      if (g.on(sec, now)) {
        if (!atHome) this.tracker.update(dt, this.elapsed);
        if (g.any) g.ok(sec);
      }
      sec = 'home';
      if (g.on(sec, now)) {
        this.home?.update(dt, now);
        if (g.any) g.ok(sec);
      }
      sec = 'monitor';
      if (this.director.state.appeared && !atHome && g.on(sec, now)) {
        this.cardMonitor.card(cardScreenFrac(this.tracker), dt * 1000);
        // освещённость меняется медленно: раз в секунду (кадр камеры 1280×720 → 32×24 — полное чтение кадра с GPU на iOS)
        if ((this.lumaT += dt) >= 1) {
          const l = this.luma.sample((this.tracker as { video?: HTMLVideoElement | null }).video);
          if (l !== null) this.cardMonitor.light(l, this.lumaT * 1000);
          this.lumaT = 0;
        }
        if (g.any) g.ok(sec);
      }
      perf.section('input');
      sec = 'input';
      if (g.on(sec, now)) {
        this.input.tick();
        this.micLevelTick(now);
        // мурчание-петля, пока гладят
        if (this.input.touch.isStroking && (this.purrT -= dt) <= 0) {
          this.purrT = 1.7;
          this.audio.play('purr', 0.8);
        }
        if (g.any) g.ok(sec);
      }
      perf.section('stage');
      sec = 'awake';
      if (g.on(sec, now)) {
        this.awake?.update(dt); // поза Stage.intro — до stage.update
        if (g.any) g.ok(sec);
      }
      sec = 'stage';
      if (g.on(sec, now)) {
        this.stage.update(dt);
        if (g.any) g.ok(sec);
      }
      sec = 'paint';
      if (g.on(sec, now)) {
        this.paint?.update(dt); // раскраска: мазок за котом, рисунок на карте, предложение кота
        if (g.any) g.ok(sec);
      }
      sec = 'persona';
      if (g.on(sec, now)) {
        this.syncPersona();
        if (g.any) g.ok(sec);
      }
      perf.section('director');
      sec = 'director';
      if (g.on(sec, now)) {
        this.director.update(dt);
        if (g.any) g.ok(sec);
      }
      perf.section('character');
      sec = 'character';
      if (g.on(sec, now)) {
        this.character.update(dt, this.stage.camera);
        this.paint?.lateUpdate(); // раскраска: краска — по соплу в позе этого кадра
        if (g.any) g.ok(sec);
      }
      perf.section('fx');
      sec = 'fx';
      if (g.on(sec, now)) {
        this.fx.update(dt);
        this.fx.draw();
        if (g.any) g.ok(sec);
      }
      sec = 'hook';
      if (g.on(sec, now)) {
        this.onFrame(dt);
        if (g.any) g.ok(sec);
      }
      // лист каталога открыт: кот мог пойти — сдвиг пересчитываем 4 раза в секунду
      sec = 'shift';
      if (this.shiftArea && (this.shiftT += dt) > 0.25 && g.on(sec, now)) {
        this.shiftT = 0;
        this.applyShift();
        if (g.any) g.ok(sec);
      }
    } catch (e) {
      g.fail(sec, e, now);
    }
    perf.section('render');
    // кота (и его тени) на экране нет: один кадр — очистить холст, дальше GPU не трогаем
    try {
      const empty = !this.stage.root.visible && !this.stage.shadow.visible && !this.awake?.active && this.params.tracker !== 'webxr';
      if (!empty || !this.blankDrawn) {
        this.renderShifted(dt);
        perf.count('render');
      }
      this.blankDrawn = empty;
      if (g.any) g.ok('render');
    } catch (e) {
      g.fail('render', e, now);
    }
    perf.endFrame();
    perf.mark('loop');
    if (this.stage.root.visible && !this.warmed) {
      perf.mark('cat');
      this.warmOthers();
    }
  }

  /**
   * Поворот экрана и клавиатура (ARCH-19): iOS присылает resize, пока размеры ещё старые, — слушаем ещё
   * orientationchange и visualViewport, пересчёт — в кадре (rAF) и только если размер правда изменился; после поворота —
   * ещё раз через 350 мс (iOS докладывает новый размер с опозданием).
   */
  private resizeRaf = 0;
  private lastSize = '';
  private bindResize() {
    const kick = () => {
      if (this.resizeRaf) return;
      this.resizeRaf = requestAnimationFrame(() => {
        this.resizeRaf = 0;
        if (`${this.root.clientWidth}x${this.root.clientHeight}` !== this.lastSize) this.resize();
      });
    };
    window.addEventListener('resize', kick);
    window.addEventListener('orientationchange', () => {
      kick();
      setTimeout(kick, 350);
    });
    window.visualViewport?.addEventListener('resize', kick);
  }

  /**
   * Вкладку скрыли / страница уходит (ARCH-10): звук на паузе, микрофон и камера выключены — приватность и батарея.
   * Android и ПК — дорожки останавливаются (индикатор гаснет; камеру при возврате переоткрывает сторож трекера,
   * «слушаю всегда» — движок голоса); iOS — только выключаются (второй getUserMedia за микрофоном рвёт видео, а в фоне
   * iOS сама глушит захват).
   */
  private bindBackground() {
    const tr = this.tracker as unknown as { video?: HTMLVideoElement | null; audioStream?: MediaStream | null };
    this.bgPause = new BackgroundPause({
      ctx: () => this.audio.ctx,
      // камера — только у трекера карты (его сторож переоткрывает остановленную дорожку при возврате)
      streams: () => [
        this.params.tracker === 'card' ? ((tr.video?.srcObject as MediaStream | null) ?? null) : null,
        tr.audioStream ?? null,
        (this.engine.mic as unknown as { stream?: MediaStream | null }).stream ?? null,
      ],
      closeMic: () => this.engine.mic.close(),
      stopTracks: !isIOS(),
      log: (s) => this.director?.log(s),
    });
    this.bgPause.bind();
  }
}

function makeEnergy(): EnergyBudget {
  const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const e = q.get('energy');
  return new EnergyBudget({ enabled: e === '1' || (e !== '0' && isMobileDevice()), fixedFps: Number(q.get('fps')) || 0, now: performance.now() });
}
