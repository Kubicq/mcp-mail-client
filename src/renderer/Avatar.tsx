import { useEffect, useReducer, useState } from 'react';
import { api, onChange } from './api.js';
import { ContextMenu, type MenuItem } from './ContextMenu.js';
import { hue, initials } from './util.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

// ---------------------------------------------------------------- shared cache
// Pictures by address; requested in batches (one call for a whole screen of messages).
const cache = new Map<string, string | null>();
const wanted = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

function request(address: string) {
  if (cache.has(address) || wanted.has(address)) return;
  wanted.add(address);
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    const batch = [...wanted];
    wanted.clear();
    const r = await api.avatars(batch).catch(() => ({}) as Record<string, string | null>);
    for (const a of batch) cache.set(a, r[a] ?? null);
    for (const l of listeners) l();
  }, 30);
}

onChange((c) => {
  if (c.kind !== 'settings.updated' || !c.data['avatars']) return;
  cache.clear();
  for (const l of listeners) l();
});

function usePicture(address: string | undefined): string | null {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(redraw);
    return () => void listeners.delete(redraw);
  }, []);
  const a = address?.trim().toLowerCase();
  if (!a) return null;
  if (!cache.has(a)) request(a);
  return cache.get(a) ?? null;
}

/** Circle with the sender's picture (own or company logo), else colored initials. */
export function Avatar({ address, name, big, onClick, title }: { address?: string; name: string; big?: boolean; onClick?: (e: React.MouseEvent) => void; title?: string }) {
  const pic = usePicture(address);
  const cls = `avatar ${big ? 'big' : ''} ${pic ? 'pic' : ''} ${onClick ? 'clickable' : ''}`;
  const body = pic ? <img src={pic} alt="" draggable={false} /> : initials(name);
  const style = pic ? undefined : { background: `hsl(${hue(address ?? '')} 55% 52%)` };
  if (onClick) {
    return (
      <button type="button" className={cls} style={style} onClick={onClick} title={title}>
        {body}
      </button>
    );
  }
  return (
    <div className={cls} style={style} aria-hidden>
      {body}
    </div>
  );
}

/** Read an image file, shrink it to at most 128 px and return a PNG data URL. */
async function loadImage(file: File): Promise<string> {
  // A data: URL, not a blob: one: the app's Content-Security-Policy allows only data: images.
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(file);
  });
  {
    const img = new Image();
    img.src = url;
    await img.decode();
    const max = 128;
    const s = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
    const w = Math.max(1, Math.round((img.naturalWidth || max) * s));
    const h = Math.max(1, Math.round((img.naturalHeight || max) * s));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/png');
  }
}

function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

/**
 * The sender's avatar in the reader; a click opens a menu: own picture for the address or the whole
 * domain, look the company logo up again, remove.
 */
export function SenderAvatar({ address, name, guard }: { address?: string; name: string; guard: Guard }) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  if (!address) return <Avatar address={address} name={name} big />;

  const upload = async (scope: 'address' | 'domain', label: string) => {
    const f = await pickFile();
    if (!f) return;
    const img = await loadImage(f).catch(() => null);
    if (!img) return void guard(Promise.reject(new Error(`Soubor ${f.name} se nepodařilo načíst jako obrázek (podporované: PNG, JPEG, WebP, GIF, SVG, BMP, ICO)`)));
    await guard(api.setAvatar(scope, address, img), `Obrázek nastaven ${label}`);
  };

  const open = async (e: React.MouseEvent) => {
    const { clientX: x, clientY: y } = e;
    const info = await api.avatarInfo(address);
    const forDomain = `pro celou doménu @${info.domain}`;
    const items: MenuItem[] = [
      { kind: 'header', label: address },
      { label: 'Nahrát obrázek pro tuto adresu…', onSelect: () => void upload('address', `pro ${address}`) },
      { label: `Nahrát obrázek ${forDomain}…`, disabled: info.auto === 'public', onSelect: () => void upload('domain', forDomain) },
    ];
    if (info.manualAddress) items.push({ label: 'Odebrat obrázek této adresy', danger: true, onSelect: () => void guard(api.setAvatar('address', address, null), 'Obrázek odebrán') });
    if (info.manualDomain) items.push({ label: `Odebrat obrázek domény @${info.domain}`, danger: true, onSelect: () => void guard(api.setAvatar('domain', address, null), 'Obrázek domény odebrán') });
    items.push({ kind: 'separator' });
    if (info.auto === 'public') items.push({ kind: 'header', label: `@${info.domain} je veřejná pošta, logo se nehledá` });
    else if (info.auto === 'off') items.push({ kind: 'header', label: 'Hledání log je vypnuté v Nastavení' });
    else {
      items.push({
        kind: 'header',
        label: info.auto === 'found' ? `Logo nalezeno (${info.autoSource === 'bimi' ? 'BIMI' : 'web firmy'})` : info.auto === 'none' ? 'Logo firmy se nenašlo' : 'Logo se hledá…',
      });
      items.push({ label: 'Hledat logo znovu', onSelect: () => void guard(api.refreshLogo(address), 'Hledám logo…') });
    }
    setMenu({ x, y, items });
  };

  return (
    <>
      <Avatar address={address} name={name} big onClick={(e) => void open(e)} title="Obrázek odesílatele…" />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}
