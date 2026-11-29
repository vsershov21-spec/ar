// @vitest-environment jsdom
/**
 * Онборды в сервисы (src/ui/serviceOnboard.ts, config/onboards.ts, docs/scenario/ONBOARDS.md):
 *   Самокат — витрина (29.11): реплики кота → предметы в плитки «что есть» → «Привезут быстро» → «Классно!» / «Ещё посмотрю»;
 *             без корзины, «отправить маме» и оплаты; «Открыть Самокат» — только с настоящей ссылкой;
 *   СберKids — копилка (монетки, прогресс) → экскурс 3 шага → «Войти в СберKids» (существующий переход с меткой точки).
 * Каждый шаг — событие onb_step без имени ребёнка (152-ФЗ).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sent: { name: string; props: Record<string, unknown> }[] = [];
vi.mock('../src/analytics', () => ({ track: (name: string, props: Record<string, unknown> = {}) => void sent.push({ name, props }) }));

import { ServiceOnboard, PIG_COINS_MAX, type OnbHost } from '../src/ui/serviceOnboard';
import { KIDS_TOUR, KIDS_TOUR_FUN, SAMOKAT_TAP, ONB_EVENTS, ONB_LINES, ONB_MS, ONB_VOICE_EVENTS, ONB_VOICE_LINES, PIGGY, SAMOKAT_DEEPLINK, SAMOKAT_SHOW, SVC_ITEMS, isPlaceholderUrl, withMark } from '../src/config/onboards';
import fs from 'node:fs';
import path from 'node:path';

function host(over: Partial<OnbHost> = {}) {
  const root = document.createElement('div');
  root.className = 'ui';
  document.body.appendChild(root);
  const said: string[] = [];
  const clips: string[] = [];
  const shifts: unknown[] = [];
  const sheets: string[] = [];
  const h: OnbHost = {
    root,
    persona: () => ({ id: 'kind', name: 'Добряк' }),
    say: (t) => void said.push(t),
    clip: (c) => void clips.push(c),
    sound: () => undefined,
    catPoint: () => ({ x: 195, y: 300 }),
    activity: () => undefined,
    shift: (f) => void shifts.push(f),
    showSheet: (u) => void sheets.push(u),
    src: () => 'lipetsk39',
    ...over,
  };
  return { h, root, said, clips, shifts, sheets };
}
const steps = (svc: string) => sent.filter((e) => e.name === 'onb_step' && e.props.svc === svc).map((e) => e.props.step);
const tap = (root: HTMLElement, k: string) => (root.querySelector(`[data-k="${k}"]`) as HTMLElement).click();

describe('онборд Самоката', () => {
  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** до кнопок финала: приветствие → плитки по одной → «Привезут быстро» */
  const toEnd = () => vi.advanceTimersByTime(ONB_MS.hello + SAMOKAT_SHOW.length * ONB_MS.snack + ONB_MS.fly * 2 + ONB_MS.toSheet + ONB_MS.fast + 200);

  it('витрина: реплики кота → плитки «что есть» загораются по одной → «Привезут быстро» → «Классно!»', () => {
    const { h, root, said } = host();
    const o = new ServiceOnboard(h);
    o.open('samokat');
    expect(o.active).toBe('samokat');
    expect(root.classList.contains('onb-on')).toBe(true);
    expect(said[0]).toBe(ONB_LINES.samokat.hello);
    expect(o.stage).toBe('show');
    expect(root.querySelector('.onb-head b')?.textContent).toBe('Что есть в Самокате');
    expect(root.querySelectorAll('.onb-tile').length).toBe(SAMOKAT_SHOW.length + 1);
    expect(root.querySelectorAll('.onb-tile.on').length).toBe(0);
    vi.advanceTimersByTime(ONB_MS.hello + 10);
    expect(said[1]).toBe(ONB_LINES.samokat.show);
    // jsdom без Web Animations: предмет «долетает» по таймеру
    vi.advanceTimersByTime(SAMOKAT_SHOW.length * ONB_MS.snack + ONB_MS.fly);
    expect(o.shown).toBe(SAMOKAT_SHOW.length);
    expect(root.querySelectorAll('.onb-tile.on').length).toBe(SAMOKAT_SHOW.length);
    vi.advanceTimersByTime(ONB_MS.toSheet + ONB_MS.fly);
    expect(said.at(-1)).toBe(ONB_LINES.samokat.fast);
    expect(root.querySelector('.onb-tile.fast.on')).not.toBeNull();
    vi.advanceTimersByTime(ONB_MS.fast + 50);
    expect(o.stage).toBe('end');
    expect(root.querySelector('[data-k="wow"]')?.textContent).toBe('Классно!');
    expect(root.querySelector('[data-k="later"]')?.textContent).toBe('Ещё посмотрю');
    tap(root, 'wow');
    expect(said.at(-1)).toBe(ONB_LINES.samokat.wow);
    expect(o.active).toBe(null);
    expect(root.classList.contains('onb-on')).toBe(false);
    expect(steps('samokat')).toEqual(['open', 'hello', 'show', 'item', 'item', 'item', 'item', 'item', 'fast', 'end', 'done']);
    expect(sent.filter((e) => e.props.step === 'item').map((e) => e.props.n)).toEqual([1, 2, 3, 4, 5]);
  });

  it('без давления: нет корзины, «отправить маме», оплаты; «Открыть Самокат» нет, пока ссылка — плейсхолдер', () => {
    const { h, root } = host();
    const o = new ServiceOnboard(h);
    o.open('samokat');
    const seen: string[] = [];
    for (let i = 0; i < 40 && o.stage !== 'end'; i++) {
      seen.push(root.textContent ?? '');
      vi.advanceTimersByTime(500);
    }
    expect(o.stage).toBe('end');
    seen.push(root.textContent ?? '');
    for (const t of seen) expect(t).not.toMatch(/корзин|оплат|отправ|мам|пап|заказ|купи/i);
    for (const t of Object.values(ONB_LINES.samokat)) expect(t).not.toMatch(/корзин|оплат|отправ|мам|пап|заказ|купи/i);
    expect(isPlaceholderUrl(SAMOKAT_DEEPLINK)).toBe(true);
    expect(root.querySelector('[data-k="open_app"]')).toBeNull();
    expect(root.querySelector('[data-k="send"]')).toBeNull();
  });

  it('финал: плитки — кнопки ≥ 44 px; нажал — кот реагирует (клип, эмоция) и говорит про вкус, шаг tap', () => {
    const faces: string[] = [];
    const { h, root, said, clips } = host({ emote: (f) => void faces.push(f) });
    const o = new ServiceOnboard(h);
    o.open('samokat');
    toEnd();
    expect(o.stage).toBe('end');
    const tiles = root.querySelectorAll('button.onb-tile');
    expect(tiles.length).toBe(SAMOKAT_SHOW.length + 1);
    tap(root, 'tile:icecream');
    expect(said.at(-1)).toBe(SAMOKAT_TAP.icecream);
    expect(clips.length).toBeGreaterThan(0);
    expect(faces.length).toBeGreaterThan(0);
    expect(o.active).toBe('samokat');
    expect(sent.at(-1)!.props).toMatchObject({ step: 'tap', n: 5 });
    for (const t of Object.values(SAMOKAT_TAP)) expect(t).not.toMatch(/корзин|оплат|отправ|мам|пап|заказ|купи/i);
  });

  it('«Ещё посмотрю» — мягкий выход: реплика кота, шаг later, онборд закрывается', () => {
    const { h, root, said } = host();
    const o = new ServiceOnboard(h);
    o.open('samokat');
    toEnd();
    expect(o.stage).toBe('end');
    tap(root, 'later');
    expect(said.at(-1)).toBe(ONB_LINES.samokat.later);
    expect(o.active).toBe(null);
    expect(steps('samokat').slice(-2)).toEqual(['later', 'close']);
    expect(sent.at(-1)!.props.at).toBe('end');
  });

  it('ARCH-12: финал не держит телефон бодрым — «активность» только первые 15 с, без касаний 45 с — закрывается сам', () => {
    let act = 0;
    const { h } = host({ activity: () => void act++ });
    const o = new ServiceOnboard(h);
    o.open('samokat');
    toEnd();
    expect(o.stage).toBe('end');
    vi.advanceTimersByTime(ServiceOnboard.KEEP_FINAL_MS + 100);
    const n = act;
    vi.advanceTimersByTime(20_000);
    expect(act).toBe(n); // телефон может задремать (энергобюджет, лестница тишины)
    expect(o.active).toBe('samokat');
    vi.advanceTimersByTime(ServiceOnboard.IDLE_CLOSE_MS);
    expect(o.active).toBe(null);
    expect(steps('samokat').at(-1)).toBe('close');
    expect(sent.at(-1)!.props.at).toBe('end');
  });

  it('ARCH-12: касание в финале откладывает автозакрытие', () => {
    const { h, root } = host();
    const o = new ServiceOnboard(h);
    o.open('samokat');
    toEnd();
    vi.advanceTimersByTime(ServiceOnboard.IDLE_CLOSE_MS - 1000);
    (root.querySelector('[data-k^="tile:"]') as HTMLElement).click();
    vi.advanceTimersByTime(ServiceOnboard.IDLE_CLOSE_MS - 1000);
    expect(o.active).toBe('samokat');
    vi.advanceTimersByTime(2000);
    expect(o.active).toBe(null);
  });

  it('× посреди — событие close с шагом, таймеры не срабатывают, кот возвращается на место', () => {
    const { h, root, shifts } = host();
    const o = new ServiceOnboard(h);
    o.open('samokat');
    vi.advanceTimersByTime(ONB_MS.hello + ONB_MS.snack * 2);
    tap(root, 'close');
    expect(o.active).toBe(null);
    const n = o.shown;
    vi.advanceTimersByTime(20_000);
    expect(o.shown).toBe(n);
    expect(steps('samokat').at(-1)).toBe('close');
    expect(sent.at(-1)!.props.at).toBe('show');
    expect(shifts.at(-1)).toBe(null);
  });
});

