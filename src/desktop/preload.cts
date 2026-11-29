// Preload (CommonJS, sandboxed): the only bridge between the renderer and the main process.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('emailApp', {
  invoke: (method: string, ...args: unknown[]) => ipcRenderer.invoke(`api:${method}`, ...args),
  onChange: (cb: (change: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('core:change', h);
    return () => ipcRenderer.removeListener('core:change', h);
  },
  onChat: (cb: (event: unknown) => void) => {
    const h = (_e: unknown, c: unknown) => cb(c);
    ipcRenderer.on('chat:event', h);
    return () => ipcRenderer.removeListener('chat:event', h);
  },
});
