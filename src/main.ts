// редакция (docs/EDITIONS.md) — первым импортом: свои ключи localStorage в lab, без отладочных параметров в MVP
import './config/boot';
import { EDITION, feature, showEditionBadge } from './config/edition';
import './ui/styles.css';
import { App, readParams } from './app';
import { installCatApi } from './debug/catApi';
import { perf } from './core/perf';
import { bootProgress, trackSession } from './progress';
import { bootAnalytics, track } from './analytics';
import { bootFailed, markBooted, quickBridge } from './quick/early';
import { ErrorReporter, errInfo, installGlobalHandlers } from './boot/errors';
import { hideBootLoader, showFatal } from './boot/fatal';
import { startWatchdog, webglAvailable } from './boot/lifecycle';
import { netActivity } from './core/net';

// быстрый вход: бандл исполнился — заставка снимает дедлайн загрузки (BOOT-01, src/quick/splash.ts)
markBooted();
// заставка быстрого входа на экране — статичный лоадер MVP (index.html) не нужен
if (quickBridge()) hideBootLoader();

perf.enabled = new URLSearchParams(location.search).has('perf');
(window as any).__perf = perf;
(window as any).__edition = EDITION;
showEditionBadge();

// прогресс на сервере по признаку устройства (src/progress, server/progress): до App — ?reset=1 чистит память раньше, чем её прочтут
bootProgress();
// воронка пилота (src/analytics, docs/ANALYTICS.md): pilot и lab, ?noanalytics — выкл.
bootAnalytics();

// ошибки с телефонов (ARCH-05, OPS-08): хэш шаблона сообщения и место, без текста — src/boot/errors.ts
let app: App | null = null;
const reporter = new ErrorReporter({
  send: (n, p) => track(n, p),
  ctx: () => ({ ph: app?.director?.state.phase, p: app?.director?.persona.id }),
});
(window as any).__errors = reporter;
installGlobalHandlers(window, reporter);

/** старт не удался: заставка (пилот) — свой экран «Кот не проснулся»; без неё (MVP) — экран сбоя приложения */
let failed = false;
function bootFail(why: string, e?: unknown) {
  if (failed) return;
  failed = true;
  if (e) console.error(e);
  track('boot_fail', { why, ms: performance.now() });
  if (e) reporter.report(errInfo('boot', e, why));
  bootFailed(why);
  const q = quickBridge();
  // заставка показала свой экран сбоя (до готовности приложения) — второй не нужен; WebGL — объяснить, почему
  if (why === 'webgl' || !q || q.ready || q.failed !== why) showFatal(why === 'webgl' ? 'webgl' : 'init');
}

const params = readParams();
try {
  app = new App(document.getElementById('app')!, params);
} catch (e) {
  // WebGL не создался (GPU в чёрном списке, WebView, Lockdown Mode, лимит контекстов) — ARCH-03
  const gl = /webgl|context/i.test(String((e as Error)?.message ?? e)) || !webglAvailable();
  bootFail(gl ? 'webgl' : 'init', e);
}

if (app) {
  const a = app;
  (window as any).__app = a;
  a.reportError = (i) => void reporter.report(i); // секции кадра, загрузка кота — в app_error
  let done = false;
  // сторож старта (ARCH-06): у загрузок свои дедлайны и повторы, а это — на случай, если что-то зависло совсем.
  // Считается только видимое время без живой загрузки (свернули телефон или модель едет по 3G — не «зависло»)
  startWatchdog({ ms: 45_000, done: () => done || failed, busy: () => performance.now() - netActivity.at < 8000, fire: () => bootFail('init_timeout') });
  a.init()
    .then(async () => {
      done = true;
      if (failed) return;
      // необязательное (ARCH-17): упало — кот всё равно работает, экрана сбоя нет
      try {
        installCatApi(a); // window.__cat: проверка реплик и событий с телефона/консоли
        trackSession(a.director);
        // десктоп-просмотр (?desktop, без касаний): панель умений и «Тест» справа (src/ui/deskPanel.ts, feature 'desktop.panel')
        if (a.desktopView && feature('desktop.panel')) {
          const { DeskPanel } = await import('./ui/deskPanel');
          new DeskPanel(a);
        }
        if (params.debug) {
          (await import('./progress/debugTab')).registerProgressTab();
          const { DebugPanel } = await import('./debug/debugPanel');
          new DebugPanel(a);
        }
      } catch (e) {
        console.warn('[main] необязательные панели не запустились', e);
      }
    })
    .catch((e) => {
      done = true;
      bootFail((e as { bootWhy?: string } | null)?.bootWhy ?? 'init', e);
    });
}
