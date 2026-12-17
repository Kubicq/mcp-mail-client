/** Inline SVG icons: emoji like 📎 depend on the system font and render as an empty box on some Windows setups. */

import type { ReactNode } from 'react';

type IconProps = { title?: string; fill?: boolean };

function Svg(p: IconProps & { children: ReactNode }) {
  return (
    <svg
      className="icon-svg"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill={p.fill ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={p.title ? 'img' : undefined}
      aria-hidden={p.title ? undefined : true}
    >
      {p.title && <title>{p.title}</title>}
      {p.children}
    </svg>
  );
}

export function PaperclipIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </Svg>
  );
}

export function ReplyIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </Svg>
  );
}

export function ReplyAllIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <polyline points="7 17 2 12 7 7" />
      <polyline points="12 17 7 12 12 7" />
      <path d="M22 18v-2a4 4 0 0 0-4-4H7" />
    </Svg>
  );
}

export function ForwardIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <polyline points="15 17 20 12 15 7" />
      <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
    </Svg>
  );
}

export function ArchiveIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </Svg>
  );
}

export function TrashIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </Svg>
  );
}

export function SpamIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </Svg>
  );
}

export function StarIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </Svg>
  );
}

export function TagIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
      <line x1="7" y1="7" x2="7.01" y2="7" />
    </Svg>
  );
}

/** "Mark unread": an envelope with a dot. */
export function UnreadIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M21 11V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h9" />
      <polyline points="3 8 12 13 16 10.7" />
      <circle cx="19" cy="6" r="3" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function NewWindowIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </Svg>
  );
}

export function EditIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </Svg>
  );
}

/** Unsubscribe: an envelope crossed out. */
export function UnsubscribeIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M22 12V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12" />
      <polyline points="2 6 12 13 15 11" />
      <line x1="17" y1="3" x2="22" y2="8" />
      <line x1="22" y1="3" x2="17" y2="8" />
    </Svg>
  );
}

/** Parcel tracking: a delivery truck. */
export function TruckIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M1 4h13v12H1z" />
      <path d="M14 8h4l4 4v4h-8z" />
      <circle cx="5.5" cy="18.5" r="2" />
      <circle cx="17.5" cy="18.5" r="2" />
    </Svg>
  );
}
