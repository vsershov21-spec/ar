/**
 * Плашка трекера поверх камеры (AR-08, AR-10, AR-03): «Темновато — включи свет» (+ «Фонарик» на Android),
 * «Камера уснула — нажми, чтобы разбудить» (камеру забрал звонок/другое приложение, сторож сдался), «Кот потерял
 * очки — обнови». Одна плашка: важнее та, что про камеру. Кнопка — жест ребёнка (getUserMedia/фонарик из жеста).
 */
export type NoticeKind = 'dark' | 'camera' | 'broken';

const PRIO: Record<NoticeKind, number> = { dark: 1, camera: 2, broken: 3 };

export class CameraNotice {
  readonly el = document.createElement('div');
  private text = document.createElement('span');
  private btn = document.createElement('button');
  private btn2 = document.createElement('button');
  kind: NoticeKind | null = null;
  private onBtn: (() => void) | null = null;
  private onBtn2: (() => void) | null = null;

  constructor(container: HTMLElement) {
    const el = this.el;
    el.className = 'cam-notice hidden';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    Object.assign(el.style, {
      position: 'absolute',
      left: '50%',
      top: 'calc(env(safe-area-inset-top, 0px) + 72px)',
      transform: 'translateX(-50%)',
      zIndex: '6',
      display: 'none',
      maxWidth: 'min(92vw, 360px)',
      padding: '10px 14px',
      borderRadius: '18px',
      background: 'rgba(255,255,255,.95)',
      color: '#1f2d33',
      font: '700 15px/1.3 "SB Sans Text", system-ui, sans-serif',
      textAlign: 'center',
      boxShadow: '0 6px 20px rgba(0,0,0,.25)',
      pointerEvents: 'auto',
    });
    for (const b of [this.btn, this.btn2]) {
      b.type = 'button';
      Object.assign(b.style, {
        display: 'none',
        margin: '8px auto 0',
        padding: '8px 16px',
        border: '0',
        borderRadius: '14px',
        background: '#21A038',
        color: '#fff',
        font: '800 15px "SB Sans Text", system-ui, sans-serif',
      });
    }
    this.btn2.style.background = '#5b6b70';
    this.btn.addEventListener('click', () => this.onBtn?.());
    this.btn2.addEventListener('click', () => this.onBtn2?.());
    el.append(this.text, this.btn, this.btn2);
    container.appendChild(el);
  }

  show(kind: NoticeKind, text: string, action?: { label: string; run: () => void } | null, action2?: { label: string; run: () => void } | null) {
    // менее важная плашка не перебивает более важную
    if (this.kind && this.kind !== kind && PRIO[this.kind] > PRIO[kind]) return;
    this.kind = kind;
    this.text.textContent = text;
    this.onBtn = action?.run ?? null;
    this.btn.textContent = action?.label ?? '';
    this.btn.style.display = action ? 'block' : 'none';
    this.onBtn2 = action2?.run ?? null;
    this.btn2.textContent = action2?.label ?? '';
    this.btn2.style.display = action2 ? 'block' : 'none';
    this.el.classList.remove('hidden');
    this.el.style.display = 'block';
  }

  hide(kind?: NoticeKind) {
    if (kind && this.kind !== kind) return;
    this.kind = null;
    this.onBtn = this.onBtn2 = null;
    this.el.classList.add('hidden');
    this.el.style.display = 'none';
  }

  dispose() {
    this.el.remove();
  }
}
