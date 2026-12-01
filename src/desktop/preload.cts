// Preload (CommonJS, sandboxed): the only bridge between the renderer and the main process.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('emailApp', {
  invoke: (method: string, ...args: unknown[]) => ipcRenderer.invoke(`api:${method}`, ...args),
  onChange: (cb: (change: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('core:change', h);
    return () => ipcRenderer.removeListener('core:change', h);
  },
  /** A reminder notification was clicked: open this message. */
  onOpenMessage: (cb: (messageId: number) => void) => {
    const h = (_e: unknown, id: number) => cb(id);
    ipcRenderer.on('app:open-message', h);
    return () => ipcRenderer.removeListener('app:open-message', h);
  },
  onChat: (cb: (event: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('chat:event', h);
    return () => ipcRenderer.removeListener('chat:event', h);
  },
});
