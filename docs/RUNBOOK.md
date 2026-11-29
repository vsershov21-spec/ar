# RUNBOOK: деплой, выпуск, откат, инциденты (ar.vershov.com)

Ревью 30.11 (OPS-01…OPS-23, QA-01). Кто что делает: **G** — push в GitHub (ноутбук / песочница Claude),
**VC** — пользователь `vershov-commander` на сервере swe (Desktop Commander, без sudo), **R** — root на swe.

| адрес | что | откуда | как обновляется |
|---|---|---|---|
| `/mvp/` | пилот с детьми (редакция pilot) | ветка `release` | только выпуском (`npm run release:promote`) |
| `/`, `/lab/`, `/test/` | MVP-корень, lab, тестовые флоу | `main` | каждый push в `main` (2–5 мин) |
| `/api/progress/*` | прогресс и воронка | `/opt/ar-progress` | `pilot-setup.sh` (R) |

Главное с 30.11:
- **/mvp изолирован от main** (OPS-01): у пилота свой снимок ассетов (`/mvp/models`, `/mvp/voice`, Vosk, клипы Meshy,
  звуки) — push в main, новая озвучка в `/srv/ar-extra` и задачи ar-auto детям ничего не меняют без выпуска.
- **Откат за секунды** (OPS-02): `ar-rollback prev` (VC) или `npm run release:rollback` (G, ≤ 2 мин).
- **Красный main не блокирует /mvp** (OPS-04), сломанная сборка не выкатывается (дымовой тест до и HTTP-проверка
  после переключения, OPS-05/06).
- Мониторинг (`ar-monitor`, OPS-09), Caddy и юниты в репозитории (OPS-13), заголовки безопасности (OPS-14).

## 1. Деплой main (корень, /lab, /test)

1. В `main` — как обычно: `tsc` + полный `vitest` + `build` зелёные до push.
2. Сервер (ar-update, раз в 2 мин) видит новый коммит → `npm ci && npm run build` → релиз
   `/srv/ar/releases/<main>-r<release>` → атомарный симлинк `/srv/ar/current` → проверка по HTTP.
3. Сборка упала — сайт прежний, в `/srv/ar/update.log` «ВНИМАНИЕ: main … не собрался», метка
   `/srv/ar/main-<sha>.failed` (повторов нет; следующий коммит — новая попытка). /mvp при этом обновляется как обычно.
4. Что на сайте: `https://ar.vershov.com/ar-status.json` (имя релиза, main, release, кэш сборок release, HOLD) и
   `bash scripts/deploy/release-check.sh` (метки `ar-build`, main.js, типы ассетов).

## 2. Выпуск пилота (/mvp)

```bash
npm run release:promote               # последний origin/main: tsc → vitest → build → release-smoke → e2e:pilot → push release + тег pilot-<UTC>
npm run release:promote -- <sha>      # конкретный коммит main
npm run release:promote -- --dry      # только проверки
```

Сервер: сборка release (`AR_EDITIONS=mvp,pilot`, 5–15 мин) → `release-smoke` (с `AR_REQUIRE_EXTRA=1`: нет Vosk ≥ 40 МБ,
озвучки ≥ `AR_MIN_VOICE` реплик, сжатых моделей, чанка/wasm из кода — ошибка; сборка помечается `.failed`, /mvp прежний)
→ кэш `/srv/ar/release-dist/<sha>` → /mvp целиком из кэша → HTTP-проверка (страницы, `ar-build`, main.js, wasm
`application/wasm`, модель, манифест озвучки JSON, Vosk ≥ 40 МБ, 404 без HTML) → не прошла — симлинк назад.

Проверка (G): `bash scripts/deploy/release-check.sh release=<sha> code=<хэш из вывода promote>` — ждёт метку на /mvp,
сверяет хэш кода (`/mvp/ar-release.json`) с проверенным в песочнице. Затем чек-лист на iPhone (docs/RELEASE.md).

Новая озвучка / клипы Meshy для детей — только выпуском: сначала они попадают в `/srv/ar-extra`, затем
`npm run release:promote` нового коммита main (пересборка release берёт свежий `/srv/ar-extra`).

## 3. Откат /mvp (цель — < 2 мин)

Сначала понять масштаб (1 мин): `https://ar.vershov.com/ar-status.json`, `ar-rollback --list` (VC),
`tail -n 40 /srv/ar/update.log` (VC). Сломан только /mvp или всё? Причина в коде release, в Caddy или в API?

