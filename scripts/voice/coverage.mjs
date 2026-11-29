#!/usr/bin/env node
/**
 * Покрытие реплик живой озвучкой (ревью 30.11, MECH-05): какие реплики сценария не записаны в манифесте ElevenLabs.
 *
 * В строгом режиме (озвучка на сайте есть) реплика без записи: реакция — молчит, шаг диалога — пузырём без голоса.
 * Эта проверка показывает, где кот будет «немым» или «текстовым», и падает, если без записи остался шаг диалога
 * (знакомство, загадка, поддержка, прощание, смена кота…) у какого-нибудь кота.
 *
 * Манифест есть только на сервере сборки (озвучку туда кладёт `node scripts/voice/eleven.mjs --run`). Где ищем, по порядку:
 *   --manifest <файл> · $VOICE_EL_DIR/manifest.json · /srv/ar-extra/voice-el/manifest.json ·
 *   /var/lib/vershov-commander/ar/voice-el/manifest.json · public/voice/el/manifest.json (после pull-server-voice) ·
 *   dist/voice/el/manifest.json.
 * Нет манифеста (ноутбук, CI на GitHub) — «пропущено», код 0; с --require (или AR_REQUIRE_EXTRA=1) — код 2.
 *
 *   node scripts/voice/coverage.mjs                 # отчёт; код 1 — шаг диалога без записи
 *   node scripts/voice/coverage.mjs --json          # отчёт JSON (для бота/алерта)
 *   node scripts/voice/coverage.mjs --all           # падать и на мини-играх и прочих событиях
 *
 * На сервере (swe): после `npm run build` — `node scripts/voice/coverage.mjs --require` (см. docs/VOICE.md, «Покрытие»).
 * Ждущие озвучки события (новые реплики, mp3 ещё не заказаны) — voice-src/coverage-pending.txt: по ним не падаем, но
 * перечисляем.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PERSONAS = ['hooligan', 'kind', 'glitter'];
/** события мини-игр: кот их не предлагает, пока начало не озвучено (director.hasVoiced) — не «критичны» */
const GATED = /^(rps_|emo_|simon_|echo_|game_|offer_(rps|emo|simon|echo)$)/;

export const normText = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9{}]/g, '');

/** события шагов диалогов (dialogs.json → nodes[].say), без $riddle.* / $game.* */
export function dialogEvents(dialogs) {
  const out = new Set();
  for (const d of Object.values(dialogs.dialogs ?? {}))
    for (const n of Object.values(d.nodes ?? {})) for (const s of [n.say ?? []].flat()) if (s && !s.startsWith('$')) out.add(s);
  return out;
}

/**
 * Покрытие. personas: id → content/personas/<id>.json; manifest: { lines: id → { t, kind, slot, v } };
 * pending: события, ждущие озвучки. Возвращает { personas: {id: {events, missing, riddles}}, errors, pending }.
 */
export function coverage({ personas, dialogs, manifest, pending = new Set(), all = false }) {
  const lines = manifest?.lines ?? {};
  const byText = new Set(Object.entries(lines).filter(([, e]) => (e.kind ?? 'line') === 'line' && e.t).map(([id, e]) => `${id.split('.')[0]}:${normText(e.t)}`));
  const rec = (p, id, text) => {
    const e = lines[id];
    if (e && (e.kind ?? 'line') === 'line' && (!e.t || normText(e.t) === normText(text))) return true;
    return byText.has(`${p}:${normText(text)}`);
  };
  const steps = dialogEvents(dialogs);
  const res = { personas: {}, errors: [], pending: [] };
  for (const [p, per] of Object.entries(personas)) {
    const r = { events: 0, voiced: 0, missing: [], textOnly: [], riddles: { total: 0, q: 0, missingQ: [] } };
    for (const [ev, ls] of Object.entries(per.lines ?? {})) {
      r.events++;
      // {name} записью не звучит никогда (OPS-03): такие варианты не в счёт; {answer} — целиком «@rNN» или кусками
      const ok = ls.filter((l) => !l.text.includes('{name}')).some((l) => (l.text.includes('{answer}') ? Object.keys(lines).some((k) => k.startsWith(`${l.id}@`) || k === `${l.id}~a`) : rec(p, l.id, l.text)));
      if (ok) {
        r.voiced++;
        continue;
      }
      const critical = steps.has(ev) && (all || !GATED.test(ev));
      if (!critical) {
        r.missing.push(ev);
        continue;
      }
      r.textOnly.push(ev);
      if (pending.has(ev)) res.pending.push(`${p}.${ev}`);
      else res.errors.push(`${p}.${ev}: шаг диалога без записи (покажется пузырём без голоса)`);
    }
    for (const q of per.riddles ?? []) {
      r.riddles.total++;
      if (rec(p, `${p}.riddle.${q.id}.q`, q.q)) r.riddles.q++;
      else r.riddles.missingQ.push(q.id);
    }
    if (r.riddles.total && !r.riddles.q) res.errors.push(`${p}: ни у одной загадки не записан вопрос`);
    res.personas[p] = r;
  }
  return res;
}

