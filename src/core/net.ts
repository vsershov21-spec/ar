/**
 * Сеть с дедлайнами (ARCH-02/06, AR-02): на мобильной сети запрос может «повиснуть» без ответа (смена соты,
 * captive-портал) — fetch тогда ждёт минутами, и старт стоит. Здесь:
 *   · fetchJson — маленькие файлы (манифесты, sfx.json): весь ответ за ms, иначе отказ;
 *   · fetchBytes — модели и движения: отказ, если байты не приходят stallMs подряд (медленная, но живая сеть
 *     дозагружает), и повторы с паузой (1 с, 3 с) на обрыв, таймаут и 5xx; 404 — сразу отказ (файла нет).
 */

export class NetError extends Error {
  constructor(
    message: string,
    /** timeout | stall | http_<код> | net */
    readonly why: string,
    /** повтор имеет смысл (обрыв, таймаут, 5xx) */
    readonly retriable: boolean,
  ) {
    super(message);
    this.name = 'NetError';
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** когда в последний раз пришли байты моделей (performance.now): сторож старта не рвёт медленную, но живую загрузку */
export const netActivity = { at: -1e9 };
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** JSON за ms (заголовки + тело); не 2xx или не JSON — NetError */
export async function fetchJson<T = unknown>(url: string, init: RequestInit = {}, ms = 8000): Promise<T> {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = 0 as unknown as ReturnType<typeof setTimeout>;
  const dead = new Promise<never>((_, rej) => {
    timer = setTimeout(() => {
      ac?.abort();
      rej(new NetError(`${url}: timeout ${ms} ms`, 'timeout', true));
    }, ms);
  });
  try {
    return await Promise.race([
      (async () => {
        const r = await fetch(url, ac ? { ...init, signal: ac.signal } : init);
        if (!r.ok) throw new NetError(`${url}: ${r.status}`, `http_${r.status}`, r.status >= 500);
        return (await r.json()) as T;
      })(),
      dead,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface BytesOptions {
  priority?: 'high' | 'low' | 'auto';
  /** без новых байтов дольше — обрыв попытки (по умолчанию 15 с) */
  stallMs?: number;
  /** повторов после первой попытки (по умолчанию 2) */
  retries?: number;
  /** паузы перед повторами, мс (по умолчанию 1000, 3000) */
  backoffMs?: number[];
  /** номер попытки (0, 1, …) — для лога и аналитики */
  onRetry?: (attempt: number, e: NetError) => void;
}

/** одна попытка: тело читаем потоком — сторож «байты не идут» сбрасывается на каждом куске */
async function bytesOnce(url: string, init: RequestInit, stallMs: number): Promise<ArrayBuffer> {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = 0 as unknown as ReturnType<typeof setTimeout>;
  let fail: (e: NetError) => void = () => {};
  const dead = new Promise<never>((_, rej) => (fail = rej));
  dead.catch(() => undefined);
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      ac?.abort();
      fail(new NetError(`${url}: no bytes for ${stallMs} ms`, 'stall', true));
    }, stallMs);
  };
  arm();
  try {
    return await Promise.race([
      (async () => {
        let r: Response;
        try {
          r = await fetch(url, ac ? { ...init, signal: ac.signal } : init);
        } catch (e) {
          if (e instanceof NetError) throw e;
          throw new NetError(`${url}: ${(e as Error)?.message ?? e}`, 'net', true);
        }
        if (!r.ok) throw new NetError(`${url}: ${r.status}`, `http_${r.status}`, r.status >= 500 || r.status === 408 || r.status === 429);
        arm();
        const body = r.body as ReadableStream<Uint8Array> | null | undefined;
        if (!body || typeof body.getReader !== 'function') return await r.arrayBuffer();
        const reader = body.getReader();
        const parts: Uint8Array[] = [];
        let n = 0;
        for (;;) {
          let res: ReadableStreamReadResult<Uint8Array>;
          try {
            res = await reader.read();
          } catch (e) {
            throw new NetError(`${url}: ${(e as Error)?.message ?? e}`, 'net', true);
          }
          if (res.done) break;
          arm();
          netActivity.at = nowMs();
          parts.push(res.value);
          n += res.value.byteLength;
        }
        const out = new Uint8Array(n);
        let o = 0;
        for (const p of parts) {
          out.set(p, o);
          o += p.byteLength;
        }
        return out.buffer;
      })(),
      dead,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** байты с повторами: обрыв, «байты не идут», 5xx — ещё раз через 1 и 3 с (повтор — мимо HTTP-кэша) */
export async function fetchBytes(url: string, o: BytesOptions = {}): Promise<ArrayBuffer> {
  const retries = o.retries ?? 2, back = o.backoffMs ?? [1000, 3000], stall = o.stallMs ?? 15_000;
  for (let i = 0; ; i++) {
    try {
      const init: RequestInit = { priority: o.priority ?? 'auto' } as RequestInit;
      if (i > 0) init.cache = 'reload';
      return await bytesOnce(url, init, stall);
    } catch (e) {
      const ne = e instanceof NetError ? e : new NetError(String((e as Error)?.message ?? e), 'net', true);
      if (i >= retries || !ne.retriable) throw ne;
      o.onRetry?.(i + 1, ne);
      await sleep(back[Math.min(i, back.length - 1)] ?? 1000);
    }
  }
}

/** промис или отказ по таймауту (промис дальше живёт сам — например, поздняя озвучка всё равно применится) */
export function withTimeout<T>(p: Promise<T>, ms: number, why = 'timeout'): Promise<T> {
  let timer = 0 as unknown as ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new NetError(`timeout ${ms} ms`, why, true)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
