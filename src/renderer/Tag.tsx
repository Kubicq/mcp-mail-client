import type { CSSProperties } from 'react';
import { tagHue, visibleTags } from '../core/tags.js';

export { visibleTags };

/** CSS custom property the .tag / .tag-dot styles color themselves from. */
export const tagStyle = (name: string) => ({ '--tag-h': tagHue(name) }) as CSSProperties;

/** A colored tag chip; clicking it (when onOpen is given) shows all mail with that tag. */
export function Tag(p: { name: string; onOpen?: (name: string) => void }) {
  if (!p.onOpen) {
    return (
      <span className="tag colored" style={tagStyle(p.name)}>
        {p.name}
      </span>
    );
  }
  return (
    <button
      className="tag colored"
      style={tagStyle(p.name)}
      title={`Zobrazit poštu se štítkem „${p.name}“`}
      onClick={(e) => {
        e.stopPropagation();
        p.onOpen!(p.name);
      }}
    >
      {p.name}
    </button>
  );
}
