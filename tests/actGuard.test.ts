/**
 * Шаблон с предметом / скейт и клипы тела (ревью MECH-03/04, флейк e2e 13_attr):
 *  - режиссёр в покое не ставит варианты из «чёрного списка» (IDLE_SKIP: какао/зеркальце сами брали предмет);
 *  - GlbCharacter.play() во время шаблона: покой/речь не перебивают, клип тела снимает шаблон, потом играет.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { IDLE_SKIP } from '../src/character/clipState';
import { GlbCharacter } from '../src/character/glbCharacter';
import { makeDirector } from './helpers/directorHarness';

type H = Awaited<ReturnType<typeof makeDirector>>;
let h: H | null = null;
afterEach(() => {
  h?.done();
  h = null;
});

describe('режиссёр: варианты покоя', () => {
  for (const persona of ['kind', 'glitter', 'hooligan'])
    it(`${persona}: за 2 минуты покоя — ни одного варианта из IDLE_SKIP (кружка/зеркальце сами, наушники со швом)`, async () => {
      h = await makeDirector({ memory: { met: true, name: 'Маша', persona, visits: 3 } });
      await h.boot();
      await h.until(() => !h!.d.queue.busy);
      // фирменное «с возвращением» (signature: какао/зеркальце — сцена по замыслу) — в первые секунды; дальше — покой
      for (let i = 0; i < 15; i++) await h.tick(1000);
      const from = h.clips.length;
      for (let i = 0; i < 120; i++) await h.tick(1000);
      const idles = h.clips.slice(from).map((c) => c.clip).filter((c) => /^idle_/.test(c));
      expect(idles.filter((c) => IDLE_SKIP.test(c))).toEqual([]);
    }, 60_000);
});

function fakeChar(act: unknown) {
  const ch = Object.create(GlbCharacter.prototype) as GlbCharacter & Record<string, unknown>;
  const played: string[] = [];
  Object.assign(ch, {
    act,
    restUrl: null,
    actions: new Map(),
    toolIK: { mode: 'off' },
    props: null,
    model: {},
    clips: { play: (c: string) => played.push(c), requested: 'idle_breathe' },
  });
  const cancel = vi.fn(() => ((ch as Record<string, unknown>).act = null));
  (ch as Record<string, unknown>).cancelAct = cancel;
  return { ch, played, cancel };
}

describe('GlbCharacter.play во время шаблона', () => {
  it('покой, речь, вариант покоя, сцена какао — не перебивают шаблон (onEnd всё равно приходит)', async () => {
    const { ch, played, cancel } = fakeChar({ kind: 'hold', id: 'cocoa_show' });
    const onEnd = vi.fn();
    ch.play('idle');
    ch.play('talk', { loop: true });
    ch.play('idle_look_around' as never, { onEnd });
    ch.play('idle_kind_cocoa' as never);
    await Promise.resolve();
    expect(played).toEqual([]);
    expect(cancel).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
  it('клип тела (прыжок, «показать на кнопку») — сначала снимает шаблон, потом играет', () => {
    const { ch, played, cancel } = fakeChar({ kind: 'skate', id: 'skate_show' });
    ch.play('jump');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(played).toEqual(['jump']);
  });
  it('force — как раньше: клип без снятия шаблона', () => {
    const { ch, played, cancel } = fakeChar({ kind: 'hold', id: 'mirror' });
    ch.play('jump', { force: true });
    expect(cancel).not.toHaveBeenCalled();
    expect(played).toEqual(['jump']);
  });
  it('без шаблона — как раньше', () => {
    const { ch, played } = fakeChar(null);
    ch.play('jump');
    ch.play('idle');
    expect(played).toEqual(['jump', 'idle']);
  });
});
