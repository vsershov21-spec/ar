/**
 * Ошибки с реальных телефонов — без персональных данных (ARCH-05, OPS-08, QA-11; docs/ANALYTICS.md «app_error»).
 *
 * Уходит только: вид (k: error | rejection | frame | boot | gl | worker), место (w: секция кадра или стадия старта),
 * хэш h — FNV-1a-32 от «нормализованного» сообщения, чанк бандла f (имя файла без хэша), строка/колонка, фаза режиссёра
 * и кот. Сам текст ошибки НЕ уходит никогда: в нём может оказаться имя ребёнка, распознанная фраза, адрес с параметрами.
 * Нормализация до хэша выбрасывает всё «живое»: числа → #, строки в кавычках → ?, кириллицу и прочие не-ASCII буквы → ?,
 * адреса → url — так хэш одного бага одинаков у всех детей, а имя по словарю из хэша не подобрать.
 * Не больше 5 событий за сессию, один хэш — один раз.
 */

/** FNV-1a 32 бита → 8 hex */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** сообщение → шаблон без данных (см. шапку) */
export function normalizeMessage(msg: string): string {
  return String(msg)
    .slice(0, 500)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, 'url')
    .replace(/(["'`«“])[^"'`»”]*(["'`»”])/g, '?')
    .replace(/[^\x00-\x7f]+/g, '?')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** имя чанка из адреса скрипта: «…/assets/furShell-Bx12aZ.js» → «furshell»; чужой скрипт/расширение → «ext» */
export function chunkOf(file: string | undefined | null): string {
  if (!file) return 'none';
  let path = String(file);
  try {
    const u = new URL(path, typeof location !== 'undefined' ? location.href : 'http://x/');
    if (typeof location !== 'undefined' && u.origin !== location.origin) return 'ext';
    path = u.pathname;
  } catch {
    return 'ext';
  }
  const base = path.split('/').pop() ?? '';
  const m = /^([A-Za-z][A-Za-z0-9_]{0,23})(?:[-.][\w-]+)?\.(?:m?js|ts)$/.exec(base);
  return m ? m[1].toLowerCase() : 'other';
}

export interface ErrorInfo {
  /** вид: error | rejection | frame | boot | gl | worker */
  k: string;
  /** где: секция кадра (director, character…), стадия старта (init, webgl…) */
  w?: string;
  message?: string;
  file?: string;
  line?: number;
  col?: number;
}

export interface ReporterDeps {
  /** событие аналитики (track) */
  send: (name: 'app_error', props: Record<string, string | number>) => void;
  /** фаза режиссёра и кот сейчас (латинские id) */
  ctx?: () => { ph?: string; p?: string };
  max?: number;
}

const ID = /^[a-z0-9_:.-]{1,32}$/i;
const safeId = (v: unknown) => (typeof v === 'string' && ID.test(v) ? v : undefined);

export class ErrorReporter {
  private seen = new Set<string>();
  sent = 0;
  constructor(private d: ReporterDeps) {}
  /** true — событие ушло (лимит, дубль — false) */
  report(e: ErrorInfo): boolean {
    const h = fnv1a(`${e.k}|${e.w ?? ''}|${normalizeMessage(e.message ?? '')}`);
    if (this.seen.has(h) || this.sent >= (this.d.max ?? 5)) return false;
    this.seen.add(h);
    this.sent++;
    let c: { ph?: string; p?: string } = {};
    try {
      c = this.d.ctx?.() ?? {};
    } catch {
      c = {};
    }
    const props: Record<string, string | number> = { k: safeId(e.k) ?? 'other', h, f: chunkOf(e.file) };
    const w = safeId(e.w);
    if (w) props.w = w;
    if (typeof e.line === 'number' && Number.isFinite(e.line)) props.ln = e.line;
    if (typeof e.col === 'number' && Number.isFinite(e.col)) props.col = e.col;
    const ph = safeId(c.ph), p = safeId(c.p);
    if (ph) props.ph = ph;
    if (p) props.p = p;
    try {
      this.d.send('app_error', props);
    } catch {
      /* аналитика не должна ронять приложение */
    }
    return true;
  }
}

/** текст и место из чего угодно, что бросили */
export function errInfo(k: string, err: unknown, w?: string): ErrorInfo {
  const e = err as { message?: unknown; name?: unknown; stack?: unknown } | null;
  const message = e && typeof e === 'object' ? `${String(e.name ?? 'Error')}: ${String(e.message ?? '')}` : String(err);
  // первая строка стека со своим файлом: чанк, строка, колонка
  const st = e && typeof e.stack === 'string' ? e.stack : '';
  const m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)/.exec(st);
  return { k, w, message, file: m?.[1], line: m ? Number(m[2]) : undefined, col: m ? Number(m[3]) : undefined };
}

/**
 * Глобальные обработчики: window error (исключение скрипта; сбои загрузки ресурсов — их ловит заставка/загрузчики)
 * и unhandledrejection (промисы `void …` без catch). Возвращает отписку.
 */
export function installGlobalHandlers(win: Window, rep: ErrorReporter): () => void {
  const onError = (raw: Event) => {
    // ошибка загрузки <script>/<img> (target — элемент) — не исключение кода
    const ev = raw as ErrorEvent;
    if (typeof ev.message !== 'string' && !ev.error) return;
    const info = ev.error ? errInfo('error', ev.error) : { k: 'error', message: ev.message };
    rep.report({ ...info, file: ev.filename || info.file, line: ev.lineno || info.line, col: ev.colno || info.col });
  };
  const onRej = (raw: Event) => {
    rep.report(errInfo('rejection', (raw as PromiseRejectionEvent).reason));
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRej);
  return () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRej);
  };
}