**A. Быстро, на сервере (VC, секунды):**

```bash
ar-rollback --list        # что на сайте, какие сборки release в кэше (3 последних + текущая)
ar-rollback prev          # /mvp ← предыдущая сборка из кэша; пишет /srv/ar/HOLD «mvp=<sha>», переключает сразу
ar-rollback <sha>         # /mvp ← конкретная сборка (нет в кэше — соберёт, 5–15 мин)
```

`HOLD` держит /mvp, корень и /lab обновляются как обычно. Таймер ничего не перезапишет. После этого — B (чтобы ветка
release тоже указывала на рабочий коммит) и разбор. Снять: `ar-rollback --release` (после выпуска исправления).
Заморозить весь сайт (и корень): `ar-rollback --freeze` (пустой HOLD); снять — `ar-rollback --release`.

**B. Через git (G, без доступа к серверу, ≤ 2 мин, если сборка в кэше):**

```bash
npm run release:rollback -- --list    # выпуски (теги pilot-*), release сейчас, что в кэше сервера
npm run release:rollback              # на предыдущий выпуск
npm run release:rollback -- <sha>     # на конкретный выпуск (не выпускался — добавить --any)
bash scripts/deploy/release-check.sh release=<sha>
```

`--force-with-lease` на текущую голову release; сервер берёт готовую сборку из `release-dist/<sha>` за один опрос.
Вперёд после исправления в main — обычный `npm run release:promote`.

**C. Корень и /lab:** `git revert` в main → push (≤ 5 мин). Срочно — `ar-rollback --freeze` + ручной симлинк (VC):
`ln -sfn /srv/ar/releases/<прошлый> /srv/ar/current.tmp && mv -Tf /srv/ar/current.tmp /srv/ar/current`.

**D. Caddy (R):** `ls -1t /etc/caddy/Caddyfile.bak.*` → `cp <bak> /etc/caddy/Caddyfile && caddy validate --config
/etc/caddy/Caddyfile && systemctl reload caddy`. **Сервис прогресса (R):** бэкапы `/opt/ar-progress/bak.*` → вернуть
`server.mjs`/`store.mjs`, `systemctl restart ar-progress`, `curl -s 127.0.0.1:8787/api/progress/health`. Сайт работает
и без сервиса (localStorage), события в это время теряются.

Репетиция (раз перед пилотом, записать время): `ar-rollback prev` → `ar-status.json` показывает прошлый release →
iPhone пункты 1–3 чек-листа → `ar-rollback <текущий sha>` → `ar-rollback --release`.

## 4. Инциденты

| симптом | где смотреть | что делать |
|---|---|---|
| алерт «сайт: http-smoke» | `/srv/ar/monitor.log`, `ar-status.json` | /mvp — откат A; корень — C |
| «ВНИМАНИЕ: release … не собрался» | `update.log` (выше строки — причина: release-smoke ✗, npm, сеть) | /mvp прежний; исправить в main → promote |
| «ВНИМАНИЕ: main … не собрался» | `update.log` | корень прежний, /mvp живёт; исправить main |
| «проверка по HTTP … не прошла» | `update.log`, `bash scripts/deploy/http-smoke.sh` | ar-update уже вернул прошлый релиз; часто — Caddy (типы, SPA-фолбэк) |
| нет звука / синтез вместо записей | `curl -sI …/mvp/voice/el/manifest.json` | сборка без озвучки не пройдёт с `AR_REQUIRE_EXTRA=1`; права `/srv/ar-extra` (0644/0755) |
| Vosk 404 / «распознавание не найдено» | `curl -sI …/mvp/models/vosk-ru-small-0.22/model.tar.gz` | права файла, `AR_REQUIRE_EXTRA=1` |
| API 5xx / таймаут | `systemctl status ar-progress`, `journalctl -u ar-progress -n 50` (R) | откат D |
| диск < 2 ГБ | `df -h /srv`, `du -sh /srv/ar/*` | старые `release-dist`, `asset-pool` (1 ГБ максимум), `releases` (5) |
| TLS < 14 дней | `caddy` журнал (R) | `systemctl reload caddy`, проверить DNS/порт 80 |

Лимиты API (OPS-10): общий — 120 запросов/мин с IP, `/api/progress/event` — 600/мин с IP отдельно (несколько детей
за одним Wi-Fi), 60 событий/мин на устройство; события идут пачками раз в 2 с. Прогресс помечается синхронизированным
только после ответа 2xx (beacon при уходе со страницы — лучшая попытка, повтор при следующем открытии).

