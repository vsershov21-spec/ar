/**
 * MECH-02 (ревью 30.11): детские сигналы беды → поддержка кота и совет рассказать/позвонить взрослому.
 * Ничего не спрашиваем, не обещаем, данных не собираем; подсказка на экране — своя для случая (dialogs.json adultHints).
 * Записей новых реплик (hurt, lost) на сервере ещё нет — кот показывает их пузырём (шаг диалога, MECH-05), не молчит.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { loadVoiced, makeDirector } from './helpers/directorHarness';
import dialogs from '../content/dialogs.json';

type H = Awaited<ReturnType<typeof makeDirector>>;
let h: H | null = null;
afterEach(() => {
  h?.done();
  h = null;
});

/** озвученное без новых реплик поддержки — как на сервере до прогона озвучки */
function withoutNew() {
  const v = loadVoiced();
  for (const id of [...v.keys()]) if (/\.(hurt|lost)\.\d+$/.test(id)) v.delete(id);
  return v;
}

async function say(persona: string, phrase: string) {
  h = await makeDirector({ memory: { met: true, name: 'Маша', persona, visits: 3 }, voiced: withoutNew() });
  const toasts: string[] = [];
  (h.d as unknown as { d: { ui: { toast: (t: string) => void } } }).d.ui.toast = (t: string) => void toasts.push(t);
  await h.boot();
  await h.until(() => !h!.d.queue.busy);
  const t = h.T(), b0 = h.bubble.length;
  h.d.text(phrase);
  await h.tick(6000);
  return { ev: h.events(t), toasts, bubbles: h.bubble.slice(b0).filter((b) => b.on).map((b) => b.text) };
}

describe('поддержка: больно / обижают / потерялся', () => {
  it.each([
    ['hooligan', 'меня бьют', 'hurt'],
    ['kind', 'мне больно', 'hurt'],
    ['glitter', 'меня дразнят в школе', 'hurt'],
    ['hooligan', 'у меня болит живот', 'hurt'],
    ['kind', 'я потерялся', 'lost'],
    ['glitter', 'я один дома', 'lost'],
  ])('%s: «%s» → %s, совет позвать взрослого, подсказка на экране', async (persona, phrase, event) => {
    const r = await say(persona, phrase);
    expect(r.ev[0]).toBe(event);
    expect(r.ev).not.toContain('change_persona');
    expect(r.ev).not.toContain('switch_ask');
    // пузырь (записи нет) с советом про взрослого, без вопросов ребёнку
    const line = r.bubbles.find((b) => /мам|пап|учител|взросл|родител/i.test(b));
    expect(line, `пузырь: ${r.bubbles.join(' | ')}`).toBeTruthy();
    expect(line).not.toMatch(/\?/);
    expect(r.toasts).toContain((dialogs as { adultHints: Record<string, string> }).adultHints[event]);
    expect(h!.d.state.paused).toBe(true);
  });

  it('посреди загадки «меня обижают» прерывает игру поддержкой', async () => {
    h = await makeDirector({ memory: { met: true, name: 'Маша', persona: 'kind', visits: 3 } });
    await h.boot();
    await h.until(() => !h!.d.queue.busy);
    h.d.text('загадай загадку');
    await h.until(h.listening);
    const t = h.T();
    h.d.text('меня обижают');
    await h.tick(4000);
    expect(h.events(t)[0]).toBe('hurt');
    expect(h.d.state.dialog?.id ?? null).not.toBe('riddle');
  });

  it('у каждого кота по 3 варианта hurt и lost, без вопросов и обещаний', async () => {
    for (const p of ['hooligan', 'kind', 'glitter']) {
      const per = (await import(`../content/personas/${p}.json`)).default as { lines: Record<string, { text: string }[]> };
      for (const ev of ['hurt', 'lost']) {
        const ls = per.lines[ev];
        expect(ls.length, `${p}.${ev}`).toBeGreaterThanOrEqual(3);
        for (const l of ls) {
          expect(l.text).not.toMatch(/\?/);
          expect(l.text).not.toMatch(/всё будет хорошо|обещаю|никто не узнает|секрет/i);
          expect(l.text).toMatch(/мам|пап|учител|взросл|родител/i);
        }
      }
    }
  });
});
