import { DEFAULT_LAYOUT, clampSize, getLayout, setLayout, type LIMITS } from './layout.js';

type SizeKey = keyof typeof LIMITS;

/**
 * Drag handle between two panes. `size` is the layout value it changes; `direction` says whether
 * dragging right/down makes it bigger (+1) or smaller (-1, e.g. the chat on the right edge).
 * Double-click restores the default size. Keyboard: arrows resize by 16 px when focused.
 */
export function Splitter({ size, axis, direction = 1, label }: { size: SizeKey; axis: 'x' | 'y'; direction?: 1 | -1; label: string }) {
  const start = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = axis === 'x' ? e.clientX : e.clientY;
    const initial = getLayout()[size];
    // Email iframes would swallow mouse events while dragging over them.
    document.body.classList.add('resizing', axis === 'x' ? 'resizing-x' : 'resizing-y');
    const move = (ev: MouseEvent) => {
      const delta = ((axis === 'x' ? ev.clientX : ev.clientY) - from) * direction;
      setLayout({ [size]: clampSize(size, initial + delta) }, false);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing', 'resizing-x', 'resizing-y');
      setLayout({}, true);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 64 : 16;
    const grow: Record<string, number> = axis === 'x' ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowDown: 1, ArrowUp: -1 };
    const d = grow[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation(); // arrows here resize, they must not also move between messages
    setLayout({ [size]: clampSize(size, getLayout()[size] + d * step * direction) });
  };

  return (
    <div
      className={`splitter ${axis === 'x' ? 'splitter-x' : 'splitter-y'}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      tabIndex={0}
      title={`${label} – táhni pro změnu velikosti, dvojklik vrátí výchozí`}
      onMouseDown={start}
      onDoubleClick={() => setLayout({ [size]: DEFAULT_LAYOUT[size] })}
      onKeyDown={key}
    />
  );
}