## 5. Мониторинг (OPS-09)

`/usr/local/bin/ar-monitor.sh`, таймер `ar-monitor.timer` (5 мин), журнал `/srv/ar/monitor.log`. Проверяет страницы и
ассеты (http-smoke), API, новые «ВНИМАНИЕ» в `update.log`, диск, `caddy`/`ar-progress`/`ar-update.timer`, срок TLS,
забытый HOLD (> 24 ч). Каналы — `/etc/ar/monitor.env` (Telegram-бот, почта, свой `ALERT_CMD`, `HEARTBEAT_URL`), секреты
только там. Внешний пинг (на случай, если лёг весь сервер): healthchecks.io / UptimeRobot — либо пульс
`HEARTBEAT_URL`, либо проверка ключевого слова `pilot` на `https://ar.vershov.com/mvp/` и `"ok":true` на
`https://ar.vershov.com/api/progress/health` раз в 5 мин. Ротация `update.log`/`monitor.log` — `/etc/logrotate.d/ar`.

## 6. Пилот: окно тишины ar-auto (OPS-12)

`/etc/ar-auto.env`: `AUTO_QUIET_HOURS=09-20` (часы пилота, МСК) — задачи, кроме проверок только для чтения, ждут.
Скрипты Caddy/прогресса/ar-update — только если их id есть в `/etc/ar-auto.allow` (R). Защита ветки main (ruleset:
без force-push, обязательный CI) — в настройках GitHub репозитория, вручную.

## 7. Параметры адреса в пилоте (P2)

На `/mvp/` служебные параметры `?debug` (камера заменяется отладочным трекером), `?tracker=…`, `?synth`, `?reset=1`,
`?progress=0` и тестовые `?flow`, `?nocard`, `?q`… работают **только с явной меткой `?from=test`** (переход со
страницы /test без метки не считается). Пример для нас: `https://ar.vershov.com/mvp/?from=test&debug`.
Обычные (`?src=<точка>`, `?fresh`, `?noanalytics`) — всегда.

---

## SERVER_APPLY — что выполнить на сервере (R), по порядку

Всё — root на swe. `REF` — полный sha коммита из отчёта (40 символов). Каждый шаг с проверкой; что-то не так — стоп,
дальше не идти (сайт к этому моменту прежний: каждый скрипт откатывает себя сам).

**0. Снимок до (1 мин)**

```bash
REF=<полный sha из отчёта>
caddy version; node -v; df -h /srv | tail -1
systemctl is-active caddy ar-progress ar-update.timer
readlink /srv/ar/current; tail -n 5 /srv/ar/update.log
```
Ждём: три `active`, свободно ≥ 3 ГБ, node v22.x.

**1. Файлы репозитория на коммите REF (только server/, scripts/, docs/)**

```bash
rm -rf /root/ar-apply && git clone -q --filter=blob:none --no-checkout https://github.com/vsershov21-spec/ar.git /root/ar-apply
cd /root/ar-apply && git sparse-checkout set server scripts/deploy scripts/build scripts/release docs && git checkout -q "$REF" && git log -1 --oneline
```

**2. Caddy: каноничный блок сайта + заголовки безопасности (OPS-13/14/03). До выпуска нового release — обязательно:
новый /mvp читает ассеты из `/mvp/models`, `/mvp/voice`, старые правила отдавали бы на них HTML**

```bash
cd /root/ar-apply
bash scripts/deploy/caddy-install.sh                    # dry: diff блока ar.vershov.com и caddy validate
```
Прочитать diff: всё, что было в старом блоке (кроме правил pilot/lab/encode/static/progress), должно остаться.
Если в старом блоке есть что-то своё (другой `handle`, `basicauth`, `log`) — стоп, прислать diff. Иначе:
```bash
bash scripts/deploy/caddy-install.sh --apply            # бэкап, reload, http-smoke, API; сломалось — откат сам
curl -sI https://ar.vershov.com/mvp/ | grep -iE 'strict-transport|nosniff|referrer-policy|permissions-policy|cache-control'
```
Ждём: `ИТОГ: OK`, пять заголовков. Журнал запросов Caddy остаётся выключенным; если его включат — `/voice/*` и
`/mvp/voice/*` в него не пишутся (`log_skip`).

