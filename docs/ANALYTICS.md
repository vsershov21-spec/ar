# Аналитика воронки (пилот /mvp и lab)

Зачем: понять на пилоте, где дети отваливаются — от открытия ссылки до игры с котом, дома и сна.
Функция `analytics` (`src/config/edition.ts`): **pilot и lab — да, MVP — нет**. `?noanalytics` выключает в любой
редакции (события не уходят вовсе).

## Как устроено

- Клиент — `src/analytics/index.ts`: `bootAnalytics()` в `main.ts` (после `bootProgress`), `track(name, props)` в
  точках входа. События копятся до 2 с (или 25 штук) и уходят пачкой одним `navigator.sendBeacon('/api/progress/event',
  text/plain JSON { device, edition, src?, events: [{ name, props, ts }] })`; при уходе со страницы (pagehide, вкладка
  скрыта) — сразу. Не ждёт ответа, переживает закрытие вкладки. Не больше 400 событий за сессию (OPS-10, 30.11).
- Сервер — тот же сервис прогресса (`server/progress/server.mjs`): `POST /api/progress/event` → 204. Таблица
  `events(ts, device, edition, name, props)` в `progress.sqlite` (файловое хранилище — `events.jsonl`), только
  дописывается; удаляется по тому же сроку, что и прогресс (`PROGRESS_TTL_DAYS`, 90 дней).
  Не больше 60 событий в минуту на устройство (событие пачки — одно; что не влезло — отбрасывается, 429 если ни одно),
  пачка ≤ 40 событий и ≤ 8 КБ, одиночное событие ≤ 1 КБ (413), неизвестное событие в пачке выбрасывается, пачка без
  известных / неверная редакция / устройство — 400. `ts` ставит сервер. Лимит запросов `/event` с одного IP — 600/мин
  (отдельно от общего 120/мин на остальной API): несколько детей за одним Wi-Fi/CGNAT не теряют события.
- Сводка — `GET /api/progress/stats?days=14` с заголовком `Authorization: Bearer …` (без токена — 401; `?token=` в адресе не принимается — журналы и история браузера, OPS-20):
  `{ funnel: [...], rows: [{ day, edition, events: { name: { n, devices } } }], bySrc: [{ day, edition, src, events }], srcs: [{ src, devices }] }`,
  дни UTC, новые сверху. `bySrc` и `srcs` — разрез по метке источника из QR (добавлены 22.11, `rows` не менялись);
  `&src=<метка>` — `rows`/`bySrc` только по ней, `&src=none` — события без метки.
  Страница **/test/admin** → «Воронка пилота»: таблица «событие × день/редакция», в ячейке «раз / устройств».

## Метка источника из QR (`?src=`)

Ссылка в QR отделения: `https://ar.vershov.com/mvp/?src=<банк/точка>` (например `?src=lipetsk39`). Клиент
(`src/analytics readSrc`) берёт метку только из латиницы и цифр, до 32 символов (иначе — без метки), и запоминает её
в `localStorage` (`ar.src`, 30 дней): открыли ссылку из истории без метки — сессия всё равно «из точки». Метка уходит
полем `src` в **каждом** событии; сервер проверяет её тем же правилом и кладёт в `props.src` (формат строк `events` —
прежний: `ts, device, edition, name, props`). Метка — это точка раздачи QR, одна на всех детей: не персональные данные.

## Персональные данные — нет

Уходит только: id устройства (тот же случайный UUID, что у серверного прогресса, cookie `pilot_ar_device` /
`lab_ar_device`), редакция, имя события из списка ниже, его свойства из белого списка. Белый список — дважды:
клиент (`sanitize`) и сервер (`cleanProps`): числа — целые 0…10⁷, строки — латинские id `[a-z0-9_:.-]` до 32
символов; всё прочее выбрасывается. **Никогда**: имя ребёнка (событие `named` — только факт), речь и тексты, данные
карты (номер, имя, срок, кадры), IP в таблице. Проверяют `tests/analytics.test.ts`.

## События

