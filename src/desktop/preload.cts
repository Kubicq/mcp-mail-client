// Preload (CommonJS, sandboxed): the only bridge between the renderer and the main process.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('emailApp', {
  invoke: (method: string, ...args: unknown[]) => ipcRenderer.invoke(`api:${method}`, ...args),
  onChange: (cb: (change: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('core:change', h);
    return () => ipcRenderer.removeListener('core:change', h);
  },
  /** A notification was clicked: open this message. */
  onOpenMessage: (cb: (messageId: number) => void) => {
    const h = (_e: unknown, id: number) => cb(id);
    ipcRenderer.on('app:open-message', h);
    return () => ipcRenderer.removeListener('app:open-message', h);
  },
  /** A notification was clicked: show this page (approvals, notes). */
  onOpenView: (cb: (view: string) => void) => {
    const h = (_e: unknown, v: string) => cb(v);
    ipcRenderer.on('app:open-view', h);
    return () => ipcRenderer.removeListener('app:open-view', h);
  },
  /** Address of the link under the mouse ('' when none). */
  onHoverUrl: (cb: (url: string) => void) => {
    const h = (_e: unknown, u: string) => cb(u);
    ipcRenderer.on('app:hover-url', h);
    return () => ipcRenderer.removeListener('app:hover-url', h);
  },
  onChat: (cb: (event: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('chat:event', h);
    return () => ipcRenderer.removeListener('chat:event', h);
  },
});
