#!/usr/bin/env node
// prebuild (слоты имени ребёнка — пропускаются, OPS-03): озвучка ElevenLabs с сервера сборки → public/voice/el/ (имена с хэшем) + public/voice/el/manifest.json.
// Источник — первая читаемая из: $VOICE_EL_DIR, /srv/ar-extra/voice-el, /var/lib/vershov-commander/ar/voice-el
// (её наполняет `node scripts/voice/eleven.mjs --run` на swe; файлы там уже нормализованы −16 LUFS и с cues).
// Нет папки (ноутбук, CI) — тихо пропускаем. Сборку не роняет — кроме AR_REQUIRE_EXTRA=1 (сервер, /etc/ar/ar.env, OPS-06):
// тогда нет папки, ошибка чтения или больше 5 % реплик манифеста без файла — код выхода 1, сборка падает громко.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dst = path.join(root, 'public/voice/el');
const REQUIRE = process.env.AR_REQUIRE_EXTRA === '1';
/** запись озвучки — значение слота имени (её не публикуем) */
export const isNameSlot = (id, e = {}) => /\.slot\.name\./.test(id) || (e?.kind === 'slot' && e?.slot === 'name');
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const ok = (d) => {
  try {
    fs.accessSync(path.join(d, 'manifest.json'), fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
};
try {
  const src = [process.env.VOICE_EL_DIR, '/srv/ar-extra/voice-el', '/var/lib/vershov-commander/ar/voice-el'].filter(Boolean).find(ok);
  if (!src) {
    if (REQUIRE) {
      console.error('pull-server-voice: ОШИБКА — нет папки озвучки (AR_REQUIRE_EXTRA=1): /srv/ar-extra/voice-el/manifest.json не читается');
      process.exit(1);
    }
    process.exit(0);
  }
  const man = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
  fs.rmSync(dst, { recursive: true, force: true });
  const out = { version: 2, source: 'elevenlabs', lipsync: man.lipsync, lines: {}, templates: man.templates ?? {} };
  let n = 0, bytes = 0, missing = 0, names = 0;
  for (const [id, e] of Object.entries(man.lines ?? {})) {
    // OPS-03: слоты имени ребёнка (kind.slot.name.<Имя>) на сайт не кладём — адрес файла содержал бы имя
    if (isNameSlot(id, e)) {
      names++;
      continue;
    }
    const file = path.join(src, e.f);
    if (!fs.existsSync(file)) {
      missing++;
      continue;
    }
    const buf = fs.readFileSync(file);
    const h = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
    const rel = `el/${e.persona ?? id.split('.')[0]}/${id.replace(/[^a-zA-Zа-яА-ЯёЁ0-9._~-]/g, '_')}.${h}.mp3`;
    fs.mkdirSync(path.dirname(path.join(root, 'public/voice', rel)), { recursive: true });
    fs.writeFileSync(path.join(root, 'public/voice', rel), buf);
    // kind: line (по умолчанию) | part (кусок реплики со слотом: line, part a|b, lead) | slot (значение: slot, v)
    out.lines[id] = { f: rel, d: e.d, o: e.o, c: e.c, t: e.t, ...pick(e, ['kind', 'line', 'part', 'slot', 'v', 'lead']) };
    n++;
    bytes += buf.length;
  }
  fs.writeFileSync(path.join(dst, 'manifest.json'), JSON.stringify(out));
  console.log(`pull-server-voice: ElevenLabs ${n} реплик, ${(bytes / 1048576).toFixed(2)} МБ из ${src}` + (missing ? `; без файла: ${missing}` : '') + (names ? `; слоты имени не публикуются: ${names}` : ''));
  if (REQUIRE && (n === 0 || missing / (n + missing) > 0.05)) {
    console.error(`pull-server-voice: ОШИБКА — без файла ${missing} из ${n + missing} реплик (> 5 %, AR_REQUIRE_EXTRA=1)`);
    process.exit(1);
  }
} catch (e) {
  if (REQUIRE) {
    console.error(`pull-server-voice: ОШИБКА (${e.message})`);
    process.exit(1);
  }
  console.warn(`pull-server-voice: пропущено (${e.message})`);
}