| Событие | Свойства | Когда (точка входа) |
|---|---|---|
| `open` | — | страница открыта (`bootAnalytics`), раз за сессию |
| `onboarding_done` | — | прошёл онбординг, нажал «Открыть камеру» (`app.ts wake`), раз |
| `camera_granted` | — | камера включилась (`app.ts wake`, после `startVideo`), раз |
| `card_landed` | `ms` — от открытия страницы | карта Сбера найдена впервые (`tracker.onFound`), раз |
| `awake_done` | — | сцена пробуждения доиграла (`src/awake finish`), раз |
| `named` | — | ребёнок назвал имя (`director` → `remember` с именем), раз; имени нет |
| `action` | `id` — кнопка каталога / чипа (`pet`, `skate`, `riddle`…) | `director.action` |
| `game_start` / `game_end` | `id` — диалог (`riddle`, `echo`, `offer`, `switch`…) | начало / конец диалога сценария (`director` событие `game`) |
| `cat_switch` | `to` — новый кот | смена кота (событие `persona`, кроме первого выбора) |
| `home_enter` | `reason`: `lost` (карта потеряна > 6 с), `quiet`, `memory`, `chip`, `button`, `flow` | вход в «Мир кота» (`homeMode.enter`) |
| `sleep` / `wake` | — | кота уложили в кровать / разбудили (`home/bedFlow.ts`) |
| `card_lost` | `count` — какая по счёту потеря | карта пропала из кадра (`tracker.onLost`) |
| `sberkids_click` | `kind`: `open` (кнопка «В СберKids»), `go` («Открыть СберKids»), `close` («Потом») | `app.ts onKids`, `ui.ts` |
| `onb_step` | `svc` (`samokat`/`kids`), `step` — метка шага (`open`, `hello`, `show`, `item`, `fast`, `end`, `tap`, `done`, `later`, `open_app`, `pig`, `piggy`, `coin`, `tour`, `go_offer`, `go`, `close`; до 29.11 у Самоката были `collect`, `sheet`, `send` — корзина «маме на оплату», убрана), `n` — номер (плитка витрины, монетка, шаг экскурса), `kind` — как ушли (`deeplink`/`web`), `at` — где закрыли | онборды в сервисы (`src/ui/serviceOnboard.ts`, feature `onb.services`, docs/scenario/ONBOARDS.md): каждый шаг; без имени и текстов. Переход в СберKids из онборда — ещё `sberkids_click` `kind` = `web_onb` / `deeplink_onb` |
| `paint_offer` | — | кот сам предложил раскрасить карту (`src/card/paint.ts offerTick`, раз за сессию) |
| `paint_start` | `color` — id цвета палитры (`lime`, `pink`, `purple`, `mint`, `peach`, `sky`, `lilac`, `gold`, `turquoise`) | выбран цвет, кот начал рисовать (`CardPaint.start`) |
| `paint_done` | — | рисунок готов (или дорисован сразу, если карта ушла посреди) |
| `paint_erase` | — | «Стереть рисунок» в каталоге |
| `voice_issue` | `reason` — почему (`net_slow`, `net_timeout`, `net_error`, `http_404`, `decode_slow`, `decode_timeout`, `decode_error`, `ctx_interrupted`, `ctx_suspended`, `ctx_stalled`, `no_audio`, `late`), `ms` — от speak до звука/пузыря, `net`/`dec` — сеть и декодирование, мс, `warm` — 1, если запись была готова, `ev` — событие реплики (`tap_cat`, `dance`…), `ctx` — состояние AudioContext | реплика кота без звука (пузырь молча — сценарий не ждёт) или звук позже 0,8 с (`VoicePlayer`, ≤ 30 за сессию); сводка `/stats` — поле `voice` (причина → число) |
| `mic_issue` | `reason` — что со входом (`ctx_interrupted`/`ctx_suspended` — AudioContext спит, звук в ворклет не идёт; `silent_no_chunks` — кадров нет при «running»; `silent_zeros` — одни нули; `muted` — iOS заглушила дорожку; `ended` — дорожка завершилась, открываем заново; `asr_down` — модель Vosk не загрузилась), `ctx` — состояние AudioContext, `node` — `worklet`/`script`, `ms` — сколько микрофон был открыт, `sr` — частота контекста | микрофон открыт, а кот не слышит (`MicInput` сторож, раз за сессию на причину); сводка `/stats` — поле `mic` (причина → число) |
| **Воронка входа** (быстрый вход `intro.quick`, `src/quick`; `ms` — мс от начала навигации; раз за сессию) | | |
| `page_open` | `ms` — когда стартовал JS | вместе с `open` (`bootAnalytics`) |
| `splash_shown` | `ms` | заставка нарисована — **до бандла** (встроенный скрипт `src/quick/splash.ts`; события копятся в `window.__quick.ev` и уходят при старте аналитики) |
| `cta_tap` | `ms`, `early` — 1, если нажали до готовности приложения | «Узнать, кто там» |
| `camera_granted` / `camera_denied` | `ms` | камера дана / отказ (в т. ч. до бандла); `camera_denied` — на каждый отказ |
| `camera_retry` | `ms` | «Попробовать ещё раз» на экране отказа |
| `mic_granted` / `mic_denied` | `ms` | микрофон в том же запросе дан / нет (играем без голоса) |
| `terms_open` | `ms` | открыт лист «Условия и конфиденциальность» |
| `card_search_start` | `ms` | поиск карты начался (`app.ts wake`, `tracker.start`) |
| `card_found` | `ms` | = `card_landed` (под именем воронки входа) |
| `cat_awake` | `ms` | = `awake_done`: кот проснулся, тайна раскрыта |
| `first_action` | `ms`, `id` | первое действие кота за сессию (= первое `action`) |
| `session_end` | `sec` — длина сессии | вкладка скрыта / закрыта (`visibilitychange` / `pagehide`); после возврата — снова при следующем уходе, `sec` растёт |

