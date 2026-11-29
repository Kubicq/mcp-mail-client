import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Strict CSP for the packaged renderer (dev needs inline scripts for hot reload, so build only). */
const csp = (): Plugin => ({
  name: 'emailapp-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self' data: https:; frame-src 'self' about:; connect-src 'self'; object-src 'none'; base-uri 'none'" />`,
    ),
});

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), csp()],
  build: { outDir: '../../dist/renderer', emptyOutDir: true },
  server: { port: 5199, strictPort: true },
});
