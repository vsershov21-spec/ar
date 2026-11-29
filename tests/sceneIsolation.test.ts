/**
 * Ревью 30.11:
 *  • MECH-09 — онборд сервиса изолирован: начало сцены заканчивает диалог/мини-игру (кот не «договаривает» вопрос
 *    поверх онборда), касания кота во время сцены — без реплик и без закрывающих экран эффектов;
 *  • MECH-10 — события среды (карта пропала, мало света) во время дрёмы не ломают позу сна;
 *  • MECH-11 — stopAct посреди ходьбы не оставляет вечную ходьбу на месте;
 *  • MECH-13 — клип, так и не заигравший из очереди под «номером», зовёт onEnd(cancelled).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { makeDirector } from './helpers/directorHarness';
import { ClipState } from '../src/character/clipState';

type H = Awaited<ReturnType<typeof makeDirector>>;
let h: H | null = null;
afterEach(() => {
  h?.done();
  h = null;
});
const mem = { met: true, name: 'Маша', persona: 'hooligan', visits: 3 };
type Deps = { stage: { walking: boolean; cancelWalk: () => void }; ui: { toast: (t: string) => void } };
const deps = (h: H) => (h.d as unknown as { d: Deps }).d;

describe('MECH-09: онборд не смешивается с диалогом кота', () => {
  it('открыли онборд посреди загадки — загадка кончилась, кот не говорит её шаги по таймерам', async () => {
    h = await makeDirector({ memory: mem });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.text('загадай загадку');
    await h.until(h.listening);
    expect(h.d.state.dialog?.id).toBe('riddle');
    h.d.enterScene('onb:samokat');
    expect(h.d.state.dialog).toBeNull();
    const t = h.T();
    await h.tick(20_000);
    expect(h.events(t).filter((e) => /^riddle/.test(e))).toEqual([]);
  });

  it('касания кота во время онборда — клип есть, реплик нет', async () => {
    h = await makeDirector({ memory: mem });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.sceneQuiet = () => true;
    const t = h.T(), c0 = h.clips.length;
    for (const k of ['tap_cat', 'tap_cat_head', 'stroke', 'poke'] as const) {
      h.d.interaction(k);
      await h.tick(1500);
    }
    expect(h.events(t)).toEqual([]);
    expect(h.clips.length).toBeGreaterThan(c0);
    h.d.sceneQuiet = () => false;
    h.d.interaction('tap_cat');
    await h.tick(2500);
    expect(h.events(t).length).toBeGreaterThan(0);
  });
});

describe('MECH-10: дрёма и события среды', () => {
  it('кот дремлет — «мало света» и пропажа карты не ставят клип поверх сна', async () => {
    h = await makeDirector({ memory: mem });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.flow('doze');
    await h.tick(1500);
    expect(h.d.dozing).toBe(true);
    const c0 = h.clips.length;
    h.d.interaction('low_light');
    h.lost();
    await h.tick(8000);
    expect(h.d.dozing).toBe(true);
    expect(h.clips.slice(c0).map((c) => c.clip)).toEqual([]);
    expect(h.d.character.currentClip).toBe('sleep_loop');
    // касание будит, как раньше
    h.found();
    h.d.interaction('tap_cat');
    await h.tick(500);
    expect(h.d.dozing).toBe(false);
  });
});

describe('MECH-11: stopAct посреди ходьбы', () => {
  it('ходьба снята — клип ходьбы не остаётся петлёй', async () => {
    h = await makeDirector({ memory: mem });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    const st = deps(h).stage;
    h.d.character.play('walk', { loop: true });
    st.walking = true;
    st.cancelWalk = () => void (st.walking = false);
    (h.d as unknown as { stopAct: () => void }).stopAct();
    expect(st.walking).toBe(false);
    expect(h.d.character.currentClip).toBe('idle');
  });
});

describe('MECH-13: onEnd ждавшего клипа не теряется', () => {
  it('клип ждал под «номером» и устарел — onEnd(cancelled)', () => {
    const cs = new ClipState();
    cs.play('flip');
    let got: boolean | undefined | 'none' = 'none';
    cs.play('sit', { onEnd: (c) => (got = c) });
    expect(cs.queued?.name).toBe('sit');
    for (let i = 0; i < 6; i++) cs.update(0.5); // > QUEUE_TTL_S, «номер» ещё защищён
    expect(got).not.toBe('none');
  });
  it('ждавший клип сменили другим — первому onEnd(cancelled)', () => {
    const cs = new ClipState();
    cs.play('flip');
    const ends: (boolean | undefined)[] = [];
    cs.play('sit', { onEnd: (c) => void ends.push(c) });
    expect(cs.queued?.name).toBe('sit');
    cs.play('wave');
    expect(ends).toEqual([true]);
  });
});