Воронка по порядку: `open → onboarding_done → camera_granted → card_landed → awake_done → named → action / game_start →
home_enter → sleep → session_end`. Вход (с 22.11): `page_open → splash_shown → cta_tap → camera_granted (camera_denied →
camera_retry) → mic_granted/mic_denied → card_search_start → card_found → cat_awake → first_action → sberkids_click`;
`ms` у шагов — время до шага (медиана по устройствам — скорость входа на реальных телефонах). Конверсия шага — `devices` шага / `devices` предыдущего в тот же день и редакцию.

## Ошибки и сбои (с 30.11, `src/boot`)

Чтобы «кот завис» с телефона было видно с причиной. Отдельный список `ERROR_EVENTS` (`src/analytics/index.ts`): **сервер
примет их, когда их добавят в `FUNNEL`/`EVENT_PROPS` (`server/progress/server.mjs`, зона ops)** — до этого он их
выбрасывает (в пачке — по одному, остальные события пачки сохраняются). Там же — поле `b` (sha сборки из
`<meta name="ar-build">`, 7 hex) в теле **каждого** запроса (одиночного и пачки): сервер пока его не сохраняет;
предложение — класть в `props.b` (как `src`).

| Событие | Свойства | Когда |
|---|---|---|
| `app_error` | `k` — вид (`error`, `rejection`, `frame`, `boot`), `w` — где (секция кадра `director`/`character`/`render`…, стадия `model`/`webgl`/`cat_switch`), `h` — FNV-1a-32 (8 hex) от нормализованного сообщения, `f` — чанк бандла (`main`, `furshell`…; чужой скрипт — `ext`), `ln`/`col`, `ph` — фаза режиссёра, `p` — кот | `window` `error` / `unhandledrejection` (`main.ts`), секция кадра упала (`FrameGuard`), сбой старта или загрузки модели; один хэш — один раз, **≤ 5 за сессию**. Текст ошибки не уходит: перед хэшем кириллица и прочие не-ASCII, числа, строки в кавычках и адреса заменяются (`normalizeMessage`) |
| `gl_lost` | `restored` 0/1, `ms` — до восстановления, `sec` — с начала сессии, `ph` | WebGL-контекст потерян (`restored: 0`) / вернулся (`restored: 1`); не вернулся за 5 с видимого времени — экран «Кот уснул» |
| `boot_fail` | `why`: `script`/`noboot`/`timeout` (заставка: бандл не пришёл), `init`, `init_timeout` (сторож 45 с видимого времени без загрузки байтов), `webgl`, `model` (кот не загрузился и после повторов); `ms` | экран «Кот не проснулся» / «Этот телефон пока не умеет показывать кота». События заставки до бандла уходят, только если бандл потом всё же загрузился |
| `boot_retry` | `ms` | «Попробовать снова» на экране сбоя (заставки или `src/boot/fatal.ts`) |
| `model_fail` | `persona`, `why` (`stall`, `timeout`, `net`, `http_404`, `parse`…), `at` — `boot` / `switch` | модель кота не загрузилась после повторов (`app.ts setCharacterMode`); при смене кота — остаётся прежний |

## Проверка руками

```bash
# локально: сервис + событие + сводка
PROGRESS_DATA=/tmp/p PROGRESS_ADMIN_TOKEN=t PROGRESS_ORIGINS=http://localhost:5173 node server/progress/server.mjs &
curl -s -XPOST -d '{"device":"0f8fad5b-d9cb-469f-a165-70867728950e","edition":"pilot","name":"open"}' localhost:8787/api/progress/event -w '%{http_code}\n'
curl -s -H 'Authorization: Bearer t' 'localhost:8787/api/progress/stats'
```

В браузере: `window.__analytics` (есть, только если аналитика включена), события — во вкладке Network
(`event`, тип beacon).

## Ранние события заставки и ошибки на сервере (OPS-08, 30.11)

- Заставка быстрого входа (`src/quick/splash.ts`, редакции с аналитикой) шлёт `splash_shown`, `cta_tap`, `boot_fail`,
  `boot_retry` сама — `sendBeacon` ещё до загрузки бандла (id устройства создаётся под тем же ключом
  `<префикс>ar.device`, что у `device.ts`; `?noanalytics` — не шлёт). Бандл эти события второй раз не отправляет.
  Так в воронке видны дети, ушедшие на медленной сети до загрузки.
- Сервер принимает и события ошибок `app_error`, `gl_lost`, `boot_fail`, `boot_retry`, `model_fail` (свойства — как
  у клиента `ERROR_EVENTS`/`PROPS`) и sha сборки из поля `b` тела (7–12 hex) — хранится в `props.b`.