function findManifest(argv) {
  const i = argv.indexOf('--manifest');
  const cands = [
    i >= 0 ? argv[i + 1] : null,
    process.env.VOICE_EL_DIR && path.join(process.env.VOICE_EL_DIR, 'manifest.json'),
    '/srv/ar-extra/voice-el/manifest.json',
    '/var/lib/vershov-commander/ar/voice-el/manifest.json',
    path.join(root, 'public/voice/el/manifest.json'),
    path.join(root, 'dist/voice/el/manifest.json'),
  ].filter(Boolean);
  for (const f of cands) {
    try {
      fs.accessSync(f, fs.constants.R_OK);
      return f;
    } catch {
      /* дальше */
    }
  }
  return null;
}

function main(argv) {
  const json = argv.includes('--json');
  const require = argv.includes('--require') || process.env.AR_REQUIRE_EXTRA === '1';
  const file = findManifest(argv);
  if (!file) {
    console.log(`voice:coverage — манифест озвучки не найден (он есть только на сервере сборки) — ${require ? 'ОШИБКА' : 'пропущено'}`);
    return require ? 2 : 0;
  }
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const personas = Object.fromEntries(PERSONAS.map((p) => [p, JSON.parse(fs.readFileSync(path.join(root, `content/personas/${p}.json`), 'utf8'))]));
  const dialogs = JSON.parse(fs.readFileSync(path.join(root, 'content/dialogs.json'), 'utf8'));
  let pending = new Set();
  try {
    pending = new Set(fs.readFileSync(path.join(root, 'voice-src/coverage-pending.txt'), 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));
  } catch {
    /* нет файла — ждущих нет */
  }
  const r = coverage({ personas, dialogs, manifest, pending, all: argv.includes('--all') });
  if (json) console.log(JSON.stringify({ manifest: file, ...r }, null, 1));
  else {
    console.log(`voice:coverage — манифест ${file}`);
    for (const [p, x] of Object.entries(r.personas)) {
      console.log(`  ${p}: событий ${x.events}, с записью ${x.voiced}; загадок с записанным вопросом ${x.riddles.q}/${x.riddles.total}${x.riddles.missingQ.length ? ` (нет: ${x.riddles.missingQ.join(', ')})` : ''}`);
      if (x.textOnly.length) console.log(`    шаги диалога пузырём: ${x.textOnly.join(', ')}`);
      if (x.missing.length) console.log(`    молчат (реакции и игры без записи): ${x.missing.length} — ${x.missing.slice(0, 12).join(', ')}${x.missing.length > 12 ? '…' : ''}`);
    }
    if (r.pending.length) console.log(`  ждут озвучки (voice-src/coverage-pending.txt): ${r.pending.join(', ')}`);
    for (const e of r.errors) console.log(`  ОШИБКА ${e}`);
    console.log(r.errors.length ? `voice:coverage — ${r.errors.length} ошибок` : 'voice:coverage — ок');
  }
  return r.errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