describe('онборд СберKids', () => {
  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('копилка наполняется монетками → экскурс 3 шага («Дальше») → «Войти в СберKids» с меткой точки', () => {
    const opened: string[] = [];
    vi.spyOn(window, 'open').mockImplementation((u) => (opened.push(String(u)), { opener: {} } as Window));
    const { h, root, said } = host();
    const o = new ServiceOnboard(h);
    o.open('kids');
    expect(said[0]).toBe(ONB_LINES.kids.hello);
    expect(o.stage).toBe('piggy');
    expect(o.piggy).toBe(PIGGY.from);
    vi.advanceTimersByTime(ONB_MS.hello * 0.6 + PIGGY.coins * ONB_MS.coin + ONB_MS.fly);
    expect(o.piggy).toBe(PIGGY.to);
    vi.advanceTimersByTime(ONB_MS.toSheet + 100);
    expect(o.stage).toBe('tour');
    for (let k = 0; k < KIDS_TOUR.length; k++) {
      expect(root.querySelector('.onb-tour')?.getAttribute('data-t')).toBe(KIDS_TOUR[k].id);
      expect(said.at(-1)).toBe(ONB_LINES.kids.tour[k]);
      tap(root, 'next');
    }
    expect(o.stage).toBe('go');
    expect(root.querySelector('[data-k="kids_go"]')?.textContent).toContain('Войти в СберKids');
    tap(root, 'kids_go');
    expect(opened.length).toBe(1);
    expect(opened[0]).toContain('utm_source=ar_cat');
    expect(opened[0]).toContain('utm_content=onb');
    expect(opened[0]).toContain('utm_campaign=lipetsk39');
    vi.advanceTimersByTime(500);
    expect(o.active).toBe(null);
    expect(steps('kids')).toEqual(['open', 'hello', 'piggy', 'coin', 'coin', 'coin', 'coin', 'coin', 'tour', 'tour', 'tour', 'go_offer', 'go']);
    expect(sent.some((e) => e.name === 'sberkids_click' && e.props.kind === 'web_onb')).toBe(true);
  });

  it('экскурс: картинка шага — кнопка (кот смеётся, автолистание ждёт); в финале копилку можно кормить монетками', () => {
    vi.spyOn(window, 'open').mockImplementation(() => ({ opener: {} }) as Window);
    const { h, root, clips } = host();
    const o = new ServiceOnboard(h);
    o.open('kids');
    vi.advanceTimersByTime(ONB_MS.hello * 0.6 + PIGGY.coins * ONB_MS.coin + ONB_MS.fly + ONB_MS.toSheet + 100);
    expect(o.stage).toBe('tour');
    expect(clips.at(-1)).toBe(KIDS_TOUR_FUN[0].clip);
    vi.advanceTimersByTime(ONB_MS.tourAuto - 1000);
    tap(root, 'tico');
    expect(clips.at(-1)).toBe('laugh');
    vi.advanceTimersByTime(2000);
    // после нажатия шаг не пролистался по старому таймеру
    expect(root.querySelector('.onb-tour')?.getAttribute('data-t')).toBe(KIDS_TOUR[0].id);
    for (let k = 0; k < KIDS_TOUR.length; k++) tap(root, 'next');
    expect(o.stage).toBe('go');
    const before = o.piggy;
    tap(root, 'pig');
    vi.advanceTimersByTime(ONB_MS.fly + 10);
    expect(o.piggy).toBe(before + 5);
    expect(steps('kids').at(-1)).toBe('pig');
  });

  it('экскурс листается сам, если ребёнок не жмёт «Дальше»', () => {
    const { h } = host();
    const o = new ServiceOnboard(h);
    o.open('kids');
    vi.advanceTimersByTime(ONB_MS.hello + PIGGY.coins * ONB_MS.coin + ONB_MS.fly + ONB_MS.toSheet + KIDS_TOUR.length * ONB_MS.tourAuto + 500);
    expect(o.stage).toBe('go');
  });
});

