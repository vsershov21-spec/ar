/**
 * Загадки и реплики без записи (ревью 30.11):
 *  • MECH-05 — с живой озвучкой загадка выбирается из тех, у которых записан вопрос; если вопрос не записан ни у одной —
 *    он показывается пузырём ДО того, как откроется микрофон (а не «тишина 8 с и ответ»).
 *  • MECH-07 — без микрофона/распознавания: 3 чипа-ответа (правильный + 2 других ответа этого кота) и «Сдаюсь»;
 *    нажатие правильного — «верно».
 */
import { describe, it, expect, afterEach } from 'vitest';
import { loadVoiced, makeDirector } from './helpers/directorHarness';
import { Suggester } from '../src/scenario/suggest';

type H = Awaited<ReturnType<typeof makeDirector>>;
let h: H | null = null;
afterEach(() => {
  h?.done();
  h = null;
});
const mem = { met: true, name: 'Маша', persona: 'hooligan', visits: 3 };

describe('MECH-05: загадка только с записанным вопросом', () => {
  it('записан вопрос только у r05 — кот загадывает r05, сколько бы ни просили', async () => {
    const voiced = loadVoiced();
    for (const id of [...voiced.keys()]) if (/^hooligan\.riddle\.r0[^5]\.q$/.test(id)) voiced.delete(id);
    h = await makeDirector({ memory: mem, voiced });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    for (let i = 0; i < 3; i++) {
      h.d.text('загадай загадку');
      await h.until(h.listening);
      expect(h.spoken.filter((s) => /riddle\.r\d+\.q$/.test(s.id)).at(-1)?.id).toBe('hooligan.riddle.r05.q');
      h.d.text('сдаюсь');
      await h.until(() => !h!.d.queue.busy && h!.d.state.dialog?.node !== 'ask', 20_000);
      h.d.text('нет');
      await h.until(() => !h!.d.state.dialog && !h!.d.queue.busy, 20_000);
    }
  });

  it('вопросы не записаны совсем — вопрос пузырём до микрофона, не пропуск', async () => {
    const voiced = loadVoiced();
    for (const id of [...voiced.keys()]) if (/^hooligan\.riddle\.r\d+\.(q|hint)$/.test(id)) voiced.delete(id);
    h = await makeDirector({ memory: mem, voiced });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    const b0 = h.bubble.length;
    h.d.text('загадай загадку');
    await h.until(h.listening);
    const q = h.spoken.find((s) => /^hooligan\.riddle\.r\d+\.q$/.test(s.id));
    expect(q, 'вопрос загадки показан').toBeTruthy();
    expect(h.bubble.slice(b0).some((b) => b.on && b.text === q!.text)).toBe(true);
    expect(h.log.some((l) => /не озвучена — пузырём/.test(l.s))).toBe(true);
    // микрофон открылся после вопроса
    expect(h.listens.at(-1)!.t).toBeGreaterThanOrEqual(q!.t);
  });

  it('реакция (приоритет 1) без записи по-прежнему молчит', async () => {
    const voiced = loadVoiced();
    for (const id of [...voiced.keys()]) if (id.startsWith('hooligan.tap_cat_tail.')) voiced.delete(id);
    h = await makeDirector({ memory: mem, voiced });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    const t = h.T();
    h.d.interaction('tap_cat_tail');
    await h.tick(3000);
    expect(h.events(t)).not.toContain('tap_cat_tail');
  });
});

describe('MECH-07: загадка без микрофона — ответ чипами', () => {
  it('3 варианта (правильный среди них) + «Сдаюсь»; нажатие правильного — похвала', async () => {
    h = await makeDirector({ memory: mem });
    (h.d as unknown as { d: { voiceIn: () => unknown } }).d.voiceIn = () => ({ mic: false, asr: false, ready: false });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.text('загадай загадку');
    await h.until(h.listening);
    const gc = h.d.gameChoices();
    expect(gc?.game).toBe('riddle');
    expect(gc!.options.length).toBe(3);
    expect(new Set(gc!.options.map((o) => o.label)).size).toBe(3);
    const r = (h.d as unknown as { currentRiddle: () => { answer: string } }).currentRiddle();
    const right = gc!.options.find((o) => o.label.toLowerCase() === r.answer.toLowerCase());
    expect(right).toBeTruthy();
    // одинаковые на каждом кадре (чипы не прыгают)
    expect(h.d.gameChoices()!.options).toEqual(gc!.options);
    // чипы: 3 ответа + «Сдаюсь»
    const sg = new Suggester();
    const st = h.d.state;
    const chips = sg.update({
      now: 1000, phase: st.phase, appeared: true, game: { id: gc!.game, options: gc!.options },
      dialog: { id: 'riddle', node: st.dialog!.node, listening: true, expect: ['right', 'giveup', 'wrong', 'timeout'] },
      paused: false, dozing: false, speaking: false, quietMs: 0, visits: 3, available: new Map(), tried: () => false,
    }).chips;
    expect(chips.map((c) => c.label)).toEqual([...gc!.options.map((o) => o.label), 'Сдаюсь']);
    const t = h.T();
    h.d.text(right!.label);
    await h.until(() => !h!.d.queue.busy && h!.d.state.dialog?.node !== 'ask', 10_000);
    expect(h.events(t)).toContain('riddle_right');
  });

  it('с микрофоном вариантов нет (отвечают голосом)', async () => {
    h = await makeDirector({ memory: mem });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.text('загадай загадку');
    await h.until(h.listening);
    expect(h.d.gameChoices()).toBeNull();
  });
});
