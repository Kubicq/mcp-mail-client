/**
 * Tags (IMAP keywords) as people see them. Pure helpers shared by the core, MCP and the UI renderer,
 * so keep this file free of Node imports.
 */

/**
 * Keywords mail servers and clients set for their own bookkeeping (spam training, receipts).
 * They are kept on the server, just not shown as tags. Compared case-insensitively.
 */
const HIDDEN = new Set(['nonjunk', '$nonjunk', 'notjunk', '$notjunk', 'junk', '$junk', '$mdnsent', '$phishing', '$submitpending', '$submitted']);

export const isHiddenTag = (k: string): boolean => HIDDEN.has(k.toLowerCase());

export const visibleTags = (keywords: string[]): string[] => keywords.filter((k) => !isHiddenTag(k));

/** Number of distinct tag colors; hues are spread evenly around the color wheel. */
export const TAG_HUES = 18;

/** Stable hue (0–359) for a tag: the same name always gets the same color, regardless of case or spacing. */
export function tagHue(name: string): number {
  let h = 0x811c9dc5; // FNV-1a
  for (const ch of name.trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % TAG_HUES) * (360 / TAG_HUES);
}
