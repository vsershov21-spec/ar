/**
 * MECH-19 (ревью 30.11): к ребёнку — без рода (content/README.md, «Правила для всех реплик»). Строки интерфейса
 * (src/ui) раньше обходили проверку content/build.py: «Ты попробовал всё», «ещё не пробовал», «как будто ты её сказал».
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(__dirname, '../src/ui');
/** обращения к ребёнку в мужском/женском роде (прошедшее время «ты …л», «…ла») и частые формы */
const GENDERED = /(?<![а-яё])(ты\s+(?:уже\s+|её\s+|его\s+|не\s+)*[а-яё]+(?:л|ла)|не пробовал[аи]?|уже пробовал[аи]?|ты\s+(?:пришёл|пришел|пришла|готов|готова))(?![а-яё])/iu;

describe('интерфейс обращается к ребёнку без рода', () => {
  it('шаблон ловит прежние строки', () => {
    for (const t of ['Ты попробовал всё — 8 из 8!', ' — ещё не пробовал!', 'как будто ты её сказал', 'уже пробовал — можно ещё']) expect(GENDERED.test(t), t).toBe(true);
    for (const t of ['Всё открыто — 8 из 8!', ' — новое!', 'кот услышит эту фразу', 'можно ещё', 'ты тут', 'Тыква']) expect(GENDERED.test(t), t).toBe(false);
  });
  it('src/ui/*.ts: строки без «ты попробовал», «не пробовал», «ты сказал»', () => {
    const bad: string[] = [];
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      // только строковые литералы (комментарии про «ребёнок уже пробовал» — не текст для ребёнка)
      for (const m of src.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) if (GENDERED.test(m[2])) bad.push(`${f}: ${m[2]}`);
    }
    expect(bad).toEqual([]);
  });
});
