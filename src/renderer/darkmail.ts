/**
 * Dark version of an e-mail's HTML, in the way mail apps do it ("partial inversion"): light
 * backgrounds become dark and dark text becomes light, keeping each color's hue, so brand colors,
 * buttons and pictures stay recognizable. Colors that are already dark backgrounds or light text, and
 * all images, are left alone.
 *
 * The HTML is parsed into an inert document (nothing loads or runs), colors are rewritten in style
 * attributes, <style> blocks and the old color attributes (bgcolor, color, text, link), and the result
 * is serialized back.
 */

type Role = 'bg' | 'text' | 'border';
type Rgba = [number, number, number, number];

const NAMED: Record<string, string> = {
  white: '#ffffff', black: '#000000', silver: '#c0c0c0', gray: '#808080', grey: '#808080', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
  gainsboro: '#dcdcdc', whitesmoke: '#f5f5f5', snow: '#fffafa', ivory: '#fffff0', beige: '#f5f5dc', linen: '#faf0e6', seashell: '#fff5ee',
  floralwhite: '#fffaf0', ghostwhite: '#f8f8ff', aliceblue: '#f0f8ff', azure: '#f0ffff', honeydew: '#f0fff0', mintcream: '#f5fffa',
  lavender: '#e6e6fa', lavenderblush: '#fff0f5', mistyrose: '#ffe4e1', oldlace: '#fdf5e6', cornsilk: '#fff8dc', lightyellow: '#ffffe0',
  lemonchiffon: '#fffacd', papayawhip: '#ffefd5', antiquewhite: '#faebd7', lightcyan: '#e0ffff', lightblue: '#add8e6', lightgreen: '#90ee90',
  darkgray: '#a9a9a9', darkgrey: '#a9a9a9', dimgray: '#696969', dimgrey: '#696969', navy: '#000080', darkblue: '#00008b', blue: '#0000ff',
  red: '#ff0000', darkred: '#8b0000', maroon: '#800000', green: '#008000', darkgreen: '#006400', purple: '#800080', teal: '#008080',
  olive: '#808000', orange: '#ffa500', yellow: '#ffff00', brown: '#a52a2a', midnightblue: '#191970', darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f',
};

function parse(token: string): Rgba | null {
  const t = token.trim().toLowerCase();
  const hex = NAMED[t] ?? (t.startsWith('#') ? t : null);
  if (hex) {
    const h = hex.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    if (h.length === 3 || h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i]! + h[i]!, 16)).concat(h.length === 4 ? parseInt(h[3]! + h[3]!, 16) / 255 : 1) as Rgba;
    if (h.length === 6 || h.length === 8) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1) as Rgba;
    return null;
  }
  const m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(t);
  if (!m) return null;
  const ch = (s: string) => (s.endsWith('%') ? (parseFloat(s) * 255) / 100 : parseFloat(s));
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [ch(m[1]!), ch(m[2]!), ch(m[3]!), a];
}

function toHsl([r, g, b]: Rgba): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/** HSL back to a color every parser understands (also the old bgcolor/color attributes): #rrggbb or rgba(). */
function css(h: number, s: number, l: number, a: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const f = (n: number) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  const [r, g, b] = [f(0), f(8), f(4)].map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255)) as [number, number, number];
  if (a < 1) return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Perceived lightness is what matters (yellow text is light, blue is dark at the same L). */
function luma([r, g, b]: Rgba): number {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export function mapColor(token: string, role: Role): string {
  const c = parse(token);
  if (!c) return token;
  const [h, s, l] = toHsl(c);
  const y = luma(c);
  if (role === 'text') {
    if (y >= 0.55) return token; // already light
    // black → light gray; dark brand colors → their light version
    return css(h, Math.min(s, 0.75), Math.max(0.72, 0.88 - l * 0.35), c[3]);
  }
  if (y <= 0.45) return token; // already dark
  if (s >= 0.55 && l >= 0.3 && l <= 0.72) return token; // a strong brand color (button, stripe): keep it
  if (role === 'border') return css(h, s * 0.5, 0.18 + (1 - l) * 0.5, c[3]);
  // white → the app's dark panel; pastel backgrounds → dark tints of the same hue
  return css(h, s * 0.45, 0.12 + (1 - l) * 0.45, c[3]);
}

function roleOf(prop: string): Role | null {
  const p = prop.toLowerCase();
  if (p === 'color' || p === 'fill' || p === 'stroke' || p === 'caret-color' || p === 'text-decoration-color') return 'text';
  if (p === 'background' || p === 'background-color') return 'bg';
  if (p.startsWith('border') || p === 'outline' || p === 'outline-color') return 'border';
  return null;
}

function mapValue(value: string, role: Role): string {
  // url(...) parts (background images) are kept as they are
  return value.replace(/url\([^)]*\)|#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b[a-z]+\b/gi, (t) => (t.toLowerCase().startsWith('url(') ? t : NAMED[t.toLowerCase()] || /^(#|rgb)/i.test(t) ? mapColor(t, role) : t));
}

/** Rewrite the colors of every declaration in a piece of CSS (a style attribute or a stylesheet). */
export function darkenCss(text: string): string {
  return text.replace(/([a-z-]+)(\s*:\s*)([^;{}]+)/gi, (all, prop: string, sep: string, value: string) => {
    const role = roleOf(prop);
    return role ? `${prop}${sep}${mapValue(value, role)}` : all;
  });
}

export function darkenHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.querySelectorAll<HTMLElement>('[style]')) el.setAttribute('style', darkenCss(el.getAttribute('style') ?? ''));
  for (const st of doc.querySelectorAll('style')) st.textContent = darkenCss(st.textContent ?? '');
  for (const el of doc.querySelectorAll('[bgcolor]')) el.setAttribute('bgcolor', mapColor(el.getAttribute('bgcolor')!, 'bg'));
  for (const el of doc.querySelectorAll('font[color]')) el.setAttribute('color', mapColor(el.getAttribute('color')!, 'text'));
  for (const el of doc.querySelectorAll('[bordercolor]')) el.setAttribute('bordercolor', mapColor(el.getAttribute('bordercolor')!, 'border'));
  // <body bgcolor text link style> would be lost with the body tag: carry them over to a wrapper
  const b = doc.body;
  const wrapStyle = [
    b.getAttribute('bgcolor') ? `background-color:${mapColor(b.getAttribute('bgcolor')!, 'bg')}` : '',
    b.getAttribute('text') ? `color:${mapColor(b.getAttribute('text')!, 'text')}` : '',
    b.getAttribute('style') ?? '',
  ]
    .filter(Boolean)
    .join(';');
  const link = b.getAttribute('link');
  const head = [...doc.head.querySelectorAll('style')].map((s) => s.outerHTML).join('');
  const linkCss = link ? `<style>a{color:${mapColor(link, 'text')}}</style>` : '';
  return `${head}${linkCss}${wrapStyle ? `<div style="${wrapStyle.replace(/"/g, '&quot;')}">${b.innerHTML}</div>` : b.innerHTML}`;
}