**2б. Стереть следы имён детей в журналах (OPS-03/20).** До 30.11 клиент запрашивал `/voice/el/<кот>/<кот>.slot.name.<Имя>.<хэш>.mp3`
(имя в адресе) вместе с cookie id устройства. Если журнал запросов где-то вёлся — найти и удалить:

```bash
grep -rlE 'slot(\.|%2E)name' /var/log/caddy /var/log/nginx /var/log/*.log 2>/dev/null | tee /root/name-logs.txt
# посмотреть список; если там только журналы запросов сайта — удалить:
xargs -r shred -u < /root/name-logs.txt; rm -f /root/name-logs.txt
journalctl -u caddy --no-pager 2>/dev/null | grep -cE 'slot(\.|%2E)name'      # 0 — в журнале systemd ничего нет
```
Если последняя команда > 0: журнал systemd нельзя почистить выборочно — `journalctl --rotate && journalctl --vacuum-time=1d`
(удалит архивы журнала всех сервисов старше суток; решение за владельцем). Бэкапы чистки имён прогресса старше недели:
`find /opt/ar-progress -maxdepth 1 -name 'bak-names.*' -mtime +7 -exec shred -u {} \; 2>/dev/null; ls /opt/ar-progress`.
Файлы слотов имени из старых сборок пропадут сами: новые сборки их не публикуют (pull-server-voice, OPS-03), старые
релизы `/srv/ar/releases` вытесняются (5 последних); сразу — `find /srv/ar/releases /srv/ar/release-dist -path '*voice/el/*' -name '*.slot.name.*' -delete`
после шага 4 и первого нового выпуска.

**3. `/etc/ar/ar.env`: громкий отказ без озвучки/Vosk и HTTP-проверка (OPS-05/06)**

```bash
node -e 'const m=require("/srv/ar-extra/voice-el/manifest.json");console.log("реплик:",Object.keys(m.lines||{}).length)'
sudo -u vershov-commander test -r /srv/ar-extra/models/vosk-ru-small-0.22/model.tar.gz && ls -la /srv/ar-extra/models/vosk-ru-small-0.22/model.tar.gz
```
Ждём: число реплик N (запомнить) и файл Vosk ≥ 40 МБ, читаемый. `AR_MIN_VOICE` — примерно 90 % от N:
```bash
cp -a /etc/ar/ar.env /etc/ar/ar.env.bak.$(date +%s)
grep -q '^AR_REQUIRE_EXTRA=' /etc/ar/ar.env || cat >> /etc/ar/ar.env <<'EOF'
AR_REQUIRE_EXTRA=1
AR_MIN_VOICE=200
AR_REQUIRE_COVERAGE=0
AR_SMOKE_URL=https://ar.vershov.com
AR_SMOKE_RESOLVE=ar.vershov.com:443:127.0.0.1
EOF
nano /etc/ar/ar.env      # AR_MIN_VOICE=<90 % от N>; AR_REQUIRE_COVERAGE=1 — не выкатывать сборку, где шаг диалога без записи
cat /etc/ar/ar.env
```

**4. Новый ar-update + ar-rollback + ar-monitor (OPS-01/02/04/05/07)**

```bash
cd /root/ar-apply && REF=$REF bash scripts/deploy/release-setup.sh 2>&1 | tee /root/release-setup.log | tail -40
```
Ждём: `ИТОГ: OK`, установлены `/usr/local/bin/ar-update.sh`, `/usr/local/bin/ar-rollback`, `/usr/local/bin/ar-monitor.sh`.
Сборка main — до 10 мин; /mvp пока прежний (старая сборка release, «старая сборка: ассеты из корня» в логе — нормально).
```bash
curl -s https://ar.vershov.com/ar-status.json; echo
sudo -u vershov-commander ar-rollback --list
H=https://ar.vershov.com CUR=/srv/ar/current bash /root/ar-apply/scripts/deploy/http-smoke.sh
```

**5. Мониторинг (OPS-09) и ротация журналов (OPS-19)**

