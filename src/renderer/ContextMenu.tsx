import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export type MenuItem =
  | { kind?: 'item'; label: string; hint?: string; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: 'submenu'; label: string; items: MenuItem[] }
  | { kind: 'separator' }
  | { kind: 'header'; label: string };

/** Keep a box of the given size inside the window. */
function clamp(x: number, y: number, w: number, h: number) {
  return { left: Math.max(4, Math.min(x, window.innerWidth - w - 4)), top: Math.max(4, Math.min(y, window.innerHeight - h - 4)) };
}

function MenuList({ items, x, y, onClose, depth }: { items: MenuItem[]; x: number; y: number; onClose: () => void; depth: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [open, setOpen] = useState<{ index: number; x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos(clamp(x, y, r.width, r.height));
  }, [x, y]);

  return (
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: pos.left, top: pos.top, zIndex: 30 + depth }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => {
        if (it.kind === 'separator') return <div key={i} className="ctx-sep" />;
        if (it.kind === 'header') return <div key={i} className="ctx-header">{it.label}</div>;
        if (it.kind === 'submenu') {
          return (
            <div
              key={i}
              className={`ctx-item has-sub ${open?.index === i ? 'open' : ''}`}
              role="menuitem"
              aria-haspopup="menu"
              onMouseEnter={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setOpen({ index: i, x: r.right - 2, y: r.top - 4 });
              }}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setOpen({ index: i, x: r.right - 2, y: r.top - 4 });
              }}
            >
              <span>{it.label}</span>
              <span className="ctx-arrow">▸</span>
              {open?.index === i && <MenuList items={it.items} x={open.x} y={open.y} onClose={onClose} depth={depth + 1} />}
            </div>
          );
        }
        return (
          <button
            key={i}
            className={`ctx-item ${it.danger ? 'danger' : ''}`}
            role="menuitem"
            disabled={it.disabled}
            onMouseEnter={() => setOpen(null)}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              it.onSelect();
            }}
          >
            <span>{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Right-click menu at a point; closes on outside click, Escape, scroll, resize or window blur. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.ctx-menu')) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    document.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      document.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  return <MenuList items={items} x={x} y={y} onClose={onClose} depth={0} />;
}