describe('онборды: конфиг и аналитика без персональных данных', () => {
  it('в меню — два значка сервиса; все реплики онбордов — в списке для озвучки', () => {
    expect(SVC_ITEMS.map((s) => s.id)).toEqual(['svc:samokat', 'svc:kids']);
    for (const t of [...Object.values(ONB_LINES.samokat), ONB_LINES.kids.hello, ONB_LINES.kids.piggy, ...ONB_LINES.kids.tour, ONB_LINES.kids.go, ONB_LINES.kids.later]) expect(ONB_VOICE_LINES).toContain(t);
    // ни одна реплика не зовёт «погладить» (pilot.noCare)
    for (const t of ONB_VOICE_LINES) expect(t).not.toMatch(/глад|щекоч|обним|ласк/i);
  });
  it('озвучка: у каждого шага — событие onb_*, у каждого кота на него одна реплика без слов ласки (длина ±20 % от запасной)', () => {
    expect(ONB_VOICE_EVENTS).toHaveLength(12);
    expect(new Set(ONB_VOICE_EVENTS).size).toBe(12);
    const ev = JSON.parse(fs.readFileSync(path.resolve('content/events.json'), 'utf8')).events as { id: string }[];
    const fallback = new Map<string, string>([
      ...Object.entries(ONB_EVENTS.samokat).map(([k, e]) => [e, ONB_LINES.samokat[k as keyof typeof ONB_LINES.samokat]] as [string, string]),
      [ONB_EVENTS.kids.hello, ONB_LINES.kids.hello], [ONB_EVENTS.kids.piggy, ONB_LINES.kids.piggy], [ONB_EVENTS.kids.go, ONB_LINES.kids.go],
      [ONB_EVENTS.kids.later, ONB_LINES.kids.later], ...ONB_EVENTS.kids.tour.map((e, i) => [e, ONB_LINES.kids.tour[i]] as [string, string]),
    ]);
    for (const e of ONB_VOICE_EVENTS) {
      expect(ev.some((x) => x.id === e)).toBe(true);
      for (const pid of ['hooligan', 'kind', 'glitter']) {
        const p = JSON.parse(fs.readFileSync(path.resolve(`content/personas/${pid}.json`), 'utf8'));
        const ls = p.lines[e] as { text: string }[];
        expect(ls, `${pid}.${e}`).toHaveLength(1);
        expect(ls[0].text).not.toMatch(/глад|щекоч|обним|ласк/i);
        const base = fallback.get(e)!.length;
        expect(Math.abs(ls[0].text.length - base) / base, `${pid}.${e}: «${ls[0].text}»`).toBeLessThanOrEqual(0.2);
      }
    }
  });
  it('реплика шага уходит с событием; нажатие кнопки обрывает прежнюю (cut), закрытие крестиком — снимает недоговорённое', () => {
    vi.useFakeTimers();
    const calls: [string, string | undefined, boolean | undefined][] = [];
    let hushed = 0;
    const { h, root } = host({ say: (t, _ms, e, cut) => void calls.push([t, e, cut]), hush: () => void hushed++ });
    const o = new ServiceOnboard(h);
    o.open('kids');
    expect(calls[0]).toEqual([ONB_LINES.kids.hello, 'onb_kids_hello', false]);
    vi.advanceTimersByTime(ONB_MS.hello + PIGGY.coins * ONB_MS.coin + ONB_MS.fly + ONB_MS.toSheet + 200);
    expect(o.stage).toBe('tour');
    expect(calls.at(-1)).toEqual([ONB_LINES.kids.tour[0], 'onb_kids_tour_1', false]);
    tap(root, 'next');
    expect(calls.at(-1)).toEqual([ONB_LINES.kids.tour[1], 'onb_kids_tour_2', true]);
    tap(root, 'close');
    expect(hushed).toBe(1);
    o.dispose();
    vi.useRealTimers();
  });
  it('onb_step: только сервис, метка шага, номер, способ; текст/имя выбрасываются', async () => {
    const { sanitize } = await vi.importActual<typeof import('../src/analytics')>('../src/analytics');
    expect(sanitize('onb_step', { svc: 'samokat', step: 'item', n: 3, name: 'Маша', text: 'Ой!' })).toEqual({ name: 'onb_step', props: { svc: 'samokat', step: 'item', n: 3 } });
    expect(sanitize('onb_step', { svc: 'kids', step: 'go', kind: 'web' })!.props).toEqual({ svc: 'kids', step: 'go', kind: 'web' });
  });
  it('withMark: метка источника к https-ссылке и к схеме приложения', () => {
    expect(withMark('https://example.org/app?x=1', 'onb', 'msk1')).toBe('https://example.org/app?x=1&utm_source=ar_cat&utm_content=onb&utm_campaign=msk1');
    expect(withMark('https://example.org/', 'onb', null)).toBe('https://example.org/?utm_source=ar_cat&utm_content=onb');
    expect(withMark('sberkids:open', 'onb', 'a')).toBe('sberkids:open?utm_source=ar_cat&utm_content=onb&utm_campaign=a');
  });
});

describe('копилка: спам тапами (MECH-12)', () => {
  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it(`20 тапов подряд — в полёте не больше ${PIG_COINS_MAX} монеток; салют один раз, когда копилка полна`, () => {
    vi.spyOn(window, 'open').mockImplementation(() => ({ opener: {} }) as Window);
    const { h, root, clips } = host();
    const o = new ServiceOnboard(h);
    o.open('kids');
    vi.advanceTimersByTime(ONB_MS.hello * 0.6 + PIGGY.coins * ONB_MS.coin + ONB_MS.fly + ONB_MS.toSheet + 100);
    for (let k = 0; k < KIDS_TOUR.length; k++) tap(root, 'next');
    expect(o.stage).toBe('go');
    for (let i = 0; i < 20; i++) tap(root, 'pig');
    expect(root.querySelectorAll('.onb-coin').length).toBeLessThanOrEqual(PIG_COINS_MAX);
    // кормим до конца и дальше
    for (let n = 0; n < 40; n++) {
      tap(root, 'pig');
      tap(root, 'pig');
      vi.advanceTimersByTime(ONB_MS.fly + 10);
    }
    expect(o.piggy).toBe(100);
    expect(clips.filter((c) => c === 'celebrate').length).toBe(1);
  });
});