```bash
cd /root/ar-apply
install -m 0644 server/systemd/ar-monitor.service server/systemd/ar-monitor.timer /etc/systemd/system/
[ -f /etc/ar/monitor.env ] || install -m 0640 -o root -g vershov-commander server/monitor/monitor.env.example /etc/ar/monitor.env
nano /etc/ar/monitor.env       # по желанию: TG_BOT_TOKEN / TG_CHAT_ID или MAIL_TO, HEARTBEAT_URL
systemctl daemon-reload && systemctl start ar-monitor.service; systemctl status ar-monitor.service --no-pager | tail -5
tail -n 3 /srv/ar/monitor.log
systemctl enable --now ar-monitor.timer
install -m 0644 server/logrotate/ar /etc/logrotate.d/ar && logrotate -d /etc/logrotate.d/ar 2>&1 | tail -5
```
Ждём: в `monitor.log` строка `ok` (или понятная ПРОБЛЕМА), таймер в `systemctl list-timers ar-monitor.timer`.
Проверка алерта: `systemctl stop ar-progress; sudo -u vershov-commander bash -c 'set -a; . /etc/ar/monitor.env; set +a; DRY=1 /usr/local/bin/ar-monitor.sh'; systemctl start ar-progress` → в выводе «API прогресса».

**6. Сервис прогресса: пачки событий, лимит по IP для /event, токен только в заголовке (OPS-10/20)**

```bash
cd /root/ar-apply && REF=$REF nohup bash scripts/deploy/pilot-setup.sh >/tmp/pilot-setup.log 2>&1 &
sleep 25; cat /tmp/pilot-setup.log | tail -15
curl -s https://ar.vershov.com/api/progress/health; echo
```
Ждём: `"ok":true`, `"batch":true`. Сервис теперь не хранит и ключи, похожие на имя (`sber-ar-cat:childName`, строкой),
и чистит без предела глубины (OPS-21), в том числе в старых записях при чтении. Принимает события ошибок
`app_error`, `gl_lost`, `boot_fail`, `boot_retry`, `model_fail` и sha сборки (`props.b`, OPS-08) — смотреть в
`/api/progress/stats` (заголовок `Authorization: Bearer <токен>`). Без этого шага новый клиент теряет ошибки (400). Caddy pilot-setup не трогает (блок каноничный). **Этот шаг — до выпуска нового
release:** новый клиент шлёт события пачками, старый сервис их отвергнет (400).

**7. ar-auto: код с окном тишины и подтверждением (OPS-12)**

```bash
curl -fsSL https://raw.githubusercontent.com/vsershov21-spec/ar/$REF/scripts/automation/install.sh -o /root/ar-auto-install.sh && REF=$REF bash /root/ar-auto-install.sh | tail -8
grep -q '^AUTO_QUIET_HOURS=' /etc/ar-auto.env || echo 'AUTO_QUIET_HOURS=09-20' >> /etc/ar-auto.env   # часы пилота, МСК
[ -f /etc/ar-auto.allow ] || install -m 0600 -o root -g root /dev/null /etc/ar-auto.allow
ar-auto status | head -5
```
Подтвердить задачу Caddy/прогресса/ar-update: `echo <id задачи> >> /etc/ar-auto.allow`.

**8. Юниты ar-update (по желанию, OPS-13)**

```bash
systemctl cat ar-update.service | grep -v '^#' > /tmp/u.cur; grep -v '^#' /root/ar-apply/server/systemd/ar-update.service | diff /tmp/u.cur - ; systemctl cat ar-update.timer
```
Если на сервере юнит проще эталона и пользователь тот же (`vershov-commander`) — можно поставить эталон:
`install -m 0644 /root/ar-apply/server/systemd/ar-update.{service,timer} /etc/systemd/system/ && systemctl daemon-reload`
и проверить `systemctl start ar-update.service; tail -n 5 /srv/ar/update.log`. Если отличается чем-то своим — оставить.

**9. Выпуск пилота с изоляцией (G, после шагов 2–6)** — `npm run release:promote` → на сервере:

```bash
tail -n 30 /srv/ar/update.log        # «release-smoke: OK», «/mvp ← release <sha> (свой снимок ассетов)», http-smoke OK
curl -s https://ar.vershov.com/mvp/ar-release.json; echo     # "selfContained": true
```
Покрытие озвучки: в журнале нет «ВНИМАНИЕ: покрытие озвучки» (иначе — какие шаги без записи, `node scripts/voice/coverage.mjs`).
Приватность: `bash /root/ar-apply/scripts/deploy/voice-headers.sh` → «слотов имени в манифесте: 0»; cookie id устройства —
только `Path=/api/` (в Safari: Настройки сайта → cookie; старый `Path=/` удаляется при первом открытии).
Затем репетиция отката (раздел 3, «Репетиция») и чек-лист на iPhone. Первое открытие /mvp на телефоне после этого
выпуска скачает Vosk заново (новый адрес `/mvp/models/…`), дальше — из кэша.

**10. Уборка:** `rm -rf /root/ar-apply /root/release-setup.log`.
