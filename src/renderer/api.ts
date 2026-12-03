import type { DesktopApi } from '../desktop/api.js';
import type { Change } from '../core/types.js';
import type { ChatEvent } from '../desktop/chat.js';

type Async<T> = T extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never;
export type Api = { [K in keyof DesktopApi]: Async<DesktopApi[K]> };

declare global {
  interface Window {
    emailApp: {
      invoke(method: string, ...args: unknown[]): Promise<{ ok: boolean; value?: unknown; error?: string }>;
      onChange(cb: (c: Change) => void): () => void;
      onChat(cb: (e: ChatEvent) => void): () => void;
      onOpenMessage(cb: (messageId: number) => void): () => void;
      onOpenView(cb: (view: 'approvals' | 'notes') => void): () => void;
      onHoverUrl(cb: (url: string) => void): () => void;
    };
  }
}

/** Typed proxy over IPC: api.search(q) → main process createApi().search(q). */
export const api = new Proxy({} as Api, {
  get:
    (_t, method: string) =>
    async (...args: unknown[]) => {
      const r = await window.emailApp.invoke(method, ...args);
      if (!r.ok) throw new Error(r.error);
      return r.value;
    },
});

export const onChange = (cb: (c: Change) => void) => window.emailApp.onChange(cb);
export const onChat = (cb: (e: ChatEvent) => void) => window.emailApp.onChat(cb);
export const onOpenMessage = (cb: (messageId: number) => void) => window.emailApp.onOpenMessage(cb);
export const onOpenView = (cb: (view: 'approvals' | 'notes') => void) => window.emailApp.onOpenView(cb);
export const onHoverUrl = (cb: (url: string) => void) => window.emailApp.onHoverUrl(cb);

export type AccountView = Awaited<ReturnType<Api['listAccounts']>>[number];
export type MessageView = Awaited<ReturnType<Api['message']>>;
export type FolderView = Awaited<ReturnType<Api['folders']>>[number];
export type { ChatEvent, ProviderInfo } from '../desktop/chat.js';
export type { MessageSummary, Address, SendInput, SpecialUse, Change } from '../core/types.js';
